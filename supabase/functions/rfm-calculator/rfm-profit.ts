/**
 * Lucro de cada cliente da matriz na janela (mesma regra da aba Lucro real: `profit_order_lines`, sem custos
 * fixos). Vem do banco por `rfm_profit_metrics` e é gravado em `customer_rfm_profit` (só dono/admin lê).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import type { RecordContext } from './rfm-records.ts'

export interface ProfitMetric {
  customer_id: string
  profit: number
  /** Pedidos da janela com algum item sem custo cadastrado. */
  missing: number
}

export interface ProfitRow {
  integration_id: string
  tenant_id: string
  customer_id: string
  profit_in_window: number
  orders_missing_cost: number
  updated_at: string
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN
  return Number.isFinite(n) ? n : null
}

/** Lê o jsonb de `rfm_profit_metrics`; ignora item sem cliente ou sem número. */
export function parseProfitMetrics(data: unknown): ProfitMetric[] {
  if (!Array.isArray(data)) return []
  const out: ProfitMetric[] = []
  for (const item of data) {
    if (!item || typeof item !== 'object') continue
    const r = item as Record<string, unknown>
    const id = typeof r.customer_id === 'string' ? r.customer_id : null
    const profit = num(r.profit)
    if (!id || profit === null) continue
    out.push({ customer_id: id, profit, missing: Math.max(0, Math.trunc(num(r.missing) ?? 0)) })
  }
  return out
}

/**
 * Linhas a gravar: só clientes que estão na matriz deste cálculo (o Bling tira "Consumidor Final" e afins),
 * marcadas com a hora da rodada para a limpeza do que sobrou.
 */
export function buildProfitRows(metrics: ProfitMetric[], customerIds: Set<string>, ctx: RecordContext, runAt: string): ProfitRow[] {
  return metrics
    .filter((m) => customerIds.has(m.customer_id))
    .map((m) => ({
      integration_id: ctx.integrationId,
      tenant_id: ctx.tenantId,
      customer_id: m.customer_id,
      profit_in_window: Math.round(m.profit * 100) / 100,
      orders_missing_cost: m.missing,
      updated_at: runAt,
    }))
}

export async function fetchProfitMetrics(supabase: SupabaseClient, integrationId: string, windowStartIso: string): Promise<ProfitMetric[]> {
  const { data, error } = await supabase.rpc('rfm_profit_metrics', { p_integration_id: integrationId, p_window_start: windowStartIso })
  if (error) throw new Error(`rfm_profit_metrics: ${error.message}`)
  return parseProfitMetrics(data)
}
