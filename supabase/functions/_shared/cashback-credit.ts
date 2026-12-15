// Ciclo de vida do crédito de cashback (tabela cashback_credits): pendente -> liberando -> liberado | cancelado | ignorado | falhou.
// A reivindicação é atômica (UPDATE condicionado ao status): o consumidor do pedido e o cron podem tentar o mesmo crédito sem enviar duas vezes.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { earliestIso, isDeliveredStatus } from "./cashback-rules.ts";

type Supabase = ReturnType<typeof createClient>;

export const MAX_RELEASE_ATTEMPTS = 5;
const RETRY_MINUTES = 30;
const DELIVERY_RECHECK_HOURS = 3;
const DELIVERY_FAST_CHECK_DAYS = 15;

export interface CashbackCredit {
  id: string; tenant_id: string; config_id: string | null; integration_id: string | null;
  order_number: string; order_ref: string | null; li_customer_id: string | null;
  customer_name: string | null; customer_email: string | null; customer_phone: string | null; customer_cpf: string | null;
  base_amount: number; credit_amount: number; status: string; attempts: number;
}

/** Marca como "liberando" só se ainda estiver pendente. Devolve o crédito ou null (outro processo já pegou / não está mais pendente). */
export async function claimCredit(supabase: Supabase, id: string): Promise<CashbackCredit | null> {
  const { data } = await supabase.from("cashback_credits")
    .update({ status: "releasing" })
    .eq("id", id).eq("status", "pending").select("*").maybeSingle();
  return (data as CashbackCredit | null) ?? null;
}

export async function markReleased(supabase: Supabase, id: string, couponLedgerId: string): Promise<void> {
  await supabase.from("cashback_credits").update({ status: "released", released_at: new Date().toISOString(), coupon_id: couponLedgerId, last_error: null, skip_reason: null }).eq("id", id);
}

/**
 * Quando o pedido chegou ao cliente (null = ainda não chegou): a data mais cedo entre a etiqueta do Melhor Envio entregue
 * (`delivered_at`, a loja às vezes demora a mudar o status) e o momento em que o pedido apareceu como "Entregue/Retirado"
 * na loja (evento do pedido). Status de entrega sem nenhum registro: última alteração do pedido na loja.
 */
export async function orderDeliveredAt(
  supabase: Supabase, tenantId: string, liOrderId: string | null, statusName: string | null, updatedAtRemote?: string | null,
): Promise<string | null> {
  const found: Array<string | null | undefined> = [];
  if (liOrderId) {
    const [{ data: ship }, { data: events }] = await Promise.all([
      supabase.from("me_shipments").select("delivered_at, updated_at").eq("li_order_id", liOrderId).eq("status", "delivered")
        .order("delivered_at", { ascending: true, nullsFirst: false }).limit(1).maybeSingle(),
      supabase.from("domain_events").select("created_at, payload").eq("tenant_id", tenantId).eq("ref_id", liOrderId)
        .order("created_at", { ascending: true }).limit(100),
    ]);
    const s = ship as { delivered_at: string | null; updated_at: string | null } | null;
    if (s) found.push(s.delivered_at ?? s.updated_at);
    const ev = ((events ?? []) as Array<{ created_at: string; payload: { status_name?: string } | null }>)
      .find((e) => isDeliveredStatus(e.payload?.status_name));
    if (ev) found.push(ev.created_at);
  }
  if (!found.length && isDeliveredStatus(statusName)) found.push(updatedAtRemote ?? new Date().toISOString());
  return earliestIso(found);
}

/** Entregue, mas a carência (contada da entrega) ainda corre: volta a esperar até a data certa (não conta como tentativa). */
export async function waitGracePeriod(supabase: Supabase, id: string, until: Date, deliveredAt: string, days: number): Promise<void> {
  const when = new Date(deliveredAt).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });
  await supabase.from("cashback_credits").update({
    status: "pending", release_at: until.toISOString(),
    skip_reason: `Entregue em ${when}: libera ${days} dia(s) depois da entrega`,
  }).eq("id", id);
}

/** Próxima conferência da entrega: a cada 3 h nos primeiros 15 dias da compra, depois 1 vez por dia (pedido parado em "Enviado"). */
export function nextDeliveryCheck(purchasedAt: string | null | undefined, now: number = Date.now()): number {
  const bought = purchasedAt ? new Date(purchasedAt).getTime() : NaN;
  const ageDays = Number.isFinite(bought) ? (now - bought) / 86_400_000 : 0;
  return now + (ageDays > DELIVERY_FAST_CHECK_DAYS ? 24 : DELIVERY_RECHECK_HOURS) * 3_600_000;
}

/** Carência vencida mas o pedido ainda não foi entregue: o crédito volta a esperar e é conferido de novo depois (não conta como tentativa).
 *  Quando o pedido vira "Entregue", o consumidor do evento puxa a liberação para a hora (cashback-consumer). */
export async function waitForDelivery(supabase: Supabase, id: string, statusName: string | null, purchasedAt?: string | null): Promise<void> {
  await supabase.from("cashback_credits").update({
    status: "pending",
    release_at: new Date(nextDeliveryCheck(purchasedAt)).toISOString(),
    skip_reason: `Aguardando a entrega do pedido (status na loja: ${statusName ?? "desconhecido"})`,
  }).eq("id", id);
}

/** Fora da janela de envio: devolve o crédito à fila para abrir de novo na hora indicada (não conta como tentativa). */
export async function deferCredit(supabase: Supabase, id: string, until: Date): Promise<void> {
  await supabase.from("cashback_credits").update({ status: "pending", release_at: until.toISOString() }).eq("id", id);
}

/** Terminou sem cupom por regra (pedido revertido, cliente excluído...): não tenta de novo. */
export async function markFinal(supabase: Supabase, id: string, status: "cancelled" | "skipped", reason: string): Promise<void> {
  await supabase.from("cashback_credits").update({ status, skip_reason: reason }).eq("id", id);
}

/** Erro transitório (loja fora do ar, tokens): volta para pendente com nova tentativa; depois de várias, marca como falhou. */
export async function markRetry(supabase: Supabase, credit: Pick<CashbackCredit, "id" | "attempts">, error: string): Promise<void> {
  const attempts = (credit.attempts ?? 0) + 1;
  if (attempts >= MAX_RELEASE_ATTEMPTS) {
    await supabase.from("cashback_credits").update({ status: "failed", attempts, last_error: error.slice(0, 500) }).eq("id", credit.id);
    return;
  }
  await supabase.from("cashback_credits").update({
    status: "pending", attempts, last_error: error.slice(0, 500),
    release_at: new Date(Date.now() + RETRY_MINUTES * 60_000).toISOString(),
  }).eq("id", credit.id);
}

/** Cliente na lista de exclusão do cashback? (chave = e-mail minúsculo, senão telefone com 55) */
export async function isExcluded(supabase: Supabase, tenantId: string, email?: string | null, phone?: string | null): Promise<boolean> {
  const { data: key } = await supabase.rpc("customer_key", { p_email: email ?? null, p_phone: phone ?? null });
  if (!key) return false;
  const { data } = await supabase.from("cashback_exclusions").select("id").eq("tenant_id", tenantId).eq("customer_key", key as string).limit(1).maybeSingle();
  return !!data;
}
