import { useState, type ReactNode } from "react";
import { AlertTriangle, ChevronDown } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { formatBRL } from "@/lib/profit-format";
import type { ProfitReport } from "@/lib/profit-types";

function Warning({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <Alert className="border-amber-500/40 bg-amber-500/5 [&>svg]:text-amber-600 dark:[&>svg]:text-amber-400">
      <AlertTriangle className="h-4 w-4" aria-hidden />
      <AlertTitle className="text-sm">{title}</AlertTitle>
      <AlertDescription className="space-y-2 text-xs text-muted-foreground">
        {children}
        {action}
      </AlertDescription>
    </Alert>
  );
}

/** O que falta cadastrar para o lucro ficar certo (cada aviso diz o que fazer). */
export function ProfitDataWarnings({ report, onOpenSettings }: { report: ProfitReport; onOpenSettings: () => void }) {
  const [showProducts, setShowProducts] = useState(false);
  const c = report.coverage;
  const products = report.missing_cost_products;
  const freeShipping = c.orders_free_shipping_estimated > 0 && report.settings.free_shipping_cost <= 0;

  if (c.items_without_cost === 0 && c.orders_payment_unconfigured === 0 && !freeShipping) return null;

  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {c.items_without_cost > 0 && (
        <Warning title={`${c.items_without_cost} ${c.items_without_cost === 1 ? "item vendido sem preço de custo" : "itens vendidos sem preço de custo"}`}>
          <p>
            Em {c.orders_without_cost} {c.orders_without_cost === 1 ? "pedido" : "pedidos"} ({formatBRL(c.revenue_without_cost)} faturados) o custo
            desses produtos entrou como zero, então o lucro aparece maior do que é. Cadastre o preço de custo no produto da
            Loja Integrada (ou do Bling); os próximos pedidos já vêm com ele.
          </p>
          {products.length > 0 && (
            <Collapsible open={showProducts} onOpenChange={setShowProducts}>
              <CollapsibleTrigger asChild>
                <Button variant="link" size="sm" className="h-auto gap-1 p-0 text-xs">
                  {showProducts ? "Esconder produtos" : `Ver ${products.length} ${products.length === 1 ? "produto" : "produtos"}`}
                  <ChevronDown className={cn("h-3.5 w-3.5 transition-transform motion-reduce:transition-none", showProducts && "rotate-180")} aria-hidden />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <ul className="mt-2 space-y-1">
                  {products.map((p) => (
                    <li key={`${p.source}:${p.sku ?? p.name}`} className="flex justify-between gap-3 text-foreground">
                      <span className="min-w-0 truncate">
                        {p.name}
                        {p.sku && <span className="ml-1 text-muted-foreground">({p.sku})</span>}
                      </span>
                      <span className="shrink-0 tabular-nums text-muted-foreground">{p.qty} un.</span>
                    </li>
                  ))}
                </ul>
              </CollapsibleContent>
            </Collapsible>
          )}
        </Warning>
      )}

      {c.orders_payment_unconfigured > 0 && (
        <Warning
          title={`${c.orders_payment_unconfigured} ${c.orders_payment_unconfigured === 1 ? "pedido sem taxa de pagamento" : "pedidos sem taxa de pagamento"}`}
          action={<Button size="sm" variant="outline" className="h-7 text-xs" onClick={onOpenSettings}>Cadastrar taxas</Button>}
        >
          <p>A forma de pagamento desses pedidos ainda não tem taxa cadastrada, então a taxa entrou como zero.</p>
        </Warning>
      )}

      {freeShipping && (
        <Warning
          title={`${c.orders_free_shipping_estimated} ${c.orders_free_shipping_estimated === 1 ? "pedido com frete grátis" : "pedidos com frete grátis"} sem custo de frete`}
          action={<Button size="sm" variant="outline" className="h-7 text-xs" onClick={onOpenSettings}>Informar custo do frete grátis</Button>}
        >
          <p>O cliente não pagou frete e o pedido não tem etiqueta do Melhor Envio: informe quanto a loja paga em média.</p>
        </Warning>
      )}
    </div>
  );
}
