import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildChain, buildRequestedChain, chainExpired, isPartDue, parseChain } from "../li-job-processor/chain.ts";

const NOW = Date.parse("2026-12-04T17:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();
const allOn = (id: string, last: Record<string, string | null> = {}, interval = 5) => ({
  id,
  auto_sync_orders: true, auto_sync_orders_interval: interval, last_sync_orders_at: last.orders ?? null,
  auto_sync_customers: true, auto_sync_customers_interval: interval, last_sync_customers_at: last.customers ?? null,
  auto_sync_products: true, auto_sync_products_interval: interval, last_sync_products_at: last.products ?? null,
  auto_sync_coupons: true, auto_sync_coupons_interval: interval, last_sync_coupons_at: last.coupons ?? null,
});

Deno.test("isPartDue: intervalo de 5 min roda em todo cron mesmo com o horário gravado no fim da etapa", () => {
  // etapa terminou 2,5 min depois do cron anterior → no cron seguinte passaram 2,5 min
  assert(isPartDue(allOn("a", { products: ago(2.5) }), "products", NOW));
  // mas não repete se outra rodada acabou de fazer (menos de 1 min)
  assert(!isPartDue(allOn("a", { products: ago(0.5) }), "products", NOW));
});

Deno.test("isPartDue: intervalos maiores continuam respeitados", () => {
  assert(!isPartDue(allOn("a", { orders: ago(4) }, 10), "orders", NOW));
  assert(isPartDue(allOn("a", { orders: ago(7) }, 10), "orders", NOW));
  assert(!isPartDue(allOn("a", { coupons: ago(50) }, 60), "coupons", NOW));
  assert(isPartDue(allOn("a", { coupons: ago(57) }, 60), "coupons", NOW));
});

Deno.test("isPartDue: desligada nunca roda; sem horário ou horário inválido roda", () => {
  assert(!isPartDue({ ...allOn("a"), auto_sync_coupons: false }, "coupons", NOW));
  assert(isPartDue(allOn("a"), "orders", NOW));
  assert(isPartDue(allOn("a", { orders: "lixo" }), "orders", NOW));
  assert(isPartDue({ ...allOn("a", { orders: ago(5) }), auto_sync_orders_interval: null }, "orders", NOW)); // padrão 5
});

Deno.test("buildChain: pedidos de todas as lojas primeiro, cupons por último; pula o que não venceu", () => {
  const tasks = buildChain([allOn("uc"), allOn("ob", { customers: ago(0.2) })], NOW);
  assertEquals(tasks.map((t) => `${t.part}:${t.integrationId}`), [
    "orders:uc", "orders:ob",
    "customers:uc",
    "products:uc", "products:ob",
    "coupons:uc", "coupons:ob",
  ]);
});

Deno.test("parseChain: aceita só fila válida", () => {
  const ok = parseChain({ chain: [{ integrationId: "x", part: "orders" }], chainStartedAt: NOW });
  assertEquals(ok, { tasks: [{ integrationId: "x", part: "orders" }], startedAt: NOW });
  assertEquals(parseChain({}), null);
  assertEquals(parseChain({ chain: [], chainStartedAt: NOW }), null);
  assertEquals(parseChain({ chain: [{ integrationId: "x", part: "carts" }], chainStartedAt: NOW }), null);
  assertEquals(parseChain({ chain: [{ integrationId: 1, part: "orders" }], chainStartedAt: NOW }), null);
  assertEquals(parseChain({ chain: [{ integrationId: "x", part: "orders" }] }), null);
});

Deno.test("chainExpired: etapa não começa depois de 4 min da rodada", () => {
  const chain = { tasks: [{ integrationId: "x", part: "orders" as const }], startedAt: NOW };
  assert(!chainExpired(chain, NOW + 3.9 * 60_000));
  assert(chainExpired(chain, NOW + 4.1 * 60_000));
});

Deno.test("buildRequestedChain: manual roda tudo pedido (mesmo desligado ou recém-feito), uma etapa por item", () => {
  const off = { ...allOn("a", { orders: ago(0.5) }), auto_sync_coupons: false };
  const all = buildRequestedChain([off], null, true, false, NOW);
  assertEquals(all.map((t) => t.part), ["orders", "customers", "products", "coupons"]);
  assert(all.every((t) => t.force === true && t.updateOnly === undefined));
  const one = buildRequestedChain([off], "products", true, true, NOW);
  assertEquals(one, [{ integrationId: "a", part: "products", force: true, updateOnly: true }]);
  // "só atualizar" vale só para produtos
  assertEquals(buildRequestedChain([off], "orders", true, true, NOW), [{ integrationId: "a", part: "orders", force: true }]);
});

Deno.test("buildRequestedChain: sem manual, só as etapas vencidas e sem forçar", () => {
  const tasks = buildRequestedChain([allOn("a", { orders: ago(0.5), customers: ago(10) })], null, false, false, NOW);
  assertEquals(tasks.map((t) => t.part), ["customers", "products", "coupons"]);
  assert(tasks.every((t) => t.force === undefined));
});

Deno.test("parseChain: leva force e updateOnly adiante só quando são true", () => {
  const c = parseChain({
    chain: [{ integrationId: "a", part: "products", force: true, updateOnly: true }, { integrationId: "b", part: "orders", force: "sim" }],
    chainStartedAt: NOW,
  });
  assertEquals(c?.tasks, [{ integrationId: "a", part: "products", force: true, updateOnly: true }, { integrationId: "b", part: "orders" }]);
});
