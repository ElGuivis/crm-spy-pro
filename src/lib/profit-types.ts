// Lucro real: forma do relatório de get_profit_report (migration 20261129000001) e leitura segura do jsonb.
export type ProfitSource = "li" | "bling";
export type ShippingBasis =
  | "melhor_envio" | "custo_informado" | "retirada" | "cobrado" | "sem_frete" | "frete_gratis" | "bling";

export interface ProfitMonth {
  month: string; orders: number; revenue: number; products_gross: number; shipping_charged: number;
  discount: number; tax: number; product_cost: number; payment_fees: number; shipping_cost: number;
  platform_fees: number; packaging: number; variable_costs: number; contribution: number;
  fixed_costs: number; net_profit: number;
}
export interface ProfitSettings {
  tax_percent: number; platform_fee_percent: number; packaging_cost: number; free_shipping_cost: number;
  updated_at: string | null;
}
export interface FixedCost {
  id: string; name: string; category: string; amount: number; recurring: boolean; starts_on: string; ends_on: string | null;
}
export interface PaymentFeeRule { fee_percent: number; fee_fixed: number; installment_percent: number }
export interface PaymentMethodRow {
  source: ProfitSource; code: string; name: string; orders: number; revenue: number; fee: number;
  max_installments: number; rule: PaymentFeeRule | null; bling_default: { fee_percent: number; fee_fixed: number } | null;
}
export interface ShippingMethodRow {
  source: ProfitSource; code: string; name: string; orders: number; charged: number; cost: number;
  free_orders: number; me_orders: number; rule_cost: number | null;
}
export interface ProfitOrder {
  source: ProfitSource; id: string; number: string; date: string; status: string | null; customer: string | null;
  revenue: number; product_cost: number; payment_fee: number; shipping_cost: number; platform_fee: number;
  tax: number; packaging: number; profit: number; items: number; items_without_cost: number;
  payment_name: string | null; installments: number; interest_paid_by_customer: boolean;
  payment_configured: boolean; shipping_name: string | null; shipping_basis: ShippingBasis;
}
export interface MissingCostProduct { source: ProfitSource; name: string; sku: string | null; qty: number; orders: number }
export interface ProfitCoverage {
  items: number; items_without_cost: number; orders_without_cost: number; revenue_without_cost: number;
  orders_payment_unconfigured: number; orders_free_shipping_estimated: number;
}
export interface ProfitReport {
  month: string; today: string; days_in_month: number; days_elapsed: number; settings: ProfitSettings;
  months: ProfitMonth[]; fixed_costs: FixedCost[]; payment_methods: PaymentMethodRow[];
  shipping_methods: ShippingMethodRow[]; orders: ProfitOrder[]; orders_total: number;
  missing_cost_products: MissingCostProduct[]; coverage: ProfitCoverage;
}

export const FIXED_COST_CATEGORIES = [
  { value: "aluguel", label: "Aluguel" },
  { value: "energia", label: "Energia" },
  { value: "internet", label: "Internet e telefone" },
  { value: "plano_loja", label: "Plano da loja virtual" },
  { value: "sistemas", label: "Sistemas (CRM, ERP, apps)" },
  { value: "marketing", label: "Marketing e anúncios" },
  { value: "pessoal", label: "Salários e pró-labore" },
  { value: "contador", label: "Contador" },
  { value: "impostos", label: "Impostos fixos (DAS/MEI, taxas)" },
  { value: "embalagens", label: "Embalagens e materiais" },
  { value: "outros", label: "Outros" },
] as const;
export type FixedCostCategory = (typeof FIXED_COST_CATEGORIES)[number]["value"];

export function categoryLabel(value: string): string {
  return FIXED_COST_CATEGORIES.find((c) => c.value === value)?.label ?? "Outros";
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : num(v));
const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
const strOrNull = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const recs = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);
const src = (v: unknown): ProfitSource => (v === "bling" ? "bling" : "li");
const BASES: readonly ShippingBasis[] = ["melhor_envio", "custo_informado", "retirada", "cobrado", "sem_frete", "frete_gratis", "bling"];
const basis = (v: unknown): ShippingBasis => BASES.find((b) => b === v) ?? "cobrado";

