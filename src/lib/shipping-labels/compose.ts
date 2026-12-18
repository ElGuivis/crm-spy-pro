/**
 * Monta o PDF 10x15 do lote para impressora térmica: UMA folha por pedido, com a etiqueta em cima
 * (recortada no conteúdo, reduzida só o necessário) e a DACE resumida compacta embaixo.
 * DACE: dados prontos do servidor (Melhor Envio) ou lidos do PDF oficial (Enviali). Se não der para montar
 * a compacta, a DACE oficial sai na folha seguinte (como antes) e o pedido ganha um aviso.
 * Cada pedido é montado num documento à parte: se algo dele falhar, só ele fica de fora.
 */
import { PDFDocument, degrees } from "pdf-lib";
import { LABEL_PAGE, fitToPage, orientPlacement, placeInRegion, visualSize, type Box } from "./layout";
import type { DaceData, PdfTextItem } from "./dace-data";
import { parseEnvialiDace } from "./enviali-dace";
import { drawDace, embedDaceFonts, layoutDace } from "./dace-resumida";
import {
  DACE_ERROR,
  JobError,
  LABEL_ERROR,
  attempt,
  buildSeparate,
  embedCrop,
  loadPdf,
  pageBox,
  placeWholePages,
  usable,
  wholePageFit,
  type Built,
  type MeasureContent,
} from "./compose-pages";

export type { MeasureContent };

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
export type ReadText = (pdf: ArrayBuffer) => Promise<PdfTextItem[][]>;

const SHEET_MARGIN = 4.25; // 1,5 mm
const LABEL_DACE_GAP = 5.67; // 2 mm entre a etiqueta e a DACE
const MIN_LABEL_AREA = 0.45; // a etiqueta precisa de pelo menos 45% da altura da folha
const SMALL_LABEL_RATIO = 0.62; // abaixo disso (em relação ao tamanho sozinha) vira aviso

async function defaultMeasure(pdf: ArrayBuffer, maxPages?: number): Promise<Array<Box | null>> {
  const { measureContentBoxes } = await import("./content-box");
  return measureContentBoxes(pdf, maxPages);
}

async function defaultReadText(pdf: ArrayBuffer): Promise<PdfTextItem[][]> {
  const { extractPdfText } = await import("./pdf-text");
  return extractPdfText(pdf);
}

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
  await placeWholePages(doc, rest, LABEL_ERROR);

  const notes: string[] = [];
  if (placement.scale < alone * SMALL_LABEL_RATIO) {
    notes.push("A etiqueta saiu bem reduzida para caber a DACE; confira se o código de barras dela lê");
  }
  return { doc, notes, combined: true };
}

async function buildJob(job: LabelJob, measure: MeasureContent, readText: ReadText): Promise<Built> {
  const label = await loadPdf(job.label, LABEL_ERROR);
  if (!job.daceData && !job.dace) {
    const doc = await PDFDocument.create();
    await placeWholePages(doc, label.getPages(), LABEL_ERROR);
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
