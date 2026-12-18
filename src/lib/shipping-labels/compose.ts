/**
 * Monta o PDF 10x15 do lote para impressora térmica: UMA folha por pedido, com a etiqueta em cima
 * (recortada no conteúdo, reduzida só o necessário) e a DACE resumida compacta embaixo.
 * DACE: dados prontos do servidor (Melhor Envio) ou lidos do PDF oficial (Enviali). Se não der para montar
 * a compacta, a DACE oficial sai na folha seguinte (como antes) e o pedido ganha um aviso.
 * Cada pedido é montado num documento à parte: se algo dele falhar, só ele fica de fora.
 */
import { PDFDocument, degrees, type PDFPage } from "pdf-lib";
import {
  LABEL_PAGE,
  fitToPage,
  orientPlacement,
  placeInRegion,
  visualSize,
  type Box,
  type FitOptions,
  type Size,
} from "./layout";
import { parseEnvialiDace, type DaceData, type PdfTextItem } from "./dace-data";
import { drawDace, embedDaceFonts, layoutDace } from "./dace-resumida";

export interface LabelJob {
  key: string;
  label: ArrayBuffer;
  /** PDF oficial da DACE: lido (Enviali) ou usado na folha própria quando a compacta não dá */
  dace?: ArrayBuffer | null;
  /** 'label' = página do tamanho da etiqueta (Melhor Envio); 'a4' = A4 com conteúdo só em cima (Enviali). */
  daceFormat?: "label" | "a4";
  /** dados da DACE já prontos (Melhor Envio) */
  daceData?: DaceData | null;
}
export interface ComposeWarning { key: string; message: string }
export interface ComposeResult {
  bytes: Uint8Array;
  pages: number;
  warnings: ComposeWarning[];
  /** `key` dos pedidos que entraram no PDF. Pedido com falha fica de fora. */
  included: string[];
  /** `key` dos pedidos que saíram com etiqueta e DACE na mesma folha */
  combined: string[];
}
export type MeasureContent = (pdf: ArrayBuffer, maxPages?: number) => Promise<Array<Box | null>>;
export type ReadText = (pdf: ArrayBuffer) => Promise<PdfTextItem[][]>;

const SHEET_MARGIN = 4.25; // 1,5 mm
const LABEL_DACE_GAP = 5.67; // 2 mm entre a etiqueta e a DACE
const MIN_LABEL_AREA = 0.45; // a etiqueta precisa de pelo menos 45% da altura da folha
const SMALL_LABEL_RATIO = 0.62; // abaixo disso (em relação ao tamanho sozinha) vira aviso
const DACE_MARGIN = 5.67; // ~2 mm (DACE A4 na folha própria)
const SMALL_DACE_SCALE = 0.55;

/** Erro de um pedido, já com a mensagem para a pessoa. */
class JobError extends Error {}

async function defaultMeasure(pdf: ArrayBuffer, maxPages?: number): Promise<Array<Box | null>> {
  const { measureContentBoxes } = await import("./content-box");
  return measureContentBoxes(pdf, maxPages);
}

