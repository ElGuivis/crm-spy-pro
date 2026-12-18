/**
 * Desenha a DACE resumida compacta (faixa de ~4 cm) no pé da folha 10x15, embaixo da etiqueta.
 * Campos e ordem do modelo resumido do MOC DC-e (identificação, remetente, destinatário, emissor, QR-Code,
 * declarações legais, chave em 11 blocos + CODE-128C). Nada além dos dados da DC-e (sem pedido nem logo).
 * Código de barras com módulo de 2 pontos de impressora de 203 dpi (~0,25 mm; o mínimo é 0,2 mm).
 */
import { rgb, StandardFonts, type PDFDocument, type PDFFont, type PDFPage } from "pdf-lib";
import QRCode from "qrcode";
import { CODE128_QUIET_MODULES, code128cWidths } from "./code128";
import { keyBlocks, type DaceData } from "./dace-data";

export class DaceDrawError extends Error {}

export interface DaceFonts { regular: PDFFont; bold: PDFFont }

export async function embedDaceFonts(doc: PDFDocument): Promise<DaceFonts> {
  const [regular, bold] = await Promise.all([doc.embedFont(StandardFonts.Helvetica), doc.embedFont(StandardFonts.HelveticaBold)]);
  return { regular, bold };
}

const TITLE = "DACE RESUMIDA - DECLARAÇÃO AUXILIAR DE CONTEÚDO ELETRÔNICA";
const LEGAL = [
  "É contribuinte de ICMS qualquer pessoa física ou jurídica, que realize, com habitualidade ou em volume que caracterize intuito comercial, operações de circulação de mercadoria ou prestações de serviços de transportes interestadual e intermunicipal e de comunicação, ainda que as operações e prestações se iniciem no exterior, conforme art. 4o da Lei Complementar no 87/96.",
  "Constitui crime contra a ordem tributária suprimir ou reduzir tributo, ou contribuição social e qualquer acessório: quando negar ou deixar de fornecer, quando obrigatório, nota fiscal ou documento equivalente, relativa a venda de mercadoria ou prestação de serviço, efetivamente realizada ou fornecê-la em desacordo com a legislação, sob pena de reclusão de dois a cinco anos, e multa, conforme inciso V do art. 1o da Lei no 8.137/90.",
];

const SIZE = { title: 5.4, text: 4.7, legal: 3.6, keyLabel: 4.4, keyDigits: 5.4 } as const;
const LINE = { title: 6.6, text: 5.6, legal: 4.15 } as const;
const PAD = 3.4;
const BORDER = 0.6;
const RULE = 0.35;
const GAP = 1.8; // respiro antes/depois das linhas divisórias
const SEGMENT_GAP = 6;
const COLUMN_GAP = 6;
/** 2 pontos de uma impressora térmica de 203 dpi (≈ 0,25 mm). */
export const BAR_MODULE = (2 * 72) / 203;
const MIN_MODULE = (0.2 * 72) / 25.4; // 0,2 mm (MOC DC-e, DACE 1.2)
const BAR_HEIGHT = 14.2; // 5 mm
const QR_SIDE = 45; // ~16 mm
const QR_QUIET_MODULES = 4;

type Op =
  | { kind: "text"; text: string; x: number; y: number; size: number; font: PDFFont }
  | { kind: "rect"; x: number; y: number; w: number; h: number }
  | { kind: "rule"; y: number };

export interface DaceLayout {
  width: number;
  height: number;
  /** módulo usado no código de barras, em pontos */
  barModule: number;
  ops: Op[];
}

/**
 * Largura como o texto sai desenhado (drawText não aplica kerning). O widthOfTextAtSize do pdf-lib desconta
 * o kerning e mede a menos: o espaço depois de "EMISSÃO:" sumia.
 */
const glyphWidths = new WeakMap<PDFFont, Map<string, number>>();
function textWidth(font: PDFFont, text: string, size: number): number {
  let cache = glyphWidths.get(font);
  if (!cache) glyphWidths.set(font, (cache = new Map()));
  let units = 0;
  for (const ch of text) {
    let w = cache.get(ch);
    if (w === undefined) cache.set(ch, (w = font.widthOfTextAtSize(ch, 1000)));
    units += w;
  }
  return (units * size) / 1000;
}

const charsets = new WeakMap<PDFFont, Set<number>>();
function charset(font: PDFFont): Set<number> {
  let set = charsets.get(font);
  if (!set) charsets.set(font, (set = new Set(font.getCharacterSet())));
  return set;
}

/** Troca o que a fonte padrão (WinAnsi) não tem pela letra sem acento; sem jeito = erro (a DACE vai na folha própria). */
function printable(font: PDFFont, text: string): string {
  const set = charset(font);
  let out = "";
  for (const ch of text.replace(/\s+/g, " ")) {
    const cp = ch.codePointAt(0) ?? 0;
    if (set.has(cp)) { out += ch; continue; }
    const base = ch.normalize("NFD").replace(/[̀-ͯ]/g, "");
    if (base && [...base].every((c) => set.has(c.codePointAt(0) ?? 0))) { out += base; continue; }
    throw new DaceDrawError(`Caractere que a impressão não aceita: ${ch}`);
  }
  return out.trim();
}

