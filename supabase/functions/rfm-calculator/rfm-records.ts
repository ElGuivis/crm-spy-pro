/**
 * Monta as linhas de customer_rfm_snapshots e customer_rfm_category_snapshots a partir das métricas do
 * banco e da régua efetiva. Funções puras (testadas em tests/rfm-engine.test.ts).
 * orders_count / revenue_total / aov = histórico inteiro (outras telas usam); r/f/m e segmento = janela.
 */
import { type Bounds, scoreAtLeast, scoreRecency } from './rfm-bounds.ts'
import type { CategoryMetricRow, CustomerMetricRow } from './rfm-fetch.ts'
import { determineChurnRisk, predictRepurchase } from './rfm-scoring.ts'
import { determineSegment, HISTORIC_ACTION, type RFMGroupKey, segmentAction, segmentGroup } from './rfm-segments.ts'

const DAY_MS = 86_400_000
const round2 = (v: number) => Math.round(v * 100) / 100

export interface ScoreBounds { recency: Bounds; frequency: Bounds; monetary: Bounds }

export interface RecordContext {
  tenantId: string
  integrationId: string
  sourceType: string
  referenceDate: string
  now: Date
}

export interface SnapshotRecord {
  tenant_id: string; integration_id: string; source_type: string
  customer_id: string; customer_name: string | null; customer_email: string | null
  customer_phone: string | null; customer_doc: string | null
  last_order_date: string; recency_days: number; orders_count: number; revenue_total: number; aov: number
  avg_order_interval_days: number | null
  r_score: number; f_score: number; m_score: number; rfm_score: string
  segment_name: string; segment_action: string; churn_risk: string
  in_window: boolean; orders_in_window: number; revenue_in_window: number
  coupon_orders_in_window: number | null; priority_group: RFMGroupKey | null
  first_purchase_date: string | null; ltv_predicted_12m: number; churn_probability: number
  predicted_next_purchase_date: string | null
  purchase_probability_7d: number | null; purchase_probability_15d: number | null; purchase_probability_30d: number | null
  ideal_offer_window_start: number | null; ideal_offer_window_end: number | null
  reference_date: string; updated_at: string
}

export interface Classified { r: number; f: number; m: number; inWindow: boolean; segment: string; group: RFMGroupKey | null }

/** Notas e segmento de um cliente (ou cliente+categoria). Fora da janela: 'Perdidos', sem grupo. */
export function classify(
  recencyDays: number, ordersWindow: number, revenueWindow: number, ordersAll: number, b: ScoreBounds,
): Classified {
  const inWindow = ordersWindow > 0
  const r = scoreRecency(recencyDays, b.recency)
  const f = scoreAtLeast(ordersWindow, b.frequency)
  const m = scoreAtLeast(revenueWindow, b.monetary)
  if (!inWindow) return { r, f, m, inWindow, segment: 'Perdidos', group: null }
  const segment = determineSegment(r, f, m, ordersAll)
  return { r, f, m, inWindow, segment, group: segmentGroup(segment) }
}

export function recencyDaysOf(iso: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - Date.parse(iso)) / DAY_MS))
}

