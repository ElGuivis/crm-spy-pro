import { Printer, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import type { PrintProgress } from './printShippingLabels';

interface PrintBarProps {
  orders: number;
  sheets: number;
  daceOrders: number;
  includeDace: boolean;
  onIncludeDaceChange: (v: boolean) => void;
  onPrint: () => void;
  onClear: () => void;
  progress: PrintProgress | null;
}

const MAX_GLYPHS = 6;

/** Cada pedido vira 1 ou 2 adesivos 10x15: a etiqueta (cheia) e a DACE (com linhas) */
function SheetGlyphs({ orders, withDace }: { orders: number; withDace: boolean }) {
  const shown = Math.min(orders, MAX_GLYPHS);
  return (
    <div className="hidden items-end gap-1.5 sm:flex" aria-hidden="true">
      {Array.from({ length: shown }, (_, i) => (
        <div key={i} className="flex gap-0.5">
          <span className="h-6 w-4 rounded-[2px] bg-primary" />
          {withDace && (
            <span className="flex h-6 w-4 flex-col justify-center gap-[3px] rounded-[2px] border border-primary/60 bg-background px-[3px]">
              <span className="h-px bg-primary/60" /><span className="h-px bg-primary/60" /><span className="h-px bg-primary/60" />
            </span>
          )}
        </div>
      ))}
      {orders > MAX_GLYPHS && <span className="text-xs text-muted-foreground">+{orders - MAX_GLYPHS}</span>}
    </div>
  );
}

export function PrintBar({ orders, sheets, daceOrders, includeDace, onIncludeDaceChange, onPrint, onClear, progress }: PrintBarProps) {
  const busy = progress !== null;
  const status = !progress ? null
    : progress.phase === 'download' ? `Baixando ${progress.done} de ${progress.total}…`
    : 'Montando o arquivo 10×15…';

  return (
    <div className="sticky bottom-0 z-20 -mx-4 border-t bg-background px-4 py-3 shadow-[0_-6px_16px_-10px_rgb(0_0_0/0.35)] md:-mx-6 md:px-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-5">
        <div className="flex min-w-0 flex-1 items-center gap-4">
          <SheetGlyphs orders={orders} withDace={includeDace && daceOrders > 0} />
          <div className="min-w-0">
            <p className="font-medium">
              {orders} {orders === 1 ? 'pedido' : 'pedidos'} · {sheets} {sheets === 1 ? 'folha' : 'folhas'} 10×15
            </p>
            <p className="text-sm text-muted-foreground" aria-live="polite">
              {status ?? (includeDace && daceOrders > 0 ? 'Etiqueta e DACE de cada pedido, uma depois da outra' : 'Só as etiquetas')}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="include-dace" checked={includeDace} onCheckedChange={onIncludeDaceChange} disabled={busy || daceOrders === 0} />
          <Label htmlFor="include-dace" className="text-sm">Incluir a DACE</Label>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="ghost" onClick={onClear} disabled={busy}>Limpar</Button>
          <Button onClick={onPrint} disabled={busy || orders === 0} className="flex-1 sm:flex-none">
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Printer className="mr-2 h-4 w-4" />}
            {busy ? 'Preparando…' : `Imprimir ${orders === 1 ? 'etiqueta' : `${orders} etiquetas`}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
