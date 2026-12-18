// li-reconciliation-processor (refeita em 16/12/2026)
// - Cron (3 min): repete os avisos da loja (li_webhook_events) que falharam, até 3 vezes.
// - Botões "Sincronizar"/"Verificar novos" (Produtos, Vendas, Clientes, ligar a sincronização automática): confere que a
//   loja é do usuário e repassa para a sincronização de verdade (li-job-processor em modo manual, só a etapa pedida).
// Até 16/12 esta função também "conciliava" pedidos/clientes/produtos, mas a consulta do ponto onde parou pedia colunas
// que não existem em li_sync_state (last_page, status, cursor_data) e falhava sempre: toda rodada relia a 1ª página (os 50
// pedidos de 2020, 50 clientes e os 50 produtos mais novos) e gravava estoque 0 (lia `estoque`, campo que o produto não
// tem): os lançamentos apareciam esgotados no CRM. Eram ~150 chamadas à loja a cada 3 min sem efeito útil.
// NÃO gravar posição em li_sync_state: a tabela é da sincronização completa (li-sync), e o li-sync-watchdog dispara o
// li-sync quando vê last_offset > 0 parado.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { requireUserOrInternalAuth } from "../_shared/auth-guard.ts";
import { liAuthHeader } from "../_shared/li-auth.ts";
import { getRestrictedCorsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { fetchLiStock } from "../_shared/li-product-stock.ts";

type ServiceClient = SupabaseClient;

let log = createLogger("li-reconciliation-processor", "init");

const LI_API_BASE = 'https://api.awsli.com.br/v1';
const SYNC_TYPES = new Set(['orders', 'customers', 'products', 'coupons']);

const errMsg = (e: unknown): string => e instanceof Error ? e.message : String(e);
const num = (v: unknown): number => parseFloat(String(v ?? '')) || 0;

/** Pedido da API da loja (GET /pedido/{numero}): só os campos usados aqui. */
interface LiOrder {
  id: number;
  numero: number | string;
  cliente?: string | { id?: number | string };
  situacao?: { id?: number; nome?: string };
  pagamentos?: Array<{ forma_pagamento?: { nome?: string }; nome?: string; gateway?: string; parcelamento?: { numero_parcelas?: number }; transacao_id?: string; bandeira?: string }>;
  envios?: Array<{ forma_envio?: { nome?: string }; objeto?: string; url_rastreio?: string }>;
  endereco_entrega?: unknown;
  itens?: Array<{ produto?: unknown; sku?: string; nome?: string; quantidade?: unknown; preco_venda?: unknown; preco_cheio?: unknown }>;
  valor_subtotal?: unknown; valor_total?: unknown; valor_envio?: unknown; valor_desconto?: unknown;
  data_criacao?: string; data_modificacao?: string;
}

/** Produto da API da loja (GET /produto/{id}): só os campos usados aqui. */
interface LiProduct {
  id: number;
  sku?: string; nome?: string; ativo?: boolean;
  preco_cheio?: unknown; preco_promocional?: unknown; preco_custo?: unknown;
  variacoes?: unknown;
  imagem_principal?: { grande?: string; media?: string };
  data_modificacao?: string;
}

async function rateLimitedFetch(url: string, authHeader: string): Promise<Response> {
  const response = await fetch(url, { headers: { 'Authorization': authHeader } });
  if (response.status === 429) {
    log.warn('[RECONCILIATION] Rate limited, waiting 5s...');
    await new Promise(r => setTimeout(r, 5000));
    return fetch(url, { headers: { 'Authorization': authHeader } });
  }
  return response;
}

Deno.serve(async (req) => {
  const corsHeaders = getRestrictedCorsHeaders(req);
  const cid = getCorrelationId(req);
  log = createLogger("li-reconciliation-processor", cid);
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  try {
    const auth = await requireUserOrInternalAuth(req);
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);
    let body: Record<string, unknown> = {};
    try {
      const text = await req.text();
      if (text) body = JSON.parse(text);
    } catch { /* corpo vazio ou inválido = rodada do cron */ }

    // Botão de sincronizar: repassa para a sincronização de verdade, só da loja do usuário
    if (body.manual === true || typeof body.syncType === 'string') {
      const integrationId = typeof body.integrationId === 'string' ? body.integrationId : null;
      const syncType = typeof body.syncType === 'string' && SYNC_TYPES.has(body.syncType) ? body.syncType : null;
      if (!integrationId) return json({ success: false, error: 'integrationId obrigatório' }, 400);
      let owner = supabase.from('integrations').select('id').eq('id', integrationId).eq('type', 'loja_integrada');
      if (!auth.isInternal) owner = owner.eq('tenant_id', auth.tenantId ?? '');
      const { data: own } = await owner.maybeSingle();
      if (!own) return json({ success: false, error: 'Integração não encontrada' }, 404);
      const { error } = await supabase.functions.invoke('li-job-processor', { body: { manual: true, integrationId, ...(syncType ? { syncType } : {}) } });
      if (error) return json({ success: false, error: errMsg(error) }, 502);
      log.info(`[RECONCILIATION] sincronização manual repassada: ${integrationId} ${syncType ?? 'tudo'}`);
      return json({ success: true, delegated: 'li-job-processor', integrationId, syncType });
    }

    // Rodada do cron: avisos da loja que falharam
    let integrationQuery = supabase.from('integrations')
      .select('id, api_key, tenant_id')
      .eq('type', 'loja_integrada').eq('status', 'connected')
      .not('api_key', 'is', null)
      .limit(10);
    if (!auth.isInternal && auth.tenantId) integrationQuery = integrationQuery.eq('tenant_id', auth.tenantId);
    const { data: integrations } = await integrationQuery;

    const results: Array<{ integration: string; retried?: number; error?: string }> = [];
    for (const integration of (integrations || [])) {
      try {
        const retried = await retryFailedWebhooks(supabase, integration.id, integration.tenant_id, liAuthHeader(integration.api_key));
        if (retried > 0) results.push({ integration: integration.id, retried });
      } catch (e: unknown) {
        log.error(`[RECONCILIATION] Webhook retry failed:`, errMsg(e));
        results.push({ integration: integration.id, error: errMsg(e) });
      }
    }

    return json({ success: true, results });
  } catch (error: unknown) {
    if (error instanceof Response) return error;
    log.error('[RECONCILIATION] Fatal error:', errMsg(error));
    return json({ success: false, error: errMsg(error) }, 500);
  }
});

