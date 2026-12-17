import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  envialiErrorMessage, isAllowedMeFileUrl, isValidLabelId, looksLikePdf, mapEnvialiPostage, mapMeOrder, sortLabels,
} from "../shipping-labels/labels.ts";

const INTEG = "be7cd06d-da27-47af-b632-84f5aece5d92";

Deno.test("Enviali: postagem paga vira etiqueta imprimível com DACE em A4", () => {
  const l = mapEnvialiPostage({
    postage: { id: 2248157, status: "billed", service_name: "SEDEX", tracking_code: "AA1BR", date_time: "2026-12-17T17:43:22Z", expires_at: "2026-12-31T00:00:00Z" },
    order: { code: "10051" },
    recipient: { name: " Fulano ", address: { city: "Cuiabá", state: "mt" } },
  }, INTEG, "Use Chronic")!;
  assertEquals(l.id, "2248157");
  assertEquals(l.orderNumber, "10051");
  assertEquals(l.recipient, "Fulano");
  assertEquals(l.city, "Cuiabá/MT");
  assertEquals(l.canPrint, true);
  assertEquals(l.needsDace, true);
  assertEquals(l.daceFormat, "a4");
});

Deno.test("Enviali: postada não imprime e id estranho é descartado", () => {
  assertEquals(mapEnvialiPostage({ postage: { id: 1, status: "posted" } }, INTEG, "x")!.canPrint, false);
  assertEquals(mapEnvialiPostage({ postage: { id: "1;drop" } }, INTEG, "x"), null);
  assertEquals(mapEnvialiPostage(null, INTEG, "x"), null);
});

Deno.test("Melhor Envio: pedido pago com etiqueta gerada, nº da loja pela tag, DACE resumida", () => {
  const l = mapMeOrder({
    id: "a3679842-0900-4abc-8def-1234567890ab", status: "released", generated_at: "2026-12-07 15:01:57",
    tags: [{ tag: "printed", url: "x" }, { tag: "9988", url: "https://app.lojaintegrada.com.br/painel/pedido/9988" }],
    to: { name: "Amanda", city: "Pelotas", state_abbr: "RS" }, service: { name: ".Package", company: { name: "Jadlog" } },
    non_commercial: true, dce: { key: "x" }, created_at: "2026-12-07 14:00:00",
  }, INTEG, "ME")!;
  assertEquals(l.orderNumber, "9988");
  assertEquals(l.service, "Jadlog .Package");
  assertEquals(l.canPrint, true);
  assertEquals(l.needsDace, true);
  assertEquals(l.daceFormat, "label");
});

Deno.test("Melhor Envio: sem gerar não imprime; postado/cancelado/entregue some; NF-e não pede DACE", () => {
  const base = { id: "a3679842-0900-4abc-8def-1234567890ab", status: "released" };
  const notGen = mapMeOrder(base, INTEG, "ME")!;
  assertEquals(notGen.canPrint, false);
  assert(notGen.note?.includes("Gere a etiqueta"));
  assertEquals(mapMeOrder({ ...base, status: "posted" }, INTEG, "ME"), null);
  assertEquals(mapMeOrder({ ...base, status: "delivered" }, INTEG, "ME"), null);
  assertEquals(mapMeOrder({ ...base, posted_at: "2026-12-01" }, INTEG, "ME"), null);
  assertEquals(mapMeOrder({ ...base, generated_at: "x", non_commercial: false, invoice: { key: "1" } }, INTEG, "ME")!.needsDace, false);
  assertEquals(mapMeOrder({ ...base, id: "../../x" }, INTEG, "ME"), null);
});

Deno.test("ordem: imprimíveis primeiro, depois as mais novas", () => {
  const mk = (id: string, canPrint: boolean, createdAt: string) =>
    ({ ...mapEnvialiPostage({ postage: { id, status: "billed" } }, INTEG, "x")!, canPrint, createdAt });
  const out = sortLabels([mk("1", false, "2026-12-17"), mk("2", true, "2026-12-10"), mk("3", true, "2026-12-15")]);
  assertEquals(out.map((l) => l.id), ["3", "2", "1"]);
});

Deno.test("validações: id por plataforma, PDF, link do ME e erro do Enviali", () => {
  assert(isValidLabelId("enviali", "2248157"));
  assert(!isValidLabelId("enviali", "a3679842-0900-4abc-8def-1234567890ab"));
  assert(isValidLabelId("melhor_envio", "a3679842-0900-4abc-8def-1234567890ab"));
  assert(!isValidLabelId("melhor_envio", "123"));
  assert(looksLikePdf(new TextEncoder().encode("%PDF-1.4\n...")));
  assert(!looksLikePdf(new TextEncoder().encode('{"title":"x"}')));
  assert(isAllowedMeFileUrl("https://me-0047-prod.s3.amazonaws.com/pdf/a.pdf?X-Amz=1"));
  assert(!isAllowedMeFileUrl("http://me-0047-prod.s3.amazonaws.com/pdf/a.pdf"));
  assert(!isAllowedMeFileUrl("https://169.254.169.254/latest"));
  assert(!isAllowedMeFileUrl("https://evil.com/amazonaws.com"));
  assert(envialiErrorMessage(400, '{"title":"InvalidPostageStatus","code":3}').includes("já foi postada"));
  assert(envialiErrorMessage(400, '{"title":"PostageExpired"}').includes("venceu"));
  assert(envialiErrorMessage(500, "boom").includes("500"));
});
