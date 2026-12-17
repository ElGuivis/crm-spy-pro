/**
 * Motor da Matriz RFM (reforma de 17/12/2026): réguas, grade de segmentos, 1ª compra da vida,
 * base histórica, direção do movimento, régua congelada no mês e alertas.
 * Rodar: deno test --no-check supabase/functions/tests/rfm-engine.test.ts
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  AUTO_MIN_SAMPLE, type Bounds, DEFAULT_FREQUENCY, monetaryFromRevenue, niceMoney, quantile, RECENCY_PRESETS,
  recencyFromCycle, repurchaseCycle, resolveFrequency, resolveMonetary, resolveRecency, scoreAtLeast, scoreRecency,
} from "../rfm-calculator/rfm-bounds.ts";
import { determineSegment, ENGINE_SEGMENTS, segmentGroup } from "../rfm-calculator/rfm-segments.ts";
import { buildCategoryRecords, buildSnapshotRecords, classify } from "../rfm-calculator/rfm-records.ts";
import { diffSegments, historyRows, type PrevCustomer } from "../rfm-calculator/rfm-history.ts";
import { buildEffective, DEFAULT_SETTINGS, type RfmSettings, windowStart } from "../rfm-calculator/rfm-effective.ts";
import { buildDailyAlerts, buildMonthlyAlerts, coolingCount, periodStart } from "../rfm-calculator/rfm-alerts.ts";
import type { CustomerMetricRow } from "../rfm-calculator/rfm-fetch.ts";

const DAY = 86_400_000;
const NOW = new Date("2026-12-17T12:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();

// ---------- réguas ----------

Deno.test("recência automática: ½·P50, P50, P75, 2·P75 com teto 365 (Use Chronic ≈ 46/92/186/365)", () => {
  assertEquals(recencyFromCycle(92, 186), [46, 92, 186, 365]);
  assertEquals(recencyFromCycle(20, 40), [10, 20, 40, 80]);
  // empates viram limites crescentes
  assertEquals(recencyFromCycle(1, 1), [1, 2, 3, 4]);
});

Deno.test("ciclo: só 1ª compra há 12+ meses e com 2ª compra", () => {
  const c = repurchaseCycle([
    { first_order_at: ago(400), second_order_at: ago(300) }, // 100 dias
    { first_order_at: ago(500), second_order_at: ago(480) }, // 20 dias
    { first_order_at: ago(400), second_order_at: null },     // sem 2ª compra
    { first_order_at: ago(100), second_order_at: ago(90) },  // começou há pouco: fora
  ], NOW.getTime());
  assertEquals(c.sample, 2);
  assertEquals(c.p50, 60);
});

Deno.test("recência: auto com amostra, fallback sem amostra, presets e própria", () => {
  const big = { p50: 92, p75: 186, sample: AUTO_MIN_SAMPLE };
  assertEquals(resolveRecency("auto", null, big), { bounds: [46, 92, 186, 365], source: "auto" });
  assertEquals(resolveRecency("auto", null, { ...big, sample: AUTO_MIN_SAMPLE - 1 }), { bounds: RECENCY_PRESETS.medio, source: "fallback" });
  assertEquals(resolveRecency("auto", null, { p50: null, p75: null, sample: 0 }).source, "fallback");
  assertEquals(resolveRecency("rapido", null, big), { bounds: [15, 30, 60, 180], source: "preset" });
  assertEquals(resolveRecency("medio", null, big).bounds, [45, 90, 180, 365]);
  assertEquals(resolveRecency("longo", null, big).bounds, [90, 180, 365, 540]);
  assertEquals(resolveRecency("custom", [10, 20, 30, 40], big), { bounds: [10, 20, 30, 40], source: "custom" });
  assertEquals(resolveRecency("custom", [10, 10, 30, 40], big).source, "fallback");
});

Deno.test("frequência: faixas padrão [2,3,4,5] (F1=1 pedido ... F5=5+) e própria", () => {
  assertEquals(resolveFrequency(null), DEFAULT_FREQUENCY);
  assertEquals([1, 2, 3, 4, 5, 9].map((n) => scoreAtLeast(n, DEFAULT_FREQUENCY)), [1, 2, 3, 4, 5, 5]);
  assertEquals(resolveFrequency([2, 4, 6, 8]), [2, 4, 6, 8]);
  assertEquals(resolveFrequency([1, 2, 3, 4]), DEFAULT_FREQUENCY); // nota 1 tem de ser "1 pedido"
});

Deno.test("valor: quintis do gasto da base ativa, arredondados e crescentes; própria vale", () => {
  const revenues = Array.from({ length: 100 }, (_, i) => 50 + i * 3.7); // 50 .. 416,3
  const b = monetaryFromRevenue(revenues);
  assertEquals(b, [125, 195, 270, 340]);
  assert(b.every((v, i) => i === 0 || v > b[i - 1]));
  assertEquals(monetaryFromRevenue(Array(50).fill(99.9)), [100, 105, 110, 115]);
  assertEquals(niceMoney(1234), 1250);
  assertEquals(resolveMonetary("custom", [100, 200, 300, 400], revenues), [100, 200, 300, 400]);
  assertEquals(quantile([1, 2, 3, 4, 5], 0.5), 3);
});

Deno.test("notas de recência pelos limites", () => {
  const b: Bounds = [46, 92, 186, 365];
  assertEquals([0, 46, 47, 92, 186, 187, 365, 366].map((d) => scoreRecency(d, b)), [5, 5, 4, 4, 3, 2, 2, 1]);
});

// ---------- grade ----------

const N = "Novos Clientes", P = "Promissores", PF = "Potenciais Fiéis", C = "Campeões", F = "Fiéis",
  PA = "Precisam Atenção", PD = "Prestes a Dormir", H = "Hibernando", ER = "Em Risco", NP = "Não Perder", L = "Perdidos";
// [R][grupo de F] = segmentos de M1..M5 (1ª compra da vida)
const TABLE: Record<number, Record<1 | 2 | 3, string[]>> = {
  5: { 1: [N, N, N, P, P], 2: [PF, PF, PF, PF, PF], 3: [C, C, C, C, C] },
  4: { 1: [N, N, N, P, P], 2: [PF, PF, PF, PF, PF], 3: [C, C, C, C, C] },
  3: { 1: [PD, PD, PD, PD, PA], 2: [PA, PA, PA, PA, PA], 3: [F, F, F, F, F] },
  2: { 1: [H, H, H, H, ER], 2: [ER, ER, ER, ER, NP], 3: [NP, NP, NP, NP, NP] },
  1: { 1: [L, L, L, L, L], 2: [ER, ER, ER, ER, NP], 3: [NP, NP, NP, NP, NP] },
};

Deno.test("grade: as 125 combinações R×F×M caem em exatamente 1 segmento e batem com a tabela adotada", () => {
  const names = new Set(ENGINE_SEGMENTS.map((s) => s.name as string));
  let n = 0;
  for (let r = 1; r <= 5; r++) for (let f = 1; f <= 5; f++) for (let m = 1; m <= 5; m++) {
    const seg = determineSegment(r, f, m, f);
    const fg = (f >= 3 ? 3 : f) as 1 | 2 | 3;
    assertEquals(seg, TABLE[r][fg][m - 1], `R${r} F${f} M${m}`);
    assert(names.has(seg));
    n++;
  }
  assertEquals(n, 125);
});

Deno.test("Novos Clientes só na 1ª compra da vida: quem já tinha comprado antes vira Promissores", () => {
  assertEquals(determineSegment(5, 1, 2, 1), N);
  assertEquals(determineSegment(5, 1, 2, 4), P);
  assertEquals(determineSegment(4, 1, 1, 2), P);
  const b = { recency: [46, 92, 186, 365] as Bounds, frequency: DEFAULT_FREQUENCY, monetary: [95, 110, 165, 245] as Bounds };
  assertEquals(classify(10, 1, 100, 1, b).segment, N);
  assertEquals(classify(10, 1, 100, 3, b).segment, P);
});

Deno.test("fora da janela: 'Perdidos', sem grupo; dentro: grupo do catálogo", () => {
  const b = { recency: [46, 92, 186, 365] as Bounds, frequency: DEFAULT_FREQUENCY, monetary: [95, 110, 165, 245] as Bounds };
  const out = classify(900, 0, 0, 3, b);
  assertEquals([out.segment, out.group, out.inWindow], [L, null, false]);
  const lostActive = classify(500, 1, 50, 1, b);
  assertEquals([lostActive.segment, lostActive.group, lostActive.inWindow], [L, "reativar", true]);
  assertEquals(segmentGroup(C), "proteger");
});

// ---------- registros ----------

function metric(p: Partial<CustomerMetricRow>): CustomerMetricRow {
  return {
    customer_id: "c1", customer_name: "Ana", customer_email: "a@x.com", customer_phone: null, customer_doc: null,
    first_order_at: ago(800), second_order_at: null, last_order_at: ago(10), orders_all: 1, revenue_all: 100,
    orders_window: 1, revenue_window: 100, coupon_orders_window: 0, avg_interval_days: null, stddev_interval_days: null, ...p,
  };
}

Deno.test("registros: histórico inteiro em orders_count, janela nas colunas novas, previsão mantida", () => {
  const b = { recency: [46, 92, 186, 365] as Bounds, frequency: DEFAULT_FREQUENCY, monetary: [95, 110, 165, 245] as Bounds };
  const ctx = { tenantId: "t", integrationId: "i", sourceType: "loja_integrada", referenceDate: "2026-12-17", now: NOW };
  const [a, h] = buildSnapshotRecords([
    metric({ orders_all: 3, revenue_all: 450, orders_window: 2, revenue_window: 300, coupon_orders_window: 1, avg_interval_days: 30, stddev_interval_days: 5, last_order_at: ago(20) }),
    metric({ customer_id: "c2", last_order_at: ago(900), orders_window: 0, revenue_window: 0, coupon_orders_window: null }),
  ], b, ctx);
  assertEquals([a.orders_count, a.revenue_total, a.orders_in_window, a.revenue_in_window, a.coupon_orders_in_window], [3, 450, 2, 300, 1]);
  assertEquals([a.segment_name, a.priority_group, a.in_window, a.rfm_score], [PF, "desenvolver", true, "525"]);
  assert(a.purchase_probability_30d !== null);
  assertEquals([h.segment_name, h.priority_group, h.in_window, h.coupon_orders_in_window], [L, null, false, null]);
});

Deno.test("categoria: mesma régua (sem '333'), junta nomes iguais e tira cliente fora da matriz", () => {
  const b = { recency: [46, 92, 186, 365] as Bounds, frequency: DEFAULT_FREQUENCY, monetary: [95, 110, 165, 245] as Bounds };
  const ctx = { tenantId: "t", integrationId: "i", sourceType: "loja_integrada", referenceDate: "2026-12-17", now: NOW };
  const row = { customer_id: "c1", category_id: "1", category_name: null, last_order_at: ago(5), orders_all: 1, revenue_all: 60, orders_window: 1, revenue_window: 60 };
  const recs = buildCategoryRecords(
    [row, { ...row, category_id: "2", last_order_at: ago(3) }, { ...row, customer_id: "generico" }],
    () => "Camisetas", new Map([["c1", "Ana"]]), b, ctx,
  );
  assertEquals(recs.length, 1);
  assertEquals([recs[0].orders_count, recs[0].revenue_total, recs[0].f_score, recs[0].m_score, recs[0].segment_name], [2, 120, 2, 3, PF]);
});

// ---------- histórico e movimento ----------

Deno.test("movimento: comprou = subiu; o tempo passou = caiu; base histórica com nome próprio", () => {
  const before = new Map<string, PrevCustomer>([
    ["a", { segment: N, orders: 1, inWindow: true }],
    ["b", { segment: C, orders: 4, inWindow: true }],
    ["c", { segment: L, orders: 1, inWindow: false }],
    ["d", { segment: L, orders: 1, inWindow: true }],
    ["e", { segment: F, orders: 3, inWindow: true }],
  ]);
  const rec = (id: string, seg: string, orders: number, inWindow = true) => ({
    customer_id: id, segment_name: seg, in_window: inWindow, orders_count: orders, revenue_total: 100, orders_in_window: orders, revenue_in_window: 100,
  });
  const ch = diffSegments([rec("a", PF, 2), rec("b", F, 4), rec("c", P, 2), rec("d", L, 1, false), rec("e", F, 3), rec("novo", N, 1)], before);
  const by = Object.fromEntries(ch.map((c) => [c.customer_id, `${c.from_segment}>${c.to_segment}:${c.direction}`]));
  assertEquals(by, {
    a: `${N}>${PF}:up`, b: `${C}>${F}:down`, c: `Base histórica>${P}:up`, d: `${L}>Base histórica:down`,
  });
});

Deno.test("histórico diário: base histórica só na linha 'Base histórica', nunca em Perdidos", () => {
  const rows = historyRows([
    { customer_id: "a", segment_name: L, in_window: true, orders_count: 1, revenue_total: 100, orders_in_window: 1, revenue_in_window: 100 },
    { customer_id: "b", segment_name: L, in_window: false, orders_count: 2, revenue_total: 300, orders_in_window: 0, revenue_in_window: 0 },
    { customer_id: "c", segment_name: C, in_window: true, orders_count: 9, revenue_total: 900, orders_in_window: 3, revenue_in_window: 400 },
  ]);
  const by = Object.fromEntries(rows.map((r) => [r.segment_name, [r.customers, r.repeat_customers, r.revenue]]));
  assertEquals(by, { [L]: [1, 0, 100], "Base histórica": [1, 1, 300], [C]: [1, 1, 400] });
});

// ---------- régua efetiva / versão ----------

const cycle = { p50: 92, p75: 186, sample: 500 };
const settings = (p: Partial<RfmSettings> = {}): RfmSettings => ({ ...DEFAULT_SETTINGS, ...p });

Deno.test("régua efetiva: 1º cálculo muda a versão (não conta movimento) e grava o dia", () => {
  const d = buildEffective({ settings: settings(), cycle, activeRevenues: [100, 200], now: NOW, windowStartDate: windowStart(NOW, 24) });
  assertEquals([d.versionChanged, d.bumpedVersion, d.effective.rules_version], [true, false, 2]);
  assertEquals(d.effective.bounds.recency, [46, 92, 186, 365]);
  assertEquals([d.effective.recency_source, d.effective.cycle_days, d.effective.cycle_sample], ["auto", 92, 500]);
  assertEquals([d.effective.window_start, d.effective.rules_changed_on], ["2024-12-17", "2026-12-17"]);
});

Deno.test("régua efetiva: congelada no mês; virada do mês com régua diferente sobe a versão; lojista mudou = versão nova", () => {
  const first = buildEffective({ settings: settings(), cycle, activeRevenues: [100, 200, 300], now: new Date("2026-12-02T12:00:00Z"), windowStartDate: NOW });
  const s = settings({ effective: first.effective });
  const same = buildEffective({ settings: s, cycle: { p50: 10, p75: 20, sample: 500 }, activeRevenues: [1, 2], now: NOW, windowStartDate: NOW });
  assertEquals([same.versionChanged, same.effective.bounds.recency], [false, [46, 92, 186, 365]]);
  assertEquals(same.effective.rules_changed_on, "2026-12-02");
  const jan = new Date("2027-01-02T12:00:00Z");
  const moved = buildEffective({ settings: s, cycle: { p50: 60, p75: 120, sample: 500 }, activeRevenues: [100, 200, 300], now: jan, windowStartDate: jan });
  assertEquals([moved.versionChanged, moved.bumpedVersion, moved.effective.rules_version], [true, true, 3]);
  const stable = buildEffective({ settings: s, cycle, activeRevenues: [100, 200, 300], now: jan, windowStartDate: jan });
  assertEquals([stable.versionChanged, stable.bumpedVersion], [false, false]);
  const saved = buildEffective({ settings: settings({ effective: first.effective, rules_version: 3, recency_mode: "rapido" }), cycle, activeRevenues: [1], now: NOW, windowStartDate: NOW });
  assertEquals([saved.versionChanged, saved.bumpedVersion, saved.effective.rules_version, saved.effective.recency_source], [true, false, 3, "preset"]);
});

// ---------- alertas ----------

Deno.test("alertas: Campeões perto do corte, melhores que esfriaram, queda de recompra e somas do mês", () => {
  const r = (seg: string, days: number, orders = 3) => ({ segment_name: seg, in_window: true, recency_days: days, orders_in_window: orders });
  const records = [r(C, 86), r(C, 92), r(C, 93), r(C, 40), r(F, 180), r(N, 10, 1)];
  assertEquals(coolingCount(records, C, 92), 2);
  const specs = buildDailyAlerts({
    records, recency: [46, 92, 186, 365],
    changesToday: [{ customer_id: "x", from_segment: C, to_segment: NP, revenue_total: 10, direction: "down" }],
    prev: { date: "2026-12-16", activeTotal: 10, activeRepeat: 10 }, month: "2026-12",
  });
  const types = specs.map((s) => `${s.alert_type}:${s.key}`);
  assertEquals(types, ["best_cooling:Campeões", "best_cooling:Fiéis", "best_lost:all", "repurchase_drop:all"]);
  assert(specs[0].title.startsWith("2 clientes de Campeões completam 92 dias"));
  assertEquals(buildMonthlyAlerts(2, 1, "2026-12").map((s) => s.alert_type), ["reactivated"]);
  assertEquals(buildMonthlyAlerts(3, 0, "2026-12").map((s) => s.alert_type), ["new_not_returning"]);
  assertEquals([periodStart("week", "2026-12-17"), periodStart("month", "2026-12-17")], ["2026-12-11", "2026-12-01"]);
});

Deno.test('categoria da LI: nome em código usa o endereço da categoria', async () => {
  const { liCategoryName } = await import('../rfm-calculator/rfm-fetch.ts')
  assertEquals(liCategoryName('23131', 'https://www.usechronic.com.br/camisetas-streetwear-chronic'), 'Camisetas Streetwear Chronic')
  assertEquals(liCategoryName('000', 'https://loja.com.br/camisetas-plus-size/'), 'Camisetas Plus Size')
  assertEquals(liCategoryName('Bonés', 'https://loja.com.br/chronic-bones'), 'Bonés')
  assertEquals(liCategoryName('003', null), '003')
  assertEquals(liCategoryName('001', 'https://www.usechronic.com.br/08'), 'Categoria sem nome (08)')
  assertEquals(liCategoryName('', null), null)
})

Deno.test('lucro por cliente: lê o jsonb e grava só quem está na matriz', async () => {
  const { buildProfitRows, parseProfitMetrics } = await import('../rfm-calculator/rfm-profit.ts')
  const metrics = parseProfitMetrics([
    { customer_id: 'a', profit: 120.456, missing: 0 },
    { customer_id: 'b', profit: '-15.5', missing: 2 },
    { customer_id: 'generico', profit: 999, missing: 0 },
    { customer_id: null, profit: 10 },
    { customer_id: 'c', profit: 'x' },
    'lixo',
  ])
  assertEquals(metrics.map((m) => m.customer_id), ['a', 'b', 'generico'])
  assertEquals(metrics[1], { customer_id: 'b', profit: -15.5, missing: 2 })
  assertEquals(parseProfitMetrics(null), [])

  const ctx = { tenantId: 't1', integrationId: 'i1', sourceType: 'loja_integrada', referenceDate: '2026-12-17', now: new Date('2026-12-17T12:00:00Z') }
  const rows = buildProfitRows(metrics, new Set(['a', 'b']), ctx, '2026-12-17T12:00:00.000Z')
  assertEquals(rows.length, 2) // o cliente genérico (fora da matriz) não entra
  assertEquals(rows[0], {
    integration_id: 'i1', tenant_id: 't1', customer_id: 'a', profit_in_window: 120.46, orders_missing_cost: 0,
    updated_at: '2026-12-17T12:00:00.000Z',
  })
  assertEquals(rows[1].profit_in_window, -15.5) // prejuízo fica negativo
})
