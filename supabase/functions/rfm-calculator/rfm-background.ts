/**
 * Etapas depois de gravar os clientes (rodam em segundo plano): RFM por categoria, lucro, alertas e públicos.
 * Cada etapa falha sozinha (fica no log) sem desfazer o cálculo principal.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import { buildDailyAlerts, buildMonthlyAlerts, monthlyCounts, persistAlerts } from './rfm-alerts.ts'
import { type CategoryMetricRow, fetchCategoryMetrics, fetchLiCategoryNames } from './rfm-fetch.ts'
import { loadPreviousDay, type SegmentChange } from './rfm-history.ts'
import { buildProfitRows, fetchProfitMetrics } from './rfm-profit.ts'
import { buildCategoryRecords, type RecordContext, type ScoreBounds, type SnapshotRecord } from './rfm-records.ts'

type Log = { info: (msg: string, ...a: unknown[]) => void; warn: (msg: string, ...a: unknown[]) => void; error: (msg: string, ...a: unknown[]) => void };

export interface RfmBackgroundContext {
  supabase: SupabaseClient
  ctx: RecordContext
  bounds: ScoreBounds
  windowStartIso: string
  records: SnapshotRecord[]
  changesToday: SegmentChange[]
  /** false no dia em que a régua mudou: sem alertas. */
  allowAlerts: boolean
  log: Log
}

const BATCH = 500

async function categoryStep(c: RfmBackgroundContext): Promise<number> {
  const { supabase, ctx, log } = c
  const rows = await fetchCategoryMetrics(supabase, ctx.integrationId, c.windowStartIso)
  // sem linhas de categoria: segue (não sai cedo) para a limpeza apagar o que ficou de cálculos antigos
  const liNames = rows.length > 0 && ctx.sourceType === 'loja_integrada' ? await fetchLiCategoryNames(supabase, ctx.integrationId, log) : new Map<string, string>()
  const nameOf = (r: CategoryMetricRow): string => {
    if (r.category_name) return r.category_name
    if (r.category_id) return liNames.get(r.category_id) || `cat_${r.category_id}`
    return 'Sem Categoria'
  }
  const customers = new Map(c.records.map((r) => [r.customer_id, r.customer_name] as const))
  // marca da rodada: o que não for regravado agora (ex.: categoria que mudou de nome no mesmo dia) sai na limpeza
  const runAt = new Date().toISOString()
  const catRecords = buildCategoryRecords(rows, nameOf, customers, c.bounds, ctx).map((r) => ({ ...r, updated_at: runAt }))

  // upsert no lugar (1 linha por cliente+categoria); só limpa o que sobrou se tudo gravou
  let failed = false
  for (let i = 0; i < catRecords.length; i += BATCH) {
    const { error } = await supabase.from('customer_rfm_category_snapshots')
      .upsert(catRecords.slice(i, i + BATCH), { onConflict: 'integration_id,customer_id,category_name' })
    if (error) { failed = true; log.error('[RFM] Category upsert error:', error) }
  }
  if (!failed) {
    await supabase.from('customer_rfm_category_snapshots').delete().eq('integration_id', ctx.integrationId)
      .or(`reference_date.lt.${ctx.referenceDate},updated_at.lt."${runAt}"`)
  }
  return catRecords.length
}

/** Lucro de cada cliente na janela (regra da aba Lucro real); só dono/admin vê na tela. */
async function profitStep(c: RfmBackgroundContext): Promise<number> {
  const { supabase, ctx, log } = c
  const metrics = await fetchProfitMetrics(supabase, ctx.integrationId, c.windowStartIso)
  const runAt = new Date().toISOString()
  const rows = buildProfitRows(metrics, new Set(c.records.map((r) => r.customer_id)), ctx, runAt)
  let failed = false
  for (let i = 0; i < rows.length; i += BATCH) {
    const { error } = await supabase.from('customer_rfm_profit')
      .upsert(rows.slice(i, i + BATCH), { onConflict: 'integration_id,customer_id' })
    if (error) { failed = true; log.error('[RFM] Profit upsert error:', error) }
  }
  // quem não voltou nesta rodada (saiu da janela, virou cliente genérico...) sai da tabela
  if (!failed) {
    const { error } = await supabase.from('customer_rfm_profit').delete()
      .eq('integration_id', ctx.integrationId).lt('updated_at', runAt)
    if (error) log.error('[RFM] Profit cleanup error:', error)
  }
  return rows.length
}

async function alertStep(c: RfmBackgroundContext): Promise<number> {
  const { supabase, ctx } = c
  const month = ctx.referenceDate.slice(0, 7)
  const prev = await loadPreviousDay(supabase, ctx.integrationId, ctx.referenceDate)
  const daily = buildDailyAlerts({ records: c.records, recency: c.bounds.recency, changesToday: c.changesToday, prev, month })
  const counts = await monthlyCounts(supabase, ctx.integrationId, `${month}-01`)
  const specs = [...daily, ...buildMonthlyAlerts(counts.newNotReturning, counts.reactivated, month)]
  return persistAlerts(supabase, { tenantId: ctx.tenantId, integrationId: ctx.integrationId, referenceDate: ctx.referenceDate, specs })
}

async function audienceStep(c: RfmBackgroundContext): Promise<number> {
  const { supabase, ctx, log } = c
  const { data: audiences } = await supabase.from('rfm_audiences').select('id')
    .eq('integration_id', ctx.integrationId).eq('is_active', true)
  let n = 0
  for (const aud of (audiences || []) as { id: string }[]) {
    const { error } = await supabase.rpc('rfm_refresh_audience', { p_audience_id: aud.id })
    if (error) log.error(`[RFM] Audience ${aud.id} refresh error:`, error)
    else n++
  }
  return n
}

export async function runRfmBackground(c: RfmBackgroundContext): Promise<void> {
  const { log } = c
  try {
    log.info(`[RFM] Categorias: ${await categoryStep(c)} linhas`)
  } catch (e) {
    log.error('[RFM] Category RFM error (non-fatal):', e)
  }
  try {
    log.info(`[RFM] Lucro por cliente: ${await profitStep(c)} linhas`)
  } catch (e) {
    log.error('[RFM] Profit error (non-fatal):', e)
  }
  if (c.allowAlerts) {
    try {
      log.info(`[RFM] Alertas gravados: ${await alertStep(c)}`)
    } catch (e) {
      log.error('[RFM] Alert generation error (non-fatal):', e)
    }
  } else {
    log.info('[RFM] Régua mudou neste cálculo: sem alertas hoje')
  }
  try {
    log.info(`[RFM] Públicos renovados: ${await audienceStep(c)}`)
  } catch (e) {
    log.error('[RFM] Audience recalc error (non-fatal):', e)
  }
}
