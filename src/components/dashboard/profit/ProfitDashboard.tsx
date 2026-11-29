import { useState } from "react";
import { AlertCircle, ChevronLeft, ChevronRight, Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { addMonths, capitalizeFirst, currentMonth, monthLabel } from "@/lib/profit-format";
import { isMonthInProgress, PROFIT_VIZ_VARS } from "@/lib/profit-metrics";
import { useProfitReport } from "@/hooks/useProfitReport";
import { ProfitHero } from "./ProfitHero";
import { ProfitKpiCards } from "./ProfitKpiCards";
import { ProfitDataWarnings } from "./ProfitDataWarnings";
import { ProfitStatement } from "./ProfitStatement";
import { ProfitTrendChart } from "./ProfitTrendChart";
import { FixedCostsCard } from "./FixedCostsCard";
import { VariableCostsCard } from "./VariableCostsCard";
import { ProfitOrdersTable } from "./ProfitOrdersTable";
import { ProfitMethodNote } from "./ProfitMethodNote";
import { ProfitSettingsDialog } from "./ProfitSettingsDialog";

function LoadingState() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Carregando o lucro do mês…">
      <Card><CardContent className="space-y-4 p-6"><Skeleton className="h-12 w-60" /><Skeleton className="h-7 w-full" /></CardContent></Card>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <Card key={i}><CardContent className="p-4"><Skeleton className="h-16 w-full" /></CardContent></Card>)}
      </div>
      <Card><CardContent className="p-4"><Skeleton className="h-64 w-full" /></CardContent></Card>
    </div>
  );
}

/** Aba "Lucro real" do dashboard: DRE do mês, lucro por pedido e os custos que faltam cadastrar. */
export default function ProfitDashboard() {
  const thisMonth = currentMonth();
  const [month, setMonth] = useState(thisMonth);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { data, isLoading, isError, error, isPlaceholderData, refetch, isFetching } = useProfitReport(month);
  const canGoForward = month < thisMonth;

  const header = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Mês anterior" onClick={() => setMonth((m) => addMonths(m, -1))}>
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </Button>
        <h2 className="min-w-[10rem] text-center text-base font-semibold text-foreground" aria-live="polite">{capitalizeFirst(monthLabel(month))}</h2>
        <Button variant="ghost" size="icon" className="h-8 w-8" aria-label="Próximo mês" disabled={!canGoForward}
          onClick={() => setMonth((m) => addMonths(m, 1))}>
          <ChevronRight className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      {data && !isPlaceholderData && isMonthInProgress(data) && (
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
          Mês em andamento: dia {data.days_elapsed} de {data.days_in_month}
        </span>
      )}
      <Button size="sm" variant="outline" className="ml-auto h-8 gap-1" onClick={() => setSettingsOpen(true)} disabled={!data}>
        <Settings2 className="h-4 w-4" aria-hidden />
        Taxas e custos por venda
      </Button>
    </div>
  );

  if (isLoading) return <div className="space-y-4">{header}<LoadingState /></div>;

  if (isError || !data) {
    return (
      <div className="space-y-4">
        {header}
        <Card>
          <CardContent className="flex flex-col items-start gap-3 p-6">
            <div className="flex items-center gap-2 text-sm font-medium text-destructive">
              <AlertCircle className="h-4 w-4" aria-hidden />
              Não deu para calcular o lucro de {monthLabel(month)}.
            </div>
            <p className="text-sm text-muted-foreground">{error instanceof Error ? error.message : "Tente de novo em instantes."}</p>
            <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>Tentar de novo</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const current = data.months[data.months.length - 1];
  const previous = data.months.length > 1 ? data.months[data.months.length - 2] : null;

  return (
    <div className={cn("space-y-4", PROFIT_VIZ_VARS)}>
      {header}
      {/* trocando de mês: mantém o mês anterior na tela (sem piscar) e bloqueia cliques até o novo chegar */}
      <div className={cn("space-y-4 transition-opacity motion-reduce:transition-none", isPlaceholderData && "pointer-events-none opacity-60")} aria-busy={isPlaceholderData}>
        {current ? (
          <>
            <ProfitHero report={data} current={current} previous={previous} />
            <ProfitKpiCards report={data} current={current} previous={previous} />
            <ProfitDataWarnings report={data} onOpenSettings={() => setSettingsOpen(true)} />
            <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
              <ProfitStatement className="xl:col-span-3" current={current} previous={previous} />
              <ProfitTrendChart className="xl:col-span-2" months={data.months} />
            </div>
          </>
        ) : null}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <FixedCostsCard month={data.month} costs={data.fixed_costs} />
          <VariableCostsCard report={data} onConfigure={() => setSettingsOpen(true)} />
        </div>
        <ProfitOrdersTable orders={data.orders} total={data.orders_total} />
        <ProfitMethodNote />
      </div>
      <ProfitSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} report={data} />
    </div>
  );
}
