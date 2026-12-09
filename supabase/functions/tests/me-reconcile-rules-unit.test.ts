import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { boxTrackingCodes, liStatusFor, shouldAdvance, statusByTrackingCode } from "../me-job-processor/reconcile-rules.ts";

Deno.test("só avança: postado -> Enviado, entregue -> Entregue; nunca volta nem mexe em cancelado", () => {
  assertEquals(shouldAdvance("Pedido Enviado", "delivered"), true);
  assertEquals(shouldAdvance("Pedido em separação", "delivered"), true);
  assertEquals(shouldAdvance("Pedido Pago", "posted"), true);
  assertEquals(shouldAdvance("Pedido Enviado", "posted"), false);
  assertEquals(shouldAdvance("Pedido Entregue", "posted"), false);
  assertEquals(shouldAdvance("Pedido Entregue", "delivered"), false);
  assertEquals(shouldAdvance("Pedido Cancelado", "delivered"), false);
  assertEquals(shouldAdvance(null, "delivered"), false);
  assertEquals([liStatusFor("posted"), liStatusFor("delivered")], ["Pedido Enviado", "Pedido Entregue"]);
});

Deno.test("rastreios da caixa: etiqueta + o que a loja gravou no pedido ligado, sem vazios nem repetidos", () => {
  assertEquals(boxTrackingCodes("18244700251816", "ME262FWF5E5BR", null, " ", "18244700251816"), ["18244700251816", "ME262FWF5E5BR"]);
  assertEquals(boxTrackingCodes("abc", undefined), []);
});

Deno.test("casos reais de 09/12: 9926 na caixa do 9922 (código ME) e 9954 na do 9955 (código da transportadora)", () => {
  const ship = [
    { status: "delivered", tracking_code: "18244700251816", li_order_id: "o9922" },
    { status: "delivered", tracking_code: "888031091501886", li_order_id: "o9955" },
    { status: "posted", tracking_code: "LGI-ME262H45AH9BR", li_order_id: "o9970" },
    { status: "pending", tracking_code: "IGNORADO123", li_order_id: "oX" },
  ];
  const lojaRastreio = new Map<string, string | null>([["o9922", "ME262FWF5E5BR"], ["o9955", "ME262GRIQB0BR"], ["o9970", "ME262H45AH9BR"]]);
  const m = statusByTrackingCode(ship, lojaRastreio);
  assertEquals(m.get("ME262FWF5E5BR"), "delivered");     // 9926 grava o código ME do 9922
  assertEquals(m.get("888031091501886"), "delivered");   // 9954 grava o código da transportadora do 9955
  assertEquals(m.get("ME262H45AH9BR"), "posted");
  assertEquals(m.has("IGNORADO123"), false);
});

Deno.test("mesmo rastreio em duas etiquetas: entregue vence postado", () => {
  const m = statusByTrackingCode([
    { status: "delivered", tracking_code: "888000000000001", li_order_id: null },
    { status: "posted", tracking_code: "888000000000001", li_order_id: null },
  ], new Map());
  assertEquals(m.get("888000000000001"), "delivered");
});
