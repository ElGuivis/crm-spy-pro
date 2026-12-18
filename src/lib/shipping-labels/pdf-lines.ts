/**
 * Texto de um PDF (pdf.js) agrupado em linhas e lido por rótulo: base da leitura da DACE A4 do Enviali
 * (enviali-dace.ts).
 */
import type { PdfTextItem } from "./dace-data";

export interface Line { y: number; items: PdfTextItem[]; text: string; norm: string }

/** Sem acento, maiúsculas e espaços simples (para achar rótulos). */
export const normText = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
export const clean = (s: string) => s.replace(/\s+/g, " ").trim();

/** Agrupa os pedaços em linhas (de cima para baixo, da esquerda para a direita). */
export function toLines(items: PdfTextItem[]): Line[] {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: Line[] = [];
  for (const it of sorted) {
    const tol = Math.max(1.5, Math.min(it.height || 0, 12) * 0.4);
    const line = lines.find((l) => Math.abs(l.y - it.y) <= tol);
    if (line) line.items.push(it);
    else lines.push({ y: it.y, items: [it], text: "", norm: "" });
  }
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    l.text = clean(l.items.map((i) => i.text).join(" "));
    l.norm = normText(l.text);
  }
  return lines.sort((a, b) => b.y - a.y);
}

export const findLine = (lines: Line[], label: string, from = 0, to = lines.length) => {
  for (let i = from; i < to; i++) if (lines[i].norm.includes(label)) return i;
  return -1;
};

/** Pedaço que é (ou começa com) o rótulo, dentro das linhas [from, to). */
function findLabel(lines: Line[], label: string, from: number, to: number): { line: number; item: PdfTextItem } | null {
  for (let i = from; i < to; i++) {
    const item = lines[i].items.find((it) => normText(it.text).startsWith(label));
    if (item) return { line: i, item };
  }
  return null;
}

/** Valor logo abaixo de um rótulo, na mesma coluna (até o próximo rótulo à direita). */
export function valueBelow(lines: Line[], label: string, from: number, to: number): string {
  const hit = findLabel(lines, label, from, to);
  if (!hit) return "";
  const right = lines[hit.line].items.find((it) => it.x > hit.item.x + 1)?.x ?? Infinity;
  for (let i = hit.line + 1; i < to; i++) {
    const inColumn = lines[i].items.filter((it) => it.x >= hit.item.x - 12 && it.x < right - 2);
    if (inColumn.length) return clean(inColumn.map((it) => it.text).join(" "));
  }
  return "";
}

/** Texto das linhas [from, to) numa faixa de x. */
function columnText(lines: Line[], from: number, to: number, minX: number, maxX: number): string[] {
  const out: string[] = [];
  for (let i = from; i < to; i++) {
    const t = clean(lines[i].items.filter((it) => it.x >= minX && it.x < maxX).map((it) => it.text).join(" "));
    if (t) out.push(t);
  }
  return out;
}

/**
 * Bloco de remetente/destinatário/emissor: rótulos "Documento|CNPJ" e "Nome" lado a lado; abaixo
 * "Endereço" (coluna da direita) e "Cidade/UF" (esquerda). Devolve os textos crus.
 */
export function readParty(lines: Line[], from: number, to: number, docLabel: string) {
  const head = findLabel(lines, docLabel, from, to);
  const nome = findLabel(lines, "NOME", from, to);
  if (!head || !nome || nome.line !== head.line) return null;
  const split = nome.item.x - 4;
  const end = findLabel(lines, "ENDERECO", head.line + 1, to);
  const city = findLabel(lines, "CIDADE/UF", head.line + 1, to);
  const docEnd = city ? city.line : end ? end.line + 1 : to;
  const document = columnText(lines, head.line + 1, docEnd, -Infinity, split).join(" ");
  const name = columnText(lines, head.line + 1, end ? end.line : to, split, Infinity).join(" ");
  const address = end ? columnText(lines, end.line + 1, to, split, Infinity) : [];
  const cityUf = city ? columnText(lines, city.line + 1, to, -Infinity, split).join(" ") : "";
  return { document, name, address, cityUf };
}
