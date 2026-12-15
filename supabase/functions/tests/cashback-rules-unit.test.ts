import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildCashbackSpec, cashbackBase, creditFor, earliestIso, extraTemplateVars, isDeliveredStatus, isReversedStatus, minOrderFor, releaseAtFor } from "../_shared/cashback-rules.ts";
import { buildLiCouponPayload } from "../_shared/li-coupons.ts";

const cfg = { discount_percentage: 10, max_cart_percent: 30, min_order_mode: "multiple", min_order_value: 10, personal_coupon: true, cumulative: true };

Deno.test("base: produtos menos desconto, sem frete (pedido 9922 real)", () => {
  assertEquals(cashbackBase({ total: 71.38, subtotal: 54.9, discount: 3.84, shipping: 20.32 }, true), 51.06);
  assertEquals(cashbackBase({ total: 71.38, subtotal: 54.9, discount: 3.84, shipping: 20.32 }, false), 71.38);
});
Deno.test("base: sem subtotal usa total - frete", () => {
  assertEquals(cashbackBase({ total: 100, shipping: 20 }, true), 80);
});
Deno.test("crédito: 10% de R$ 899,90 = R$ 89,99 e respeita teto e mínimo", () => {
  assertEquals(creditFor(899.9, cfg), 89.99);
  assertEquals(creditFor(899.9, { ...cfg, max_discount_value: 50 }), 50);
  assertEquals(creditFor(100, { ...cfg, min_credit_value: 20 }), 0);
  assertEquals(creditFor(300, { ...cfg, min_credit_value: 20 }), 30);
});
Deno.test("pedido mínimo: sem, fixo e múltiplo do crédito", () => {
  assertEquals(minOrderFor(89.9, { ...cfg, min_order_mode: "none" }), null);
  assertEquals(minOrderFor(89.9, { ...cfg, min_order_mode: "fixed", min_order_value: 250 }), 250);
  assertEquals(minOrderFor(89.9, cfg), 899);
});
Deno.test("cupom: percentual com teto no crédito, pessoal e cumulativo", () => {
  const spec = buildCashbackSpec(cfg, 89.9, { validade: "2026-12-25", descricao: "Cashback", liCustomerId: "62665317" });
  assertEquals([spec.tipo, spec.valor, spec.limiteDesconto, spec.valorMinimo, spec.cumulativo, spec.clientes], ["porcentagem", 30, 89.9, 899, true, [62665317]]);
  const p = buildLiCouponPayload({ ...spec, codigo: "abc12" });
  assertEquals([p.tipo, p.valor, p.limite_desconto, p.valor_minimo, p.condicao_cliente, p.clientes], ["porcentagem", "30.00", "89.90", "899.00", "clientes_selecionados", ["62665317"]]);
});
Deno.test("cupom: sem percentual máximo continua valor fixo (modo antigo) e sem cliente vira todos", () => {
  const spec = buildCashbackSpec({ ...cfg, max_cart_percent: null, min_order_mode: "none", personal_coupon: false }, 40, { validade: "2026-12-25", descricao: "x", liCustomerId: "1" });
  const p = buildLiCouponPayload({ ...spec, codigo: "abc12" });
  assertEquals([p.tipo, p.valor, p.limite_desconto, p.valor_minimo, p.condicao_cliente], ["fixo", "40.00", undefined, undefined, "todos_clientes"]);
});
Deno.test("textos e status revertidos", () => {
  assertEquals(extraTemplateVars(cfg, 89.9), { percentual_max: "30%", pedido_minimo: "R$ 899,00" });
  for (const s of ["Pedido Cancelado", "Pagamento devolvido", "Pagamento em chargeback", "Pagamento devolvido - sem retorno de item"]) assertEquals(isReversedStatus(s), true);
  for (const s of ["Pedido Pago", "Pedido Enviado", "Pedido Entregue", null]) assertEquals(isReversedStatus(s), false);
});
Deno.test("liberação: carência conta da data da compra, nunca antes de agora", () => {
  const day = 86_400_000;
  const now = Date.parse("2026-12-09T15:00:00Z");
  // comprou há 2 dias, carência 7 -> libera 5 dias à frente (não 7 a partir do status de hoje)
  assertEquals(releaseAtFor("2026-12-07T15:00:00Z", 7, now), now + 5 * day);
  // comprou há 29 dias (ficou parado em "Enviado"), carência 7 -> libera agora
  assertEquals(releaseAtFor("2026-11-10T15:00:00Z", 7, now), now);
  // carência 0 -> agora; sem data da compra -> conta de agora; carência negativa vira 0
  assertEquals(releaseAtFor("2026-12-09T10:00:00Z", 0, now), now);
  assertEquals(releaseAtFor(null, 7, now), now + 7 * day);
  assertEquals(releaseAtFor("data ruim", 7, now), now + 7 * day);
  assertEquals(releaseAtFor("2026-12-07T15:00:00Z", -3, now), now);
});
Deno.test("entrega: cupom só depois de o pedido chegar ao cliente", () => {
  for (const s of ["Pedido Entregue", "pedido entregue", "Pedido Retirado"]) assertEquals(isDeliveredStatus(s), true);
  for (const s of ["Pedido Pago", "Pedido Enviado", "Pronto para retirada", "Pedido não entregue", "Não foi entregue", "Pedido Cancelado", "Entregue - devolvido", null, undefined, ""]) assertEquals(isDeliveredStatus(s), false);
});
Deno.test("espera da entrega: 3 h nos primeiros 15 dias da compra, depois 1 vez por dia", async () => {
  const { nextDeliveryCheck } = await import("../_shared/cashback-credit.ts");
  const h = 3_600_000, now = Date.parse("2026-12-15T15:00:00Z");
  assertEquals(nextDeliveryCheck("2026-12-08T15:00:00Z", now), now + 3 * h);
  assertEquals(nextDeliveryCheck("2026-11-15T15:00:00Z", now), now + 24 * h);
  assertEquals(nextDeliveryCheck(null, now), now + 3 * h);
});

Deno.test("carência da entrega: a data mais cedo entre etiqueta e status da loja", () => {
  // etiqueta do Melhor Envio entregue antes de a loja mudar o status: vale a etiqueta
  assertEquals(earliestIso(["2026-12-14T21:22:00Z", "2026-12-13T16:18:00Z"]), "2026-12-13T16:18:00.000Z");
  assertEquals(earliestIso([null, undefined, "data ruim", "2026-12-15T13:21:00Z"]), "2026-12-15T13:21:00.000Z");
  assertEquals(earliestIso([]), null);
  assertEquals(earliestIso([null, "x"]), null);
  // entregue em 13/12, carência 7 -> libera em 20/12 (não 7 dias depois da compra em 09/12)
  const now = Date.parse("2026-12-15T18:00:00Z");
  assertEquals(new Date(releaseAtFor("2026-12-13T16:18:00Z", 7, now)).toISOString(), "2026-12-20T16:18:00.000Z");
});
