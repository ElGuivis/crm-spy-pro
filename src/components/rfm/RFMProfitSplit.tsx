import { Link } from 'react-router-dom';
import { Info, Lock } from 'lucide-react';
import type { RFMGroupKey, RFMOverview } from '@/lib/rfm/types';
import { RFM_GROUPS, groupInfo } from '@/lib/rfm/segments';
import { brl, int, pct } from '@/lib/rfm/format';
import { PROFIT_TAB_URL, costCoverage, marginPct, profitGaps, profitOf } from '@/lib/rfm/profit';
import { GROUP_STYLE } from './groupStyles';
import { cn } from '@/lib/utils';

interface Row {
  key: RFMGroupKey;
  customers: number;
  profit: number;
  revenue: number;
  customerShare: number;
  profitShare: number;
}

/** Barra 100% empilhada (uma por medida), com 2 px de espaço entre as fatias; a fatia leva o número no `title`. */
function StackedBar({ label, rows, value }: { label: string; rows: Row[]; value: (r: Row) => number }) {
  const parts = rows.filter((r) => value(r) > 0);
  return (
    <div className="grid grid-cols-[4.5rem_1fr] items-center gap-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      <div className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-muted" role="presentation">
        {parts.map((r) => (
          <span
            key={r.key}
            className={cn('h-full first:rounded-l-full last:rounded-r-full', GROUP_STYLE[r.key].solid)}
            style={{ width: `${value(r)}%` }}
            title={`${groupInfo(r.key).title}: ${pct(value(r))}`}
          />
        ))}
      </div>
    </div>
  );
}

/** Fatia (%) ao lado do número, menor e em cinza (no celular cabe na mesma linha). */
function Share({ value }: { value: number }) {
  return <span className="whitespace-nowrap text-xs text-muted-foreground">({pct(value)})</span>;
}

/**
 * "Onde está o lucro": lucro dos pedidos da janela por grupo (regra da aba Lucro real, antes dos custos fixos),
 * comparando a fatia de clientes com a fatia do lucro. Só aparece para dono/admin.
 */
export function RFMProfitSplit({ overview }: { overview: RFMOverview }) {
  const p = profitOf(overview);
  if (!p || overview.totals.customers_active === 0) return null;

  const months = overview.settings.window_months;
  const totalCustomers = overview.totals.customers_active;
  const positive = overview.groups.reduce((s, g) => s + Math.max(0, g.profit ?? 0), 0);
  const rows: Row[] = RFM_GROUPS.map((info) => {
    const g = overview.groups.find((x) => x.key === info.key);
    const profit = g?.profit ?? 0;
    return {
      key: info.key,
      customers: g?.customers ?? 0,
      profit,
      revenue: g?.revenue ?? 0,
      customerShare: totalCustomers ? ((g?.customers ?? 0) / totalCustomers) * 100 : 0,
      profitShare: positive ? (Math.max(0, profit) / positive) * 100 : 0,
    };
  });
  const withCustomers = rows.filter((r) => r.customers > 0);
  // grupo sem receita não tem margem (sairia "0,0%" como se fosse a maior)
  const best = withCustomers.filter((r) => marginPct(r.profit, r.revenue) != null)
    .sort((a, b) => (marginPct(b.profit, b.revenue) ?? 0) - (marginPct(a.profit, a.revenue) ?? 0))[0];
  const biggest = [...withCustomers].sort((a, b) => b.profit - a.profit)[0];
  const margin = marginPct(p.active, overview.totals.revenue_active);
  const gaps = profitGaps(p);
  const coverage = costCoverage(p);

  return (
    <section aria-labelledby="rfm-profit-title" className="space-y-4 rounded-lg border bg-card p-4 sm:p-5">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 id="rfm-profit-title" className="font-semibold">Onde está o lucro</h2>
          <p className="max-w-prose text-sm text-muted-foreground">
            Lucro dos pedidos dos últimos {months} meses: receita menos produtos, taxas, frete, comissão, imposto e embalagem,
            antes dos custos fixos (mesma conta da aba Lucro real).
          </p>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
          <Lock className="h-3 w-3" aria-hidden /> Só dono e admins veem
        </span>
      </div>

      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-1">
        <p className="text-2xl font-semibold tabular-nums tracking-tight">{brl(p.active)}</p>
        <p className="text-sm text-muted-foreground">
          margem de <span className="font-medium text-foreground">{margin == null ? '—' : pct(margin)}</span> sobre {brl(overview.totals.revenue_active)} de receita
          {' · '}média de <span className="font-medium text-foreground">{brl(p.active / totalCustomers)}</span> por cliente
        </p>
      </div>

      <div className="space-y-2" aria-hidden>
        <StackedBar label="Clientes" rows={rows} value={(r) => r.customerShare} />
        <StackedBar label="Lucro" rows={rows} value={(r) => r.profitShare} />
      </div>

      <ul className="divide-y rounded-md border text-sm" aria-label="Lucro por grupo">
        {rows.map((r) => {
          const Icon = GROUP_STYLE[r.key].icon;
          const m = marginPct(r.profit, r.revenue);
          return (
            <li key={r.key} className="grid grid-cols-2 gap-x-3 gap-y-1 px-3 py-2 sm:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))] sm:items-center">
              <span className="col-span-2 flex items-center gap-2 font-medium sm:col-span-1">
                <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', GROUP_STYLE[r.key].solid)} aria-hidden />
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                {groupInfo(r.key).title}
              </span>
              <span className="tabular-nums"><span className="block text-xs text-muted-foreground sm:inline">Clientes </span>{int(r.customers)} <Share value={r.customerShare} /></span>
              <span className="tabular-nums"><span className="block text-xs text-muted-foreground sm:inline">Lucro </span>{brl(r.profit)} <Share value={r.profitShare} /></span>
              <span className="tabular-nums"><span className="block text-xs text-muted-foreground sm:inline">Margem </span>{m == null ? '—' : pct(m)}</span>
              <span className="tabular-nums"><span className="block text-xs text-muted-foreground sm:inline">Por cliente </span>{r.customers ? brl(r.profit / r.customers) : '—'}</span>
            </li>
          );
        })}
      </ul>

      {best && biggest && (
        <p className="text-sm">
          Maior margem: <span className="font-medium">{groupInfo(best.key).title}</span> ({pct(marginPct(best.profit, best.revenue))}).
          {' '}Mais lucro: <span className="font-medium">{groupInfo(biggest.key).title}</span>, {pct(biggest.profitShare)} do lucro com {pct(biggest.customerShare)} dos clientes.
          {' '}Num grupo de margem baixa, desconto grande come o pouco que sobra: veja "Pedidos com cupom" em cada segmento abaixo.
        </p>
      )}

      {(gaps.length > 0 || coverage < 100) && (
        <div role="note" className="flex gap-3 rounded-md border border-[#f2a600]/50 bg-[#f2a600]/10 p-3 text-sm dark:border-[#d28e05]/50 dark:bg-[#d28e05]/10">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>
            {gaps.length > 0 && <>Ainda não cadastrados: {gaps.join(' e ')}. Sem eles o lucro aparece maior que o real. </>}
            {coverage < 100 && <>{int(p.orders_missing_cost)} de {int(p.orders_active)} pedidos têm produto sem custo cadastrado. </>}
            <Link to={PROFIT_TAB_URL} className="font-medium underline underline-offset-2">Cadastrar na aba Lucro real</Link>
          </p>
        </div>
      )}
    </section>
  );
}