async function upsertOrder(supabase: ServiceClient, order: LiOrder, integrationId: string, tenantId: string) {
  // Resolve customer - handle both URI string and object format
  let customerId: string | null = null;
  if (order.cliente) {
    let clienteLiId: number | null = null;
    if (typeof order.cliente === 'string') {
      const match = order.cliente.match(/\/cliente\/(\d+)/);
      clienteLiId = match ? parseInt(match[1]) : null;
    } else if (order.cliente.id) {
      clienteLiId = Number(order.cliente.id);
    }
    if (clienteLiId) {
      const { data: existing } = await supabase.from('li_customers')
        .select('id')
        .eq('integration_id', integrationId)
        .eq('loja_integrada_customer_id', clienteLiId)
        .maybeSingle();
      customerId = existing?.id || null;
    }
  }

  // Payment info
  const paymentJson: Record<string, unknown> = {};
  const p = order.pagamentos?.[0];
  if (p) {
    paymentJson.method = p.forma_pagamento?.nome || p.nome;
    paymentJson.gateway = p.gateway || null;
    paymentJson.installments = p.parcelamento?.numero_parcelas || 1;
    paymentJson.transaction_id = p.transacao_id || null;
    paymentJson.brand = p.bandeira || null;
  }

  // Shipping info
  const shippingJson: Record<string, unknown> = {};
  const e = order.envios?.[0];
  if (e) {
    shippingJson.method = e.forma_envio?.nome || null;
    shippingJson.tracking_code = e.objeto || null;
    shippingJson.tracking_url = e.url_rastreio || null;
  }
  if (order.endereco_entrega) shippingJson.address = order.endereco_entrega;

  const itemsJson = (order.itens || []).map((item) => {
    const pm = typeof item.produto === 'string' ? item.produto.match(/\/produto\/(\d+)/) : null;
    return {
      product_id: pm ? parseInt(pm[1]) : null,
      sku: item.sku || null, name: item.nome || 'Item',
      qty: parseInt(String(item.quantidade)) || 1,
      price: num(item.preco_venda || item.preco_cheio),
    };
  });

  const { data: orderData, error } = await supabase.from('li_orders').upsert({
    integration_id: integrationId, tenant_id: tenantId,
    loja_integrada_order_id: order.id,
    order_number: String(order.numero),
    status_id: order.situacao?.id || null,
    status_name: order.situacao?.nome || null,
    customer_id: customerId,
    totals_json: {
      subtotal: num(order.valor_subtotal),
      total: num(order.valor_total),
      shipping: num(order.valor_envio),
      discount: num(order.valor_desconto),
    },
    shipping_json: shippingJson, payment_json: paymentJson,
    items_json: itemsJson,
    created_at_remote: order.data_criacao || null,
    updated_at_remote: order.data_modificacao || null,
    raw_json: order,
    updated_at_local: new Date().toISOString(),
  }, { onConflict: 'integration_id,loja_integrada_order_id' }).select('id').single();

  if (error) {
    log.error(`[RECONCILIATION] Order upsert error:`, error.message);
    return;
  }

  if (orderData?.id && itemsJson.length > 0) {
    await supabase.from('li_order_items').delete().eq('order_id', orderData.id);
    await supabase.from('li_order_items').insert(itemsJson.map((item) => ({
      order_id: orderData.id, tenant_id: tenantId,
      loja_integrada_product_id: item.product_id,
      sku: item.sku, name: item.name, qty: item.qty, price: item.price,
      raw_json: item,
    })));
  }
}