type MonthNumKey = Exclude<keyof ProfitMonth, "month">;
const MONTH_KEYS: MonthNumKey[] = [
  "orders", "revenue", "products_gross", "shipping_charged", "discount", "tax", "product_cost", "payment_fees",
  "shipping_cost", "platform_fees", "packaging", "variable_costs", "contribution", "fixed_costs", "net_profit",
];
function toMonth(r: Rec): ProfitMonth {
  const m = { month: str(r.month) } as ProfitMonth;
  for (const k of MONTH_KEYS) m[k] = num(r[k]);
  return m;
}

type OrderNumKey = "revenue" | "product_cost" | "payment_fee" | "shipping_cost" | "platform_fee" | "tax" | "packaging"
  | "profit" | "items" | "items_without_cost" | "installments";
const ORDER_KEYS: OrderNumKey[] = [
  "revenue", "product_cost", "payment_fee", "shipping_cost", "platform_fee", "tax", "packaging", "profit", "items",
  "items_without_cost", "installments",
];
function toOrder(r: Rec): ProfitOrder {
  const o = {
    source: src(r.source), id: str(r.id), number: str(r.number), date: str(r.date), status: strOrNull(r.status),
    customer: strOrNull(r.customer), payment_name: strOrNull(r.payment_name), shipping_name: strOrNull(r.shipping_name),
    interest_paid_by_customer: r.interest_paid_by_customer === true, payment_configured: r.payment_configured !== false,
    shipping_basis: basis(r.shipping_basis),
  } as ProfitOrder;
  for (const k of ORDER_KEYS) o[k] = num(r[k]);
  return o;
}

function toPayment(r: Rec): PaymentMethodRow {
  const rule = isRec(r.rule) ? r.rule : null;
  const def = isRec(r.bling_default) ? r.bling_default : null;
  return {
    source: src(r.source), code: str(r.code), name: str(r.name) || str(r.code), orders: num(r.orders),
    revenue: num(r.revenue), fee: num(r.fee), max_installments: Math.max(1, num(r.max_installments)),
    rule: rule ? { fee_percent: num(rule.fee_percent), fee_fixed: num(rule.fee_fixed), installment_percent: num(rule.installment_percent) } : null,
    bling_default: def ? { fee_percent: num(def.fee_percent), fee_fixed: num(def.fee_fixed) } : null,
  };
}

export function parseProfitReport(data: unknown): ProfitReport {
  if (!isRec(data) || !Array.isArray(data.months)) throw new Error("O relatório de lucro veio num formato inesperado.");
  const s = isRec(data.settings) ? data.settings : {};
  const c = isRec(data.coverage) ? data.coverage : {};
  return {
    month: str(data.month), today: str(data.today), days_in_month: num(data.days_in_month), days_elapsed: num(data.days_elapsed),
    settings: {
      tax_percent: num(s.tax_percent), platform_fee_percent: num(s.platform_fee_percent),
      packaging_cost: num(s.packaging_cost), free_shipping_cost: num(s.free_shipping_cost), updated_at: strOrNull(s.updated_at),
    },
    months: recs(data.months).map(toMonth),
    fixed_costs: recs(data.fixed_costs).map((r) => ({
      id: str(r.id), name: str(r.name), category: str(r.category), amount: num(r.amount), recurring: r.recurring !== false,
      starts_on: str(r.starts_on), ends_on: strOrNull(r.ends_on),
    })),
    payment_methods: recs(data.payment_methods).map(toPayment),
    shipping_methods: recs(data.shipping_methods).map((r) => ({
      source: src(r.source), code: str(r.code), name: str(r.name) || str(r.code), orders: num(r.orders), charged: num(r.charged),
      cost: num(r.cost), free_orders: num(r.free_orders), me_orders: num(r.me_orders), rule_cost: numOrNull(r.rule_cost),
    })),
    orders: recs(data.orders).map(toOrder),
    orders_total: num(data.orders_total),
    missing_cost_products: recs(data.missing_cost_products).map((r) => ({
      source: src(r.source), name: str(r.name), sku: strOrNull(r.sku), qty: num(r.qty), orders: num(r.orders),
    })),
    coverage: {
      items: num(c.items), items_without_cost: num(c.items_without_cost), orders_without_cost: num(c.orders_without_cost),
      revenue_without_cost: num(c.revenue_without_cost), orders_payment_unconfigured: num(c.orders_payment_unconfigured),
      orders_free_shipping_estimated: num(c.orders_free_shipping_estimated),
    },
  };
}
