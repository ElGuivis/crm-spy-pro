import { memo } from 'react';
import type { RFMClientRow as Row } from '@/hooks/useRFMClients';
import { brl, daysAgo, fmtDay, int } from '@/lib/rfm/format';
import { HISTORIC_STYLE, styleOfSegment } from './groupStyles';
import { cn } from '@/lib/utils';

/** Colunas da lista no computador (no celular cada cliente vira um cartão). */
export const CLIENT_GRID = 'md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,0.8fr)_minmax(0,1fr)]';

export function SegmentLabel({ name, inWindow }: { name: string | null; inWindow: boolean }) {
  const st = styleOfSegment(name, inWindow);
  return (
    <span className="inline-flex items-center gap-1.5 text-sm">
      <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', st?.solid ?? HISTORIC_STYLE.solid)} aria-hidden />
      {inWindow ? name ?? '—' : 'Base histórica'}
    </span>
  );
}

function MobileLabel({ children }: { children: string }) {
  return <span className="block whitespace-nowrap text-[11px] text-muted-foreground md:hidden">{children}</span>;
}

interface Props {
  row: Row;
  onOpen: (row: Row) => void;
}

/** Uma linha da lista de clientes (botão que abre o detalhe). */
export const RFMClientRow = memo(function RFMClientRow({ row, onOpen }: Props) {
  const ordersWindow = row.orders_in_window ?? 0;
  const ordersAll = row.orders_count ?? 0;
  const contact = row.customer_email || row.customer_phone || '';

  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(row)}
        className={cn(
          // no celular a coluna da data é a mais larga ("Última compra" e a data cabem numa linha)
          'grid w-full grid-cols-[minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1fr)] gap-x-3 gap-y-2 px-3 py-3 text-left md:items-center',
          CLIENT_GRID,
          'hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring',
        )}
      >
        <span className="col-span-3 min-w-0 md:col-span-1">
          <span className="block truncate font-medium">{row.customer_name || 'Cliente sem nome'}</span>
          {contact && <span className="block truncate text-xs text-muted-foreground">{contact}</span>}
        </span>
        <span className="col-span-3 md:col-span-1">
          <SegmentLabel name={row.segment_name} inWindow={row.in_window} />
        </span>
        <span className="text-sm">
          <MobileLabel>Última compra</MobileLabel>
          <span className="block tabular-nums">{fmtDay(row.last_order_date)}</span>
          <span className="block text-xs text-muted-foreground">{daysAgo(row.recency_days)}</span>
        </span>
        <span className="text-sm tabular-nums">
          <MobileLabel>Pedidos</MobileLabel>
          <span className="block">{int(row.in_window ? ordersWindow : ordersAll)}</span>
          {row.in_window && ordersAll !== ordersWindow && (
            <span className="block text-xs text-muted-foreground">{int(ordersAll)} desde sempre</span>
          )}
        </span>
        <span className="text-sm tabular-nums md:text-right">
          <MobileLabel>Gasto</MobileLabel>
          <span className="block font-medium">{brl(row.in_window ? row.revenue_in_window : row.revenue_total)}</span>
          {row.in_window && (row.revenue_total ?? 0) !== (row.revenue_in_window ?? 0) && (
            <span className="block text-xs text-muted-foreground">{brl(row.revenue_total)} desde sempre</span>
          )}
          {row.in_window && row.profit_in_window != null && (
            <span className="block text-xs text-muted-foreground">lucro <span className="whitespace-nowrap">{brl(row.profit_in_window)}</span></span>
          )}
        </span>
      </button>
    </li>
  );
});
