import { useState } from "react";
import { AlertCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { useSalesOrigin } from "@/hooks/useSalesOrigin";
import { ORIGIN_VIZ_VARS, OriginSummary } from "./OriginSummary";
import { OriginChannelBars } from "./OriginChannelBars";
import { OriginOrdersTable } from "./OriginOrdersTable";
import { TaggedLinkBuilder } from "./TaggedLinkBuilder";

const PERIODS = [7, 30, 60, 90] as const;

function LoadingState() {
  return (
    <div className="space-y-4" aria-busy="true" aria-label="Carregando a origem das vendas…">
      <Card><CardContent className="space-y-4 p-5"><Skeleton className="h-8 w-72" /><Skeleton className="h-7 w-full" /></CardContent></Card>
      <Card><CardContent className="p-5"><Skeleton className="h-40 w-full" /></CardContent></Card>
    </div>
  );
}

/** Aba "Origem das vendas": de onde veio cada venda paga (cupom, link com etiqueta, mensagem do CRM ou nada). */
export default function SalesOriginDashboard() {
  const [days, setDays] = useState<number>(30);
  const { data, isLoading, isError, error, refetch, isFetching, isPlaceholderData } = useSalesOrigin(days);

  const header = (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 className="text-base font-semibold text-foreground">De onde vieram as vendas</h2>
      <ToggleGroup type="single" size="sm" variant="outline" value={String(days)} className="ml-auto"
        onValueChange={(v) => { if (v) setDays(Number(v)); }} aria-label="Período">
        {PERIODS.map((p) => <ToggleGroupItem key={p} value={String(p)} className="h-8 px-3 text-xs">{p} dias</ToggleGroupItem>)}
      </ToggleGroup>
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
              Não deu para carregar a origem das vendas.
            </div>
            <p className="text-sm text-muted-foreground">{error instanceof Error ? error.message : "Tente de novo em instantes."}</p>
            <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>Tentar de novo</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className={cn("space-y-4", ORIGIN_VIZ_VARS)}>
      {header}
      <div className={cn("space-y-4 transition-opacity motion-reduce:transition-none", isPlaceholderData && "pointer-events-none opacity-60")} aria-busy={isPlaceholderData}>
        <OriginSummary report={data} />
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
          <div className="xl:col-span-3"><OriginChannelBars channels={data.channels} total={data.revenue_total} /></div>
          <div className="xl:col-span-2"><TaggedLinkBuilder storeUrl={data.store_url} /></div>
        </div>
        <OriginOrdersTable orders={data.orders} total={data.orders_total} />
        <p className="text-xs text-muted-foreground">
          Como cada venda ganha um canal: primeiro o cupom que o CRM mandou; depois a etiqueta do link que a loja guarda no pedido
          (anúncios do Google, mensagens automáticas e links gerados aqui); depois uma mensagem nossa ou conversa no WhatsApp nos 15 dias
          antes da compra (provável). Só vendas pagas da Loja Integrada; a receita segue a mesma regra do painel.
        </p>
      </div>
    </div>
  );
}
