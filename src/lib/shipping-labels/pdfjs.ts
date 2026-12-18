/**
 * Carrega o pdf.js (build legado) uma vez, sob demanda, e abre um PDF.
 * CSP do site: sem eval (isEvalSupported: false) e worker servido do próprio domínio (?url do Vite).
 */
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

export type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
export type PdfDoc = Awaited<ReturnType<PdfJs["getDocument"]>["promise"]>;
export type PdfPage = Awaited<ReturnType<PdfDoc["getPage"]>>;

let pdfjsPromise: Promise<PdfJs> | null = null;

export function loadPdfJs(): Promise<PdfJs> {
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

/** Abre o PDF, roda `fn` e fecha. O buffer é copiado: o pdf.js o transfere ao worker e o original segue em uso. */
export async function withPdf<T>(pdf: ArrayBuffer, fn: (doc: PdfDoc, pdfjs: PdfJs) => Promise<T>): Promise<T> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf.slice(0)), isEvalSupported: false });
  let doc: PdfDoc | null = null;
  try {
    doc = await task.promise;
    return await fn(doc, pdfjs);
  } finally {
    if (doc) await doc.destroy();
    else await task.destroy();
  }
}
