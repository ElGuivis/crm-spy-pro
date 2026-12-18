/**
 * Peças da montagem do lote 10x15 (compose.ts): erro por pedido, recorte/encaixe de páginas e o plano B
 * (etiqueta numa folha e a DACE oficial na seguinte).
 */
import { PDFDocument, degrees, type PDFPage } from "pdf-lib";
import { LABEL_PAGE, fitToPage, orientPlacement, visualSize, type Box, type FitOptions, type Size } from "./layout";

export type MeasureContent = (pdf: ArrayBuffer, maxPages?: number) => Promise<Array<Box | null>>;

const DACE_MARGIN = 5.67; // ~2 mm (DACE A4 na folha própria)
const SMALL_DACE_SCALE = 0.55;

export const LABEL_ERROR = "Não deu para ler a etiqueta";
export const DACE_ERROR = "Não deu para ler a DACE";

/** Erro de um pedido, já com a mensagem para a pessoa. */
export class JobError extends Error {}

export interface Built { doc: PDFDocument; notes: string[]; combined: boolean }

/** Roda `fn`; se falhar, troca o erro pela mensagem simples. */
export async function attempt<T>(message: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof JobError) throw err;
    throw new JobError(message);
  }
}

/** Área visível da página (CropBox, senão MediaBox), com cantos em qualquer ordem. */
export function pageBox(page: PDFPage): Box {
  const crop = page.getCropBox();
  const raw = Math.abs(crop.width) > 0 && Math.abs(crop.height) > 0 ? crop : page.getMediaBox();
  return {
    x: Math.min(raw.x, raw.x + raw.width),
    y: Math.min(raw.y, raw.y + raw.height),
    width: Math.abs(raw.width),
    height: Math.abs(raw.height),
  };
}

export const usable = (box: Box | null | undefined): box is Box => !!box && box.width > 0 && box.height > 0;

export async function embedCrop(doc: PDFDocument, src: PDFPage, crop: Box) {
  const embedded = await doc.embedPage(src, {
    left: crop.x,
    bottom: crop.y,
    right: crop.x + crop.width,
    top: crop.y + crop.height,
  });
  await embedded.embed(); // embute já: conteúdo ilegível falha aqui, dentro do pedido, e não no save do lote
  return embedded;
}

/** Embute o recorte `crop` da página `src` numa página 10x15 nova de `doc`. Devolve a escala usada. */
async function placePage(doc: PDFDocument, src: PDFPage, crop: Box, fit: (visual: Size) => FitOptions): Promise<number> {
  const embedded = await embedCrop(doc, src, crop);
  const rotation = src.getRotation().angle;
  const size = { width: crop.width, height: crop.height };
  const visual = visualSize(size, rotation);
  const placement = fitToPage(visual, fit(visual));
  const draw = orientPlacement(size, placement, rotation);
  const page = doc.addPage([LABEL_PAGE.width, LABEL_PAGE.height]);
  page.drawPage(embedded, { x: draw.x, y: draw.y, xScale: draw.scale, yScale: draw.scale, rotate: degrees(draw.rotate) });
  return placement.scale;
}

/** Página inteira, sem margem; só gira se a página for paisagem. */
export const wholePageFit = (visual: Size): FitOptions => ({ margin: 0, allowRotate: visual.width > visual.height });
/** Recorte da DACE A4: margem de ~2 mm e gira quando couber maior. */
const croppedFit = (): FitOptions => ({ margin: DACE_MARGIN, allowRotate: true });

/** Cada página entra inteira numa folha 10x15 própria. */
export async function placeWholePages(doc: PDFDocument, pages: PDFPage[], message: string): Promise<void> {
  for (const page of pages) await attempt(message, () => placePage(doc, page, pageBox(page), wholePageFit));
}

export async function loadPdf(bytes: ArrayBuffer, message: string): Promise<PDFDocument> {
  const doc = await attempt(message, () => PDFDocument.load(bytes, { updateMetadata: false }));
  if (doc.getPageCount() === 0) throw new JobError(message);
  return doc;
}

/** Plano B: etiqueta numa folha e a DACE oficial na(s) seguinte(s). */
export async function buildSeparate(
  label: PDFDocument,
  daceBytes: ArrayBuffer,
  format: "label" | "a4" | undefined,
  measure: MeasureContent,
): Promise<Built> {
  const notes: string[] = [];
  const doc = await PDFDocument.create();
  await placeWholePages(doc, label.getPages(), LABEL_ERROR);
  const dace = await loadPdf(daceBytes, DACE_ERROR);
  const dacePages = dace.getPages();
  if (format !== "a4") {
    await placeWholePages(doc, dacePages, DACE_ERROR);
    return { doc, notes, combined: false };
  }
  const boxes = await attempt(DACE_ERROR, () => measure(daceBytes));
  let placed = 0;
  let smallest = Infinity;
  for (let i = 0; i < dacePages.length; i++) {
    const box = boxes[i];
    if (box === null) continue; // página em branco
    const page = dacePages[i];
    const crop = usable(box) ? box : pageBox(page);
    const scale = await attempt(DACE_ERROR, () => placePage(doc, page, crop, croppedFit));
    smallest = Math.min(smallest, scale);
    placed++;
  }
  if (placed === 0) throw new JobError("A DACE veio em branco; o pedido ficou de fora");
  if (smallest < SMALL_DACE_SCALE) {
    notes.push("A DACE tem muitos itens e saiu pequena; confira se o código de barras está legível");
  }
  return { doc, notes, combined: false };
}
