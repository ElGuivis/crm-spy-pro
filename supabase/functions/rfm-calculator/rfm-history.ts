import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import { changeDirection, HISTORIC_LABEL } from './rfm-segments.ts'

type Log = { info: (msg: string, ...a: unknown[]) => void; warn: (msg: string, ...a: unknown[]) => void; error: (msg: string, ...a: unknown[]) => void };

export interface PrevCustomer { segment: string; orders: number; inWindow: boolean }

export interface ExistingState {
  customers: Map<string, PrevCustomer> // customer_id -> situação antes deste cálculo
  prevDate: string | null              // data do último cálculo gravado
}

/** Situação atual guardada (antes do upsert): serve para detectar mudança de segmento. */
export async function loadExistingState(supabase: SupabaseClient, integrationId: string): Promise<ExistingState> {
  const customers = new Map<string, PrevCustomer>()
  let prevDate: string | null = null
  const pageSize = 1000
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await supabase
      .from('customer_rfm_snapshots')
      .select('customer_id, segment_name, orders_count, in_window, reference_date')
      .eq('integration_id', integrationId)
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1)
    if (error) throw error
    if (!data || data.length === 0) break
    for (const row of data as { customer_id: string; segment_name: string | null; orders_count: number | null; in_window: boolean | null; reference_date: string }[]) {
      customers.set(row.customer_id, { segment: row.segment_name || 'Outros', orders: Number(row.orders_count) || 0, inWindow: row.in_window !== false })
      if (!prevDate || row.reference_date > prevDate) prevDate = row.reference_date
    }
    if (data.length < pageSize) break
  }
  return { customers, prevDate }
}

export interface HistoryRecord {
  customer_id: string; segment_name: string; in_window: boolean
  orders_count: number; revenue_total: number; orders_in_window: number; revenue_in_window: number
}

export interface SegmentChange {
  customer_id: string; from_segment: string; to_segment: string; revenue_total: number; direction: 'up' | 'down'
}

const label = (segment: string, inWindow: boolean) => (inWindow ? segment : HISTORIC_LABEL)

/**
 * Mudanças de segmento desde o cálculo anterior. Quem saiu da janela vira "Base histórica" (e vice-versa).
 * Direção: mais pedidos que antes = subiu (comprou); senão = caiu (o tempo passou).
 */
export function diffSegments(records: HistoryRecord[], before: Map<string, PrevCustomer>): SegmentChange[] {
  const out: SegmentChange[] = []
  for (const r of records) {
    const prev = before.get(r.customer_id)
    if (!prev) continue
    const from = label(prev.segment, prev.inWindow)
    const to = label(r.segment_name, r.in_window)
    if (from === to) continue
    out.push({ customer_id: r.customer_id, from_segment: from, to_segment: to, revenue_total: Number(r.revenue_total || 0), direction: changeDirection(prev.orders, r.orders_count) })
  }
  return out
}

export interface HistoryRow { segment_name: string; customers: number; repeat_customers: number; revenue: number }

/** Histórico do dia: base ativa por segmento (pedidos/receita da janela) + uma linha da base histórica. */
export function historyRows(records: HistoryRecord[]): HistoryRow[] {
  const per = new Map<string, HistoryRow>()
  for (const r of records) {
    const name = r.in_window ? r.segment_name : HISTORIC_LABEL
    const s = per.get(name) || { segment_name: name, customers: 0, repeat_customers: 0, revenue: 0 }
    s.customers++
    if ((r.in_window ? r.orders_in_window : r.orders_count) > 1) s.repeat_customers++
    s.revenue += Number((r.in_window ? r.revenue_in_window : r.revenue_total) || 0)
    per.set(name, s)
  }
  return [...per.values()].map((s) => ({ ...s, revenue: Math.round(s.revenue * 100) / 100 }))
}

/**
 * Grava o histórico leve do dia e, se a régua não mudou desde o cálculo anterior, as mudanças de segmento.
 * Devolve as mudanças gravadas hoje (base dos alertas).
 */
export async function recordHistory(
  supabase: SupabaseClient,
  opts: { tenantId: string; integrationId: string; referenceDate: string; records: HistoryRecord[]; before: ExistingState; countMovement: boolean; log: Log },
): Promise<SegmentChange[]> {
  const { tenantId, integrationId, referenceDate, records, before, countMovement, log } = opts

  const rows = historyRows(records).map((s) => ({ tenant_id: tenantId, integration_id: integrationId, reference_date: referenceDate, ...s }))
  await supabase.from('rfm_history_daily').delete().eq('integration_id', integrationId).eq('reference_date', referenceDate)
  const { error: hErr } = await supabase.from('rfm_history_daily').insert(rows)
  if (hErr) log.error('[RFM] history insert error:', hErr)

  // 2º cálculo no mesmo dia compara com o próprio dia: não grava de novo
  const changes = countMovement && before.prevDate !== referenceDate ? diffSegments(records, before.customers) : []
  if (changes.length > 0) {
    await supabase.from('rfm_segment_changes').delete().eq('integration_id', integrationId).eq('changed_on', referenceDate)
    for (let i = 0; i < changes.length; i += 500) {
      const batch = changes.slice(i, i + 500).map((c) => ({ tenant_id: tenantId, integration_id: integrationId, changed_on: referenceDate, ...c }))
      const { error } = await supabase.from('rfm_segment_changes').insert(batch)
      if (error) log.error('[RFM] changes insert error:', error)
    }
  }
  log.info(`[RFM] History: ${rows.length} linhas, ${changes.length} mudanças de segmento${countMovement ? '' : ' (régua mudou: movimento não conta hoje)'}`)
  return changes
}

export interface PreviousDay { date: string; activeTotal: number; activeRepeat: number }

/** Último dia anterior no histórico leve, só se foi gravado no formato novo (tem a linha da base histórica). */
export async function loadPreviousDay(supabase: SupabaseClient, integrationId: string, referenceDate: string): Promise<PreviousDay | null> {
  const { data: d } = await supabase.from('rfm_history_daily').select('reference_date')
    .eq('integration_id', integrationId).lt('reference_date', referenceDate)
    .order('reference_date', { ascending: false }).limit(1)
  const date = (d as { reference_date: string }[] | null)?.[0]?.reference_date
  if (!date) return null
  const { data: rows } = await supabase.from('rfm_history_daily').select('segment_name, customers, repeat_customers')
    .eq('integration_id', integrationId).eq('reference_date', date)
  const list = (rows || []) as { segment_name: string; customers: number; repeat_customers: number }[]
  if (!list.some((r) => r.segment_name === HISTORIC_LABEL)) return null
  let activeTotal = 0, activeRepeat = 0
  for (const r of list) {
    if (r.segment_name === HISTORIC_LABEL) continue
    activeTotal += r.customers
    activeRepeat += r.repeat_customers
  }
  return { date, activeTotal, activeRepeat }
}
