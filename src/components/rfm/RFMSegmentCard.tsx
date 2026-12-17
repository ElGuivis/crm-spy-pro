import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Users } from 'lucide-react';
import type { RFMSegmentSummary } from '@/lib/rfm/types';
import type { RFMSegmentInfo } from '@/lib/rfm/segments';
import { brl, daysAgo, dec, int, pct } from '@/lib/rfm/format';
import { marginPct } from '@/lib/rfm/profit';
import { RFMSegmentActions } from '@/components/rfm/actions/RFMSegmentActions';
import { channelHintOf, GROUP_STYLE } from './groupStyles';
import { cn } from '@/lib/utils';

/** A partir daqui o segmento "depende de desconto" (metade ou mais dos pedidos com cupom). */
export const COUPON_DEPENDENT_SHARE = 50;

interface RFMSegmentCardProps {
  integrationId: string;
  info: RFMSegmentInfo;
  summary: RFMSegmentSummary;
  /** Clientes ativos (para o % do segmento). */
  activeTotal: number;
  onShowClients: (segment: string) => void;
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{value}</dd>
    </div>
  );
}

/** Cartão de um segmento: quem são, números, dependência de cupom, categorias, próximo passo e "Agir". */
export function RFMSegmentCard({ integrationId, info, summary, activeTotal, onShowClients }: RFMSegmentCardProps) {
  const style = GROUP_STYLE[info.group];
  const share = activeTotal > 0 ? (summary.customers / activeTotal) * 100 : 0;
  const couponHigh = summary.coupon_share !== null && summary.coupon_share >= COUPON_DEPENDENT_SHARE;

  return (
    <article className="relative flex flex-col gap-3 overflow-hidden rounded-lg border bg-card p-4 pl-5" aria-labelledby={`seg-${info.rank}`}>
      <span className={cn('absolute inset-y-0 left-0 w-1', style.solid)} aria-hidden />
      <header className="space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <h4 id={`seg-${info.rank}`} className="font-semibold">{info.name}</h4>
          <p className="text-sm tabular-nums">
            <span className="font-semibold">{int(summary.customers)}</span>
            <span className="text-muted-foreground"> clientes ({pct(share)})</span>
          </p>
        </div>
        <p className="text-sm text-muted-foreground">{info.who}</p>
      </header>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-2">
        <Stat label="Receita na janela" value={brl(summary.revenue)} />
        <Stat label="Gasto médio por cliente" value={brl(summary.avg_revenue)} />
        <Stat label="Última compra, em média" value={daysAgo(summary.avg_recency_days)} />
        <Stat label="Pedidos por cliente" value={dec(summary.avg_orders)} />
        {summary.profit != null && (
          <>
            <Stat label="Lucro na janela" value={brl(summary.profit)} />
            <Stat label="Margem" value={(() => { const m = marginPct(summary.profit, summary.revenue); return m == null ? '—' : pct(m); })()} />
          </>
        )}
      </dl>

      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="text-muted-foreground">Pedidos com cupom:</span>
        <span className="font-medium tabular-nums">{summary.coupon_share === null ? '—' : pct(summary.coupon_share)}</span>
        {couponHigh && (
          <Badge variant="outline" className="border-[#f2a600] font-normal dark:border-[#d28e05]">
            Depende de desconto
          </Badge>
        )}
      </div>

      {summary.top_categories.length > 0 && (
        <div className="text-sm">
          <p className="text-muted-foreground">Mais compram:</p>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {summary.top_categories.map((c) => (
              <li key={c.name} className="rounded-full bg-muted px-2 py-0.5 text-xs">
                {c.name} <span className="tabular-nums text-muted-foreground">({int(c.customers)})</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-md bg-muted/50 p-3 text-sm">
        <p><span className="font-medium">Próximo passo: </span>{info.action}</p>
        <p className="mt-1 text-xs text-muted-foreground">Cupom: {info.coupon}. Contato: {info.contact}. Para medir: {info.measure}.</p>
      </div>

      <div className="mt-auto flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" className="gap-1.5" onClick={() => onShowClients(info.name)}>
          <Users className="h-4 w-4" aria-hidden />
          Ver clientes
        </Button>
        <RFMSegmentActions
          integrationId={integrationId}
          label={info.name}
          rules={{ segment_name: info.name, in_window: true }}
          size="sm"
          channelHint={channelHintOf(info.name)}
        />
      </div>
    </article>
  );
}
