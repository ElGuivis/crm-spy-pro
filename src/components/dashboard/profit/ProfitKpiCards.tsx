import type { ReactNode } from "react";
import { ArrowDownRight, ArrowUpRight, Building2, DollarSign, Receipt, Target, type LucideIcon } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { breakEvenRevenue, changePct, monthProjection, pctOf } from "@/lib/profit-metrics";
import { formatBRL, formatPct, monthName } from "@/lib/profit-format";
import type { ProfitMonth, ProfitReport } from "@/lib/profit-types";

interface Props {
  report: ProfitReport;
  current: ProfitMonth;
  previous: ProfitMonth | null;
}

function Tile({ icon: Icon, label, value, children }: { icon: LucideIcon; label: string; value: string; children?: ReactNode }) {
  return (
    <Card>
      <CardContent className="space-y-1.5 p-4">
        <div className="flex items-center gap-2 text-muted-foreground">
          <Icon className="h-4 w-4" aria-hidden />
          <span className="text-xs font-medium">{label}</span>
        </div>
        <p className="text-2xl font-bold text-foreground">{value}</p>
        {children}
      </CardContent>
    </Card>
  );
}

/** Variação contra o mês anterior; a cor diz se a mudança é boa (faturamento subir) ou ruim (custo subir). */
function Delta({ current, previous, upIsGood, prevMonth }: { current: number; previous: number; upIsGood: boolean; prevMonth: string }) {
  const pct = changePct(current, previous);
  if (pct === null) return <p className="text-xs text-muted-foreground">Sem base em {monthName(prevMonth)}</p>;
  const up = pct >= 0;
  const good = up === upIsGood || Math.abs(pct) < 0.05;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <p className={cn("flex items-center gap-1 text-xs font-medium", good ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {formatPct(Math.abs(pct))} {up ? "a mais" : "a menos"} que em {monthName(prevMonth)}
    </p>
  );
}

function BreakEvenMeter({ revenue, target }: { revenue: number; target: number }) {
  const ratio = Math.min(revenue / target, 1);
  return (
    <div
      role="progressbar"
      aria-label="Faturamento em relação ao ponto de equilíbrio"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(ratio * 100)}
      className="h-2 w-full overflow-hidden rounded-full bg-primary/15"
    >
      <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${ratio * 100}%` }} />
    </div>
  );
}

export function ProfitKpiCards({ report, current, previous }: Props) {
  const projection = monthProjection(report, current);
  const breakEven = breakEvenRevenue(current);
  const prevMonth = previous?.month;
  const missing = breakEven !== null ? breakEven - current.revenue : null;

  let breakEvenNote: ReactNode;
  if (current.fixed_costs <= 0) breakEvenNote = "Cadastre os custos fixos para ver quanto precisa vender.";
  else if (breakEven === null) breakEvenNote = "As vendas não estão cobrindo nem os custos de cada pedido.";
  else if (missing !== null && missing <= 0) breakEvenNote = "Atingido: os custos fixos do mês já estão pagos.";
  else breakEvenNote = `Faltam ${formatBRL(missing ?? 0)} em vendas.`;

  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <Tile icon={DollarSign} label="Faturamento" value={formatBRL(current.revenue)}>
        <p className="text-xs text-muted-foreground">{current.orders} {current.orders === 1 ? "pedido" : "pedidos"}</p>
        {previous && prevMonth && <Delta current={current.revenue} previous={previous.revenue} upIsGood prevMonth={prevMonth} />}
        {projection && <p className="text-xs text-muted-foreground">No ritmo atual: {formatBRL(projection.revenue)}</p>}
      </Tile>

      <Tile icon={Receipt} label="Custos das vendas" value={formatBRL(current.variable_costs)}>
        <p className="text-xs text-muted-foreground">
          {current.revenue > 0 ? `${formatPct(pctOf(current.variable_costs, current.revenue))} do faturamento` : "Produtos, taxas, frete e impostos"}
        </p>
        {previous && prevMonth && <Delta current={current.variable_costs} previous={previous.variable_costs} upIsGood={false} prevMonth={prevMonth} />}
      </Tile>

      <Tile icon={Building2} label="Custos fixos" value={formatBRL(current.fixed_costs)}>
        <p className="text-xs text-muted-foreground">
          {report.fixed_costs.length === 0
            ? "Nenhum custo fixo cadastrado"
            : `${report.fixed_costs.length} ${report.fixed_costs.length === 1 ? "custo" : "custos"} no mês`}
        </p>
        {previous && prevMonth && <Delta current={current.fixed_costs} previous={previous.fixed_costs} upIsGood={false} prevMonth={prevMonth} />}
      </Tile>

      <Tile icon={Target} label="Ponto de equilíbrio" value={breakEven !== null && current.fixed_costs > 0 ? formatBRL(breakEven) : "—"}>
        {breakEven !== null && current.fixed_costs > 0 && <BreakEvenMeter revenue={current.revenue} target={breakEven} />}
        <p className="text-xs text-muted-foreground">{breakEvenNote}</p>
      </Tile>
    </div>
  );
}
