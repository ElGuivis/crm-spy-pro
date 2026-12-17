/**
 * Alertas da Matriz RFM (rfm_alerts). Nenhum alerta no dia em que a régua mudou (quem chama decide).
 *   best_cooling      Campeões/Fiéis que passam do próximo corte de recência nos próximos 7 dias (1x por semana)
 *   best_lost         Campeões/Fiéis que caíram hoje para Não Perder/Em Risco
 *   new_not_returning Novos Clientes/Promissores que foram para Prestes a Dormir no mês (soma; 1 linha por mês)
 *   reactivated       base histórica/Hibernando/Perdidos que voltaram a comprar no mês (1 linha por mês)
 *   repurchase_drop   % da base ativa com 2+ pedidos na janela caiu mais de 3 pontos desde o último cálculo
 * O antigo high_value_at_risk usava um segmento que não existe e saiu; champions_drop virou best_lost.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import type { Bounds } from './rfm-bounds.ts'
import type { PreviousDay, SegmentChange } from './rfm-history.ts'
import { HISTORIC_LABEL } from './rfm-segments.ts'

export type AlertPeriod = 'day' | 'week' | 'month'

export interface AlertSpec {
  alert_type: string
  title: string
  description: string
  severity: 'info' | 'warning' | 'critical'
  /** Uma linha por (tipo, chave) no período: no período seguinte nasce outra. */
  period: AlertPeriod
  key: string
  metadata: Record<string, unknown>
}

interface ActiveRecord { segment_name: string; in_window: boolean; recency_days: number; orders_in_window: number }

export const NEW_NOT_RETURNING_MIN = 3
export const REPURCHASE_DROP_POINTS = 3

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/** Clientes do segmento que cruzam `cut` dias sem comprar nos próximos 7 dias. */
export function coolingCount(records: ActiveRecord[], segment: string, cut: number): number {
  return records.filter((r) => r.in_window && r.segment_name === segment && r.recency_days > cut - 7 && r.recency_days <= cut).length
}

export function buildDailyAlerts(opts: {
  records: ActiveRecord[]; recency: Bounds; changesToday: SegmentChange[]; prev: PreviousDay | null; month: string
}): AlertSpec[] {
  const { records, recency, changesToday, prev, month } = opts
  const out: AlertSpec[] = []

  // Campeões são R4/R5: deixam de ser ao passar de b1; Fiéis (R3) ao passar de b2
  for (const [segment, cut, next] of [['Campeões', recency[1], 'Fiéis'], ['Fiéis', recency[2], 'Não Perder']] as const) {
    const n = coolingCount(records, segment, cut)
    if (n === 0) continue
    out.push({
      alert_type: 'best_cooling', severity: 'warning', period: 'week', key: segment,
      title: `${n} ${plural(n, 'cliente', 'clientes')} de ${segment} ${plural(n, 'completa', 'completam')} ${cut} dias sem comprar nesta semana`,
      description: `Se não comprarem até lá, passam para ${next}. Mande novidades agora, sem desconto.`,
      metadata: { segment, cut_days: cut, customers: n },
    })
  }

  const lost = changesToday.filter((c) => (c.from_segment === 'Campeões' || c.from_segment === 'Fiéis')
    && (c.to_segment === 'Não Perder' || c.to_segment === 'Em Risco'))
  if (lost.length > 0) {
    const n = lost.length
    out.push({
      alert_type: 'best_lost', severity: 'critical', period: 'day', key: 'all',
      title: `${n} ${plural(n, 'dos melhores clientes esfriou', 'dos melhores clientes esfriaram')} hoje`,
      description: 'Passaram de Campeões ou Fiéis para Não Perder ou Em Risco. Vale um contato pessoal no WhatsApp.',
      metadata: { customers: n, customer_ids: lost.slice(0, 50).map((c) => c.customer_id), revenue: lost.reduce((s, c) => s + c.revenue_total, 0) },
    })
  }

  if (prev && prev.activeTotal > 0) {
    const active = records.filter((r) => r.in_window)
    const prevRate = (prev.activeRepeat / prev.activeTotal) * 100
    const currRate = active.length > 0 ? (active.filter((r) => r.orders_in_window > 1).length / active.length) * 100 : 0
    if (currRate < prevRate - REPURCHASE_DROP_POINTS) {
      out.push({
        alert_type: 'repurchase_drop', severity: 'warning', period: 'day', key: 'all',
        title: `Recompra caiu ${(prevRate - currRate).toFixed(1)} pontos`,
        description: `Clientes ativos com 2 ou mais pedidos: de ${prevRate.toFixed(1)}% para ${currRate.toFixed(1)}% desde ${prev.date}.`,
        metadata: { prev_rate: prevRate, curr_rate: currRate, month },
      })
    }
  }
  return out
}