export function buildSnapshotRecords(rows: CustomerMetricRow[], b: ScoreBounds, ctx: RecordContext): SnapshotRecord[] {
  const nowMs = ctx.now.getTime()
  const updatedAt = ctx.now.toISOString()
  return rows.map((c) => {
    const recencyDays = recencyDaysOf(c.last_order_at, ctx.now)
    const k = classify(recencyDays, c.orders_window, c.revenue_window, c.orders_all, b)
    const avgInterval = c.avg_interval_days
    const firstPurchaseDate = c.first_order_at.slice(0, 10)
    const tenureMonths = Math.max(1, (nowMs - Date.parse(c.first_order_at)) / (DAY_MS * 30))
    const churnProbability = Math.round(
      Math.min(1, avgInterval && avgInterval > 0 ? recencyDays / (avgInterval * 2.5) : recencyDays / 180) * 100,
    ) / 100
    const prediction = avgInterval
      ? predictRepurchase(new Date(c.last_order_at), recencyDays, avgInterval, c.stddev_interval_days, ctx.now)
      : predictRepurchase(ctx.now, 0, 0, null, ctx.now)
    return {
      tenant_id: ctx.tenantId, integration_id: ctx.integrationId, source_type: ctx.sourceType,
      customer_id: c.customer_id, customer_name: c.customer_name, customer_email: c.customer_email,
      customer_phone: c.customer_phone, customer_doc: c.customer_doc,
      last_order_date: c.last_order_at, recency_days: recencyDays,
      orders_count: c.orders_all, revenue_total: round2(c.revenue_all),
      aov: c.orders_all > 0 ? round2(c.revenue_all / c.orders_all) : 0,
      avg_order_interval_days: avgInterval ? round2(avgInterval) : null,
      r_score: k.r, f_score: k.f, m_score: k.m, rfm_score: `${k.r}${k.f}${k.m}`,
      segment_name: k.segment, segment_action: k.inWindow ? segmentAction(k.segment) : HISTORIC_ACTION,
      churn_risk: determineChurnRisk(recencyDays, avgInterval),
      in_window: k.inWindow, orders_in_window: c.orders_window, revenue_in_window: round2(c.revenue_window),
      coupon_orders_in_window: c.coupon_orders_window, priority_group: k.group,
      first_purchase_date: firstPurchaseDate,
      ltv_predicted_12m: round2((c.revenue_all / tenureMonths) * 12),
      churn_probability: churnProbability,
      ...prediction,
      reference_date: ctx.referenceDate, updated_at: updatedAt,
    }
  })
}

export interface CategoryRecord {
  tenant_id: string; integration_id: string; source_type: string
  customer_id: string; customer_name: string | null; category_name: string
  last_order_date: string; recency_days: number; orders_count: number; revenue_total: number; aov: number
  r_score: number; f_score: number; m_score: number; rfm_score: string; segment_name: string
  reference_date: string
}

/**
 * RFM por categoria com a MESMA régua do cliente (sem o antigo "333" para categoria pequena).
 * Junta categorias de mesmo nome do mesmo cliente (o banco tem chave única cliente+nome) e só
 * mantém clientes que estão na matriz (o cliente genérico do Bling fica de fora).
 */
export function buildCategoryRecords(
  rows: CategoryMetricRow[], nameOf: (r: CategoryMetricRow) => string,
  customers: Map<string, string | null>, b: ScoreBounds, ctx: RecordContext,
): CategoryRecord[] {
  const merged = new Map<string, CategoryMetricRow & { name: string }>()
  for (const r of rows) {
    if (!customers.has(r.customer_id)) continue
    const name = nameOf(r)
    const key = `${r.customer_id}\u0000${name}`
    const cur = merged.get(key)
    if (!cur) { merged.set(key, { ...r, name }); continue }
    if (r.last_order_at > cur.last_order_at) cur.last_order_at = r.last_order_at
    cur.orders_all += r.orders_all; cur.revenue_all += r.revenue_all
    cur.orders_window += r.orders_window; cur.revenue_window += r.revenue_window
  }
  const out: CategoryRecord[] = []
  for (const r of merged.values()) {
    const recencyDays = recencyDaysOf(r.last_order_at, ctx.now)
    const k = classify(recencyDays, r.orders_window, r.revenue_window, r.orders_all, b)
    out.push({
      tenant_id: ctx.tenantId, integration_id: ctx.integrationId, source_type: ctx.sourceType,
      customer_id: r.customer_id, customer_name: customers.get(r.customer_id) ?? null, category_name: r.name,
      last_order_date: r.last_order_at, recency_days: recencyDays,
      orders_count: r.orders_all, revenue_total: round2(r.revenue_all),
      aov: r.orders_all > 0 ? round2(r.revenue_all / r.orders_all) : 0,
      r_score: k.r, f_score: k.f, m_score: k.m, rfm_score: `${k.r}${k.f}${k.m}`, segment_name: k.segment,
      reference_date: ctx.referenceDate,
    })
  }
  return out
}
