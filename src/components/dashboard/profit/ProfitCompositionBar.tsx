import { useEffect, useRef, useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { compositionParts, pctOf } from "@/lib/profit-metrics";
import { formatBRL, formatPct } from "@/lib/profit-format";
import type { ProfitMonth } from "@/lib/profit-types";

/** Largura do elemento (ResizeObserver): decide se o rótulo de % cabe dentro do bloco. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

const LABEL_MIN_PX = 40;

/**
 * "Para onde vai cada R$ 100 vendidos": barra segmentada alta (um bloco por destino do dinheiro, 2px de folga entre
 * blocos, % dentro só quando cabe) + legenda com nome e valor. Com prejuízo a barra mostra os custos e o quanto
 * eles passam do faturamento.
 */
export function ProfitCompositionBar({ month }: { month: ProfitMonth }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const { parts, base, loss } = compositionParts(month);

  if (base <= 0 || parts.length === 0) {
    return <p className="text-sm text-muted-foreground">Sem vendas nem custos neste mês.</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
        <h3 className="text-balance text-sm font-medium text-foreground">
          {loss > 0 ? "Para onde foi o dinheiro (custos maiores que o faturamento)" : "Para onde vai cada R$ 100 vendidos"}
        </h3>
        {loss > 0 && (
          <span className="text-xs text-muted-foreground">
            custos {formatBRL(base)} para {formatBRL(month.revenue)} faturados
          </span>
        )}
      </div>

      <div ref={ref} role="group" aria-label="Divisão do faturamento" className="flex h-7 w-full gap-[2px]">
        {parts.map((p) => {
          const share = pctOf(p.value, base);
          const fits = (share / 100) * width >= LABEL_MIN_PX;
          return (
            <Tooltip key={p.key}>
              <TooltipTrigger asChild>
                <div
                  tabIndex={0}
                  role="img"
                  aria-label={`${p.label}: ${formatBRL(p.value)} (${formatPct(share)})`}
                  className="flex h-full min-w-[3px] items-center rounded-[4px] px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                  style={{ width: `${share}%`, backgroundColor: p.color }}
                >
                  {fits && (
                    <span className={cn("text-xs font-semibold tabular-nums", p.darkText ? "text-[#0b0b0b]" : "text-white")}>
                      {Math.round(share)}%
                    </span>
                  )}
                </div>
              </TooltipTrigger>
              <TooltipContent>
                <p className="font-semibold tabular-nums">{formatBRL(p.value)}</p>
                <p className="text-xs text-muted-foreground">{p.label} ({formatPct(share)})</p>
              </TooltipContent>
            </Tooltip>
          );
        })}
      </div>

      <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-2 lg:grid-cols-3">
        {parts.map((p) => (
          <li key={p.key} className="flex items-center gap-2 text-sm">
            <span aria-hidden className="h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: p.color }} />
            <span className="text-muted-foreground">{p.label}</span>
            <span className="ml-auto font-medium tabular-nums text-foreground sm:ml-0">{formatBRL(p.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
