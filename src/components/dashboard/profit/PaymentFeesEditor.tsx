import { Badge } from "@/components/ui/badge";
import { formatBRL, formatPct } from "@/lib/profit-format";
import { feeErrors, feeIsEmpty, type FeeDraft } from "./profit-drafts";
import { DecimalField } from "./DecimalField";

interface Props {
  drafts: FeeDraft[];
  onChange: (index: number, patch: Partial<FeeDraft>) => void;
}

/** Uma linha por forma de pagamento vista nos últimos 6 meses: taxa %, valor fixo e, no cartão, % por parcela. */
export function PaymentFeesEditor({ drafts, onChange }: Props) {
  if (drafts.length === 0) {
    return <p className="text-sm text-muted-foreground">Nenhuma venda paga nos últimos 6 meses para listar as formas de pagamento.</p>;
  }
  return (
    <ul className="divide-y rounded-lg border">
      {drafts.map((d, i) => {
        const errors = feeErrors(d);
        return (
          <li key={`${d.source}:${d.code}`} className="grid gap-3 p-3 md:grid-cols-[1fr_auto] md:items-start">
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-foreground">{d.name}</span>
                <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                  {d.source === "bling" ? "Bling" : "Loja Integrada"}
                </Badge>
                {feeIsEmpty(d) && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">sem taxa cadastrada</Badge>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {d.orders} {d.orders === 1 ? "pedido" : "pedidos"} nos últimos 6 meses
                {d.maxInstallments > 1 ? `, em até ${d.maxInstallments}x` : ""}
              </p>
              {d.blingDefault && (
                <p className="text-xs text-muted-foreground">
                  Taxa cadastrada no Bling: {formatPct(d.blingDefault.fee_percent)} + {formatBRL(d.blingDefault.fee_fixed)}.
                  Vale enquanto você não cadastrar outra aqui.
                </p>
              )}
            </div>
            <div className={d.card ? "grid grid-cols-3 gap-2 md:w-80" : "grid grid-cols-2 gap-2 md:w-56"}>
              <DecimalField id={`fee-${i}-percent`} label="Taxa (%)" value={d.percent} error={errors.percent}
                onChange={(v) => onChange(i, { percent: v })} />
              <DecimalField id={`fee-${i}-fixed`} label="Fixo (R$)" value={d.fixed} error={errors.fixed}
                onChange={(v) => onChange(i, { fixed: v })} />
              {d.card && (
                <DecimalField id={`fee-${i}-installment`} label="+% por parcela" value={d.installment}
                  error={errors.installment} onChange={(v) => onChange(i, { installment: v })} />
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
