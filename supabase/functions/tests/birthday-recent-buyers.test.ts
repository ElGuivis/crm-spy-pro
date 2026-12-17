// Régua do aniversário por WhatsApp (17/12/2026): só quem comprou nos últimos N meses.
// A consulta do banco (birthday_recent_buyers) foi testada na migration 20261217000007 em transação com ROLLBACK.
import { assertEquals, assertRejects } from "https://deno.land/std@0.224.0/assert/mod.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { buyersSince, markBuyers, recentBuyerFlags } from "../birthday-processor/recent-buyers.ts";

Deno.test("buyersSince: N meses antes (mês civil)", () => {
  const now = new Date("2026-12-17T15:00:00Z");
  assertEquals(buyersSince(24, now).toISOString(), "2024-12-17T15:00:00.000Z");
  assertEquals(buyersSince(6, now).toISOString(), "2026-06-17T15:00:00.000Z");
});

Deno.test("markBuyers: casa por cliente da loja, do Bling ou e-mail (sem caixa/espaço)", () => {
  const refs = [
    { liRowId: "a", email: "x@x.com" },
    { liRowId: "b", email: " Fulano@Mail.com " },
    { blingId: 77, email: null },
    { liRowId: "c", email: "" },
    { email: null },
  ];
  const rows = [
    { kind: "li", ref: "a" },
    { kind: "email", ref: "fulano@mail.com" },
    { kind: "bling", ref: "77" },
    { kind: "email", ref: "" },
  ];
  assertEquals(markBuyers(refs, rows), [true, true, true, false, false]);
});

type RpcCall = { fn: string; args: Record<string, unknown> };
function fakeSupabase(result: { data?: unknown; error?: { message: string } | null }, calls: RpcCall[]) {
  return {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
    },
  } as unknown as SupabaseClient;
}

Deno.test("recentBuyerFlags: sem régua (null) não consulta e todos seguem", async () => {
  const calls: RpcCall[] = [];
  const flags = await recentBuyerFlags(fakeSupabase({ data: [] }, calls), "t", null, [{ liRowId: "a" }]);
  assertEquals(flags, null);
  assertEquals(calls.length, 0);
});

Deno.test("recentBuyerFlags: manda ids/e-mails sem repetir e marca quem comprou", async () => {
  const calls: RpcCall[] = [];
  const sb = fakeSupabase({ data: [{ kind: "li", ref: "a" }] }, calls);
  const flags = await recentBuyerFlags(sb, "t1", 24, [
    { liRowId: "a", email: "A@x.com" },
    { liRowId: "a", email: "a@x.com" },
    { liRowId: "b", email: "b@x.com" },
  ]);
  assertEquals(flags, [true, true, false]);
  assertEquals(calls[0].fn, "birthday_recent_buyers");
  assertEquals(calls[0].args.p_tenant_id, "t1");
  assertEquals(calls[0].args.p_li_ids, ["a", "b"]);
  assertEquals(calls[0].args.p_emails, ["a@x.com", "b@x.com"]);
  assertEquals(calls[0].args.p_bling_ids, []);
});

Deno.test("recentBuyerFlags: erro na consulta lança (ninguém recebe sem a conferência)", async () => {
  const sb = fakeSupabase({ error: { message: "boom" } }, []);
  await assertRejects(() => recentBuyerFlags(sb, "t", 24, [{ liRowId: "a" }]), Error, "birthday_recent_buyers");
});
