import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
type ServiceClient = SupabaseClient;
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { liAuthHeader } from "../_shared/li-auth.ts";
import { syncNewCustomers, updateExistingCustomers } from "../_shared/li-sync-customers.ts";
import { updateProductInfo, syncNewProducts } from "../_shared/li-sync-products.ts";
import { syncNewOrders, updateOrderStatuses } from "../_shared/li-sync-orders.ts";
import { syncCoupons } from "../_shared/li-sync-carts.ts";
import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { buildChain, chainExpired, isPartDue, parseChain, SYNC_PARTS, type Chain, type IntegrationSchedule, type SyncPart } from "./chain.ts";

declare const EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => void };

type Logger = ReturnType<typeof createLogger>;
type TaskResult = Record<string, unknown>;
type IntegrationRow = IntegrationSchedule & { api_key?: string | null; tenant_id?: string | null };

const INTEGRATION_COLUMNS = `
  id, api_key, last_sync_at, tenant_id,
  auto_sync_orders, auto_sync_orders_interval, last_sync_orders_at,
  auto_sync_customers, auto_sync_customers_interval, last_sync_customers_at,
  auto_sync_products, auto_sync_products_interval, last_sync_products_at,
  auto_sync_coupons, auto_sync_coupons_interval, last_sync_coupons_at
`;

/** Retoma jobs do li-sync parados (pendentes ou rodando há mais de 5 min). */
async function resumeStuckJobs(supabase: ServiceClient, results: TaskResult[], log: Logger): Promise<void> {
  const fiveMinutesAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString();

  const { data: stuckJobs, error } = await supabase
    .from('li_sync_jobs')
    .select('*, li_sync_logs!inner(status)')
    .or(`status.eq.pending,and(status.eq.running,started_at.lt.${fiveMinutesAgo})`)
    .lt('retry_count', 3)
    .order('created_at', { ascending: true })
    .limit(5);

  if (error || !stuckJobs?.length) return;
  const activeJobs = stuckJobs.filter((j: Record<string, unknown>) => {
    const status = (j.li_sync_logs as { status?: string } | null)?.status;
    return status !== 'cancelled' && status !== 'completed';
  });
  if (activeJobs.length === 0) return;

  log.info(`Found ${activeJobs.length} stuck jobs to resume`);
  for (const job of activeJobs) {
    try {
      const { error: invokeError } = await supabase.functions.invoke('li-sync', { body: { resumeJobId: job.id } });
      results.push({ type: 'resume_job', jobId: job.id, success: !invokeError, message: invokeError?.message || 'Resumed' });
    } catch (e) {
      results.push({ type: 'resume_job', jobId: job.id, success: false, message: e instanceof Error ? e.message : 'Unknown error' });
    }
  }
}

/**
 * Roda UMA etapa de uma loja e grava o horário dela assim que termina (antes os horários só eram gravados no fim da
 * rodada inteira: quando a rodada morria, nenhum era gravado e toda rodada refazia tudo).
 */