export function buildMonthlyAlerts(newNotReturning: number, reactivated: number, month: string): AlertSpec[] {
  const out: AlertSpec[] = []
  if (newNotReturning >= NEW_NOT_RETURNING_MIN) {
    out.push({
      alert_type: 'new_not_returning', severity: 'warning', period: 'month', key: month,
      title: `${newNotReturning} clientes novos não voltaram a comprar este mês`,
      description: 'Passaram do ciclo normal da loja sem a 2ª compra (foram para Prestes a Dormir). Reveja o pós-compra.',
      metadata: { customers: newNotReturning, month },
    })
  }
  if (reactivated > 0) {
    out.push({
      alert_type: 'reactivated', severity: 'info', period: 'month', key: month,
      title: `${reactivated} ${plural(reactivated, 'cliente voltou', 'clientes voltaram')} a comprar este mês`,
      description: 'Estavam parados (base histórica, Hibernando ou Perdidos) e compraram de novo.',
      metadata: { customers: reactivated, month },
    })
  }
  return out
}

/** Contagens do mês (inclui as mudanças gravadas hoje). */
export async function monthlyCounts(supabase: SupabaseClient, integrationId: string, monthStart: string): Promise<{ newNotReturning: number; reactivated: number }> {
  const base = () => supabase.from('rfm_segment_changes').select('id', { count: 'exact', head: true })
    .eq('integration_id', integrationId).gte('changed_on', monthStart)
  const [a, b] = await Promise.all([
    base().in('from_segment', ['Novos Clientes', 'Promissores']).eq('to_segment', 'Prestes a Dormir'),
    base().in('from_segment', [HISTORIC_LABEL, 'Hibernando', 'Perdidos']).eq('direction', 'up'),
  ])
  return { newNotReturning: a.count ?? 0, reactivated: b.count ?? 0 }
}

/** Início do período de um alerta (AAAA-MM-DD) para achar a linha que já existe. */
export function periodStart(period: AlertPeriod, referenceDate: string): string {
  if (period === 'day') return referenceDate
  if (period === 'month') return `${referenceDate.slice(0, 7)}-01`
  const d = new Date(`${referenceDate}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() - 6)
  return d.toISOString().slice(0, 10)
}

/**
 * Grava os alertas sem repetir: mesmo tipo+chave no período = atualiza a linha do dia/mês (sem mexer em
 * is_read) e, no caso semanal, não cria outra antes de 7 dias.
 */
export async function persistAlerts(
  supabase: SupabaseClient, opts: { tenantId: string; integrationId: string; referenceDate: string; specs: AlertSpec[] },
): Promise<number> {
  const { tenantId, integrationId, referenceDate, specs } = opts
  if (specs.length === 0) return 0
  const since = [...new Set(specs.map((s) => periodStart(s.period, referenceDate)))].sort()[0]
  const { data, error } = await supabase.from('rfm_alerts').select('id, alert_type, reference_date, metadata')
    .eq('integration_id', integrationId).gte('reference_date', since)
    .in('alert_type', [...new Set(specs.map((s) => s.alert_type))])
  if (error) throw new Error(`rfm_alerts: ${error.message}`)
  const existing = (data || []) as { id: string; alert_type: string; reference_date: string; metadata: Record<string, unknown> | null }[]
  let written = 0
  for (const s of specs) {
    const start = periodStart(s.period, referenceDate)
    const found = existing.find((e) => e.alert_type === s.alert_type && e.reference_date >= start && e.metadata?.key === s.key)
    const row = { title: s.title, description: s.description, severity: s.severity, reference_date: referenceDate, metadata: { ...s.metadata, key: s.key } }
    if (found) {
      if (s.period === 'week' && found.reference_date !== referenceDate) continue
      const { error: upErr } = await supabase.from('rfm_alerts').update(row).eq('id', found.id)
      if (!upErr) written++
    } else {
      const { error: insErr } = await supabase.from('rfm_alerts').insert({ ...row, tenant_id: tenantId, integration_id: integrationId, alert_type: s.alert_type })
      if (!insErr) written++
    }
  }
  return written
}
