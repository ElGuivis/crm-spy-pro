import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  envialiErrorMessage, isAllowedMeFileUrl, isValidLabelId, looksLikePdf, mapEnvialiPostage, mapMeOrder, sortLabels,
} from "../shipping-labels/labels.ts";
import { brtDateTime, formatDaceDocument, isValidDceKey, meDaceData } from "../shipping-labels/dace.ts";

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
  assert(isAllowedMeFileUrl("https://bucket.s3.sa-east-1.amazonaws.com/a.pdf"));
  assert(isAllowedMeFileUrl("https://s3-sa-east-1.amazonaws.com/bucket/a.pdf"));
  assert(!isAllowedMeFileUrl("https://abc.execute-api.us-east-1.amazonaws.com/x"));
  assert(!isAllowedMeFileUrl("https://ec2-1-2-3-4.compute-1.amazonaws.com/x"));
  assert(!isAllowedMeFileUrl("https://me-0047-prod.s3.amazonaws.com:8443/a.pdf"));
  assert(envialiErrorMessage(400, '{"title":"InvalidPostageStatus","code":3}').includes("já foi postada"));
  assert(envialiErrorMessage(400, '{"title":"PostageExpired"}').includes("venceu"));
  assert(envialiErrorMessage(500, "boom").includes("500"));
});

// chave sintética válida (LWSA, série 002, nº 123)
const ME_KEY = "35261202351877001396990020000001231101234560";
const meOrder = (over: Record<string, unknown> = {}) => ({
  id: "a3679842-0900-4abc-8def-1234567890ab", status: "released", generated_at: "2026-12-17 23:47:56",
  service: { name: "Standard", company: { name: "JeT" } }, non_commercial: true,
  from: { name: "Use Chronic", document: "48552915871", company_document: null, address: "Rua Bento da Cruz", location_number: "651", complement: "Casa", district: "Centro", city: "Birigui", state_abbr: "SP" },
  to: { name: "João da Silva", document: "52333317809", address: "Rua Luís Novelleto", location_number: "112", complement: "fundos", district: "Parque Continental", city: "São Paulo", state_abbr: "SP" },
  dce: { full_key: ME_KEY, number: 123, serie: "002", protocol: "3352600152283188", created_at: "2026-12-17T23:47:55.000000Z", env: "1", canceled_at: null },
  ...over,
});

Deno.test("chave da DC-e: dígito verificador e modelo 99", () => {
  assert(isValidDceKey(ME_KEY));
  assert(isValidDceKey("35261237571048000160990010003733951106543211"));
  assert(!isValidDceKey(ME_KEY.slice(0, 43) + "1"));
  assert(!isValidDceKey(ME_KEY.slice(0, 20) + "55" + ME_KEY.slice(22)));
  assert(!isValidDceKey("123"));
});

Deno.test("documento: CPF mascarado (NT 2024.001), CNPJ formatado, resto inválido", () => {
  assertEquals(formatDaceDocument("485.529.158-71"), "485.***.***-71");
  assertEquals(formatDaceDocument("02351877001396"), "02.351.877/0013-96");
  assertEquals(formatDaceDocument("123"), "");
  assertEquals(brtDateTime("2026-12-17T23:47:55.000000Z"), "17/12/2026 20:47");
  assertEquals(brtDateTime("2026-12-18T01:05:00Z"), "17/12/2026 22:05");
  assertEquals(brtDateTime("x"), "");
});

Deno.test("Melhor Envio: DACE resumida montada com os dados da DC-e, igual à oficial", () => {
  const d = meDaceData(meOrder())!;
  assertEquals(d.key, ME_KEY);
  assertEquals(d.number, "123");
  assertEquals(d.series, "002");
  assertEquals(d.issuedAt, "17/12/2026 20:47");
  assertEquals(d.protocol, "3352600152283188");
  assertEquals(d.transport, "2-42584754000186");
  assertEquals(d.sender, { document: "485.***.***-71", name: "USE CHRONIC", cityUf: "BIRIGUI-SP", address: "RUA BENTO DA CRUZ, 651 - CENTRO" });
  assertEquals(d.recipient.name, "JOÃO DA SILVA");
  assertEquals(d.recipient.cityUf, "SÃO PAULO-SP");
  assertEquals(d.recipient.address, "RUA LUÍS NOVELLETO, 112 - PARQUE CONTINENTAL");
  assertEquals(d.issuer, { document: "02.351.877/0013-96", name: "LWSA S/A" });
  assertEquals(d.qrUrl, `https://www.fazenda.pr.gov.br/dce/qrcode?chDCe=${ME_KEY}&tpAmb=1`);
  // vai junto da etiqueta na lista
  assertEquals(mapMeOrder(meOrder(), INTEG, "ME")!.dace?.key, ME_KEY);
});

Deno.test("Melhor Envio: sem algum dado (ou caso fora do normal) a DACE não é montada", () => {
  const dce = meOrder().dce;
  assertEquals(meDaceData(meOrder({ service: { company: { name: "Azul Cargo" } } })), null); // transportadora sem CNPJ conhecido
  assertEquals(meDaceData(meOrder({ dce: { ...dce, number: 124 } })), null); // nº não bate com a chave
  assertEquals(meDaceData(meOrder({ dce: { ...dce, env: "2" } })), null); // homologação
  assertEquals(meDaceData(meOrder({ dce: { ...dce, protocol: null } })), null);
  assertEquals(meDaceData(meOrder({ dce: { ...dce, canceled_at: "2026-12-18" } })), null);
  assertEquals(meDaceData(meOrder({ to: { name: "Sem endereço", document: "52333317809" } })), null);
  assertEquals(mapMeOrder(meOrder({ dce: null, non_commercial: false, invoice: { key: "1" } }), INTEG, "ME")!.dace, null);
});
