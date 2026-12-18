/**
 * Melhorias da Matriz RFM (18/12/2026): 2ª compra só em OUTRO dia (Brasília), limpeza com 0 clientes,
 * recálculo só de dono/admin e direção up/down.
 * Rodar: deno test --no-check --allow-read --allow-env supabase/functions/tests/rfm-melhorias.test.ts
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { isLaterBrtDay, repurchaseCycle } from "../rfm-calculator/rfm-bounds.ts";
import { canTriggerRfm, clearIntegrationRfm, RFM_CURRENT_TABLES } from "../rfm-calculator/rfm-clear.ts";
import { changeDirection } from "../rfm-calculator/rfm-segments.ts";
import { diffSegments, type HistoryRecord, type PrevCustomer } from "../rfm-calculator/rfm-history.ts";

const DAY = 86_400_000;
const NOW = new Date("2026-12-18T12:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * DAY).toISOString();

Deno.test("2ª compra: mesmo dia de Brasília não conta, dia seguinte conta (mesmo com menos de 24 h)", () => {
  // 10:00 e 20:00 BRT do mesmo dia (13:00Z e 23:00Z)
  assertEquals(isLaterBrtDay("2026-01-10T13:00:00Z", "2026-01-10T23:00:00Z"), false);
  // 23:00 BRT do dia 10 (02:00Z do dia 11) e 01:00 BRT do dia 11 (04:00Z): 2 h depois, mas OUTRO dia -> conta
  assertEquals(isLaterBrtDay("2026-01-11T02:00:00Z", "2026-01-11T04:00:00Z"), true);
  // 08:00 e 20:30 BRT do mesmo dia (11:00Z e 23:30Z) -> não conta
  assertEquals(isLaterBrtDay("2026-01-10T11:00:00Z", "2026-01-10T23:30:00Z"), false);
  // 25 h depois sempre é outro dia
  assertEquals(isLaterBrtDay("2026-01-10T13:00:00Z", "2026-01-11T14:00:00Z"), true);
  assertEquals(isLaterBrtDay("lixo", "2026-01-11T14:00:00Z"), false);
});

Deno.test("ciclo de recompra ignora 'segunda compra' no mesmo dia", () => {
  const first = ago(400);
  const sameDay = new Date(Date.parse(first) + 3_600_000).toISOString(); // 1 h depois, mesmo dia BRT na maioria dos horários
  const base = [
    { first_order_at: ago(400), second_order_at: ago(300) },
    { first_order_at: ago(500), second_order_at: ago(480) },
  ];
  const withSame = repurchaseCycle([...base, { first_order_at: first, second_order_at: sameDay }], NOW.getTime());
  // o par do mesmo dia só some quando 1 h não cruza a meia-noite de Brasília; aqui o horário é 12:00Z = 09:00 BRT
  assertEquals(withSame.sample, 2);
  assertEquals(withSame.p50, repurchaseCycle(base, NOW.getTime()).p50);
});

Deno.test("direção: comprou de novo = up; o tempo levou = down", () => {
  assertEquals(changeDirection(2, 3), "up");
  assertEquals(changeDirection(2, 2), "down");
  assertEquals(changeDirection(3, 2), "down");
  const rec = (orders: number, seg: string): HistoryRecord => ({
    customer_id: "c1", segment_name: seg, in_window: true, orders_count: orders, revenue_total: 100, orders_in_window: orders, revenue_in_window: 100,
  });
  const before = new Map<string, PrevCustomer>([["c1", { segment: "Em Risco", orders: 2, inWindow: true }]]);
  assertEquals(diffSegments([rec(3, "Fiéis")], before)[0].direction, "up");
  assertEquals(diffSegments([rec(2, "Hibernando")], before)[0].direction, "down");
});

/** Cliente falso: guarda as chamadas delete().eq(). */
function fakeDb(failTable?: string) {
  const calls: { table: string; col: string; val: string }[] = [];
  const rpcs: { fn: string; args: Record<string, unknown> }[] = [];
  const client = {
    from: (table: string) => ({
      delete: () => ({
        eq: (col: string, val: string) => {
          calls.push({ table, col, val });
          return Promise.resolve({ error: table === failTable ? { message: "boom" } : null });
        },
      }),
    }),
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcs.push({ fn, args });
      return Promise.resolve({ data: args._user_id === "admin", error: null });
    },
  };
  return { client: client as never, calls, rpcs };
}

Deno.test("base vazia: limpa snapshots, categorias e lucro da integração", async () => {
  const { client, calls } = fakeDb();
  const failed = await clearIntegrationRfm(client, "int-1");
  assertEquals(failed, []);
  assertEquals(calls.map((c) => c.table), [...RFM_CURRENT_TABLES]);
  assert(calls.every((c) => c.col === "integration_id" && c.val === "int-1"));
});

Deno.test("base vazia: devolve a tabela que falhou e segue com as outras", async () => {
  const { client, calls } = fakeDb("customer_rfm_category_snapshots");
  const failed = await clearIntegrationRfm(client, "int-1");
  assertEquals(failed.length, 1);
  assert(failed[0].startsWith("customer_rfm_category_snapshots"));
  assertEquals(calls.length, 3);
});

Deno.test("recálculo: interno passa; usuário só se for dono/admin", async () => {
  const { client, rpcs } = fakeDb();
  assertEquals(await canTriggerRfm(client, { isInternal: true }, "t1"), true);
  assertEquals(rpcs.length, 0);
  assertEquals(await canTriggerRfm(client, { isInternal: false, userId: "admin" }, "t1"), true);
  assertEquals(await canTriggerRfm(client, { isInternal: false, userId: "membro" }, "t1"), false);
  assertEquals(await canTriggerRfm(client, { isInternal: false }, "t1"), false);
  assertEquals(rpcs[0].fn, "is_tenant_admin");
});
