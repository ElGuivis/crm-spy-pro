import type { RFMGridCell, RFMOverview, RFMProfitSummary } from './types';

/** Endereço da aba Lucro real (onde se cadastram taxas, imposto e custos). */
export const PROFIT_TAB_URL = '/dashboard?tab=profit';

/** Lucro visível só para dono/admin e depois do 1º cálculo com lucro. */
export function profitOf(overview: RFMOverview | null | undefined): RFMProfitSummary | null {
  const p = overview?.profit;
  return p && p.computed ? p : null;
}

/** Margem (%) do lucro sobre a receita; null sem receita. */
export function marginPct(profit: number | null | undefined, revenue: number | null | undefined): number | null {
  if (profit == null || !revenue) return null;
  return Math.round((profit / revenue) * 1000) / 10;
}

/**
 * O que falta para o lucro ser o real (cada item vira uma frase do aviso). Vazio = cálculo completo.
 * Sem taxa de pagamento ou imposto cadastrados o lucro aparece MAIOR que o real.
 */
export function profitGaps(p: RFMProfitSummary): string[] {
  const gaps: string[] = [];
  if (!p.fees_configured) gaps.push('taxas das formas de pagamento');
  if (!p.tax_configured) gaps.push('imposto');
  return gaps;
}

/** % dos pedidos da janela com custo de todos os itens (0–100). */
export function costCoverage(p: RFMProfitSummary): number {
  if (p.orders_active <= 0) return 100;
  return Math.round((1 - p.orders_missing_cost / p.orders_active) * 1000) / 10;
}

/** O que cada quadrado da matriz mostra. */
export type MatrixMetric = 'customers' | 'revenue' | 'profit';

/** Valor do quadrado na métrica escolhida (lucro null = sem permissão: conta como 0). */
export function cellValue(cell: RFMGridCell, metric: MatrixMetric): number {
  if (metric === 'customers') return cell.customers;
  return metric === 'revenue' ? cell.revenue : cell.profit ?? 0;
}
