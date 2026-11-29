import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { grossProfit, pctOf } from "@/lib/profit-metrics";
import { capitalizeFirst, formatBRL, formatCost, formatPct, formatSignedBRL, monthName } from "@/lib/profit-format";
import type { ProfitMonth } from "@/lib/profit-types";

type Kind = "revenue" | "detail" | "cost" | "result" | "final";
interface Line { key: string; label: string; kind: Kind; pick: (m: ProfitMonth) => number; hint?: string }

const LINES: Line[] = [
  { key: "revenue", label: "Faturamento", kind: "revenue", pick: (m) => m.revenue },
  { key: "products", label: "Produtos vendidos", kind: "detail", pick: (m) => m.products_gross },
  { key: "shipping_charged", label: "Frete cobrado do cliente", kind: "detail", pick: (m) => m.shipping_charged },
  { key: "discount", label: "Descontos e cupons", kind: "detail", pick: (m) => -m.discount },
  { key: "tax", label: "Impostos", kind: "cost", pick: (m) => m.tax },
  { key: "product_cost", label: "Custo dos produtos", kind: "cost", pick: (m) => m.product_cost },
  { key: "gross", label: "Lucro bruto", kind: "result", pick: grossProfit },
  { key: "payment_fees", label: "Taxas de pagamento", kind: "cost", pick: (m) => m.payment_fees },
  { key: "shipping_cost", label: "Frete pago", kind: "cost", pick: (m) => m.shipping_cost },
  { key: "platform_fees", label: "Comissões", kind: "cost", pick: (m) => m.platform_fees },
  { key: "packaging", label: "Embalagem", kind: "cost", pick: (m) => m.packaging },
  { key: "contribution", label: "Margem de contribuição", kind: "result", pick: (m) => m.contribution, hint: "o que sobra das vendas para pagar os custos fixos" },
  { key: "fixed", label: "Custos fixos", kind: "cost", pick: (m) => m.fixed_costs },
  { key: "net", label: "Lucro líquido", kind: "final", pick: (m) => m.net_profit },
];

function amount(kind: Kind, v: number): string {
  if (Math.abs(v) < 0.005) return formatBRL(0); // evita "-R$ 0,00" (zero negativo)
  if (kind === "cost") return formatCost(v);
  if (kind === "detail" && v < 0) return formatCost(-v);
  return formatBRL(v);
}

function Variation({ line, diff }: { line: Line; diff: number }) {
  if (Math.abs(diff) < 0.005) return <span className="text-muted-foreground">—</span>;
  if (line.kind !== "result" && line.kind !== "final") {
    // custos e detalhes: só o tamanho da mudança, sem julgar (a DRE já mostra o efeito nas linhas de resultado)
    return <span className="text-muted-foreground">{formatSignedBRL(line.kind === "cost" ? -diff : diff)}</span>;
  }
  const up = diff > 0;
  const Icon = up ? ArrowUpRight : ArrowDownRight;
  return (
    <span className={cn("inline-flex items-center gap-0.5", up ? "text-emerald-700 dark:text-emerald-400" : "text-destructive")}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
      {formatSignedBRL(diff)}
    </span>
  );
}

/** Demonstrativo do mês (DRE simplificada) com o mês anterior ao lado. */
export function ProfitStatement({ current, previous, className }: { current: ProfitMonth; previous: ProfitMonth | null; className?: string }) {
  const prevName = previous ? monthName(previous.month) : null;
  return (
    <Card className={className}>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-medium">Demonstrativo de {monthName(current.month)}</CardTitle>
      </CardHeader>
      <CardContent className="px-0 pb-2 sm:px-2">
        <Table className="min-w-[520px] text-sm">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9">Linha</TableHead>
              <TableHead className="h-9 text-right">{capitalizeFirst(monthName(current.month))}</TableHead>
              <TableHead className="h-9 whitespace-nowrap text-right">% do faturamento</TableHead>
              {prevName && <TableHead className="h-9 text-right">{capitalizeFirst(prevName)}</TableHead>}
              {prevName && <TableHead className="h-9 text-right">Variação</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {LINES.map((line) => {
              const cur = line.pick(current);
              const prev = previous ? line.pick(previous) : 0;
              const strong = line.kind === "revenue" || line.kind === "result" || line.kind === "final";
              return (
                <TableRow
                  key={line.key}
                  className={cn(
                    "hover:bg-muted/40",
                    line.kind === "result" && "bg-muted/30",
                    line.kind === "final" && "border-t-2 bg-muted/50",
                  )}
                >
                  <TableCell className={cn("min-w-[11rem] py-2", line.kind === "detail" && "pl-8 text-muted-foreground", strong && "font-semibold")}>
                    {line.label}
                    {line.hint && <span className="block text-xs font-normal text-muted-foreground">{line.hint}</span>}
                  </TableCell>
                  <TableCell className={cn(
                    "whitespace-nowrap py-2 text-right tabular-nums",
                    strong && "font-semibold",
                    line.kind === "final" && (cur >= 0 ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"),
                  )}>
                    {amount(line.kind, cur)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap py-2 text-right tabular-nums text-muted-foreground">
                    {current.revenue > 0 && line.kind !== "revenue" && line.kind !== "detail" ? formatPct(pctOf(Math.abs(cur), current.revenue)) : ""}
                  </TableCell>
                  {previous && <TableCell className="whitespace-nowrap py-2 text-right tabular-nums text-muted-foreground">{amount(line.kind, prev)}</TableCell>}
                  {previous && (
                    <TableCell className="whitespace-nowrap py-2 text-right tabular-nums">
                      <Variation line={line} diff={cur - prev} />
                    </TableCell>
                  )}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
