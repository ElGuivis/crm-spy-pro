/**
 * Simulação da Matriz RFM com dados reais, SEM gravar nada: aplica o código do rfm-calculator (régua,
 * notas, segmentos) à saída de `rfm_customer_metrics` salva em JSON.
 * Gerar o JSON (só leitura, no banco): SELECT json_agg(t) FROM rfm_customer_metrics('<integração>', now() - interval '24 months') t;
 * Rodar: deno run --allow-read scripts/rfm-simulate.ts <arquivo.json> [meses da janela=24] [modo de recência=auto]
 */
import { repurchaseCycle, type RecencyMode } from "../supabase/functions/rfm-calculator/rfm-bounds.ts";
import { buildEffective, DEFAULT_SETTINGS, windowStart } from "../supabase/functions/rfm-calculator/rfm-effective.ts";
import { type CustomerMetricRow, toCustomerMetric } from "../supabase/functions/rfm-calculator/rfm-fetch.ts";
import { buildSnapshotRecords } from "../supabase/functions/rfm-calculator/rfm-records.ts";
import { ENGINE_SEGMENTS, HISTORIC_LABEL } from "../supabase/functions/rfm-calculator/rfm-segments.ts";

const [file, monthsArg, modeArg] = Deno.args;
if (!file) {
  console.error("uso: deno run --allow-read scripts/rfm-simulate.ts <arquivo.json> [12|24|36] [auto|rapido|medio|longo]");
  Deno.exit(1);
}
const months = (Number(monthsArg) || 24) as 12 | 24 | 36;
const mode = (modeArg || "auto") as RecencyMode;

const raw: unknown = JSON.parse(await Deno.readTextFile(file));
const metrics: CustomerMetricRow[] = (Array.isArray(raw) ? raw : []).map(toCustomerMetric).filter((m): m is CustomerMetricRow => m !== null);

const now = new Date();
const wStart = windowStart(now, months);
// pedidos/gasto na janela vêm do JSON: gere-o com a mesma janela passada aqui
const cycle = repurchaseCycle(metrics, now.getTime());
const decision = buildEffective({
  settings: { ...DEFAULT_SETTINGS, window_months: months, recency_mode: mode },
  cycle,
  activeRevenues: metrics.filter((m) => m.orders_window > 0).map((m) => m.revenue_window),
  now, windowStartDate: wStart,
});
const eff = decision.effective;
const records = buildSnapshotRecords(metrics, eff.bounds, {
  tenantId: "sim", integrationId: "sim", sourceType: "sim", referenceDate: eff.window_start, now,
});

const active = records.filter((r) => r.in_window);
const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : "-");
const brl = (v: number) => `R$ ${v.toLocaleString("pt-BR", { maximumFractionDigits: 0 })}`;

// ciclo: quantas 2ªs compras foram no mesmo dia da 1ª (pedido dividido)
const limit = now.getTime() - 365 * 86_400_000;
const gaps = metrics.filter((m) => m.second_order_at && Date.parse(m.first_order_at) <= limit)
  .map((m) => (Date.parse(m.second_order_at!) - Date.parse(m.first_order_at)) / 86_400_000);

console.log(`arquivo: ${file}`);
console.log(`clientes: ${records.length} | base ativa (${months} meses, desde ${eff.window_start}): ${active.length} | base histórica: ${records.length - active.length} (${pct(records.length - active.length, records.length)})`);
console.log(`ciclo de recompra: P50 ${cycle.p50?.toFixed(1) ?? "-"} dias, P75 ${cycle.p75?.toFixed(1) ?? "-"} dias, amostra ${cycle.sample} (2ª compra no mesmo dia: ${gaps.filter((g) => g < 1).length})`);
console.log(`régua de recência (${eff.recency_source}): ${eff.bounds.recency.join(" / ")} dias`);
console.log(`frequência: ${eff.bounds.frequency.join(" / ")} pedidos | valor: ${eff.bounds.monetary.map(brl).join(" / ")}`);
const repeat = active.filter((r) => r.orders_in_window > 1).length;
const revActive = active.reduce((s, r) => s + r.revenue_in_window, 0);
const ordersActive = active.reduce((s, r) => s + r.orders_in_window, 0);
const coupon = active.reduce((s, r) => s + (r.coupon_orders_in_window ?? 0), 0);
console.log(`ativa: recompra ${pct(repeat, active.length)} | receita ${brl(revActive)} | ticket ${brl(ordersActive ? revActive / ordersActive : 0)} | pedidos com cupom ${pct(coupon, ordersActive)}`);

console.log("\nsegmento               clientes   %ativa   receita janela   pedidos méd.");
for (const s of ENGINE_SEGMENTS) {
  const rows = active.filter((r) => r.segment_name === s.name);
  const rev = rows.reduce((a, r) => a + r.revenue_in_window, 0);
  const avgOrders = rows.length ? rows.reduce((a, r) => a + r.orders_in_window, 0) / rows.length : 0;
  console.log(`${s.name.padEnd(22)} ${String(rows.length).padStart(8)} ${pct(rows.length, active.length).padStart(8)} ${brl(rev).padStart(16)} ${avgOrders.toFixed(2).padStart(14)}`);
}
console.log(`${HISTORIC_LABEL.padEnd(22)} ${String(records.length - active.length).padStart(8)}`);

console.log("\ngrupo        clientes   %ativa   receita janela");
for (const g of ["proteger", "recuperar", "desenvolver", "reativar"] as const) {
  const rows = active.filter((r) => r.priority_group === g);
  console.log(`${g.padEnd(12)} ${String(rows.length).padStart(8)} ${pct(rows.length, active.length).padStart(8)} ${brl(rows.reduce((a, r) => a + r.revenue_in_window, 0)).padStart(16)}`);
}

console.log("\ngrade R×F (base ativa; linhas R5..R1, colunas F1..F5)");
for (let r = 5; r >= 1; r--) {
  const cells = [1, 2, 3, 4, 5].map((f) => String(active.filter((x) => x.r_score === r && x.f_score === f).length).padStart(6));
  console.log(`R${r} ${cells.join("")}`);
}
