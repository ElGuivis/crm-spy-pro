// Proteção do número de WhatsApp (17/12/2026): tipo de cada mensagem e o catálogo em recuperação.
// As regras do banco (limites, recuperação, gatilho) foram testadas na migration 20261217000006 em transação com ROLLBACK.
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { abandonmentKind, claimWhatsAppSlot, queueMessageKind, type WaSendKind } from "../_shared/whatsapp-pace.ts";
import { catalogWaitMs, CATALOG_GAP_MS, CATALOG_GAP_WARM_MS } from "../whatsapp-send-catalog/pace.ts";

Deno.test("queueMessageKind: aviso de pedido é transacional, lembrete de pedido/cashback é lembrete, resto é promoção", () => {
  assertEquals(queueMessageKind("order_notification", "primary"), "transactional");
  assertEquals(queueMessageKind("order_notification", undefined), "transactional");
  assertEquals(queueMessageKind("order_notification", "followup"), "reminder");
  assertEquals(queueMessageKind("cashback", null), "transactional");
  assertEquals(queueMessageKind("cashback_reminder", null), "reminder");
  assertEquals(queueMessageKind("algo_novo", null), "promo");
  assertEquals(queueMessageKind(null, null), "promo");
});

Deno.test("abandonmentKind: carrinho e pedido são lembrete; navegação e boas-vindas são promoção", () => {
  assertEquals(abandonmentKind("cart"), "reminder");
  assertEquals(abandonmentKind("order"), "reminder");
  assertEquals(abandonmentKind("browse"), "promo");
  assertEquals(abandonmentKind("welcome"), "promo");
});

Deno.test("claimWhatsAppSlot: manda o tipo para o banco; erro = espera; sem número = livre", async () => {
  const calls: { p_instance: string; p_kind: WaSendKind }[] = [];
  const ok = { rpc: (_fn: string, args: { p_instance: string; p_kind: WaSendKind }) => { calls.push(args); return Promise.resolve({ data: true, error: null }); } };
  assertEquals(await claimWhatsAppSlot(ok, "UseChronic", "promo"), true);
  assertEquals(calls, [{ p_instance: "UseChronic", p_kind: "promo" }]);
  const fail = { rpc: () => Promise.resolve({ data: null, error: { message: "x" } }) };
  assertEquals(await claimWhatsAppSlot(fail, "UseChronic", "transactional"), false);
  assertEquals(await claimWhatsAppSlot(fail, null, "promo"), true);
});

Deno.test("catálogo: em recuperação depois de uma queda usa o intervalo maior (como no aquecimento)", () => {
  const now = Date.UTC(2026, 11, 18, 14);
  const iso = (ms: number) => new Date(ms).toISOString();
  const base = { next_slot_at: null, last_sent_at: iso(now), warm_until: null };
  assertEquals(catalogWaitMs(base, now), CATALOG_GAP_MS);
  assertEquals(catalogWaitMs({ ...base, recovery_until: iso(now + 3600_000) }, now), CATALOG_GAP_WARM_MS);
  assertEquals(catalogWaitMs({ ...base, recovery_until: iso(now - 1000) }, now), CATALOG_GAP_MS);
});
