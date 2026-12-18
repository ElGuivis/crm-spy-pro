/**
 * Matriz RFM (reforma de 17/12/2026). Fluxo:
 *  1. régua da integração (rfm_settings; cria com os padrões se faltar) e janela (12/24/36 meses);
 *  2. métricas por cliente já agregadas no banco (rfm_customer_metrics, páginas de 1.000);
 *  3. régua efetiva (recência automática pelo ciclo de recompra, presets ou própria; valor pelos quintis);
 *  4. notas, segmento e grupo de prioridade (fora da janela = base histórica, segmento 'Perdidos');
 *  5. upsert no lugar em customer_rfm_snapshots (id estável), limpeza e reversão em falha;
 *  6. régua efetiva gravada, histórico do dia e mudanças de segmento (só se a régua não mudou);
 *  7. em segundo plano: RFM por categoria, alertas e públicos.
 */
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import { requireUserOrInternalAuth } from "../_shared/auth-guard.ts"
import { requireResource } from "../_shared/resource-guard.ts"
import { getRestrictedCorsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { brtDate } from "../_shared/brt.ts"
import { repurchaseCycle } from './rfm-bounds.ts'
import { buildEffective, loadSettings, saveEffective, windowStart } from './rfm-effective.ts'
import { fetchCustomerMetrics } from './rfm-fetch.ts'
import { loadExistingState, recordHistory, type ExistingState, type SegmentChange } from './rfm-history.ts'
import { buildSnapshotRecords, type SnapshotRecord } from './rfm-records.ts'
import { runRfmBackground } from './rfm-background.ts'
import { canTriggerRfm, clearIntegrationRfm } from './rfm-clear.ts'

declare const EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => void } | undefined

type Log = ReturnType<typeof createLogger>

const BATCH = 500

/** Upsert no lugar; em falha devolve as linhas gravadas hoje para a data anterior (as telas leem a mais recente). */
async function writeSnapshots(
  supabase: SupabaseClient, integrationId: string, referenceDate: string, records: SnapshotRecord[], before: ExistingState, log: Log,
): Promise<void> {
  try {
    for (let i = 0; i < records.length; i += BATCH) {
      const batch = records.slice(i, i + BATCH)
      // pool de conexões do banco pode estar cheio por alguns segundos (PGRST003): tenta de novo antes de desistir
      let upsertErr: unknown = null
      for (let attempt = 1; attempt <= 4; attempt++) {
        const res = await supabase.from('customer_rfm_snapshots').upsert(batch, { onConflict: 'integration_id,customer_id' })
        upsertErr = res.error
        if (!upsertErr) break
        log.warn(`[RFM] Upsert lote ${i} falhou (tentativa ${attempt}/4):`, upsertErr)
        await new Promise((r) => setTimeout(r, attempt * 2000))
      }
      if (upsertErr) { log.error(`[RFM] Erro no upsert do lote ${i}:`, upsertErr); throw upsertErr }
    }
    // quem deixou de qualificar (sem pedido válido, cliente genérico) sai da tabela atual. Também o que não foi
    // regravado NESTA rodada: um 2º cálculo no mesmo dia deixava as linhas da 1ª (mesma data) para trás.
    const runAt = records[0]?.updated_at
    const stale = supabase.from('customer_rfm_snapshots').delete().eq('integration_id', integrationId)
    const { error: staleErr } = runAt
      ? await stale.or(`reference_date.lt.${referenceDate},updated_at.lt."${runAt}"`)
      : await stale.lt('reference_date', referenceDate)
    if (staleErr) log.error('[RFM] Erro ao remover clientes antigos:', staleErr)
  } catch (err) {
    log.warn('[RFM] Falha na gravação: revertendo a data das linhas gravadas hoje')
    try {
      if (before.prevDate && before.prevDate !== referenceDate) {
        await supabase.from('customer_rfm_snapshots').update({ reference_date: before.prevDate })
          .eq('integration_id', integrationId).eq('reference_date', referenceDate)
      } else if (!before.prevDate) {
        await supabase.from('customer_rfm_snapshots').delete().eq('integration_id', integrationId).eq('reference_date', referenceDate)
      }
    } catch (_) { /* melhor esforço */ }
    throw err
  }
}

