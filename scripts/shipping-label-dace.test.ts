/**
 * DACE resumida na mesma folha da etiqueta: CODE-128C, leitura da DACE A4 do Enviali e montagem da folha.
 * Rodar: deno test --no-check --unstable-sloppy-imports --allow-read --allow-env scripts/shipping-label-dace.test.ts
 */
import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { code128cValues, code128cWidths, code128PatternsForTest } from "../src/lib/shipping-labels/code128.ts";
import {
  formatDaceDocument, isValidDceKey, keyBlocks, type DaceData, type PdfTextItem,
} from "../src/lib/shipping-labels/dace-data.ts";
import { parseEnvialiDace } from "../src/lib/shipping-labels/enviali-dace.ts";
import { composeLabelsPdf } from "../src/lib/shipping-labels/compose.ts";
import { LABEL_PAGE } from "../src/lib/shipping-labels/layout.ts";

// chaves sintéticas válidas
const LI_KEY = "35261237571048000160990010003733951106543211"; // Loja Integrada, série 001, nº 373395
const ME_KEY = "35261202351877001396990020000001231101234560"; // LWSA, série 002, nº 123

Deno.test("CODE-128C: tabela, Start C, verificador módulo 103 e Stop", () => {
  const { PATTERNS, STOP } = code128PatternsForTest;
  assertEquals(PATTERNS.length, 106);
  for (const p of PATTERNS) assertEquals([...p].reduce((a, c) => a + Number(c), 0), 11, p);
  assertEquals([...STOP].reduce((a, c) => a + Number(c), 0), 13);
  assertEquals(code128cValues("1234"), [105, 12, 34, (105 + 12 * 1 + 34 * 2) % 103]);
  const widths = code128cWidths(ME_KEY);
  assertEquals(widths.slice(0, 6), [2, 1, 1, 2, 3, 2]); // Start C
  assertEquals(widths.reduce((a, b) => a + b, 0), 277); // 22 símbolos + start + DV = 24 x 11, + 13 do Stop
  assertEquals(widths.length % 2, 1); // começa e termina em barra
  assertThrows(() => code128cWidths("123"));
  assertThrows(() => code128cWidths("12a4"));
});

Deno.test("chave e documento", () => {
  assert(isValidDceKey(LI_KEY) && isValidDceKey(ME_KEY));
  assert(!isValidDceKey(LI_KEY.slice(0, 43) + "0"));
  assertEquals(keyBlocks(LI_KEY), "3526 1237 5710 4800 0160 9900 1000 3733 9511 0654 3211");
  assertEquals(formatDaceDocument("441.232.708-67"), "441.***.***-67");
  assertEquals(formatDaceDocument("37571048000160"), "37.571.048/0001-60");
});