async function runPart(
  supabase: ServiceClient,
  integration: IntegrationRow,
  part: SyncPart,
  updateOnly: boolean,
  log: Logger,
): Promise<TaskResult[]> {
  const results: TaskResult[] = [];
  const intId = integration.id;
  const authHeader = liAuthHeader(integration.api_key as string);
  const tenantId = integration.tenant_id ?? null;

  if (part === 'orders') {
    const { data: lastOrder } = await supabase
      .from('li_orders')
      .select('loja_integrada_order_id, order_number, created_at_remote')
      .eq('integration_id', intId)
      .order('created_at_remote', { ascending: false })
      .limit(1)
      .maybeSingle();

    const lastDataCriacao = lastOrder?.created_at_remote || null;
    const lastLiId = lastOrder?.loja_integrada_order_id || 0;
    log.info(`[INCREMENTAL] Starting orders sync. Last order in DB: #${lastOrder?.order_number || 'none'} (li_id: ${lastLiId})`);

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    const ordersResult = await syncNewOrders(supabase, authHeader, lastDataCriacao, lastLiId, supabaseUrl, supabaseKey, tenantId, intId);
    results.push({ type: 'incremental_orders', integrationId: intId, ...ordersResult });

    // Status dos pedidos já salvos (em aberto a cada 5 min, encerrados 1x por dia)
    const statusResult = await updateOrderStatuses(supabase, authHeader, tenantId, intId);
    if (statusResult.updated > 0) results.push({ type: 'order_status_update', integrationId: intId, ...statusResult });
  } else if (part === 'customers') {
    const customersResult = await syncNewCustomers(supabase, authHeader, tenantId, intId);
    results.push({ type: 'incremental_customers', integrationId: intId, ...customersResult });

    const updateCustomersResult = await updateExistingCustomers(supabase, authHeader, tenantId, intId);
    if (updateCustomersResult.updated > 0) results.push({ type: 'customer_info_update', integrationId: intId, ...updateCustomersResult });
  } else if (part === 'products') {
    if (!updateOnly) {
      const productsResult = await syncNewProducts(supabase, authHeader, tenantId, intId);
      results.push({ type: 'incremental_products', integrationId: intId, ...productsResult });
    }
    // Estoque/dados dos produtos já salvos: um lote por rodada, os mais antigos primeiro (a próxima continua)
    const updateResult = await updateProductInfo(supabase, authHeader, tenantId, intId);
    results.push({ type: 'product_info_update', integrationId: intId, ...updateResult });
  } else {
    const couponsResult = await syncCoupons(supabase, authHeader, tenantId, intId);
    results.push({ type: 'incremental_coupons', integrationId: intId, ...couponsResult });
  }

  const now = new Date().toISOString();
  await supabase.from('integrations').update({ [`last_sync_${part}_at`]: now, last_sync_at: now }).eq('id', intId);
  return results;
}

/** Chama a função de novo com o resto da fila (a resposta é 202 na hora; a etapa roda em segundo plano). */
async function continueChain(supabase: ServiceClient, chain: Chain, log: Logger): Promise<void> {
  const { error } = await supabase.functions.invoke('li-job-processor', {
    body: { chain: chain.tasks, chainStartedAt: chain.startedAt },
  });
  if (error) log.error(`[JOB-PROCESSOR] Não consegui seguir a fila (${chain.tasks.length} etapa(s) ficam para a próxima rodada):`, error.message);
}

/** Uma etapa da fila: roda a primeira e passa o resto adiante, mesmo se esta falhar. */
async function runChainLink(supabase: ServiceClient, chain: Chain, log: Logger): Promise<void> {
  if (chainExpired(chain, Date.now())) {
    log.info(`[JOB-PROCESSOR] Fila passou de 4 min: ${chain.tasks.length} etapa(s) ficam para a próxima rodada`);
    return;
  }
  const [task, ...rest] = chain.tasks;
  try {
    const { data: integration, error } = await supabase
      .from('integrations')
      .select(INTEGRATION_COLUMNS)
      .eq('id', task.integrationId)
      .eq('type', 'loja_integrada')
      .eq('status', 'connected')
      .maybeSingle();
    if (error) throw new Error(error.message);

    const row = integration as IntegrationRow | null;
    if (!row?.api_key) {
      log.info(`[JOB-PROCESSOR] ${task.part}: integração ${task.integrationId} desconectada, pulando`);
    } else if (!isPartDue(row, task.part, Date.now())) {
      log.info(`[JOB-PROCESSOR] ${task.part}: integração ${task.integrationId} já sincronizada por outra rodada`);
    } else {
      log.info(`[JOB-PROCESSOR] ${task.part}: integração ${task.integrationId} (${rest.length} etapa(s) depois desta)`);
      const results = await runPart(supabase, row, task.part, false, log);
      const synced = results.reduce((sum, r) => sum + (Number(r.synced) || 0) + (Number(r.updated) || 0), 0);
      log.info(`[JOB-PROCESSOR] ${task.part}: integração ${task.integrationId} concluída (${synced} registro(s))`);
    }
  } catch (err) {
    log.error(`[JOB-PROCESSOR] ${task.part}: integração ${task.integrationId} falhou:`, err instanceof Error ? err.message : err);
  }
  if (rest.length > 0) await continueChain(supabase, { tasks: rest, startedAt: chain.startedAt }, log);
}

