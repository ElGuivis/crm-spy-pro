import { TrendingDown, TrendingUp } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { changePct, monthProjection, pctOf } from "@/lib/profit-metrics";
import { formatBRL, formatPct, formatSignedBRL, monthName } from "@/lib/profit-format";
import type { ProfitMonth, ProfitReport } from "@/lib/profit-types";
import { ProfitCompositionBar } from "./ProfitCompositionBar";

interface Props {
  report: ProfitReport;
  current: ProfitMonth;
  previous: ProfitMonth | null;
}

function summary(m: ProfitMonth): string {
  if (m.revenue <= 0) {
    return m.fixed_costs > 0 ? "Sem vendas pagas neste mês: só os custos fixos entraram." : "Sem vendas pagas neste mês.";
  }
  const per100 = (m.net_profit / m.revenue) * 100;
  if (m.net_profit >= 0) return `De cada R$ 100 vendidos, sobram ${formatBRL(per100)} depois de todos os custos.`;
  return `Cada R$ 100 vendidos custaram ${formatBRL(100 - per100)} para a loja.`;
}

/** O número que a aba existe para mostrar: o lucro real do mês, e para onde foi o resto do dinheiro. */
export function ProfitHero({ report, current, previous }: Props) {
  const net = current.net_profit;
  const positive = net >= 0;
  const margin = pctOf(net, current.revenue);
  const projection = monthProjection(report, current);
  const prevName = previous ? monthName(previous.month) : null;
  const delta = previous ? net - previous.net_profit : null;
  const deltaPct = previous ? changePct(net, previous.net_profit) : null;
  const StatusIcon = positive ? TrendingUp : TrendingDown;

  return (
    <Card>
      <CardContent className="space-y-6 p-5 md:p-6">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div className="space-y-1">
            <p className="text-sm text-muted-foreground">Lucro real de {monthName(current.month)}</p>
            <div className="flex flex-wrap items-center gap-3">
              <p className={cn(
                "text-4xl font-semibold tracking-tight sm:text-5xl",
                positive ? "text-emerald-700 dark:text-emerald-400" : "text-destructive",
              )}>
                {formatBRL(net)}
              </p>
              <span className={cn(
                "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
                positive ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-destructive/10 text-destructive",
              )}>
                <StatusIcon className="h-3.5 w-3.5" aria-hidden />
                {positive ? "Lucro" : "Prejuízo"}
              </span>
            </div>
            <p className="max-w-prose text-sm text-foreground">{summary(current)}</p>
          </div>

          <dl className="grid grid-cols-2 gap-x-8 gap-y-2 text-sm md:text-right">
            <div>
              <dt className="text-xs text-muted-foreground">Margem líquida</dt>
              <dd className="font-medium text-foreground">{current.revenue > 0 ? formatPct(margin) : "—"}</dd>
            </div>
            {delta !== null && prevName && (
              <div>
                <dt className="text-xs text-muted-foreground">Contra {prevName}</dt>
                <dd className={cn("font-medium", delta >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
                  {formatSignedBRL(delta)}
                  {deltaPct !== null && <span className="ml-1 text-xs text-muted-foreground">({formatPct(Math.abs(deltaPct))})</span>}
                </dd>
              </div>
            )}
            {projection && (
              <div className="col-span-2">
                <dt className="text-xs text-muted-foreground">No ritmo atual o mês fecha com</dt>
                <dd className={cn("font-medium", projection.net >= 0 ? "text-foreground" : "text-destructive")}>
                  {projection.net >= 0 ? "lucro de " : "prejuízo de "}{formatBRL(Math.abs(projection.net))}
                </dd>
              </div>
            )}
          </dl>
        </div>

        <ProfitCompositionBar month={current} />
      </CardContent>
    </Card>
  );
}