// ---- DACE A4 do Enviali imitando o layout real (colunas: 30 = esquerda, 200 = "Nome", 235 = data, 420 = modalidade)
const it = (x: number, y: number, text: string): PdfTextItem => ({ text, x, y, width: text.length * 4, height: 7 });
function envialiPage(over: { key?: string; complement?: string; extra?: PdfTextItem[] } = {}): PdfTextItem[] {
  const groups = (over.key ?? LI_KEY).match(/\d{4}/g)!;
  return [
    it(30, 790, "DACE"), it(30, 780, "Declaração Auxiliar de Conteúdo"), it(30, 770, "Eletrônica"),
    ...groups.map((g, i) => it(235 + i * 25, 770, g)),
    it(30, 760, "Nº 373395"), it(90, 760, "Série 1"), it(235, 760, "Data de emissão"), it(420, 760, "Modalidade do Transporte"),
    it(30, 750, "Folha 1 / 1"), it(235, 750, "17-12-2026 17:43:21"), it(420, 750, "0 - Correios"),
    it(235, 740, "Protocolo de autorização"), it(235, 730, "3352600152030986"),
    it(180, 715, "IDENTIFICAÇÃO DO REMETENTE (USUÁRIO EMITENTE)"),
    it(30, 705, "Documento"), it(200, 705, "Nome"),
    it(30, 695, "44123270867"), it(200, 695, "USE CHRONIC 420"),
    it(200, 685, "Endereço"),
    it(30, 675, "Cidade/UF"), it(200, 675, "Rua Egidio Navarro, 1234"),
    it(30, 665, "Birigui - SP"), it(200, 665, "bloco 1 ap 12"),
    it(200, 655, "Vila Bandeirantes - 16200000"),
    it(250, 640, "IDENTIFICAÇÃO DO DESTINATÁRIO"),
    it(30, 630, "Documento"), it(200, 630, "Nome"),
    it(30, 620, "12345678909"), it(200, 620, "Fulano de Tal"),
    it(200, 610, "Endereço"),
    it(30, 600, "Cidade/UF"), it(200, 600, "Rua F, 9"),
    it(30, 590, "Cuiaba - MT"), it(200, 590, "quadra 10"),
    it(200, 580, "Barra do Pari - 78000000"),
    it(150, 565, "IDENTIFICAÇÃO DO FISCO, MARKETPLACE OU TRANSPORTADORA"),
    it(30, 555, "CNPJ"), it(200, 555, "Nome"),
    it(30, 545, "37571048000160"), it(200, 545, "LOJA INTEGRADA TECNOLOGIA PARA SOFTWARES S.A"),
    it(200, 530, "IDENTIFICAÇÃO DOS BENS OU MERCADORIAS"),
    it(80, 520, "Item"), it(200, 520, "Descrição"), it(380, 520, "Quantidade"), it(500, 520, "Valor"),
    it(80, 510, "1"), it(200, 510, "Camiseta"), it(380, 510, "1"), it(500, 510, "R$ 99,90"),
    it(300, 480, "DADOS ADICIONAIS"),
    it(30, 470, "Informações complementares"), it(340, 470, "Informações adicionais do fisco"),
    it(30, 460, over.complement ?? "-"), it(340, 460, "-"),
    it(200, 450, "Observações"), it(200, 440, "É contribuinte de ICMS qualquer pessoa física ou jurídica"),
    ...(over.extra ?? []),
  ];
}

Deno.test("Enviali: lê a DACE A4 nos campos do modelo resumido", () => {
  const d = parseEnvialiDace([envialiPage()])!;
  assert(d, "não leu");
  assertEquals(d.key, LI_KEY);
  assertEquals(d.number, "373395");
  assertEquals(d.series, "1");
  assertEquals(d.issuedAt, "17-12-2026 17:43:21");
  assertEquals(d.protocol, "3352600152030986");
  assertEquals(d.transport, "0 - Correios");
  assertEquals(d.sender, {
    document: "441.***.***-67", name: "USE CHRONIC 420", cityUf: "Birigui - SP",
    address: "Rua Egidio Navarro, 1234, bloco 1 ap 12, Vila Bandeirantes - 16200000",
  });
  assertEquals(d.recipient.document, "123.***.***-09");
  assertEquals(d.recipient.cityUf, "Cuiaba - MT");
  assertEquals(d.issuer, { document: "37.571.048/0001-60", name: "LOJA INTEGRADA TECNOLOGIA PARA SOFTWARES S.A" });
  assertEquals(d.qrUrl, `https://www.fazenda.pr.gov.br/dce/qrcode?chDCe=${LI_KEY}&tpAmb=1`);
});

Deno.test("Enviali: caso fora do normal ou campo faltando = null (DACE oficial na folha própria)", () => {
  assertEquals(parseEnvialiDace([envialiPage({ key: LI_KEY.slice(0, 43) + "0" })]), null); // DV errado
  assertEquals(parseEnvialiDace([envialiPage({ complement: "Entregar no portão" })]), null); // inf. complementares
  assertEquals(parseEnvialiDace([envialiPage({ extra: [it(200, 800, "EMITIDA EM HOMOLOGAÇÃO")] })]), null);
  assertEquals(parseEnvialiDace([envialiPage().filter((i) => i.text !== "3352600152030986")]), null); // sem protocolo
  assertEquals(parseEnvialiDace([envialiPage().filter((i) => i.text !== "Cuiaba - MT")]), null);
  assertEquals(parseEnvialiDace([]), null);
});

