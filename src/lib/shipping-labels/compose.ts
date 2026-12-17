/**
 * Junta etiqueta + DACE de cada pedido num só PDF 10x15 para impressora térmica:
 * etiqueta 1, DACE 1, etiqueta 2, DACE 2...
 * Regra fiscal: as páginas saem só com o conteúdo original (nada desenhado por cima ou em volta).
 * Cada pedido é montado num documento à parte: se algo dele falhar, só ele fica de fora.
 */
import { PDFDocument, degrees, type PDFPage } from "pdf-lib";
import {
  LABEL_PAGE,
  fitToPage,
  orientPlacement,
  visualSize,
  type Box,
  type FitOptions,
  type Size,
} from "./layout";

export interface LabelJob {
  key: string;
  label: ArrayBuffer;
  dace?: ArrayBuffer | null;
  /** 'label' = página do tamanho da etiqueta (Melhor Envio); 'a4' = A4 com conteúdo só em cima (Enviali). */
  daceFormat?: "label" | "a4";
}
export interface ComposeWarning { key: string; message: string }
export interface ComposeResult {
  bytes: Uint8Array;
  pages: number;
  warnings: ComposeWarning[];
  /** `key` dos pedidos que entraram no PDF (etiqueta e, se houver, DACE). Pedido com falha fica de fora. */
  included: string[];
}
export type MeasureContent = (pdf: ArrayBuffer) => Promise<Array<Box | null>>;

const DACE_MARGIN = 5.67; // ~2 mm
const SMALL_DACE_SCALE = 0.55;

/** Erro de um pedido, já com a mensagem para a pessoa. */
class JobError extends Error {}

async function defaultMeasure(pdf: ArrayBuffer): Promise<Array<Box | null>> {
  const { measureContentBoxes } = await import("./content-box");
  return measureContentBoxes(pdf);
}

/** Roda `fn`; se falhar, troca o erro pela mensagem simples. */
async function attempt<T>(message: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err: unknown) {
    if (err instanceof JobError) throw err;
    throw new JobError(message);
  }
}

/** Área visível da página (CropBox, senão MediaBox), com cantos em qualquer ordem. */
function pageBox(page: PDFPage): Box {
  const crop = page.getCropBox();
  const raw = Math.abs(crop.width) > 0 && Math.abs(crop.height) > 0 ? crop : page.getMediaBox();
  return {
    x: Math.min(raw.x, raw.x + raw.width),
    y: Math.min(raw.y, raw.y + raw.height),
    width: Math.abs(raw.width),
    height: Math.abs(raw.height),
  };
}

/** Embute o recorte `crop` da página `src` numa página 10x15 nova de `doc`. Devolve a escala usada. */
async function placePage(doc: PDFDocument, src: PDFPage, crop: Box, fit: (visual: Size) => FitOptions): Promise<number> {
  const embedded = await doc.embedPage(src, {
    left: crop.x,
    bottom: crop.y,
    right: crop.x + crop.width,
    top: crop.y + crop.height,
  });
  await embedded.embed(); // embute já: conteúdo ilegível falha aqui, dentro do pedido, e não no save do lote
  const rotation = src.getRotation().angle;
  const size = { width: crop.width, height: crop.height };
  const visual = visualSize(size, rotation);
  const placement = fitToPage(visual, fit(visual));
  const draw = orientPlacement(size, placement, rotation);
  const page = doc.addPage([LABEL_PAGE.width, LABEL_PAGE.height]);
  page.drawPage(embedded, {
    x: draw.x,
    y: draw.y,
    xScale: draw.scale,
    yScale: draw.scale,
    rotate: degrees(draw.rotate),
  });
  return placement.scale;
}

/** Página inteira, sem margem; só gira se a página for paisagem. */
const wholePageFit = (visual: Size): FitOptions => ({ margin: 0, allowRotate: visual.width > visual.height });
/** Recorte da DACE A4: margem de ~2 mm e gira quando couber maior. */
const croppedFit = (): FitOptions => ({ margin: DACE_MARGIN, allowRotate: true });

async function loadPdf(bytes: ArrayBuffer, message: string): Promise<PDFDocument> {
  const doc = await attempt(message, () => PDFDocument.load(bytes, { updateMetadata: false }));
  if (doc.getPageCount() === 0) throw new JobError(message);
  return doc;
}

/** Monta as páginas de um pedido num documento próprio. Devolve o documento e os avisos dele. */
async function buildJob(job: LabelJob, measure: MeasureContent): Promise<{ doc: PDFDocument; notes: string[] }> {
  const labelError = "Não deu para ler a etiqueta";
  const daceError = "Não deu para ler a DACE";
  const notes: string[] = [];
  const doc = await PDFDocument.create();

  const label = await loadPdf(job.label, labelError);
  for (const page of label.getPages()) {
    await attempt(labelError, () => placePage(doc, page, pageBox(page), wholePageFit));
  }
  if (!job.dace) return { doc, notes };

  const dace = await loadPdf(job.dace, daceError);
  const dacePages = dace.getPages();
  if (job.daceFormat !== "a4") {
    for (const page of dacePages) {
      await attempt(daceError, () => placePage(doc, page, pageBox(page), wholePageFit));
    }
    return { doc, notes };
  }

  const daceBytes = job.dace;
  const boxes = await attempt(daceError, () => measure(daceBytes));
  let placed = 0;
  let smallest = Infinity;
  for (let i = 0; i < dacePages.length; i++) {
    const box = boxes[i];
    if (box === null) continue; // página em branco
    const page = dacePages[i];
    // Medida faltando (não deveria): usa a página inteira em vez de perder conteúdo.
    const crop = box && box.width > 0 && box.height > 0 ? box : pageBox(page);
    const scale = await attempt(daceError, () => placePage(doc, page, crop, croppedFit));
    smallest = Math.min(smallest, scale);
    placed++;
  }
  if (placed === 0) throw new JobError("A DACE veio em branco; o pedido ficou de fora");
  if (smallest < SMALL_DACE_SCALE) {
    notes.push("A DACE tem muitos itens e saiu pequena; confira se o código de barras está legível");
  }
  return { doc, notes };
}

/** Gera o PDF 10x15 do lote. Pedido com arquivo ilegível fica de fora e vira aviso; o resto sai normal. */
export async function composeLabelsPdf(
  jobs: LabelJob[],
  opts: { measure?: MeasureContent } = {},
): Promise<ComposeResult> {
  const measure = opts.measure ?? defaultMeasure;
  const out = await PDFDocument.create();
  out.setTitle("Etiquetas 10x15");
  out.setProducer("SpyPro");
  out.setCreator("SpyPro");
  const warnings: ComposeWarning[] = [];
  const included: string[] = [];

  for (const job of jobs) {
    try {
      // DACE ilegível derruba o pedido inteiro: envio com DC-e não pode sair sem a DACE.
      const { doc, notes } = await buildJob(job, measure);
      const pages = await out.copyPages(doc, doc.getPageIndices());
      for (const page of pages) out.addPage(page);
      for (const message of notes) warnings.push({ key: job.key, message });
      included.push(job.key);
    } catch (err: unknown) {
      const message = err instanceof JobError ? err.message : "Não deu para montar a etiqueta";
      warnings.push({ key: job.key, message });
    }
  }

  const bytes = await out.save();
  return { bytes, pages: out.getPageCount(), warnings, included };
}
