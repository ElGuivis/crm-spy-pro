import { useCallback, useState } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import type { RFMOverview } from '@/lib/rfm/types';
import { useRFMUpcoming, type RFMClientRow } from '@/hooks/useRFMClients';
import { daysAgo, fmtDay, int, pct } from '@/lib/rfm/format';
import { SegmentLabel } from './RFMClientRow';
import { RFMClientDetailDialog } from './RFMClientDetailDialog';

function daysUntil(day: string, today: string): number {
  const a = Date.parse(`${day}T12:00:00Z`);
  const b = Date.parse(`${today}T12:00:00Z`);
  return Math.round((a - b) / 86_400_000);
}

function whenText(day: string, today: string): string {
  const d = daysUntil(day, today);
  if (d === 0) return 'hoje';
  if (d === 1) return 'amanhã';
  if (d > 1) return `em ${int(d)} dias`;
  return `passou ${d === -1 ? '1 dia' : `${int(-d)} dias`}`;
}

/**
 * "Quem deve comprar logo": clientes com 2+ compras cuja próxima compra, pelo intervalo médio da própria pessoa,
 * cai entre 15 dias atrás e 30 dias à frente. Os 50 primeiros vêm ordenados do servidor.
 */
export function RFMUpcoming({ integrationId, overview }: { integrationId: string; overview: RFMOverview }) {
  const { data, isLoading, error } = useRFMUpcoming(integrationId, true);
  const [selected, setSelected] = useState<RFMClientRow | null>(null);
  const close = useCallback((o: boolean) => { if (!o) setSelected(null); }, []);

  return (
    <div className="space-y-3">
      <p className="max-w-prose text-sm text-muted-foreground">
        Estimativa pelo intervalo entre as compras de cada pessoa (só quem comprou 2 vezes ou mais). Serve de lembrete para
        mandar novidades perto da data, não é certeza. Mostra até 50 clientes, dos mais atrasados para os mais distantes.
      </p>
      {isLoading ? (
        <div className="space-y-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-12 w-full" />)}</div>
      ) : error ? (
        <p className="text-sm text-muted-foreground">Não foi possível carregar a lista agora.</p>
      ) : !data || data.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Ninguém com compra prevista para os próximos 30 dias.</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {data.rows.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => setSelected(c)}
                className="grid w-full gap-1 px-3 py-2.5 text-left hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_minmax(0,1.3fr)_minmax(0,1fr)] sm:items-center sm:gap-3"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{c.customer_name || 'Cliente sem nome'}</span>
                  <span className="block text-xs text-muted-foreground">
                    Última compra {daysAgo(c.recency_days)}
                    {c.avg_order_interval_days ? `, compra a cada ${int(c.avg_order_interval_days)} dias` : ''}
                  </span>
                </span>
                <SegmentLabel name={c.segment_name} inWindow={c.in_window} />
                <span className="text-sm tabular-nums">
                  {c.predicted_next_purchase_date ? fmtDay(c.predicted_next_purchase_date) : '—'}
                  {c.predicted_next_purchase_date && (
                    <span className="text-muted-foreground"> ({whenText(c.predicted_next_purchase_date, data.today)})</span>
                  )}
                </span>
                <span className="text-sm tabular-nums text-muted-foreground sm:text-right">
                  {c.purchase_probability_30d !== null ? `chance em 30 dias: ${pct(c.purchase_probability_30d)}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <RFMClientDetailDialog client={selected} overview={overview} onOpenChange={close} />
    </div>
  );
}