async function upsertProduct(supabase: ServiceClient, product: LiProduct, integrationId: string, tenantId: string, authHeader: string) {
  // estoque pela API de estoque, igual à sincronização principal (o produto não tem o campo `estoque`)
  const { stock, managed } = await fetchLiStock(authHeader, product.id, product as unknown as Record<string, unknown>);
  const { error } = await supabase.from('li_products').upsert({
    integration_id: integrationId, tenant_id: tenantId,
    loja_integrada_product_id: product.id,
    sku: product.sku || null,
    name: product.nome || 'Sem nome',
    price: num(product.preco_cheio) || null,
    promotional_price: num(product.preco_promocional) || null,
    cost_price: num(product.preco_custo) || null,
    stock,
    stock_managed: managed,
    active: product.ativo !== false,
    variations_json: product.variacoes || null,
    image_url: product.imagem_principal?.grande || product.imagem_principal?.media || null,
    raw_json: product,
    updated_at_remote: product.data_modificacao || null,
    updated_at_local: new Date().toISOString(),
  }, { onConflict: 'integration_id,loja_integrada_product_id' });

  if (error) log.error(`[RECONCILIATION] Product upsert error:`, error.message);
}

async function retryFailedWebhooks(
  supabase: ServiceClient, integrationId: string, tenantId: string, authHeader: string
): Promise<number> {
  const { data: failedEvents } = await supabase.from('li_webhook_events')
    .select('id, resource_type, resource_id, retry_count')
    .eq('integration_id', integrationId)
    .eq('status', 'failed')
    .lt('retry_count', 3)
    .order('received_at', { ascending: true })
    .limit(10);

  if (!failedEvents?.length) return 0;

  let retried = 0;
  for (const event of failedEvents) {
    try {
      await supabase.from('li_webhook_events')
        .update({ status: 'processing', retry_count: (event.retry_count || 0) + 1 })
        .eq('id', event.id);

      // resposta de erro da loja = falha (antes marcava "processado" sem ter gravado nada); para depois de 3 tentativas
      if (event.resource_type === 'order' && event.resource_id) {
        const res = await rateLimitedFetch(`${LI_API_BASE}/pedido/${event.resource_id}`, authHeader);
        if (!res.ok) { await res.body?.cancel(); throw new Error(`API ${res.status}`); }
        await upsertOrder(supabase, await res.json() as LiOrder, integrationId, tenantId);
      } else if (event.resource_type === 'product' && event.resource_id) {
        const res = await rateLimitedFetch(`${LI_API_BASE}/produto/${event.resource_id}`, authHeader);
        if (!res.ok) { await res.body?.cancel(); throw new Error(`API ${res.status}`); }
        await upsertProduct(supabase, await res.json() as LiProduct, integrationId, tenantId, authHeader);
      }

      await supabase.from('li_webhook_events')
        .update({ status: 'processed', processed_at: new Date().toISOString() })
        .eq('id', event.id);
      retried++;
    } catch (e: unknown) {
      await supabase.from('li_webhook_events')
        .update({ status: 'failed', error: errMsg(e) })
        .eq('id', event.id);
    }
  }

  return retried;
}
