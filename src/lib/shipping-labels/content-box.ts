/**
 * Mede, página a página, onde está o conteúdo de um PDF (pixels não brancos), para recortar a DACE A4.
 * Usa o pdf.js (build legado) só para desenhar a página num canvas; o PDF final é montado pelo pdf-lib.
 * CSP do site: sem eval (isEvalSupported: false) e worker servido do próprio domínio (?url do Vite).
 */
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { contentBoxFromPixels, pixelBoxToPdfBox, type Box } from "./layout";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
type PdfDoc = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;
type PdfPage = Awaited<ReturnType<PdfDoc["getPage"]>>;

const RENDER_SCALE = 1.5;
const MAX_CANVAS_SIDE = 4096; // página gigante: reduz a escala para não estourar a memória
const PAD_PT = 4; // folga em volta do conteúdo

let pdfjsPromise: Promise<PdfJs> | null = null;

function loadPdfJs(): Promise<PdfJs> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs").then(
      (mod) => {
        mod.GlobalWorkerOptions.workerSrc = workerUrl;
        return mod;
      },
      (err: unknown) => {
        pdfjsPromise = null; // deixa tentar de novo (ex.: falha de rede ao baixar o pedaço do bundle)
        throw err;
      },
    );
  }
  return pdfjsPromise;
}

interface Surface {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

function createSurface(width: number, height: number): Surface {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (ctx) return { canvas, ctx };
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("Canvas 2D indisponível neste navegador");
  return { canvas, ctx };
}

function releaseSurface(surface: Surface): void {
  surface.canvas.width = 0;
  surface.canvas.height = 0;
}

async function measurePage(pdfjs: PdfJs, page: PdfPage): Promise<Box | null> {
  // Sem o /Rotate da página: a caixa sai no espaço do próprio PDF, o mesmo do embedPage do pdf-lib.
  const [x1, y1, x2, y2] = page.view;
  const pageSize = { width: x2 - x1, height: y2 - y1 };
  const scale = Math.min(RENDER_SCALE, MAX_CANVAS_SIDE / Math.max(pageSize.width, pageSize.height));
  const viewport = page.getViewport({ scale, rotation: 0 });
  const width = Math.max(1, Math.ceil(viewport.width));
  const height = Math.max(1, Math.ceil(viewport.height));
  const surface = createSurface(width, height);
  try {
    await page.render({
      // OffscreenCanvas funciona no pdf.js (só chama getContext), mas o tipo pede HTMLCanvasElement.
      canvas: surface.canvas as unknown as HTMLCanvasElement,
      viewport,
      // Anotações não entram no PDF montado (embedPage), então também não entram na medida.
      annotationMode: pdfjs.AnnotationMode.DISABLE,
    }).promise;
    const pixels = surface.ctx.getImageData(0, 0, width, height);
    const px = contentBoxFromPixels(pixels.data, width, height);
    if (!px) return null;
    const box = pixelBoxToPdfBox(px, { width: viewport.width, height: viewport.height }, pageSize, PAD_PT);
    return { ...box, x: box.x + x1, y: box.y + y1 };
  } finally {
    releaseSurface(surface);
  }
}

/** Uma caixa por página, em pontos PDF; null = página em branco. */
export async function measureContentBoxes(pdf: ArrayBuffer): Promise<Array<Box | null>> {
  const pdfjs = await loadPdfJs();
  // Cópia: o pdf.js transfere o buffer ao worker e o original ainda vai para o pdf-lib.
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf.slice(0)), isEvalSupported: false });
  let doc: PdfDoc | null = null;
  try {
    doc = await task.promise;
    const boxes: Array<Box | null> = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      try {
        boxes.push(await measurePage(pdfjs, page));
      } finally {
        page.cleanup();
      }
    }
    return boxes;
  } finally {
    if (doc) await doc.destroy();
    else await task.destroy();
  }
}
