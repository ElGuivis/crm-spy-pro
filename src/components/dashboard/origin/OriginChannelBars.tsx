import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatBRL, formatPct } from "@/lib/profit-format";
import { pctOf } from "@/lib/profit-metrics";
import { channelLabel, type OriginChannelRow } from "@/lib/sales-origin";

function certaintyNote(c: OriginChannelRow): string | null {
  if (c.channel === "sem_rastro" || c.channel === "cupom_loja") return null;
  if (c.certain === c.orders) return null;
  if (c.certain === 0) return c.orders === 1 ? "provável" : "todas prováveis";
  return `${c.certain} certa${c.certain === 1 ? "" : "s"}, ${c.orders - c.certain} provável${c.orders - c.certain === 1 ? "" : "is"}`;
}

/** Faturamento de cada canal, do maior para o menor; a barra é a fatia do faturamento do período. */
export function OriginChannelBars({ channels, total }: { channels: OriginChannelRow[]; total: number }) {
  const max = Math.max(...channels.map((c) => c.revenue), 0);

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">Por canal</CardTitle>
      </CardHeader>
      <CardContent>
        {channels.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sem vendas pagas no período.</p>
        ) : (
          <ul className="space-y-3">
            {channels.map((c) => {
              const share = pctOf(c.revenue, total);
              const note = certaintyNote(c);
              const unknown = c.channel === "sem_rastro" || c.channel === "cupom_loja";
              return (
                <li key={c.channel} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-1">
                  <span className="truncate text-sm text-foreground">
                    {channelLabel(c.channel)}
                    {note && <span className="ml-2 text-xs text-muted-foreground">{note}</span>}
                  </span>
                  <span className="text-right text-sm tabular-nums">
                    <span className="font-medium text-foreground">{formatBRL(c.revenue)}</span>
                    <span className="ml-2 text-xs text-muted-foreground">
                      {c.orders} {c.orders === 1 ? "venda" : "vendas"}, {formatPct(share)}
                    </span>
                  </span>
                  <div className="col-span-2 h-2 w-full" aria-hidden>
                    <div
                      className="h-full min-w-[3px] rounded-r-[4px]"
                      style={{ width: `${max > 0 ? (c.revenue / max) * 100 : 0}%`, backgroundColor: unknown ? "var(--origin-desconhecida)" : "var(--origin-certa)" }}
                      title={`${channelLabel(c.channel)}: ${formatBRL(c.revenue)} (${formatPct(share)})`}
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