/** Quebra em linhas que cabem em `width` (palavra maior que a linha é cortada). */
function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
  const lines: string[] = [];
  let current = "";
  const fits = (s: string) => textWidth(font, s, size) <= width;
  for (const word of text.split(" ").filter(Boolean)) {
    const next = current ? `${current} ${word}` : word;
    if (fits(next)) { current = next; continue; }
    if (current) lines.push(current);
    current = word;
    while (!fits(current)) {
      let cut = current.length - 1;
      while (cut > 1 && !fits(current.slice(0, cut))) cut--;
      lines.push(current.slice(0, cut));
      current = current.slice(cut);
    }
  }
  if (current) lines.push(current);
  return lines;
}

interface Segment { label: string; value: string; newLine?: boolean }

/**
 * Campos "RÓTULO valor" um depois do outro, quebrando linha quando não cabe. Devolve as operações e a
 * altura usada. `top` = topo da primeira linha.
 */
function flow(segments: Segment[], fonts: DaceFonts, x0: number, top: number, width: number): { ops: Op[]; height: number } {
  const ops: Op[] = [];
  const { regular, bold } = fonts;
  const size = SIZE.text;
  const ascent = bold.heightAtSize(size, { descender: false });
  let line = 0;
  let x = 0;
  const space = textWidth(regular, " ", size);
  const newLine = () => { line++; x = 0; };
  const put = (text: string, font: PDFFont) => {
    ops.push({ kind: "text", text, x: x0 + x, y: top + line * LINE.text + ascent, size, font });
    x += textWidth(font, text, size);
  };
  for (const seg of segments) {
    const label = printable(regular, seg.label);
    const words = printable(bold, seg.value).split(" ").filter(Boolean);
    if (!words.length) throw new DaceDrawError(`Campo vazio: ${seg.label}`);
    const labelW = textWidth(regular, label, size);
    const firstW = textWidth(bold, words[0], size);
    if (x > 0 && (seg.newLine || x + SEGMENT_GAP + labelW + space + firstW > width)) newLine();
    else if (x > 0) x += SEGMENT_GAP;
    put(label, regular);
    for (const word of words) {
      const w = textWidth(bold, word, size);
      if (x + space + w > width) {
        newLine();
        // palavra maior que a linha inteira: quebra por letras
        for (const piece of wrap(word, bold, size, width)) {
          if (x > 0) newLine();
          put(piece, bold);
        }
        continue;
      }
      if (x > 0) x += space;
      put(word, bold);
    }
  }
  return { ops, height: (line + 1) * LINE.text };
}

function qrModules(text: string): { size: number; dark: (r: number, c: number) => boolean } {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const { size, data } = qr.modules;
  return { size, dark: (r, c) => data[r * size + c] === 1 };
}

