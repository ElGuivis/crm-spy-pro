import { useMemo } from 'react';
import { Button } from '@/components/ui/button';
import type { RFMGroupKey, RFMOverview, RFMSegmentSummary } from '@/lib/rfm/types';
import { RFM_GROUPS, segmentInfo } from '@/lib/rfm/segments';
import { brl, int } from '@/lib/rfm/format';
import { RFMSegmentCard } from './RFMSegmentCard';
import { GROUP_STYLE } from './groupStyles';
import { cn } from '@/lib/utils';

interface RFMSegmentListProps {
  integrationId: string;
  overview: RFMOverview;
  onShowSegment: (segment: string) => void;
  onShowGroup: (group: RFMGroupKey) => void;
}

/** Segmentos por grupo de prioridade, na ordem da tela (proteger, recuperar, 2ª compra, reativar). */
export function RFMSegmentList({ integrationId, overview, onShowSegment, onShowGroup }: RFMSegmentListProps) {
  const byName = useMemo(() => {
    const m = new Map<string, RFMSegmentSummary>();
    for (const s of overview.segments) m.set(s.name, s);
    return m;
  }, [overview.segments]);
  const groupTotals = useMemo(() => new Map(overview.groups.map((g) => [g.key, g])), [overview.groups]);
  const active = overview.totals.customers_active;

  return (
    <section aria-labelledby="rfm-segments-title" className="space-y-4">
      <div>
        <h2 id="rfm-segments-title" className="text-lg font-semibold">Segmentos: quem são e o que fazer</h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          Números só de quem comprou dentro da janela. “Pedidos com cupom” mostra quanto o segmento depende de desconto.
        </p>
      </div>

      {RFM_GROUPS.map((g) => {
        const style = GROUP_STYLE[g.key];
        const Icon = style.icon;
        const totals = groupTotals.get(g.key);
        const withCustomers = g.segments.flatMap((name) => {
          const summary = byName.get(name);
          const info = segmentInfo(name);
          return summary && info && summary.customers > 0 ? [{ summary, info }] : [];
        });
        const emptyNames = g.segments.filter((name) => !withCustomers.some((s) => s.info.name === name));

        return (
          <div key={g.key} className="space-y-3">
            <div className="flex flex-col gap-2 border-b pb-2 sm:flex-row sm:items-end sm:justify-between">
              <div className="flex items-start gap-2">
                <span className={cn('mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md border-2 text-foreground', style.tint, style.border)} aria-hidden>
                  <Icon className="h-3.5 w-3.5" />
                </span>
                <div>
                  <h3 className="font-semibold">{g.title}</h3>
                  <p className="text-sm text-muted-foreground">{g.description}</p>
                </div>
              </div>
              <div className="flex items-center gap-3 sm:shrink-0">
                <p className="text-sm tabular-nums text-muted-foreground">
                  {int(totals?.customers ?? 0)} clientes, {brl(totals?.revenue ?? 0)}
                </p>
                {(totals?.customers ?? 0) > 0 && (
                  <Button size="sm" variant="ghost" onClick={() => onShowGroup(g.key)}>
                    Ver todos
                  </Button>
                )}
              </div>
            </div>

            {withCustomers.length > 0 && (
              <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
                {withCustomers.map(({ summary, info }) => (
                  <RFMSegmentCard
                    key={info.name}
                    integrationId={integrationId}
                    info={info}
                    summary={summary}
                    activeTotal={active}
                    onShowClients={onShowSegment}
                  />
                ))}
              </div>
            )}
            {emptyNames.length > 0 && (
              <p className="text-xs text-muted-foreground">Sem clientes agora: {emptyNames.join(', ')}.</p>
            )}
          </div>
        );
      })}
    </section>
  );
}