// ---- montagem da folha
const ME_DACE: DaceData = {
  key: ME_KEY, number: "123", series: "002", issuedAt: "17/12/2026 20:47", protocol: "3352600152283188",
  transport: "2-42584754000186",
  sender: { document: "485.***.***-71", name: "USE CHRONIC", cityUf: "BIRIGUI-SP", address: "RUA BENTO DA CRUZ, 651 - CENTRO" },
  recipient: { document: "523.***.***-09", name: "JOÃO DA SILVA", cityUf: "SÃO PAULO-SP", address: "RUA LUÍS NOVELLETO, 112 - PARQUE CONTINENTAL" },
  issuer: { document: "02.351.877/0013-96", name: "LWSA S/A" },
  qrUrl: `https://www.fazenda.pr.gov.br/dce/qrcode?chDCe=${ME_KEY}&tpAmb=1`,
};

async function pdf(w: number, h: number, text: string): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([w, h]);
  page.drawText(text, { x: 20, y: h - 40, size: 18, font: await doc.embedFont(StandardFonts.Helvetica) });
  const bytes = await doc.save();
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
const wholePage = async (b: ArrayBuffer) => {
  const d = await PDFDocument.load(b);
  return d.getPages().map((p) => ({ x: 0, y: 0, ...p.getSize() }));
};

Deno.test("folha única: etiqueta do ME (577,5x813) + DACE compacta = 1 página 10x15", async () => {
  const label = await pdf(577.5, 813, "Etiqueta");
  const res = await composeLabelsPdf([{ key: "me:1", label, daceData: ME_DACE, daceFormat: "label" }], { measure: wholePage });
  assertEquals(res.pages, 1);
  assertEquals(res.included, ["me:1"]);
  assertEquals(res.combined, ["me:1"]);
  assertEquals(res.warnings, []);
  const out = await PDFDocument.load(res.bytes);
  const size = out.getPage(0).getSize();
  assert(Math.abs(size.width - LABEL_PAGE.width) < 0.01 && Math.abs(size.height - LABEL_PAGE.height) < 0.01);
  await Deno.writeFile(Deno.env.get("DACE_TEST_OUT") ?? "/dev/null", res.bytes).catch(() => {});
});

Deno.test("folha única: Enviali lido do PDF; texto ilegível = DACE oficial na folha seguinte com aviso", async () => {
  const label = await pdf(LABEL_PAGE.width, LABEL_PAGE.height, "Correios");
  const dace = await pdf(595, 842, "DACE A4");
  const ok = await composeLabelsPdf(
    [{ key: "e:1", label, dace, daceFormat: "a4" }],
    { measure: wholePage, readText: () => Promise.resolve([envialiPage()]) },
  );
  assertEquals([ok.pages, ok.combined.length], [1, 1]);

  const fallback = await composeLabelsPdf(
    [{ key: "e:2", label, dace, daceFormat: "a4" }],
    { measure: wholePage, readText: () => Promise.resolve([envialiPage({ complement: "algo" })]) },
  );
  assertEquals([fallback.pages, fallback.combined.length, fallback.included.length], [2, 0, 1]);
  assert(fallback.warnings[0].message.includes("folha separada"));
});

Deno.test("folha única: dado que a fonte não imprime sem PDF de reserva = pedido fica de fora", async () => {
  const label = await pdf(577.5, 813, "Etiqueta");
  const weird = { ...ME_DACE, recipient: { ...ME_DACE.recipient, name: "MARIA \u{1F600}" } };
  const res = await composeLabelsPdf([{ key: "me:2", label, daceData: weird }], { measure: wholePage });
  assertEquals([res.pages, res.included.length], [0, 0]);
  assert(res.warnings[0].message.includes("imprima pela plataforma"));
  // com o PDF oficial da DACE: vai na folha separada
  const daceMe = await pdf(577.5, 813, "DACE");
  const res2 = await composeLabelsPdf([{ key: "me:3", label, daceData: weird, dace: daceMe, daceFormat: "label" }], { measure: wholePage });
  assertEquals([res2.pages, res2.combined.length], [2, 0]);
});
