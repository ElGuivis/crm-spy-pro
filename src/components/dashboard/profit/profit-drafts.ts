// Rascunhos (texto dos campos) do diálogo "Taxas e custos por venda": leitura, validação e conversão para a RPC.
import type { PaymentMethodRow, ProfitSettings, ProfitSource, ShippingMethodRow } from "@/lib/profit-types";
import { parseDecimal, toInputValue } from "@/lib/profit-format";
import type { PaymentFeeInput, ProfitSettingsInput, ShippingCostInput } from "@/hooks/useProfitReport";

const PERCENT_ERROR = "De 0 a 100, ex.: 4,99";
const MONEY_ERROR = "A partir de 0, ex.: 0,39";
const badPercent = (v: number | null) => v !== null && (Number.isNaN(v) || v < 0 || v > 100);
const badMoney = (v: number | null) => v !== null && (Number.isNaN(v) || v < 0);
const percentError = (s: string) => (badPercent(parseDecimal(s)) ? PERCENT_ERROR : undefined);
const moneyError = (s: string) => (badMoney(parseDecimal(s)) ? MONEY_ERROR : undefined);
const orZero = (s: string) => parseDecimal(s) ?? 0;

// --- custos por venda -------------------------------------------------------------------------------------
export interface GeneralDraft { tax: string; platform: string; packaging: string; freeShipping: string }
export type GeneralErrors = Partial<Record<keyof GeneralDraft, string>>;

export const initGeneralDraft = (s: ProfitSettings): GeneralDraft => ({
  tax: s.tax_percent > 0 ? toInputValue(s.tax_percent) : "",
  platform: s.platform_fee_percent > 0 ? toInputValue(s.platform_fee_percent) : "",
  packaging: s.packaging_cost > 0 ? toInputValue(s.packaging_cost) : "",
  freeShipping: s.free_shipping_cost > 0 ? toInputValue(s.free_shipping_cost) : "",
});

export function generalErrors(d: GeneralDraft): GeneralErrors {
  const e: GeneralErrors = { tax: percentError(d.tax), platform: percentError(d.platform), packaging: moneyError(d.packaging), freeShipping: moneyError(d.freeShipping) };
  return Object.fromEntries(Object.entries(e).filter(([, v]) => v)) as GeneralErrors;
}

export const toSettingsInput = (d: GeneralDraft): ProfitSettingsInput => ({
  tax_percent: orZero(d.tax), platform_fee_percent: orZero(d.platform),
  packaging_cost: orZero(d.packaging), free_shipping_cost: orZero(d.freeShipping),
});

// --- taxas por forma de pagamento -------------------------------------------------------------------------
export interface FeeDraft {
  source: ProfitSource; code: string; name: string; orders: number; maxInstallments: number; card: boolean;
  percent: string; fixed: string; installment: string; blingDefault: PaymentMethodRow["bling_default"];
}
export type FeeErrors = Partial<Record<"percent" | "fixed" | "installment", string>>;

const CARD_RE = /cart[aã]o|cr[eé]dito/i;

export const initFeeDrafts = (rows: PaymentMethodRow[]): FeeDraft[] => rows.map((r) => ({
  source: r.source, code: r.code, name: r.name, orders: r.orders, maxInstallments: r.max_installments,
  card: r.max_installments > 1 || CARD_RE.test(r.name),
  percent: toInputValue(r.rule?.fee_percent ?? null),
  fixed: r.rule && r.rule.fee_fixed > 0 ? toInputValue(r.rule.fee_fixed) : "",
  installment: r.rule && r.rule.installment_percent > 0 ? toInputValue(r.rule.installment_percent) : "",
  blingDefault: r.bling_default,
}));

export function feeErrors(d: FeeDraft): FeeErrors {
  const e: FeeErrors = { percent: percentError(d.percent), fixed: moneyError(d.fixed), installment: d.card ? percentError(d.installment) : undefined };
  return Object.fromEntries(Object.entries(e).filter(([, v]) => v)) as FeeErrors;
}

export const feeIsEmpty = (d: FeeDraft): boolean => !d.percent.trim() && !d.fixed.trim() && !(d.card && d.installment.trim());

/** Tudo vazio = forma sem taxa cadastrada (a regra é apagada). Só o fixo preenchido = 0% + fixo. */
export function toFeeInput(d: FeeDraft): PaymentFeeInput {
  const empty = feeIsEmpty(d);
  return {
    source: d.source, code: d.code, name: d.name,
    fee_percent: empty ? null : orZero(d.percent),
    fee_fixed: orZero(d.fixed),
    installment_percent: d.card ? orZero(d.installment) : 0,
  };
}

// --- custo por forma de envio -----------------------------------------------------------------------------
export interface ShipDraft {
  source: ProfitSource; code: string; name: string; orders: number; charged: number; cost: number;
  freeOrders: number; meOrders: number; value: string;
}

export const initShipDrafts = (rows: ShippingMethodRow[]): ShipDraft[] => rows.map((r) => ({
  source: r.source, code: r.code, name: r.name, orders: r.orders, charged: r.charged, cost: r.cost,
  freeOrders: r.free_orders, meOrders: r.me_orders, value: toInputValue(r.rule_cost),
}));

export const shipError = (d: ShipDraft): string | undefined => moneyError(d.value);

/** Campo vazio = volta à regra padrão (etiqueta do Melhor Envio, senão o valor cobrado do cliente). */
export const toShipInput = (d: ShipDraft): ShippingCostInput => ({
  source: d.source, code: d.code, name: d.name, cost_per_shipment: parseDecimal(d.value),
});
