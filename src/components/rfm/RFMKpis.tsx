import { Button } from '@/components/ui/button';
import { Info } from 'lucide-react';
import type { RFMOverview } from '@/lib/rfm/types';
import { RFM_HISTORIC, RFM_MIN_CUSTOMERS } from '@/lib/rfm/segments';
import { brl, brlCents, fmtDay, int, pct } from '@/lib/rfm/format';
import { HISTORIC_STYLE } from './groupStyles';

interface TileProps {
  label: string;
  value: string;
  hint: string;
}

function Tile({ label, value, hint }: TileProps) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums tracking-tight">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/** Indicadores da base ativa (quem comprou dentro da janela) e, à parte, a base histórica. */
export function RFMKpis({ overview, onShowHistoric }: { overview: RFMOverview; onShowHistoric: () => void }) {
  const t = overview.totals;
  const months = overview.settings.window_months;
  const HistoricIcon = HISTORIC_STYLE.icon;

  return (
    <section aria-labelledby="rfm-kpis-title" className="space-y-3">
      <h2 id="rfm-kpis-title" className="sr-only">Indicadores</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          label="Clientes ativos"
          value={int(t.customers_active)}
          hint={`Compraram nos últimos ${months} meses (desde ${fmtDay(t.window_start)})`}
        />
        <Tile label="Receita desses clientes" value={brl(t.revenue_active)} hint={`Pedidos pagos nos últimos ${months} meses`} />
        <Tile label="Compraram 2 vezes ou mais" value={pct(t.repeat_rate_active)} hint="Dos clientes ativos. A 2ª compra é o que mais faz a loja crescer" />
        <Tile label="Valor médio por pedido" value={brlCents(t.avg_ticket_active)} hint={`Pedidos dos últimos ${months} meses`} />
      </div>

      {t.customers_historic > 0 && (
        <div className="flex flex-col gap-3 rounded-lg border border-dashed bg-muted/30 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <HistoricIcon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground" aria-hidden />
            <div>
              <p className="text-sm">
                <span className="font-semibold tabular-nums">{int(t.customers_historic)}</span> clientes na base histórica
                <span className="text-muted-foreground"> (sem compra há mais de {months} meses; gastaram {brl(t.revenue_historic)} no passado)</span>
              </p>
              <p className="text-xs text-muted-foreground">Ficam fora da matriz. {RFM_HISTORIC.action}</p>
            </div>
          </div>
          <Button variant="outline" size="sm" onClick={onShowHistoric} className="shrink-0">
            Ver lista
          </Button>
        </div>
      )}
    </section>
  );
}

/** Aviso de base pequena (ex.: loja nova): a matriz oscila muito com poucos clientes. */
export function RFMSmallBaseNotice({ overview }: { overview: RFMOverview }) {
  const active = overview.totals.customers_active;
  if (active >= RFM_MIN_CUSTOMERS) return null;
  return (
    <div role="note" className="flex gap-3 rounded-lg border border-[#f2a600]/50 bg-[#f2a600]/10 p-4 dark:border-[#d28e05]/50 dark:bg-[#d28e05]/10">
      <Info className="mt-0.5 h-5 w-5 shrink-0 text-foreground" aria-hidden />
      <div className="space-y-1 text-sm">
        <p className="font-medium">Base ainda pequena: {active === 1 ? '1 cliente ativo' : `${int(active)} clientes ativos`}</p>
        <p className="max-w-prose text-muted-foreground">
          A matriz fica confiável a partir de uns {int(RFM_MIN_CUSTOMERS)} clientes. Com poucos, uma única compra muda os grupos de lugar.
          Por enquanto, acompanhe quantos fizeram a 2ª compra e o valor médio por pedido, e fale pessoalmente com quem comprou:
          agradeça, pergunte da entrega e mostre as novidades.
        </p>
      </div>
    </div>
  );
}
