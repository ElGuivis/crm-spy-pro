// Lucro real: contas derivadas do relatório (margens, ponto de equilíbrio, projeção) e cores dos gráficos.
import type { ProfitMonth, ProfitReport } from "@/lib/profit-types";

/**
 * Cores dos gráficos (paleta categórica validada pela skill dataviz: claro sobre #ffffff, escuro sobre o card
 * #13171f). Ordem fixa = ordem dos blocos da barra. Lucro x prejuízo usa o par azul <-> vermelho (verde x vermelho
 * reprova em daltonismo no modo escuro).
 */
export const PROFIT_VIZ_VARS = [
  "[--viz-lucro:#257de0] [--viz-produtos:#f47230] [--viz-impostos:#00b894] [--viz-taxas:#f2a600]",
  "[--viz-frete:#ee7fac] [--viz-fixos:#008a17] [--viz-loss:#ec4647] [--viz-muted:#c4c9d2]",
  "dark:[--viz-lucro:#338ced] dark:[--viz-produtos:#e76624] dark:[--viz-impostos:#00a888] dark:[--viz-taxas:#d28e05]",
  "dark:[--viz-frete:#e24d8b] dark:[--viz-fixos:#0aac23] dark:[--viz-loss:#eb6263] dark:[--viz-muted:#3b4352]",
].join(" ");

export const pctOf = (part: number, whole: number): number => (whole > 0 ? (part / whole) * 100 : 0);

/** Faturamento - impostos - custo dos produtos. */
export const grossProfit = (m: ProfitMonth): number => m.revenue - m.tax - m.product_cost;

/** Faturamento que paga os custos fixos com a margem de contribuição atual; null quando não há como chegar lá. */
export function breakEvenRevenue(m: ProfitMonth): number | null {
  if (m.revenue <= 0 || m.contribution <= 0) return null;
  return m.fixed_costs / (m.contribution / m.revenue);
}

export const isMonthInProgress = (r: ProfitReport): boolean => r.days_elapsed > 0 && r.days_elapsed < r.days_in_month;

/** Mês em andamento: faturamento e margem no ritmo atual; os custos fixos já entram inteiros. */
export function monthProjection(r: ProfitReport, m: ProfitMonth): { revenue: number; net: number } | null {
  if (!isMonthInProgress(r) || m.orders === 0) return null;
  const factor = r.days_in_month / r.days_elapsed;
  return { revenue: m.revenue * factor, net: m.contribution * factor - m.fixed_costs };
}

/** Variação em % contra o mês anterior; null quando o mês anterior é zero (sem base de comparação). */
export function changePct(current: number, previous: number): number | null {
  if (Math.abs(previous) < 0.005) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

export interface CompositionPart {
  key: string;
  label: string;
  value: number;
  color: string;
  /** Texto dentro do bloco: claro, menos no amarelo (escuro). */
  darkText: boolean;
}

/**
 * Para onde vai o faturamento. Com lucro, os blocos somam o faturamento (o primeiro é o lucro); com prejuízo,
 * os blocos são os custos e somam mais que o faturamento (`base` = total de custos).
 */
export function compositionParts(m: ProfitMonth): { parts: CompositionPart[]; base: number; loss: number } {
  const all: CompositionPart[] = [
    { key: "lucro", label: "Lucro", value: Math.max(m.net_profit, 0), color: "var(--viz-lucro)", darkText: false },
    { key: "produtos", label: "Custo dos produtos", value: m.product_cost, color: "var(--viz-produtos)", darkText: false },
    { key: "impostos", label: "Impostos e comissões", value: m.tax + m.platform_fees, color: "var(--viz-impostos)", darkText: false },
    { key: "taxas", label: "Taxas de pagamento", value: m.payment_fees, color: "var(--viz-taxas)", darkText: true },
    { key: "frete", label: "Frete e embalagem", value: m.shipping_cost + m.packaging, color: "var(--viz-frete)", darkText: false },
    { key: "fixos", label: "Custos fixos", value: m.fixed_costs, color: "var(--viz-fixos)", darkText: false },
  ];
  const parts = all.filter((p) => p.value > 0.004);
  const costs = m.variable_costs + m.fixed_costs;
  const loss = Math.max(-m.net_profit, 0);
  return { parts, base: loss > 0 ? costs : m.revenue, loss };
}

/** Lucro do pedido em % do faturamento dele. */
export const orderMargin = (profit: number, revenue: number): number => pctOf(profit, revenue);