Deno.serve(async (req) => {
  const corsHeaders = getRestrictedCorsHeaders(req);
  const json = { ...corsHeaders, 'Content-Type': 'application/json' }
  const cid = getCorrelationId(req);
  const log = createLogger("rfm-calculator", cid);
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    const authResult = await requireUserOrInternalAuth(req)

    const supabase: SupabaseClient = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { db: { schema: 'public' } },
    )

    const body = await req.json().catch(() => ({})) as { integration_id?: unknown }
    const integrationId = typeof body.integration_id === 'string' ? body.integration_id : ''
    if (!integrationId) {
      return new Response(JSON.stringify({ error: 'integration_id required' }), { status: 400, headers: json })
    }

    const { data: integ } = await supabase.from('integrations').select('tenant_id, type').eq('id', integrationId).maybeSingle()
    const integration = integ as { tenant_id: string; type: string } | null
    if (!integration?.tenant_id) {
      return new Response(JSON.stringify({ error: 'Integration not found' }), { status: 404, headers: json })
    }
    if (!authResult.isInternal) {
      await requireResource(supabase, "integrations", integrationId, authResult.tenantId!, req)
      // recálculo é só de dono/admin (a tela esconde o botão, mas a regra vale aqui, no servidor)
      if (!(await canTriggerRfm(supabase, authResult, integration.tenant_id))) {
        return new Response(JSON.stringify({ error: 'Só o dono ou um administrador da loja pode recalcular a Matriz RFM.' }), { status: 403, headers: json })
      }
    }
    const tenantId = integration.tenant_id
    // a origem vem do cadastro da integração (o corpo antigo mandava source_type; o Bling é type 'bling')
    const sourceType = integration.type === 'bling' || integration.type === 'bling_v3' ? 'bling'
      : integration.type === 'loja_integrada' ? 'loja_integrada' : null
    if (!sourceType) {
      return new Response(JSON.stringify({ error: 'Invalid source_type' }), { status: 400, headers: json })
    }

    const now = new Date()
    const referenceDate = brtDate(now)
    const settings = await loadSettings(supabase, integrationId, tenantId)
    const wStart = windowStart(now, settings.window_months)
    const windowStartIso = wStart.toISOString()

    const metrics = await fetchCustomerMetrics(supabase, integrationId, windowStartIso)
    log.info(`[RFM] ${metrics.length} clientes com venda (janela de ${settings.window_months} meses desde ${brtDate(wStart)})`)
    if (metrics.length === 0) {
      // sem clientes agora: o que ficou de cálculos antigos sai (a limpeza por marca da rodada só roda quando algo é gravado)
      const failed = await clearIntegrationRfm(supabase, integrationId)
      if (failed.length > 0) log.error('[RFM] Limpeza da base vazia falhou:', failed)
      return new Response(JSON.stringify({ success: true, total_processed: 0, segments: {}, message: 'Nenhum cliente com venda encontrado' }), { headers: json })
    }

    const decision = buildEffective({
      settings,
      cycle: repurchaseCycle(metrics, now.getTime()),
      activeRevenues: metrics.filter((m) => m.orders_window > 0).map((m) => m.revenue_window),
      now,
      windowStartDate: wStart,
    })
    const eff = decision.effective
    const ctx = { tenantId, integrationId, sourceType, referenceDate, now }
    const records = buildSnapshotRecords(metrics, eff.bounds, ctx)

    const before = await loadExistingState(supabase, integrationId)
    log.info(`[RFM] Upsert de ${records.length} clientes (régua v${eff.rules_version}, recência ${eff.bounds.recency.join('/')} [${eff.recency_source}])`)
    await writeSnapshots(supabase, integrationId, referenceDate, records, before, log)
    await saveEffective(supabase, integrationId, decision)

    let changesToday: SegmentChange[] = []
    try {
      changesToday = await recordHistory(supabase, {
        tenantId, integrationId, referenceDate, records, before, countMovement: !decision.versionChanged, log,
      })
    } catch (histErr) {
      log.error('[RFM] Histórico (não fatal):', histErr)
    }

    const segmentSummary: Record<string, number> = {}
    let active = 0
    for (const r of records) {
      if (!r.in_window) continue
      active++
      segmentSummary[r.segment_name] = (segmentSummary[r.segment_name] || 0) + 1
    }

    const backgroundWork = () => runRfmBackground({
      supabase, ctx, bounds: eff.bounds, windowStartIso, records, changesToday,
      allowAlerts: !decision.versionChanged, log,
    })
    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) {
      EdgeRuntime.waitUntil(backgroundWork())
    } else {
      backgroundWork().catch((err) => log.error('[RFM] Background error:', err))
    }

    return new Response(JSON.stringify({
      success: true, total_processed: records.length, active_customers: active, historic_customers: records.length - active,
      segments: segmentSummary, reference_date: referenceDate, rules_version: eff.rules_version,
      rules_changed: decision.versionChanged,
    }), { headers: json })
  } catch (err) {
    if (err instanceof Response) return err;
    log.error('RFM Calculator error:', err)
    const message = err instanceof Error ? err.message : (err && typeof err === 'object' && 'message' in err ? String((err as { message: unknown }).message) : String(err))
    return new Response(JSON.stringify({ error: message }), { status: 500, headers: corsHeaders })
  }
})
