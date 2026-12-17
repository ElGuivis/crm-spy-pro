import { Link } from "react-router-dom";
import { BarChart3 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import type { RFMGroupKey } from "@/lib/rfm/types";
import { RFM_GROUPS, groupInfo, groupOfSegment } from "@/lib/rfm/segments";
import { pickUrgentGroup, urgencyReason } from "@/components/rfm/actions/rfmActionsLib";
import { GROUP_ACCENT, money } from "@/components/rfm/actions/rfmActionsStyle";
import { useRFMSummary } from "@/components/rfm/actions/useRFMSummary";

interface RFMSegment {
  segment_name: string;
  count: number;
}

interface RFMSummaryCardProps {
  /** Resumo antigo por segmento (get_dashboard_stats): usado só se a Matriz nova ainda não tiver cálculo. */
  segments: RFMSegment[];
  isLoading?: boolean;
}

interface GroupCount { key: RFMGroupKey; customers: number; revenue?: number }

function groupsFromSegments(segments: RFMSegment[]): GroupCount[] {
  const totals = new Map<RFMGroupKey, number>();
  for (const s of segments) {
    const key = groupOfSegment(s.segment_name);
    if (key) totals.set(key, (totals.get(key) ?? 0) + s.count);
  }
  return RFM_GROUPS.map((g) => ({ key: g.key, customers: totals.get(g.key) ?? 0 }));
}

/** Painel inicial: os 4 grupos da Matriz RFM e por onde começar. */
export function RFMSummaryCard({ segments, isLoading }: RFMSummaryCardProps) {
  const { data: summary, isLoading: loadingSummary } = useRFMSummary();

  if (loadingSummary) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-12 w-full" />
        </CardContent>
      </Card>
    );
  }
  if (!summary && (isLoading || segments.length === 0)) return null;

  const groups: GroupCount[] = summary
    ? RFM_GROUPS.map((g) => {
        const found = summary.overview.groups.find((x) => x.key === g.key);
        return { key: g.key, customers: found?.customers ?? 0, revenue: found?.revenue ?? 0 };
      })
    : groupsFromSegments(segments);
  const urgent = pickUrgentGroup(groups);
  const urgentGroup = groups.find((g) => g.key === urgent);
  const href = summary ? `/rfm/${summary.integrationId}` : "/rfm";
  const months = summary?.overview.settings.window_months;
  const historic = summary?.overview.totals.customers_historic ?? 0;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <BarChart3 className="h-4 w-4 text-primary" aria-hidden />
            Matriz RFM
          </CardTitle>
          <Button asChild variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground">
            <Link to={href}>Ver matriz</Link>
          </Button>
        </div>
        {summary && (
          <CardDescription>
            {summary.storeCount > 1 ? `${summary.integrationName}: ` : ""}
            {summary.overview.totals.customers_active.toLocaleString("pt-BR")} clientes compraram nos últimos {months} meses
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {urgent && urgentGroup && (
          <div className={cn("rounded-lg border-l-4 bg-muted/40 p-3", GROUP_ACCENT[urgent].ring)}>
            <p className="text-xs text-muted-foreground">Comece por aqui</p>
            <p className="font-medium">{groupInfo(urgent).title}</p>
            <p className="mt-0.5 text-sm text-muted-foreground">
              {summary
                ? urgencyReason(urgent, urgentGroup.customers, urgentGroup.revenue ?? 0, money, months)
                : groupInfo(urgent).description}
            </p>
            <Button asChild size="sm" className="mt-2">
              <Link to={href}>Ver o que fazer</Link>
            </Button>
          </div>
        )}
        <ul className="grid grid-cols-2 gap-2" aria-label="Clientes por grupo">
          {groups.map((g) => (
            <li key={g.key} className={cn("flex items-start gap-2 rounded-md p-2", g.key === urgent && "bg-muted/40")}>
              <span aria-hidden className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", GROUP_ACCENT[g.key].bar)} />
              <span className="min-w-0">
                <span className="block text-xs leading-snug text-muted-foreground">{groupInfo(g.key).title}</span>
                <span className="block font-semibold tabular-nums">{g.customers.toLocaleString("pt-BR")}</span>
              </span>
            </li>
          ))}
        </ul>
        {summary && historic > 0 && (
          <p className="text-xs text-muted-foreground">
            Mais {historic.toLocaleString("pt-BR")} sem compra há mais de {months} meses (base histórica, só e-mail).
          </p>
        )}
      </CardContent>
    </Card>
  );
}
