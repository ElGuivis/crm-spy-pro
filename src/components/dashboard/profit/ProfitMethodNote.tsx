import { useState } from "react";
import { ChevronDown, Info } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";

const ITEMS = [
  "Entram os mesmos pedidos do faturamento do dashboard: pedidos cancelados, devolvidos ou aguardando pagamento ficam de fora; o pedido da Loja Integrada que também chega pelo Bling conta uma vez só.",
  "Custo do produto: o preço de custo do cadastro na Loja Integrada (ou no Bling) no dia da venda. Sem preço de custo, o item entra como zero e aparece um aviso.",
  "Taxa de pagamento: a regra cadastrada para a forma de pagamento do pedido (a API da Loja Integrada não informa a taxa), com o acréscimo por parcela quando a loja paga o parcelamento.",
  "Frete pago: o valor real da etiqueta do Melhor Envio; sem etiqueta, o custo por envio informado para a forma de envio; senão, o mesmo valor cobrado do cliente. Retirada na loja não tem frete.",
  "Impostos, comissão e embalagem: os valores de “Taxas e custos por venda”, aplicados a cada pedido.",
  "Custos fixos: os do mês inteiro, mesmo com o mês em andamento. Lucro líquido = faturamento - custos das vendas - custos fixos.",
];

/** Como o lucro é calculado (fechado por padrão). */
export function ProfitMethodNote() {
  const [open, setOpen] = useState(false);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border bg-card">
      <CollapsibleTrigger className="flex w-full items-center gap-2 px-4 py-3 text-left text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <Info className="h-4 w-4 text-muted-foreground" aria-hidden />
        Como o lucro é calculado
        <ChevronDown className={cn("ml-auto h-4 w-4 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <ul className="list-disc space-y-1.5 px-4 pb-4 pl-9 text-xs text-muted-foreground">
          {ITEMS.map((t) => <li key={t}>{t}</li>)}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
