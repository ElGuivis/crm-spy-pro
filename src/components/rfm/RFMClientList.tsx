import { useCallback, useState } from 'react';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import type { RFMOverview } from '@/lib/rfm/types';
import { int } from '@/lib/rfm/format';
import { profitOf } from '@/lib/rfm/profit';
import { CLIENT_PAGE_SIZE, useRFMClients, type RFMClientFilter, type RFMClientRow as Row } from '@/hooks/useRFMClients';
import { RFMClientFilters } from './RFMClientFilters';
import { CLIENT_GRID, RFMClientRow } from './RFMClientRow';
import { RFMClientDetailDialog } from './RFMClientDetailDialog';
import { cn } from '@/lib/utils';

interface RFMClientListProps {
  integrationId: string;
  overview: RFMOverview;
  filter: RFMClientFilter;
  page: number;
  onFilterChange: (next: RFMClientFilter) => void;
  onPageChange: (page: number) => void;
}

/** Lista de clientes com filtros; cada página vem do servidor (nada de baixar a base inteira). */
export function RFMClientList({ integrationId, overview, filter, page, onFilterChange, onPageChange }: RFMClientListProps) {
  const { data, isLoading, isFetching, error } = useRFMClients(integrationId, filter, page);
  const [selected, setSelected] = useState<Row | null>(null);
  const open = useCallback((row: Row) => setSelected(row), []);

  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / CLIENT_PAGE_SIZE));
  const from = total === 0 ? 0 : page * CLIENT_PAGE_SIZE + 1;
  const to = Math.min(total, (page + 1) * CLIENT_PAGE_SIZE);
  const bounds = overview.effective ? { recency: overview.effective.bounds.recency, frequency: overview.effective.bounds.frequency } : null;

  return (
    <Card>
      <CardHeader className="space-y-1">
        <h2 className="flex items-center gap-2 text-lg font-semibold leading-none tracking-tight">
          Clientes
          {isFetching && !isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Atualizando" />}
        </h2>
        <CardDescription>Toque num cliente para ver por que ele está no segmento e o que fazer.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <RFMClientFilters filter={filter} onChange={onFilterChange} bounds={bounds} months={overview.settings.window_months} showProfit={profitOf(overview) !== null} />

        <p className="text-sm text-muted-foreground" aria-live="polite">
          {isLoading ? 'Carregando…' : total === 0 ? 'Nenhum cliente com esses filtros.' : `Mostrando ${int(from)}–${int(to)} de ${int(total)} clientes`}
        </p>

        {error ? (
          <p className="rounded-md border border-dashed p-4 text-sm text-muted-foreground">
            Não foi possível carregar os clientes agora. Tente de novo em instantes.
          </p>
        ) : isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-14 w-full" />)}
          </div>
        ) : (
          <div className="overflow-hidden rounded-md border">
            <div className={cn('hidden gap-x-3 border-b bg-muted/40 px-3 py-2 text-xs font-medium text-muted-foreground md:grid', CLIENT_GRID)} aria-hidden>
              <span>Cliente</span>
              <span>Segmento</span>
              <span>Última compra</span>
              <span>Pedidos</span>
              <span className="text-right">Gasto</span>
            </div>
            <ul className={cn('divide-y', isFetching && 'opacity-60 motion-safe:transition-opacity')}>
              {(data?.rows ?? []).map((row) => <RFMClientRow key={row.id} row={row} onOpen={open} />)}
            </ul>
          </div>
        )}

        {pages > 1 && (
          <nav className="flex items-center justify-between gap-2" aria-label="Páginas da lista de clientes">
            <span className="text-sm text-muted-foreground">Página {int(page + 1)} de {int(pages)}</span>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page === 0} onClick={() => onPageChange(page - 1)} className="gap-1">
                <ChevronLeft className="h-4 w-4" aria-hidden />
                Anterior
              </Button>
              <Button variant="outline" size="sm" disabled={page >= pages - 1} onClick={() => onPageChange(page + 1)} className="gap-1">
                Próxima
                <ChevronRight className="h-4 w-4" aria-hidden />
              </Button>
            </div>
          </nav>
        )}
      </CardContent>

      <RFMClientDetailDialog
        client={selected}
        overview={overview}
        onOpenChange={(o) => { if (!o) setSelected(null); }}
      />
    </Card>
  );
}
