import { useQuery } from "@tanstack/react-query";
import { CreditCard } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { supabase } from "@/integrations/supabase/client";

type PaymentMethod = { code: string; name: string };

const PAYMENT_COLUMN: string = "pay:raw_json->pagamentos->0->forma_pagamento"; // string solta: o tipo do caminho JSON estoura o compilador

/** Formas de pagamento que aparecem nos pedidos recentes da loja (só o trecho do JSON, não o pedido inteiro). */
async function fetchPaymentMethods(integrationId: string): Promise<PaymentMethod[]> {
  const { data, error } = await supabase.from("li_orders")
    .select(PAYMENT_COLUMN)
    .eq("integration_id", integrationId)
    .order("created_at_remote", { ascending: false })
    .limit(300);
  if (error) throw error;
  const byCode = new Map<string, string>();
  for (const row of (data ?? []) as unknown as Array<{ pay: { codigo?: string; nome?: string } | null }>) {
    const code = row.pay?.codigo?.trim();
    if (code && !byCode.has(code)) byCode.set(code, row.pay?.nome?.trim() || code);
  }
  return [...byCode].map(([code, name]) => ({ code, name })).sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
}

const KIND_LABEL: Record<string, string> = { cartao: "cartão", boleto: "boleto", pix: "pix", entrega: "na entrega", deposito: "depósito" };
const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

/** "Pagali" sozinho não diz se é cartão ou pix: completa com o tipo que vem no fim do código (proxy-pagali-v2-cartao). */
function methodLabel(m: PaymentMethod): string {
  const kind = m.code.split("-").pop() ?? "";
  const label = KIND_LABEL[kind] ?? kind;
  return label && !plain(m.name).includes(plain(kind)) ? `${m.name} · ${label}` : m.name;
}

interface Props { integrationId: string | null; value: string[]; onChange: (codes: string[]) => void }

/**
 * Configuração só para algumas formas de pagamento. Ex.: "Pagamento em análise" é o status do pagamento na entrega e também
 * do cartão na análise antifraude; marcando só "Pagamento na entrega", o cliente de cartão não recebe aquele aviso.
 */
export function OrderNotificationPaymentFilter({ integrationId, value, onChange }: Props) {
  const { data: methods = [] } = useQuery({
    queryKey: ["order-notification-payment-methods", integrationId],
    queryFn: () => fetchPaymentMethods(integrationId as string),
    enabled: !!integrationId,
    staleTime: 10 * 60_000,
  });
  // forma já escolhida que não aparece nos pedidos recentes continua na lista (para poder desmarcar)
  const known = new Set(methods.map((m) => m.code));
  const options = [...methods, ...value.filter((c) => !known.has(c)).map((code) => ({ code, name: code }))];
  if (!options.length) return null;

  const toggle = (code: string, on: boolean) => onChange(on ? [...value, code] : value.filter((c) => c !== code));

  return (
    <div className="space-y-3 rounded-lg border p-3">
      <div className="flex items-center gap-2">
        <CreditCard className="h-4 w-4 text-muted-foreground" />
        <div>
          <p className="text-sm font-medium">Só para estas formas de pagamento</p>
          <p className="text-xs text-muted-foreground">Nenhuma marcada = todas. Use quando o mesmo status vale para formas diferentes (ex.: "Pagamento em análise" no pagamento na entrega e no cartão).</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {options.map((m) => (
          <label key={m.code} className="flex items-center gap-2 text-sm">
            <Checkbox checked={value.includes(m.code)} onCheckedChange={(v) => toggle(m.code, v === true)} />
            <span>{methodLabel(m)}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
