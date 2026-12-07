import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatBRL, formatDayMonth } from "@/lib/profit-format";
import { alsoText, channelLabel, evidenceText, type OriginEvidence, type OriginOrder } from "@/lib/sales-origin";

const PAGE = 30;
const ALL = "__all";

function Certainty({ evidence }: { evidence: OriginEvidence }) {
  if (evidence === "cupom" || evidence === "link") return <Badge variant="secondary" className="font-normal">Certa</Badge>;
  if (evidence === "mensagem" || evidence === "ga4") return <Badge variant="outline" className="font-normal">Provável</Badge>;
  return <span className="text-xs text-muted-foreground">Sem rastro</span>;
}

/** Cada venda paga do período com o canal dado e a prova usada. */
export function OriginOrdersTable({ orders, total }: { orders: OriginOrder[]; total: number }) {
  const [channel, setChannel] = useState(ALL);
  const [visible, setVisible] = useState(PAGE);
  const channels = useMemo(() => [...new Set(orders.map((o) => o.channel))].sort((a, b) => channelLabel(a).localeCompare(channelLabel(b))), [orders]);
  const rows = useMemo(() => (channel === ALL ? orders : orders.filter((o) => o.channel === channel)), [orders, channel]);

  return (
    <Card>
      <CardHeader className="gap-3 space-y-0 pb-2 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <CardTitle className="text-sm font-medium">Venda por venda</CardTitle>
          <p className="text-xs text-muted-foreground">
            {total > orders.length ? `Mostrando as ${orders.length} vendas mais recentes de ${total}.` : `${total} ${total === 1 ? "venda paga" : "vendas pagas"} no período.`}
          </p>
        </div>
        <Select value={channel} onValueChange={(v) => { setChannel(v); setVisible(PAGE); }}>
          <SelectTrigger className="h-8 w-56 text-xs" aria-label="Filtrar por canal"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL} className="text-xs">Todos os canais</SelectItem>
            {channels.map((c) => <SelectItem key={c} value={c} className="text-xs">{channelLabel(c)}</SelectItem>)}
          </SelectContent>
        </Select>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">Pedido</TableHead>
                <TableHead>Data</TableHead>
                <TableHead className="text-right">Valor</TableHead>
                <TableHead>Canal</TableHead>
                <TableHead>Certeza</TableHead>
                <TableHead className="pr-6">Como sabemos</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.slice(0, visible).map((o) => {
                const also = alsoText(o);
                return (
                  <TableRow key={o.number}>
                    <TableCell className="pl-6 tabular-nums">
                      #{o.number}
                      {o.first_name && <span className="block text-xs text-muted-foreground">{o.first_name}</span>}
                    </TableCell>
                    <TableCell className="tabular-nums text-muted-foreground">{o.at ? formatDayMonth(o.at) : ""}</TableCell>
                    <TableCell className="text-right tabular-nums">{formatBRL(o.revenue)}</TableCell>
                    <TableCell className="whitespace-nowrap">{channelLabel(o.channel)}</TableCell>
                    <TableCell><Certainty evidence={o.evidence} /></TableCell>
                    <TableCell className="min-w-[16rem] pr-6 text-sm">
                      {evidenceText(o)}
                      {also && <span className="block text-xs text-muted-foreground">{also}</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
        {rows.length > visible && (
          <div className="flex justify-center pt-3">
            <Button size="sm" variant="outline" onClick={() => setVisible((v) => v + PAGE)}>Mostrar mais {Math.min(PAGE, rows.length - visible)}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
