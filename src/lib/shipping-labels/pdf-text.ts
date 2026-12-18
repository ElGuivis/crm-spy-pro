/**
 * Texto de um PDF com a posição de cada pedaço (pdf.js), para ler os campos da DACE do Enviali.
 * Coordenadas em pontos PDF, origem embaixo à esquerda (y = linha de base).
 */
import { withPdf } from "./pdfjs";
import type { PdfTextItem } from "./dace-data";

/** Itens de texto por página (no máximo `maxPages` páginas). */
export async function extractPdfText(pdf: ArrayBuffer, maxPages = 4): Promise<PdfTextItem[][]> {
  return withPdf(pdf, async (doc) => {
    const pages: PdfTextItem[][] = [];
    const last = Math.min(doc.numPages, maxPages);
    for (let n = 1; n <= last; n++) {
      const page = await doc.getPage(n);
      try {
        const content = await page.getTextContent();
        const items: PdfTextItem[] = [];
        for (const it of content.items) {
          if (!("str" in it) || !it.str.trim()) continue;
          const [a, b, c, d, x, y] = it.transform as number[];
          items.push({
            text: it.str,
            x,
            y,
            width: it.width,
            height: it.height || Math.hypot(c, d) || Math.hypot(a, b),
          });
        }
        pages.push(items);
      } finally {
        page.cleanup();
      }
    }
    return pages;
  });
}
