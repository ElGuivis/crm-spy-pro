import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { formatBRL, formatPct } from "@/lib/profit-format";
import type { ProfitReport } from "@/lib/profit-types";

/** Resumo do que é descontado de cada venda, com o atalho para o diálogo de configuração. */
export function VariableCostsCard({ report, onConfigure }: { report: ProfitReport; onConfigure: () => void }) {
  const s = report.settings;
  const methods = report.payment_methods;
  const configured = methods.filter((m) => m.rule || m.bling_default).length;
  const shippingRules = report.shipping_methods.filter((m) => m.rule_cost !== null).length;

  const rows: Array<{ label: string; value: string; muted?: boolean }> = [
    { label: "Impostos sobre o faturamento", value: s.tax_percent > 0 ? formatPct(s.tax_percent) : "não informado", muted: s.tax_percent <= 0 },
    { label: "Embalagem por pedido", value: s.packaging_cost > 0 ? formatBRL(s.packaging_cost) : "não informado", muted: s.packaging_cost <= 0 },
    { label: "Comissão da plataforma", value: formatPct(s.platform_fee_percent) },
    { label: "Custo médio do frete grátis", value: s.free_shipping_cost > 0 ? formatBRL(s.free_shipping_cost) : "não informado", muted: s.free_shipping_cost <= 0 },
    {
      label: "Formas de pagamento com taxa",
      value: methods.length > 0 ? `${configured} de ${methods.length}` : "nenhuma venda",
      muted: configured < methods.length,
    },
    { label: "Formas de envio com custo próprio", value: String(shippingRules) },
  ];

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-2">
        <CardTitle className="text-sm font-medium">Taxas e custos por venda</CardTitle>
        <Button size="sm" variant="outline" className="h-8 gap-1" onClick={onConfigure}>
          <Settings2 className="h-4 w-4" aria-hidden />
          Configurar
        </Button>
      </CardHeader>
      <CardContent>
        <dl className="divide-y">
          {rows.map((r) => (
            <div key={r.label} className="flex items-center justify-between gap-4 py-2 text-sm">
              <dt className="text-muted-foreground">{r.label}</dt>
              <dd className={r.muted ? "text-muted-foreground" : "font-medium tabular-nums text-foreground"}>{r.value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">
          O custo de cada produto vem da Loja Integrada (e do Bling): é o preço de custo do cadastro no dia da venda.
        </p>
      </CardContent>
    </Card>
  );
}
