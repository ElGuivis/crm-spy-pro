import { Button } from '@/components/ui/button';
import { Users, X } from 'lucide-react';
import type { RFMBounds, RFMGridCell } from '@/lib/rfm/types';
import { segmentInfo } from '@/lib/rfm/segments';
import { brl, int } from '@/lib/rfm/format';
import { frequencyRange, recencyRange } from '@/lib/rfm/rulers';
import { RFMSegmentActions } from '@/components/rfm/actions/RFMSegmentActions';
import { channelHintForSegmentNames } from '@/components/rfm/actions/rfmActionsLib';
import { styleOfSegment } from './groupStyles';
import { cn } from '@/lib/utils';

interface RFMMatrixDetailProps {
  integrationId: string;
  cell: RFMGridCell;
  bounds: { recency: RFMBounds; frequency: RFMBounds };
  months: number;
  onShowClients: () => void;
  onClear: () => void;
}

/** Painel do quadrado escolhido: quem está nele, o próximo passo e o menu "Agir". */
export function RFMMatrixDetail({ integrationId, cell, bounds, months, onShowClients, onClear }: RFMMatrixDetailProps) {
  const top = cell.segments[0];
  const info = segmentInfo(top?.name);
  const empty = cell.customers === 0;

  return (
    <div className="rounded-lg border bg-muted/30 p-4" aria-live="polite">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <p className="text-sm font-semibold">
            Última compra há {recencyRange(bounds.recency, cell.r)}
          </p>
          <p className="text-sm text-muted-foreground">Pedidos nos últimos {months} meses: {frequencyRange(bounds.frequency, cell.f)}</p>
        </div>
        <Button variant="ghost" size="icon" className="h-8 w-8 shrink-0" onClick={onClear} aria-label="Fechar o quadrado escolhido">
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>

      {empty ? (
        <p className="mt-3 text-sm text-muted-foreground">Nenhum cliente neste quadrado agora.</p>
      ) : (
        <>
          <p className="mt-3 text-sm">
            <span className="font-semibold tabular-nums">{int(cell.customers)}</span> {cell.customers === 1 ? 'cliente' : 'clientes'},{' '}
            <span className="font-semibold tabular-nums">{brl(cell.revenue)}</span> em compras na janela
            {cell.profit != null && <>, <span className="font-semibold tabular-nums">{brl(cell.profit)}</span> de lucro</>}.
          </p>
          <ul className="mt-2 flex flex-wrap gap-2">
            {cell.segments.map((s) => {
              const st = styleOfSegment(s.name);
              return (
                <li key={s.name} className="flex items-center gap-1.5 rounded-full border bg-background px-2.5 py-0.5 text-xs">
                  <span className={cn('h-2 w-2 rounded-full', st?.solid ?? 'bg-muted-foreground')} aria-hidden />
                  {s.name}
                  <span className="tabular-nums text-muted-foreground">{int(s.customers)}</span>
                </li>
              );
            })}
          </ul>
          {info && (
            <p className="mt-3 max-w-prose text-sm">
              <span className="font-medium">Próximo passo ({info.name}): </span>
              <span className="text-muted-foreground">{info.action}</span>
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" className="gap-1.5" onClick={onShowClients}>
              <Users className="h-4 w-4" aria-hidden />
              Ver {cell.customers === 1 ? 'o cliente' : `os ${int(cell.customers)} clientes`}
            </Button>
            <RFMSegmentActions
              integrationId={integrationId}
              label={`${top?.name ?? 'Quadrado'} (recência ${cell.r}, pedidos ${cell.f})`}
              rules={{ r_min: cell.r, r_max: cell.r, f_min: cell.f, f_max: cell.f, in_window: true }}
              size="sm"
              channelHint={channelHintForSegmentNames(cell.segments.map((s) => s.name))}
            />
          </div>
        </>
      )}
    </div>
  );
}
