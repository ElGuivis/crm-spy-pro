import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { decide, isNotConcludedStatus, isSaleStatus, phoneForms } from "../message-queue-processor/superseded.ts";

const min = 60_000;
const t0 = Date.parse("2026-12-10T15:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();

Deno.test("aviso de não concluído: espera 15 min do pedido", () => {
  assertEquals(decide({ created_at_remote: iso(t0) }, [], t0 + 5 * min), { deferUntil: t0 + 15 * min });
  assertEquals(decide({ created_at_remote: iso(t0) }, [], t0 + 16 * min), null);
});

Deno.test("cartão recusado e pago em seguida (9964 -> 9965): não avisa", () => {
  const v = decide({ created_at_remote: iso(t0) }, [{ order_number: "9965", status_name: "Pedido Pago", created_at_remote: iso(t0 + 4 * min) }], t0 + 20 * min);
  assertEquals(v, { cancel: "Cliente fez outro pedido depois deste (#9965)" });
});

Deno.test("3 tentativas recusadas (10027-10029): só a última recebe", () => {
  const others = (n: string, d: number) => ({ order_number: n, status_name: "Pedido Cancelado", created_at_remote: iso(t0 + d * min) });
  assertEquals("cancel" in (decide({ created_at_remote: iso(t0) }, [others("10028", 2), others("10029", 5)], t0 + 30 * min) ?? {}), true);
  assertEquals(decide({ created_at_remote: iso(t0 + 5 * min) }, [others("10027", 0), others("10028", 2)], t0 + 30 * min), null);
});

Deno.test("pedido pago ANTES deste (até 2 dias) também barra; cancelado antes não", () => {
  assertEquals(decide({ created_at_remote: iso(t0) }, [{ order_number: "1", status_name: "Pedido Enviado", created_at_remote: iso(t0 - 60 * min) }], t0 + 20 * min), { cancel: "Cliente já tem pedido pago (#1)" });
  assertEquals(decide({ created_at_remote: iso(t0) }, [{ order_number: "2", status_name: "Pedido Cancelado", created_at_remote: iso(t0 - 60 * min) }], t0 + 20 * min), null);
});

Deno.test("classificação de status", () => {
  for (const s of ["Pedido Cancelado", "Aguardando pagamento", "Pagamento recusado", "Pagamento não aprovado"]) assertEquals(isNotConcludedStatus(s), true);
  for (const s of ["Pedido Pago", "Pedido Enviado", "Pagamento em análise", "Pedido Entregue"]) assertEquals(isNotConcludedStatus(s), false);
  for (const s of ["Pedido Pago", "Pedido Enviado", "Pedido Entregue", "Em separação"]) assertEquals(isSaleStatus(s), true);
  for (const s of ["Pedido Cancelado", "Aguardando pagamento", "Pagamento em análise", "Pagamento em chargeback", null]) assertEquals(isSaleStatus(s), false);
});

Deno.test("telefone da loja (11 dígitos sem 55) gera as formas com 55 e sem o 9", () => {
  const f = new Set(phoneForms("75983404085"));
  for (const v of ["75983404085", "5575983404085", "557583404085", "7583404085"]) assertEquals(f.has(v), true);
});
