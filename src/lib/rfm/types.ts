/**
 * Contrato da Matriz RFM entre o cálculo (rfm-calculator + SQL) e a tela.
 * Quem muda este arquivo muda o SQL `get_rfm_overview` junto (e vice-versa).
 *
 * Réguas: 4 limites em ordem crescente.
 * - recência (dias desde a última compra): R5 <= b[0], R4 <= b[1], R3 <= b[2], R2 <= b[3], R1 > b[3]
 * - frequência (pedidos na janela):        F5 >= b[3], F4 >= b[2], F3 >= b[1], F2 >= b[0], F1 abaixo
 * - valor (R$ gasto na janela):            M5 >= b[3], M4 >= b[2], M3 >= b[1], M2 >= b[0], M1 abaixo
 */

export type RFMBounds = [number, number, number, number];

/** Grupos de prioridade (a ordem da tela é esta). Clientes sem compra na janela ficam na "base histórica". */
export type RFMGroupKey = 'proteger' | 'recuperar' | 'desenvolver' | 'reativar';

export type RFMRecencyMode = 'auto' | 'rapido' | 'medio' | 'longo' | 'custom';

export interface RFMSettings {
  /** Janela de análise: frequência e valor contam só pedidos dentro dela. */
  window_months: 12 | 24 | 36;
  /** auto = pelo ciclo de recompra da própria loja (cai no preset 'medio' se a amostra for pequena). */
  recency_mode: RFMRecencyMode;
  recency_custom: RFMBounds | null;
  /** null = padrão do sistema (faixas fixas). */
  frequency_custom: RFMBounds | null;
  /** auto = quantis (20/40/60/80) do gasto na janela, arredondados. */
  monetary_mode: 'auto' | 'custom';
  monetary_custom: RFMBounds | null;
}

export interface RFMEffective {
  bounds: { recency: RFMBounds; frequency: RFMBounds; monetary: RFMBounds };
  /** Ciclo de recompra da loja em dias (mediana entre a 1ª e a 2ª compra); null sem amostra. */
  cycle_days: number | null;
  /** Quantos clientes entraram no cálculo do ciclo. */
  cycle_sample: number;
  /** De onde veio a régua de recência usada. */
  recency_source: 'auto' | 'preset' | 'custom' | 'fallback';
  /** Sobe quando a regra de cálculo muda: nesse dia as mudanças de segmento não contam como movimento. */
  rules_version: number;
  computed_at: string;
}

export interface RFMSegmentSummary {
  name: string;
  group: RFMGroupKey;
  customers: number;
  /** Receita na janela. */
  revenue: number;
  /** Lucro na janela (regra da aba Lucro real, sem custos fixos); null para quem não é dono/admin. */
  profit?: number | null;
  avg_recency_days: number;
  avg_orders: number;
  avg_revenue: number;
  /** % dos pedidos da janela com cupom (0–100); null sem pedidos. Indica dependência de desconto. */
  coupon_share: number | null;
  /** Categorias mais compradas pelo segmento (até 3), pela RFM por categoria. */
  top_categories: Array<{ name: string; customers: number }>;
}

export interface RFMGridCell {
  r: number; // 1..5
  f: number; // 1..5
  customers: number;
  revenue: number;
  profit?: number | null;
  /** Segmentos presentes na célula, do maior para o menor (o M pode dividir uma célula). */
  segments: Array<{ name: string; customers: number }>;
}

export interface RFMTransition {
  from: string;
  to: string;
  customers: number;
  revenue: number;
  direction: 'up' | 'down' | 'same';
}

export interface RFMAlert {
  id: string;
  alert_type: string;
  title: string;
  description: string | null;
  severity: 'info' | 'warning' | 'critical';
  reference_date: string;
  is_read: boolean;
}

/** Lucro da base ativa (só dono/admin; para os outros `get_rfm_overview` devolve null). */
export interface RFMProfitSummary {
  /** false até o 1º cálculo com lucro. */
  computed: boolean;
  /** Soma do lucro dos pedidos da janela (receita - produtos - taxas - frete - comissão - imposto - embalagem). */
  active: number;
  orders_active: number;
  /** Pedidos da janela com algum item sem custo cadastrado (o lucro deles sai maior). */
  orders_missing_cost: number;
  /** Há taxa de forma de pagamento cadastrada na aba Lucro real. */
  fees_configured: boolean;
  /** Há imposto (%) cadastrado na aba Lucro real. */
  tax_configured: boolean;
}

/** Resposta de `get_rfm_overview(p_integration_id uuid)`. Agregados só da BASE ATIVA (compra dentro da janela). */
export interface RFMOverview {
  integration_id: string;
  reference_date: string | null;
  computed_at: string | null;
  settings: RFMSettings;
  effective: RFMEffective | null;
  /** Dono/admin da loja pode mudar a régua. */
  can_edit: boolean;
  totals: {
    customers_all: number;
    customers_active: number;
    customers_historic: number;
    revenue_active: number;
    revenue_historic: number;
    /** % da base ativa com 2+ pedidos na janela (0–100). */
    repeat_rate_active: number;
    avg_ticket_active: number;
    window_start: string; // AAAA-MM-DD
  };
  groups: Array<{ key: RFMGroupKey; customers: number; revenue: number; profit?: number | null }>;
  segments: RFMSegmentSummary[];
  grid: RFMGridCell[]; // 25 células, sempre todas
  movement: { days: number; up: number; down: number; transitions: RFMTransition[] };
  /** null/ausente para quem não é dono/admin. */
  profit?: RFMProfitSummary | null;
  alerts: RFMAlert[];
}

/** Regras de um público RFM (`rfm_audiences.rules`). Campos novos são opcionais: públicos antigos seguem valendo. */
export interface RFMAudienceRules {
  r_min?: number; r_max?: number;
  f_min?: number; f_max?: number;
  m_min?: number; m_max?: number;
  segment_name?: string;
  /** Vários segmentos (ex.: um grupo inteiro). */
  segment_names?: string[];
  priority_group?: RFMGroupKey;
  /** true = só quem comprou dentro da janela; false = só a base histórica; ausente = todos. */
  in_window?: boolean;
  churn_risk?: string;
  min_revenue?: number; max_revenue?: number;
  min_orders?: number; max_orders?: number;
  min_aov?: number; max_aov?: number;
}