async function runJobProcessor(
  supabase: ServiceClient,
  requestBody: Record<string, unknown>,
  log: Logger,
): Promise<void> {
  // Continuação da fila (chamada pela própria função)
  const chain = parseChain(requestBody);
  if (chain) {
    await runChainLink(supabase, chain, log);
    return;
  }

  const results: TaskResult[] = [];

  // 1. Resume stuck jobs first
  await resumeStuckJobs(supabase, results, log);

  // 2. Incremental sync - fetch new data since last sync
  const specifiedIntegrationId = typeof requestBody.integrationId === 'string' ? requestBody.integrationId : null;
  const specifiedSyncType = typeof requestBody.syncType === 'string' ? requestBody.syncType : null;
  const isManualRequest = !!requestBody.manual || !!specifiedSyncType;

  let integrationQuery = supabase
    .from('integrations')
    .select(INTEGRATION_COLUMNS)
    .eq('type', 'loja_integrada')
    .eq('status', 'connected');

  if (specifiedIntegrationId) {
    integrationQuery = integrationQuery.eq('id', specifiedIntegrationId);
  } else {
    // For cron runs, get integrations that have at least one sync type enabled
    integrationQuery = integrationQuery.or('auto_sync_orders.eq.true,auto_sync_customers.eq.true,auto_sync_products.eq.true,auto_sync_coupons.eq.true');
  }

  const { data } = await integrationQuery.limit(specifiedIntegrationId ? 1 : 10);
  const integrations = ((data || []) as IntegrationRow[]).filter((i) => !!i.api_key);

  if (specifiedIntegrationId || isManualRequest) {
    // Chamada avulsa (loja e/ou tipo informados): roda as etapas pedidas aqui mesmo, uma depois da outra
    for (const integration of integrations) {
      log.info(`[JOB-PROCESSOR] Processing integration ${integration.id}, syncType: ${specifiedSyncType || 'all'}, manual: ${isManualRequest}`);
      for (const part of SYNC_PARTS) {
        if (specifiedSyncType && specifiedSyncType !== part) continue;
        if (!isManualRequest && !isPartDue(integration, part, Date.now())) continue;
        results.push(...await runPart(supabase, integration, part, requestBody.updateOnly === true, log));
      }
    }
    const totalSynced = results.reduce((sum, r) => sum + (Number(r.synced) || 0), 0);
    log.info(`[JOB-PROCESSOR] Done. Processed ${results.length} tasks, synced ${totalSynced} records`);
    return;
  }

  // Rodada do cron: monta a fila das etapas vencidas e começa (cada etapa numa chamada; ver chain.ts)
  const startedAt = Date.now();
  const tasks = buildChain(integrations, startedAt);
  log.info(`[JOB-PROCESSOR] Fila da rodada: ${tasks.length} etapa(s) em ${integrations.length} loja(s)`);
  if (tasks.length > 0) await continueChain(supabase, { tasks, startedAt }, log);
}

// Called by cron 4 every 5 minutes. The work runs in EdgeRuntime.waitUntil (immediate 202 to pg_net); the cron call
// only builds the queue, and each step (orders/customers/products/coupons of one store) runs in its own call, one
// after the other (chain.ts: the runtime allows ~3 s of CPU per process).
Deno.serve(async (req) => {
  const cid = getCorrelationId(req);
  const log = createLogger("li-job-processor", cid);

  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    requireInternalAuth(req);

    const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
    const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    let requestBody: Record<string, unknown> = {};
    try {
      const bodyText = await req.text();
      if (bodyText) requestBody = JSON.parse(bodyText);
    } catch { /* ignore */ }

    log.info('[JOB-PROCESSOR] ✅ Authenticated; dispatching to background');

    const supabase = createClient(supabaseUrl, supabaseKey);

    EdgeRuntime.waitUntil(
      runJobProcessor(supabase, requestBody, log).catch((err: unknown) => {
        log.error('[JOB-PROCESSOR] Background error:', err instanceof Error ? err.message : err);
      })
    );

    return new Response(JSON.stringify({
      success: true,
      message: 'Job processor dispatched',
    }), {
      status: 202,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err: unknown) {
    if (err instanceof Response) return err;
    const errorMessage = err instanceof Error ? err.message : 'Unknown error';
    log.error('Job processor dispatch error:', errorMessage);
    return new Response(JSON.stringify({ success: false, error: errorMessage }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
