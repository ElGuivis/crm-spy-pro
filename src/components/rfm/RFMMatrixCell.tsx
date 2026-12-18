import { memo } from 'react';
import type { RFMBounds, RFMGridCell } from '@/lib/rfm/types';
import { segmentInfo, groupInfo } from '@/lib/rfm/segments';
import { brl, brlCompact, int } from '@/lib/rfm/format';
import { frequencyRange, recencyRange } from '@/lib/rfm/rulers';
import { cn } from '@/lib/utils';
import { cellValue, type MatrixMetric } from '@/lib/rfm/profit';
import { GROUP_STYLE } from './groupStyles';

interface RFMMatrixCellProps {
  cell: RFMGridCell;
  metric: MatrixMetric;
  /** Maior valor da métrica entre as 25 células (para a barrinha de tamanho). */
  max: number;
  active: boolean;
  bounds: { recency: RFMBounds; frequency: RFMBounds };
  onSelect: (r: number, f: number) => void;
}

/** Uma célula R×F: cor do grupo do segmento que mais aparece nela, número, segmento(s) e barra de tamanho. */
export const RFMMatrixCell = memo(function RFMMatrixCell({ cell, metric, max, active, bounds, onSelect }: RFMMatrixCellProps) {
  const top = cell.segments[0];
  const group = segmentInfo(top?.name)?.group;
  const style = group ? GROUP_STYLE[group] : null;
  const value = cellValue(cell, metric);
  // lucro negativo não tem barra (a largura não fica negativa)
  const share = max > 0 && value > 0 ? Math.max(4, Math.round((value / max) * 100)) : 0;
  const empty = cell.customers === 0;
  const extra = cell.segments.length - 1;

  const where = `Última compra há ${recencyRange(bounds.recency, cell.r)}, ${frequencyRange(bounds.frequency, cell.f)}`;
  const who = empty
    ? 'nenhum cliente'
    : `${int(cell.customers)} ${cell.customers === 1 ? 'cliente' : 'clientes'}, ${brl(cell.revenue)} na janela` +
      (cell.profit != null ? `, lucro de ${brl(cell.profit)}. ` : '. ') +
      `Segmentos: ${cell.segments.map((s) => `${s.name} (${int(s.customers)})`).join(', ')}.` +
      (group ? ` Grupo: ${groupInfo(group).title}.` : '');

  return (
    <button
      type="button"
      onClick={() => onSelect(cell.r, cell.f)}
      aria-pressed={active}
      aria-label={`${where}: ${who}`}
      title={empty ? undefined : `${where}\n${who}`}
      className={cn(
        'relative flex min-h-[68px] flex-col justify-between gap-1 overflow-hidden rounded-md py-1.5 pl-2.5 pr-1.5 text-left sm:min-h-[84px] sm:py-2 sm:pl-3 sm:pr-2',
        'transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
        empty ? 'border border-dashed text-muted-foreground' : style?.tint ?? 'bg-muted',
        active && 'ring-2 ring-foreground ring-offset-2 ring-offset-background',
        !empty && 'hover:shadow-sm',
      )}
    >
      {!empty && <span className={cn('absolute inset-y-0 left-0 w-1', style?.solid ?? 'bg-muted-foreground')} aria-hidden />}
      <span className="text-sm font-semibold tabular-nums leading-none sm:text-base">
        {empty ? '—' : metric === 'customers' ? int(value) : brlCompact(value)}
      </span>
      {!empty && top && (
        // no celular o quadrado tem ~30 px úteis e o nome sairia cortado: fica só o número e a cor (o toque abre o detalhe)
        <span className="hidden text-xs leading-tight text-foreground/80 sm:line-clamp-2">
          {top.name}
          {extra > 0 && <span className="text-muted-foreground"> +{extra}</span>}
        </span>
      )}
      {!empty && (
        <span className="block h-1 w-full rounded-full bg-foreground/10" aria-hidden>
          <span className={cn('block h-full rounded-full', style?.solid ?? 'bg-muted-foreground')} style={{ width: `${share}%` }} />
        </span>
      )}
    </button>
  );
});
