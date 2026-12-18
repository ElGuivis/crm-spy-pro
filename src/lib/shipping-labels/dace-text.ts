/**
 * Texto da DACE compacta: medida, troca de caracteres que a fonte padrão não tem, quebra de linha e o
 * "fluxo" de campos RÓTULO valor. Usado por dace-resumida.ts e dace-codes.ts.
 */
import type { PDFFont } from "pdf-lib";

export class DaceDrawError extends Error {}

export interface DaceFonts { regular: PDFFont; bold: PDFFont }

export type Op =
  | { kind: "text"; text: string; x: number; y: number; size: number; font: PDFFont }
  | { kind: "rect"; x: number; y: number; w: number; h: number }
  | { kind: "rule"; y: number };

export const SIZE = { title: 5.4, text: 4.7, legal: 3.6, keyLabel: 4.4, keyDigits: 5.4 } as const;
export const LINE = { title: 6.6, text: 5.6, legal: 4.15 } as const;
export const PAD = 3.4;
export const BORDER = 0.6;
export const GAP = 1.8; // respiro antes/depois das linhas divisórias
const SEGMENT_GAP = 6;

/**
 * Largura como o texto sai desenhado (drawText não aplica kerning). O widthOfTextAtSize do pdf-lib desconta
 * o kerning e mede a menos: o espaço depois de "EMISSÃO:" sumia.
 */
const glyphWidths = new WeakMap<PDFFont, Map<string, number>>();
export function textWidth(font: PDFFont, text: string, size: number): number {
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
export function printable(font: PDFFont, text: string): string {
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
export function wrap(text: string, font: PDFFont, size: number, width: number): string[] {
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

export interface Segment { label: string; value: string; newLine?: boolean }

/**
 * Campos "RÓTULO valor" um depois do outro, quebrando linha quando não cabe. Devolve as operações e a
 * altura usada. `top` = topo da primeira linha.
 */
export function flow(segments: Segment[], fonts: DaceFonts, x0: number, top: number, width: number): { ops: Op[]; height: number } {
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
