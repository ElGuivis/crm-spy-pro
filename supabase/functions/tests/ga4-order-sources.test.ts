// Origem da compra no GA4 para a aba "Origem das vendas" (07/12/2026).
// deno test supabase/functions/tests/ga4-order-sources.test.ts --allow-env --allow-net --allow-read
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { GA4_ORDER_DIMENSIONS, pickPurchaseRows } from "../ga4-order-sources/rows.ts";
import type { Ga4Report } from "../_shared/ga4-api.ts";

const report = (rows: Array<[string[], string]>): Ga4Report => ({
  dimensionHeaders: GA4_ORDER_DIMENSIONS.map((name) => ({ name })),
  rows: rows.map(([dims, revenue]) => ({ dimensionValues: dims.map((value) => ({ value })), metricValues: [{ value: revenue }] })),
});

Deno.test("fica a linha da compra; o reembolso (receita negativa, origem not set) é descartado", () => {
  const out = pickPurchaseRows(report([
    [["9943", "20261116", "crm", "recuperacao", "carrinho-abandonado-crm", "Unassigned", "google", "cpc"], "209.800001"],
    [["9943", "20261116", "(not set)", "(not set)", "(not set)", "(not set)", "(direct)", "(none)"], "-209.800001"],
  ]));
  assertEquals(out, [{
    transaction_id: "9943", purchase_date: "2026-11-16", session_source: "crm", session_medium: "recuperacao",
    session_campaign: "carrinho-abandonado-crm", session_channel_group: "Unassigned", first_source: "google", first_medium: "cpc", revenue: 209.8,
  }]);
});

Deno.test("pedido só com reembolso (cartão recusado sem compra no GA4) não entra", () => {
  assertEquals(pickPurchaseRows(report([[["9966", "20261202", "(not set)", "(not set)", "(not set)", "(not set)", "(direct)", "(none)"], "-339.7"]])), []);
});

Deno.test("'(not set)' vira nulo e '(direct)' fica (diz que a visita veio direto)", () => {
  const [o] = pickPurchaseRows(report([[["9967", "20261202", "(direct)", "(none)", "(direct)", "Direct", "(not set)", "(not set)"], "44.9"]]));
  assertEquals([o.session_source, o.session_medium, o.first_source, o.first_medium], ["(direct)", "(none)", null, null]);
});

Deno.test("compra repetida no relatório: fica a de maior receita; transactionId vazio é ignorado", () => {
  const out = pickPurchaseRows(report([
    [["9964", "20261201", "google", "cpc", "PMAX", "Cross-network", "google", "cpc"], "119.9"],
    [["9964", "20261202", "(direct)", "(none)", "(direct)", "Direct", "google", "cpc"], "59.95"],
    [["(not set)", "20261202", "google", "organic", "(organic)", "Organic Search", "google", "organic"], "80"],
  ]));
  assertEquals(out.map((o) => [o.transaction_id, o.session_medium]), [["9964", "cpc"]]);
});
