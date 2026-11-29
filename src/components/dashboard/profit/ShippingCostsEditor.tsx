import { Badge } from "@/components/ui/badge";
import { formatBRL } from "@/lib/profit-format";
import { shipError, type ShipDraft } from "./profit-drafts";
import { DecimalField } from "./DecimalField";

interface Props {
  drafts: ShipDraft[];
  onChange: (index: number, patch: Partial<ShipDraft>) => void;
}

const avg = (total: number, n: number) => (n > 0 ? total / n : 0);

/** Uma linha por forma de envio: quanto a loja paga por envio quando não há etiqueta do Melhor Envio. */
export function ShippingCostsEditor({ drafts, onChange }: Props) {
  if (drafts.length === 0) {
    return <p className="text-sm text-muted-foreground">Nenhum envio nos últimos 6 meses.</p>;
  }
  return (
    <ul className="divide-y rounded-lg border">
      {drafts.map((d, i) => (
        <li key={`${d.source}:${d.code}`} className="grid gap-3 p-3 md:grid-cols-[1fr_auto] md:items-start">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">{d.name}</span>
              {d.source === "bling" && <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">Bling</Badge>}
            </div>
            <p className="text-xs text-muted-foreground">
              {d.orders} {d.orders === 1 ? "pedido" : "pedidos"} nos últimos 6 meses. Cobrado do cliente, em média,{" "}
              {formatBRL(avg(d.charged, d.orders))}; pago pela loja {formatBRL(avg(d.cost, d.orders))}.
            </p>
            {(d.meOrders > 0 || d.freeOrders > 0) && (
              <p className="text-xs text-muted-foreground">
                {d.meOrders > 0 && `${d.meOrders} com etiqueta do Melhor Envio (custo real). `}
                {d.freeOrders > 0 && `${d.freeOrders} com frete grátis para o cliente.`}
              </p>
            )}
          </div>
          <div className="md:w-44">
            <DecimalField id={`ship-${i}-cost`} label="Custo por envio (R$)" placeholder="igual ao cobrado…"
              value={d.value} error={shipError(d)} onChange={(v) => onChange(i, { value: v })} />
          </div>
        </li>
      ))}
    </ul>
  );
}
