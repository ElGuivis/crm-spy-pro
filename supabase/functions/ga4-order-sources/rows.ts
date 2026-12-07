// Origem da visita de cada compra no GA4, para a aba "Origem das vendas" (`get_sales_origin`).
// O `transactionId` do GA4 é o número do pedido da Loja Integrada (a tag da loja manda assim).
// Função pura, testada em tests/ga4-order-sources.test.ts.
import type { Ga4Report } from "../_shared/ga4-api.ts";

export const GA4_ORDER_DIMENSIONS = [
  "transactionId", "date", "sessionSource", "sessionMedium", "sessionCampaignName", "sessionDefaultChannelGroup",
  "firstUserSource", "firstUserMedium",
] as const;

export interface Ga4OrderSource {
  transaction_id: string;
  purchase_date: string | null;
  session_source: string | null;
  session_medium: string | null;
  session_campaign: string | null;
  session_channel_group: string | null;
  first_source: string | null;
  first_medium: string | null;
  revenue: number;
}

/** "(not set)" e vazio = o GA4 não sabe. "(direct)"/"(none)" ficam: dizem que a visita veio direto. */
const clean = (v: string | undefined): string | null => {
  const s = (v ?? "").trim();
  return !s || s === "(not set)" ? null : s;
};

/** "20261205" -> "2026-12-05". */
const isoDate = (v: string | null): string | null => (v && /^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : null);

/**
 * Uma linha por pedido: a da COMPRA (receita positiva). O reembolso que o CRM manda ao GA4 para pedido cancelado
 * aparece como outra linha do mesmo pedido, com receita negativa e origem "(not set)": é descartado.
 * Se a compra tiver mais de uma linha, fica a de maior receita.
 */
export function pickPurchaseRows(report: Ga4Report): Ga4OrderSource[] {
  const idx = new Map(report.dimensionHeaders.map((h, i) => [h.name, i]));
  const dim = (values: { value: string }[], name: string): string | null => {
    const i = idx.get(name);
    return i === undefined ? null : clean(values[i]?.value);
  };
  const best = new Map<string, Ga4OrderSource>();
  for (const row of report.rows ?? []) {
    const tid = dim(row.dimensionValues, "transactionId");
    const revenue = Number(row.metricValues[0]?.value ?? 0);
    if (!tid || !(revenue > 0)) continue;
    const prev = best.get(tid);
    if (prev && prev.revenue >= revenue) continue;
    best.set(tid, {
      transaction_id: tid,
      purchase_date: isoDate(dim(row.dimensionValues, "date")),
      session_source: dim(row.dimensionValues, "sessionSource"),
      session_medium: dim(row.dimensionValues, "sessionMedium"),
      session_campaign: dim(row.dimensionValues, "sessionCampaignName"),
      session_channel_group: dim(row.dimensionValues, "sessionDefaultChannelGroup"),
      first_source: dim(row.dimensionValues, "firstUserSource"),
      first_medium: dim(row.dimensionValues, "firstUserMedium"),
      revenue: Math.round(revenue * 100) / 100,
    });
  }
  return [...best.values()];
}