async function defaultReadText(pdf: ArrayBuffer): Promise<PdfTextItem[][]> {
  const { extractPdfText } = await import("./pdf-text");
  return extractPdfText(pdf);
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

const usable = (box: Box | null | undefined): box is Box => !!box && box.width > 0 && box.height > 0;

async function embedCrop(doc: PDFDocument, src: PDFPage, crop: Box) {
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
const wholePageFit = (visual: Size): FitOptions => ({ margin: 0, allowRotate: visual.width > visual.height });
/** Recorte da DACE A4: margem de ~2 mm e gira quando couber maior. */
const croppedFit = (): FitOptions => ({ margin: DACE_MARGIN, allowRotate: true });

async function loadPdf(bytes: ArrayBuffer, message: string): Promise<PDFDocument> {
  const doc = await attempt(message, () => PDFDocument.load(bytes, { updateMetadata: false }));
  if (doc.getPageCount() === 0) throw new JobError(message);
  return doc;
}

interface Built { doc: PDFDocument; notes: string[]; combined: boolean }

const LABEL_ERROR = "Não deu para ler a etiqueta";
const DACE_ERROR = "Não deu para ler a DACE";

/** Etiqueta + DACE compacta na mesma folha. Qualquer erro: quem chama decide o plano B. */
async function buildCombined(label: PDFDocument, labelBytes: ArrayBuffer, data: DaceData, measure: MeasureContent): Promise<Built> {
  const doc = await PDFDocument.create();
  const fonts = await embedDaceFonts(doc);
  const width = LABEL_PAGE.width - 2 * SHEET_MARGIN;
  const dace = layoutDace(data, fonts, width);
  const regionBottom = SHEET_MARGIN + dace.height + LABEL_DACE_GAP;
  const region: Box = { x: SHEET_MARGIN, y: regionBottom, width, height: LABEL_PAGE.height - SHEET_MARGIN - regionBottom };
  if (region.height < LABEL_PAGE.height * MIN_LABEL_AREA) throw new JobError("A DACE ficou alta demais para a folha");

  const [first, ...rest] = label.getPages();
  // medida falhou: usa a página inteira (só fica menor), em vez de perder o pedido
  const boxes = await measure(labelBytes, 1).catch((): Array<Box | null> => []);
  if (boxes[0] === null) throw new JobError("A etiqueta veio em branco");
  const whole = pageBox(first);
  const crop = usable(boxes[0]) ? boxes[0] : whole;
  const rotation = first.getRotation().angle;
  const embedded = await attempt(LABEL_ERROR, () => embedCrop(doc, first, crop));
  const size = { width: crop.width, height: crop.height };
  const wholeVisual = visualSize({ width: whole.width, height: whole.height }, rotation);
  const alone = fitToPage(wholeVisual, wholePageFit(wholeVisual)).scale;
  const placement = placeInRegion(visualSize(size, rotation), region, alone);
  const draw = orientPlacement(size, placement, rotation);

  const page = doc.addPage([LABEL_PAGE.width, LABEL_PAGE.height]);
  page.drawPage(embedded, { x: draw.x, y: draw.y, xScale: draw.scale, yScale: draw.scale, rotate: degrees(draw.rotate) });
  drawDace(page, dace, SHEET_MARGIN, SHEET_MARGIN);
  // etiqueta com mais de uma página (raro): as outras saem inteiras depois
  for (const extra of rest) await attempt(LABEL_ERROR, () => placePage(doc, extra, pageBox(extra), wholePageFit));

  const notes: string[] = [];
  if (placement.scale < alone * SMALL_LABEL_RATIO) {
    notes.push("A etiqueta saiu bem reduzida para caber a DACE; confira se o código de barras dela lê");
  }
  return { doc, notes, combined: true };
}

/** Plano B: etiqueta numa folha e a DACE oficial na(s) seguinte(s). */
async function buildSeparate(label: PDFDocument, daceBytes: ArrayBuffer, format: LabelJob["daceFormat"], measure: MeasureContent): Promise<Built> {
  const notes: string[] = [];
  const doc = await PDFDocument.create();
  for (const page of label.getPages()) {
    await attempt(LABEL_ERROR, () => placePage(doc, page, pageBox(page), wholePageFit));
  }
  const dace = await loadPdf(daceBytes, DACE_ERROR);
  const dacePages = dace.getPages();
  if (format !== "a4") {
    for (const page of dacePages) await attempt(DACE_ERROR, () => placePage(doc, page, pageBox(page), wholePageFit));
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

async function buildJob(job: LabelJob, measure: MeasureContent, readText: ReadText): Promise<Built> {
  const label = await loadPdf(job.label, LABEL_ERROR);
  if (!job.daceData && !job.dace) {
    const doc = await PDFDocument.create();
    for (const page of label.getPages()) {
      await attempt(LABEL_ERROR, () => placePage(doc, page, pageBox(page), wholePageFit));
    }
    return { doc, notes: [], combined: false };
  }

  let data = job.daceData ?? null;
  if (!data && job.dace && job.daceFormat === "a4") {
    data = await readText(job.dace).then(parseEnvialiDace, (): null => null);
  }
  if (data) {
    try {
      return await buildCombined(label, job.label, data, measure);
    } catch (err: unknown) {
      if (err instanceof JobError && err.message === LABEL_ERROR) throw err;
      if (!job.dace) throw new JobError("Não deu para montar a DACE deste pedido; imprima pela plataforma");
    }
  }
  if (!job.dace) throw new JobError(DACE_ERROR);
  // DACE oficial na folha seguinte; envio com DC-e não sai sem a DACE (DACE ilegível derruba o pedido)
  const built = await buildSeparate(label, job.dace, job.daceFormat, measure);
  built.notes.unshift("A DACE saiu numa folha separada; cole as duas por fora da caixa");
  return built;
}

/** Gera o PDF 10x15 do lote. Pedido com arquivo ilegível fica de fora e vira aviso; o resto sai normal. */
export async function composeLabelsPdf(
  jobs: LabelJob[],
  opts: { measure?: MeasureContent; readText?: ReadText } = {},
): Promise<ComposeResult> {
  const measure = opts.measure ?? defaultMeasure;
  const readText = opts.readText ?? defaultReadText;
  const out = await PDFDocument.create();
  out.setTitle("Etiquetas 10x15");
  out.setProducer("SpyPro");
  out.setCreator("SpyPro");
  const warnings: ComposeWarning[] = [];
  const included: string[] = [];
  const combined: string[] = [];

  for (const job of jobs) {
    try {
      const built = await buildJob(job, measure, readText);
      const pages = await out.copyPages(built.doc, built.doc.getPageIndices());
      for (const page of pages) out.addPage(page);
      for (const message of built.notes) warnings.push({ key: job.key, message });
      included.push(job.key);
      if (built.combined) combined.push(job.key);
    } catch (err: unknown) {
      const message = err instanceof JobError ? err.message : "Não deu para montar a etiqueta";
      warnings.push({ key: job.key, message });
    }
  }

  const pages = out.getPageCount(); // antes do save: lote vazio ganha uma página em branco nele
  const bytes = await out.save();
  return { bytes, pages, warnings, included, combined };
}
