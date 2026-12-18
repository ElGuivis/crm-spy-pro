/**
 * Desenha a DACE resumida compacta (faixa de ~4 cm) no pé da folha 10x15, embaixo da etiqueta.
 * Campos e ordem do modelo resumido do MOC DC-e (identificação, remetente, destinatário, emissor, QR-Code,
 * declarações legais, chave em 11 blocos + CODE-128C). Nada além dos dados da DC-e (sem pedido nem logo).
 * Texto em dace-text.ts; QR-Code, declarações e código de barras em dace-codes.ts.
 */
import { rgb, StandardFonts, type PDFDocument, type PDFPage } from "pdf-lib";
import { layoutCodes } from "./dace-codes";
import type { DaceData } from "./dace-data";
import { BORDER, DaceDrawError, GAP, LINE, PAD, SIZE, flow, printable, textWidth, type DaceFonts, type Op } from "./dace-text";

export async function embedDaceFonts(doc: PDFDocument): Promise<DaceFonts> {
  const [regular, bold] = await Promise.all([doc.embedFont(StandardFonts.Helvetica), doc.embedFont(StandardFonts.HelveticaBold)]);
  return { regular, bold };
}

const TITLE = "DACE RESUMIDA - DECLARAÇÃO AUXILIAR DE CONTEÚDO ELETRÔNICA";
const RULE = 0.35;
const COLUMN_GAP = 6;

export interface DaceLayout {
  width: number;
  height: number;
  /** módulo usado no código de barras, em pontos */
  barModule: number;
  ops: Op[];
}

/** Calcula a faixa da DACE para a largura dada (sem desenhar). */
export function layoutDace(data: DaceData, fonts: DaceFonts, width: number): DaceLayout {
  const { bold } = fonts;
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

  const codes = layoutCodes(data, fonts, width, y);
  ops.push(...codes.ops);
  return { width, height: codes.bottom + PAD / 2, barModule: codes.barModule, ops };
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
