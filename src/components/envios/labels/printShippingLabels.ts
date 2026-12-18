// Monta o arquivo de impressão: uma folha 10x15 por pedido, com a etiqueta em cima e a DACE resumida embaixo.
// O PDF é montado no navegador: o servidor só repassa os arquivos (e, no Melhor Envio, os dados da DC-e).
// A DACE do Melhor Envio vem pronta em `label.dace`; a do Enviali é lida do PDF oficial.
// Envio com DC-e SEMPRE leva a DACE (é obrigatória por fora do pacote): não há opção de imprimir só a etiqueta.
import { fetchLabelFile, labelKey, type ReadyLabel } from './useShippingLabels';

export const MAX_LABELS_PER_PRINT = 60;
const CONCURRENCY = 3;

export interface PrintProgress { phase: 'download' | 'compose'; done: number; total: number }
export interface PrintIssue { label: ReadyLabel; message: string }
export interface PrintOutcome {
  blob: Blob | null;
  pages: number;
  printed: ReadyLabel[];
  failed: PrintIssue[];
  warnings: PrintIssue[];
}

const describe = (l: ReadyLabel) => (l.orderNumber ? `pedido ${l.orderNumber}` : l.recipient ?? l.id);

export async function buildLabelsPdf(
  labels: ReadyLabel[],
  opts: { onProgress?: (p: PrintProgress) => void } = {},
): Promise<PrintOutcome> {
  const queue = labels.slice(0, MAX_LABELS_PER_PRINT);
  const files = new Map<string, { label: ArrayBuffer; dace: ArrayBuffer | null }>();
  const failed: PrintIssue[] = [];
  let done = 0;
  let next = 0;
  opts.onProgress?.({ phase: 'download', done: 0, total: queue.length });

  const worker = async () => {
    while (next < queue.length) {
      const l = queue[next++];
      try {
        // PDF da DACE: o do Enviali para ler os campos; o do ME só quando o servidor não montou os dados
        const wantDaceFile = l.needsDace && !l.dace;
        const [label, dace] = await Promise.all([
          fetchLabelFile(l, 'label'),
          wantDaceFile ? fetchLabelFile(l, 'dace') : Promise.resolve(null),
        ]);
        files.set(labelKey(l), { label, dace });
      } catch (e) {
        failed.push({ label: l, message: e instanceof Error ? e.message : String(e) });
      }
      opts.onProgress?.({ phase: 'download', done: ++done, total: queue.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, queue.length) }, worker));

  // mantém a ordem escolhida na tela
  const ready = queue.filter((l) => files.has(labelKey(l)));
  if (!ready.length) return { blob: null, pages: 0, printed: [], failed, warnings: [] };

  opts.onProgress?.({ phase: 'compose', done: 0, total: ready.length });
  const { composeLabelsPdf } = await import('@/lib/shipping-labels/compose');
  const result = await composeLabelsPdf(ready.map((l) => {
    const f = files.get(labelKey(l))!;
    const daceData = l.needsDace ? l.dace : null;
    return { key: labelKey(l), label: f.label, dace: f.dace, daceFormat: l.daceFormat, daceData };
  }));

  const byKey = new Map(ready.map((l) => [labelKey(l), l]));
  const included = new Set(result.included);
  const warnings: PrintIssue[] = [];
  for (const w of result.warnings) {
    const l = byKey.get(w.key);
    if (!l) continue;
    (included.has(w.key) ? warnings : failed).push({ label: l, message: w.message });
  }
  // job que ficou de fora sem aviso próprio (não deveria acontecer, mas não some calado)
  for (const l of ready) {
    if (!included.has(labelKey(l)) && !failed.some((f) => f.label === l)) {
      failed.push({ label: l, message: `Não deu para montar a folha do ${describe(l)}` });
    }
  }
  const printed = ready.filter((l) => included.has(labelKey(l)));
  const blob = printed.length
    ? new Blob([result.bytes as BlobPart], { type: 'application/pdf' })
    : null;
  return { blob, pages: result.pages, printed, failed, warnings };
}

export function labelsFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `etiquetas-10x15-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.pdf`;
}