/** Calcula a faixa da DACE para a largura dada (sem desenhar). */
export function layoutDace(data: DaceData, fonts: DaceFonts, width: number): DaceLayout {
  const { regular, bold } = fonts;
  const inner = width - 2 * PAD;
  const ops: Op[] = [];
  let y = PAD;

  // título
  const title = printable(bold, TITLE);
  const titleW = textWidth(bold, title, SIZE.title);
  if (titleW > inner) throw new DaceDrawError("Faixa estreita demais para a DACE");
  ops.push({ kind: "text", text: title, x: (width - titleW) / 2, y: y + bold.heightAtSize(SIZE.title, { descender: false }), size: SIZE.title, font: bold });
  y += LINE.title + GAP / 2;
  ops.push({ kind: "rule", y });
  y += GAP;

  // identificação
  const ident = flow([
    { label: "Nº", value: data.number },
    { label: "SÉRIE", value: data.series },
    { label: "FOLHA", value: "1/1" },
    { label: "DATA DE EMISSÃO:", value: data.issuedAt },
    { label: "PROTOCOLO DE AUTORIZAÇÃO:", value: data.protocol },
    { label: "MODALIDADE DO TRANSPORTE:", value: data.transport },
  ], fonts, PAD, y, inner);
  ops.push(...ident.ops);
  y += ident.height + GAP / 2;
  ops.push({ kind: "rule", y });
  y += GAP;

  // remetente | destinatário
  const colW = (inner - COLUMN_GAP) / 2;
  const headAscent = bold.heightAtSize(SIZE.text, { descender: false });
  const party = (heading: string, p: DaceData["sender"], x0: number) => {
    ops.push({ kind: "text", text: printable(bold, heading), x: x0, y: y + headAscent, size: SIZE.text, font: bold });
    const body = flow([
      { label: "CNPJ/CPF:", value: p.document },
      { label: "CIDADE-UF:", value: p.cityUf },
      { label: "NOME:", value: p.name, newLine: true },
      { label: "ENDEREÇO:", value: p.address, newLine: true },
    ], fonts, x0, y + LINE.text, colW);
    ops.push(...body.ops);
    return LINE.text + body.height;
  };
  const partiesH = Math.max(
    party("REMETENTE (USUÁRIO EMITENTE)", data.sender, PAD),
    party("DESTINATÁRIO", data.recipient, PAD + colW + COLUMN_GAP),
  );
  y += partiesH + GAP / 2;
  ops.push({ kind: "rule", y });
  y += GAP;

  // emissor da DC-e
  const issuer = flow([
    { label: "CNPJ FISCO/ MARKETPLACE/ TRANSPORTADOR:", value: data.issuer.document },
    { label: "NOME:", value: data.issuer.name },
  ], fonts, PAD, y, inner);
  ops.push(...issuer.ops);
  y += issuer.height + GAP / 2;
  ops.push({ kind: "rule", y });

  // QR-Code (com a margem clara dele) à esquerda; declarações e chave à direita
  const qr = qrModules(data.qrUrl);
  const qrModule = QR_SIDE / qr.size;
  const qrQuiet = QR_QUIET_MODULES * qrModule;
  const qrX = BORDER + qrQuiet;
  const qrY = y + qrQuiet;
  for (let r = 0; r < qr.size; r++) {
    let c = 0;
    while (c < qr.size) {
      if (!qr.dark(r, c)) { c++; continue; }
      const start = c;
      while (c < qr.size && qr.dark(r, c)) c++;
      ops.push({ kind: "rect", x: qrX + start * qrModule, y: qrY + r * qrModule, w: (c - start) * qrModule, h: qrModule });
    }
  }
  const rightX = qrX + QR_SIDE + qrQuiet;
  const rightW = width - rightX - PAD;
  let ry = y + GAP;
  const legalAscent = regular.heightAtSize(SIZE.legal, { descender: false });
  for (const [i, paragraph] of LEGAL.entries()) {
    if (i > 0) ry += 1.2;
    for (const text of wrap(printable(regular, paragraph), regular, SIZE.legal, rightW)) {
      ops.push({ kind: "text", text, x: rightX, y: ry + legalAscent, size: SIZE.legal, font: regular });
      ry += LINE.legal;
    }
  }
  ry += 1.6;

  const keyLabel = "CHAVE DE ACESSO DC-E";
  const keyLabelW = textWidth(bold, keyLabel, SIZE.keyLabel);
  ops.push({ kind: "text", text: keyLabel, x: rightX + (rightW - keyLabelW) / 2, y: ry + bold.heightAtSize(SIZE.keyLabel, { descender: false }), size: SIZE.keyLabel, font: bold });
  ry += SIZE.keyLabel + 1.4;

  const bars = code128cWidths(data.key);
  const modules = bars.reduce((a, b) => a + b, 0);
  const span = modules + 2 * CODE128_QUIET_MODULES;
  const barModule = Math.min(BAR_MODULE, rightW / span);
  if (barModule < MIN_MODULE) throw new DaceDrawError("Sem espaço para o código de barras no tamanho mínimo");
  let bx = rightX + (rightW - modules * barModule) / 2;
  for (const [i, w] of bars.entries()) {
    if (i % 2 === 0) ops.push({ kind: "rect", x: bx, y: ry, w: w * barModule, h: BAR_HEIGHT });
    bx += w * barModule;
  }
  ry += BAR_HEIGHT + 1.2;

  const digits = keyBlocks(data.key);
  const digitsW = textWidth(regular, digits, SIZE.keyDigits);
  ops.push({ kind: "text", text: digits, x: rightX + (rightW - digitsW) / 2, y: ry + regular.heightAtSize(SIZE.keyDigits, { descender: false }), size: SIZE.keyDigits, font: regular });
  ry += SIZE.keyDigits + 1;

  y = Math.max(qrY + QR_SIDE + qrQuiet, ry) + PAD / 2;
  return { width, height: y, barModule, ops };
}

/** Desenha a faixa com o canto inferior esquerdo em (x, bottom). */
export function drawDace(page: PDFPage, layout: DaceLayout, x: number, bottom: number): void {
  const top = bottom + layout.height;
  const black = rgb(0, 0, 0);
  page.drawRectangle({ x, y: bottom, width: layout.width, height: layout.height, borderColor: black, borderWidth: BORDER });
  for (const op of layout.ops) {
    if (op.kind === "text") page.drawText(op.text, { x: x + op.x, y: top - op.y, size: op.size, font: op.font, color: black });
    else if (op.kind === "rect") page.drawRectangle({ x: x + op.x, y: top - op.y - op.h, width: op.w, height: op.h, color: black });
    else page.drawLine({ start: { x, y: top - op.y }, end: { x: x + layout.width, y: top - op.y }, thickness: RULE, color: black });
  }
}
