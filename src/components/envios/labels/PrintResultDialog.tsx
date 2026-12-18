import { Download, ExternalLink, AlertTriangle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { PrintIssue } from './printShippingLabels';

export interface PrintResult {
  url: string | null;
  fileName: string;
  pages: number;
  printedCount: number;
  failed: PrintIssue[];
  warnings: PrintIssue[];
  /** o PDF já foi aberto numa aba nova */
  opened: boolean;
}

const who = (i: PrintIssue) => (i.label.orderNumber ? `Pedido ${i.label.orderNumber}` : i.label.recipient ?? 'Etiqueta');

function IssueList({ title, items }: { title: string; items: PrintIssue[] }) {
  if (!items.length) return null;
  return (
    <div className="rounded-md border border-amber-300/70 bg-amber-50 p-3 text-sm dark:border-amber-700/60 dark:bg-amber-950/30">
      <p className="mb-1.5 flex items-center gap-1.5 font-medium text-amber-900 dark:text-amber-200">
        <AlertTriangle className="h-4 w-4" />{title}
      </p>
      <ul className="space-y-1 text-amber-900/90 dark:text-amber-100/90">
        {items.map((i) => <li key={`${i.label.provider}:${i.label.id}:${i.message}`}><b>{who(i)}</b>: {i.message}</li>)}
      </ul>
    </div>
  );
}

export function PrintResultDialog({ result, onClose }: { result: PrintResult | null; onClose: () => void }) {
  const ok = !!result?.url;
  return (
    <Dialog open={!!result} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        {result && (
          <>
            <DialogHeader>
              <DialogTitle>{ok ? 'Arquivo pronto para imprimir' : 'Nenhuma etiqueta foi montada'}</DialogTitle>
              <DialogDescription>
                {ok
                  ? `${result.pages} ${result.pages === 1 ? 'folha' : 'folhas'} 10×15 de ${result.printedCount} ${result.printedCount === 1 ? 'pedido' : 'pedidos'}.${result.opened ? ' O arquivo abriu numa aba nova.' : ''}`
                  : 'Veja abaixo o motivo de cada pedido e tente de novo.'}
              </DialogDescription>
            </DialogHeader>

            {ok && (
              <div className="space-y-2 text-sm">
                <p>Na janela de impressão escolha a impressora de etiquetas com <b>papel 10 × 15 cm</b>, <b>escala 100% (tamanho real)</b> e <b>sem margens</b>.</p>
                <p className="text-muted-foreground">Cole a folha inteira do lado de fora da caixa: a DACE (parte de baixo) precisa ficar com o código de barras e o QR Code à vista.</p>
              </div>
            )}

            <IssueList title="Ficaram de fora" items={result.failed} />
            <IssueList title="Confira antes de colar" items={result.warnings} />

            <DialogFooter className="gap-2 sm:gap-2">
              {ok && (
                <>
                  <Button variant="outline" asChild>
                    <a href={result.url!} download={result.fileName}><Download className="mr-2 h-4 w-4" />Baixar PDF</a>
                  </Button>
                  <Button asChild>
                    <a href={result.url!} target="_blank" rel="noopener"><ExternalLink className="mr-2 h-4 w-4" />Abrir para imprimir</a>
                  </Button>
                </>
              )}
              {!ok && <Button onClick={onClose}>Fechar</Button>}
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
