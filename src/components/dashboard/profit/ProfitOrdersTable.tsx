import { useMemo, useState } from "react";
import { AlertTriangle, CreditCard, PackageCheck, Percent, Truck, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { orderMargin } from "@/lib/profit-metrics";
import { formatBRL, formatDayMonth, formatPct } from "@/lib/profit-format";
import type { ProfitOrder } from "@/lib/profit-types";

type Sort = "recent" | "profit_asc" | "profit_desc" | "margin_asc";
const SORTS: Array<{ value: Sort; label: string }> = [
  { value: "recent", label: "Mais recentes" },
  { value: "profit_asc", label: "Menor lucro" },
  { value: "profit_desc", label: "Maior lucro" },
  { value: "margin_asc", label: "Menor margem" },
];
const PAGE = 30;

function Flag({ icon: Icon, label, tone }: { icon: LucideIcon; label: string; tone?: "warn" }) {
  return (
    <span role="img" aria-label={label} title={label} className={cn("inline-flex", tone === "warn" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground")}>
      <Icon className="h-3.5 w-3.5" aria-hidden />
    </span>
  );
}

function flags(o: ProfitOrder) {
  const out: Array<{ key: string; icon: LucideIcon; label: string; tone?: "warn" }> = [];
  if (o.items_without_cost > 0) {
    out.push({ key: "cost", icon: AlertTriangle, tone: "warn", label: `${o.items_without_cost} ${o.items_without_cost === 1 ? "item sem preço de custo" : "itens sem preço de custo"}: o lucro deste pedido está maior do que o real` });
  }
  if (!o.payment_configured) out.push({ key: "fee", icon: CreditCard, tone: "warn", label: `Taxa de ${o.payment_name ?? "pagamento"} não cadastrada` });
  if (o.shipping_basis === "frete_gratis") out.push({ key: "free", icon: Truck, label: "Frete grátis: custo estimado pelo valor médio informado" });
  if (o.shipping_basis === "melhor_envio") out.push({ key: "me", icon: PackageCheck, label: "Frete pelo valor real da etiqueta do Melhor Envio" });
  if (o.interest_paid_by_customer) out.push({ key: "interest", icon: Percent, label: `Cliente pagou os juros do parcelamento em ${o.installments}x` });
  return out;
}

function sortOrders(list: ProfitOrder[], sort: Sort): ProfitOrder[] {
  if (sort === "recent") return list;
  const copy = [...list];
  if (sort === "profit_asc") copy.sort((a, b) => a.profit - b.profit);
  if (sort === "profit_desc") copy.sort((a, b) => b.profit - a.profit);
  if (sort === "margin_asc") copy.sort((a, b) => orderMargin(a.profit, a.revenue) - orderMargin(b.profit, b.revenue));
  return copy;
}

/** Lucro de cada pedido do mês (depois de produto, taxa, frete, impostos, comissão e embalagem). */
export function ProfitOrdersTable({ orders, total }: { orders: ProfitOrder[]; total: number }) {
  const [sort, setSort] = useState<Sort>("recent");
  const [onlyLoss, setOnlyLoss] = useState(false);
  const [visible, setVisible] = useState(PAGE);

  const rows = useMemo(() => sortOrders(onlyLoss ? orders.filter((o) => o.profit < 0) : orders, sort), [orders, sort, onlyLoss]);
  const lossCount = useMemo(() => orders.filter((o) => o.profit < 0).length, [orders]);

  return (
    <Card>
      <CardHeader className="gap-3 space-y-0 pb-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="text-sm font-medium">Lucro por pedido</CardTitle>
          <p className="text-xs text-muted-foreground">
            {total > orders.length ? `Mostrando os ${orders.length} pedidos mais recentes de ${total}.` : `${total} ${total === 1 ? "pedido" : "pedidos"} no mês.`}
            {lossCount > 0 && ` ${lossCount} com prejuízo.`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <Switch id="profit-only-loss" checked={onlyLoss} onCheckedChange={(v) => { setOnlyLoss(v); setVisible(PAGE); }} />
            <Label htmlFor="profit-only-loss" className="text-xs">Só com prejuízo</Label>
          </div>
          <Select value={sort} onValueChange={(v) => { setSort(v as Sort); setVisible(PAGE); }}>
            <SelectTrigger className="h-8 w-40 text-xs" aria-label="Ordenar pedidos"><SelectValue /></SelectTrigger>
            <SelectContent>
              {SORTS.map((s) => <SelectItem key={s.value} value={s.value} className="text-xs">{s.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </CardHeader>
      <CardContent className="px-0 pb-3 sm:px-2">
        {rows.length === 0 ? (
          <p className="px-4 py-6 text-center text-sm text-muted-foreground">
            {onlyLoss ? "Nenhum pedido com prejuízo neste mês." : "Nenhum pedido pago neste mês."}
          </p>
        ) : (
          <Table className="min-w-[820px] text-sm">
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="h-9">Pedido</TableHead>
                <TableHead className="h-9">Data</TableHead>
                <TableHead className="h-9 text-right">Faturamento</TableHead>
                <TableHead className="h-9 text-right">Produtos</TableHead>
                <TableHead className="h-9 text-right">Taxa</TableHead>
                <TableHead className="h-9 text-right">Frete</TableHead>
                <TableHead className="h-9 text-right">Impostos e outros</TableHead>
                <TableHead className="h-9 text-right">Lucro</TableHead>
                <TableHead className="h-9 text-right">Margem</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody className="tabular-nums">
              {rows.slice(0, visible).map((o) => {
                const detail = [o.payment_name && `${o.payment_name}${o.installments > 1 ? ` em ${o.installments}x` : ""}`, o.shipping_name]
                  .filter(Boolean).join(", ");
                return (
                  <TableRow key={`${o.source}:${o.id}`}>
                    <TableCell className="py-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-foreground">#{o.number}</span>
                        <Badge variant="outline" className="px-1 py-0 text-[10px] font-normal">{o.source === "bling" ? "Bling" : "LI"}</Badge>
                        {flags(o).map((f) => <Flag key={f.key} icon={f.icon} label={f.label} tone={f.tone} />)}
                      </div>
                      {detail && <p className="max-w-[260px] truncate text-xs text-muted-foreground" title={detail}>{detail}</p>}
                    </TableCell>
                    <TableCell className="py-2 text-muted-foreground">{formatDayMonth(o.date)}</TableCell>
                    <TableCell className="py-2 text-right">{formatBRL(o.revenue)}</TableCell>
                    <TableCell className="py-2 text-right text-muted-foreground">{formatBRL(o.product_cost)}</TableCell>
                    <TableCell className="py-2 text-right text-muted-foreground">{formatBRL(o.payment_fee)}</TableCell>
                    <TableCell className="py-2 text-right text-muted-foreground">{formatBRL(o.shipping_cost)}</TableCell>
                    <TableCell className="py-2 text-right text-muted-foreground">{formatBRL(o.tax + o.platform_fee + o.packaging)}</TableCell>
                    <TableCell className={cn("py-2 text-right font-semibold", o.profit < 0 ? "text-destructive" : "text-foreground")}>
                      {formatBRL(o.profit)}
                    </TableCell>
                    <TableCell className={cn("py-2 text-right", o.profit < 0 ? "text-destructive" : "text-muted-foreground")}>
                      {o.revenue > 0 ? formatPct(orderMargin(o.profit, o.revenue)) : "—"}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
        {rows.length > visible && (
          <div className="flex justify-center pt-3">
            <Button variant="outline" size="sm" onClick={() => setVisible((v) => v + PAGE)}>
              Mostrar mais {Math.min(PAGE, rows.length - visible)}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
