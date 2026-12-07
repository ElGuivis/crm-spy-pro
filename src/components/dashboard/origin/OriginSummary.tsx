import { Info } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatBRL, formatDayMonth, formatPct } from "@/lib/profit-format";
import { pctOf } from "@/lib/profit-metrics";
import type { OriginConfidence, SalesOriginReport } from "@/lib/sales-origin";

// azul forte = certa, azul claro = provável, cinza = desconhecida (rampa ordinal validada em claro e escuro)
const LEVELS: Array<{ key: OriginConfidence; label: string; hint: string; color: string; darkText?: boolean }> = [
  { key: "certa", label: "Origem certa", hint: "cupom enviado pelo CRM ou link com etiqueta", color: "var(--origin-certa)" },
  { key: "provavel", label: "Provável", hint: "recebeu mensagem nossa nos 15 dias antes ou o Google Analytics viu de onde veio a visita, sem link nem cupom", color: "var(--origin-provavel)", darkText: true },
  { key: "desconhecida", label: "Sem rastro", hint: "nada no pedido diz de onde veio", color: "var(--origin-desconhecida)", darkText: true },
];
export const ORIGIN_VIZ_VARS =
  "[--origin-certa:#257de0] [--origin-provavel:#84b9f3] [--origin-desconhecida:#c4c9d2] dark:[--origin-certa:#338ced] dark:[--origin-provavel:#1757ac] dark:[--origin-desconhecida:#3b4352]";

/** Quanto do faturamento do período tem origem conhecida, e o aviso de quando a loja começou a gravar a etiqueta. */
export function OriginSummary({ report }: { report: SalesOriginReport }) {
  const total = report.revenue_total;
  const known = report.confidence.certa.revenue;

  return (
    <Card>
      <CardContent className="space-y-4 p-5">
        <div className="space-y-1">
          <p className="text-2xl font-semibold tabular-nums text-foreground">
            {report.orders_total} {report.orders_total === 1 ? "venda paga" : "vendas pagas"}, {formatBRL(total)}
          </p>
          <p className="text-sm text-muted-foreground">
            {total > 0
              ? `Sabemos com certeza de onde veio ${formatPct(pctOf(known, total))} do faturamento dos últimos ${report.days} dias.`
              : `Nenhuma venda paga nos últimos ${report.days} dias.`}
          </p>
        </div>

        {total > 0 && (
          <>
            <div role="group" aria-label="Faturamento por nível de certeza da origem" className="flex h-7 w-full gap-[2px]">
              {LEVELS.map((l) => {
                const v = report.confidence[l.key];
                const share = pctOf(v.revenue, total);
                if (v.orders === 0) return null;
                return (
                  <Tooltip key={l.key}>
                    <TooltipTrigger asChild>
                      <div
                        tabIndex={0}
                        role="img"
                        aria-label={`${l.label}: ${formatBRL(v.revenue)} em ${v.orders} ${v.orders === 1 ? "venda" : "vendas"} (${formatPct(share)})`}
                        className="flex h-full min-w-[3px] items-center rounded-[4px] px-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
                        style={{ width: `${share}%`, backgroundColor: l.color }}
                      >
                        {share >= 12 && (
                          <span className={l.darkText ? "text-xs font-semibold tabular-nums text-foreground" : "text-xs font-semibold tabular-nums text-white"}>
                            {Math.round(share)}%
                          </span>
                        )}
                      </div>
                    </TooltipTrigger>
                    <TooltipContent>
                      <p className="font-semibold tabular-nums">{formatBRL(v.revenue)}</p>
                      <p className="text-xs text-muted-foreground">{l.label}: {l.hint}</p>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </div>
            <ul className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-3">
              {LEVELS.map((l) => {
                const v = report.confidence[l.key];
                return (
                  <li key={l.key} className="flex items-start gap-2 text-sm">
                    <span aria-hidden className="mt-1 h-2.5 w-2.5 shrink-0 rounded-[3px]" style={{ backgroundColor: l.color }} />
                    <span>
                      <span className="text-foreground">{l.label}</span>{" "}
                      <span className="tabular-nums text-muted-foreground">{formatBRL(v.revenue)} em {v.orders} {v.orders === 1 ? "venda" : "vendas"}</span>
                      <span className="block text-xs text-muted-foreground">{l.hint}</span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </>
        )}

        {report.untagged_before_first > 0 && report.first_tagged_at && (
          <p className="flex items-start gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            {report.untagged_before_first} {report.untagged_before_first === 1 ? "venda é anterior" : "vendas são anteriores"} a {formatDayMonth(report.first_tagged_at)},
            quando a loja começou a gravar a etiqueta do link no pedido. Para essas, só o cupom e as mensagens ajudam.
          </p>
        )}
        {!report.first_tagged_at && report.orders_total > 0 && (
          <p className="flex items-start gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            Nenhum pedido do período tem etiqueta de link. Use links marcados (gerador abaixo) nos anúncios e posts para a loja passar a gravar a origem.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
