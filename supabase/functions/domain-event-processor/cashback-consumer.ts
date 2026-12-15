// Cashback por pedido: no status gatilho da configuração, o pedido vira um CRÉDITO (cashback_credits). A carência conta da
// ENTREGA (15/12/2026); enquanto o pedido não chega, a data de liberação usa a compra como piso e a liberação reconfere.
// O cupom só é criado na liberação (li-cashback, modo credit_id), depois de conferir de novo entrega, cancelamento e exclusão.
import type { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { cashbackBase, creditFor, isDeliveredStatus, isReversedStatus, releaseAtFor } from "../_shared/cashback-rules.ts";
import { isExcluded, orderDeliveredAt } from "../_shared/cashback-credit.ts";
import type { DomainEvent, LiOrderRow, Outcome } from "./consumers.ts";

type Supabase = ReturnType<typeof createClient>;

/** Pedido mais velho que isto nao dispara cashback (evita premiar pedidos antigos numa importacao ou reimportacao). */
export const CASHBACK_MAX_ORDER_AGE_DAYS = 45;

export async function cashbackConsumer(supabase: Supabase, ev: DomainEvent, order: LiOrderRow | null): Promise<Outcome> {
  if (!order) return { status: "skipped", detail: "pedido nao existe mais" };
  const status = (order.status_name || "").toLowerCase();
  if (!status) return { status: "skipped", detail: "pedido sem status" };
  if (isReversedStatus(status)) return { status: "skipped", detail: "pedido cancelado/devolvido" };

  let q = supabase.from("cashback_configs").select("*").eq("tenant_id", order.tenant_id).eq("is_active", true);
  if (order.integration_id) q = q.eq("integration_id", order.integration_id);
  const { data: config } = await q.limit(1).maybeSingle();
  const triggers = ((config as { trigger_statuses?: string[] } | null)?.trigger_statuses ?? []) as string[];
  if (!config || !triggers.length) return { status: "skipped", detail: "cashback desligado para a loja" };
  const cfg = config as Record<string, number | string | boolean | null>;

  // Pedido entregue com crédito esperando: remarca para entrega + carência (o cron de 15 min pega), sem esperar a próxima conferência.
  const deliveredAt = isDeliveredStatus(order.status_name)
    ? await orderDeliveredAt(supabase, order.tenant_id, order.id, order.status_name, order.updated_at_remote ?? ev.created_at)
    : null;
  if (deliveredAt) {
    const { data: waiting } = await supabase.from("cashback_credits").select("id").eq("tenant_id", order.tenant_id)
      .eq("order_number", String(order.order_number)).eq("status", "pending").maybeSingle();
    if (waiting) {
      const at = new Date(releaseAtFor(deliveredAt, Number(cfg.release_delay_days ?? 0))).toISOString();
      await supabase.from("cashback_credits").update({ release_at: at, skip_reason: null }).eq("id", (waiting as { id: string }).id).eq("status", "pending");
      return { status: "done", detail: `pedido entregue: credito libera em ${at}` };
    }
  }
  if (!triggers.some((s) => s.toLowerCase() === status)) return { status: "skipped", detail: "status nao e gatilho" };

  const base = cashbackBase(order.totals_json, cfg.base_excludes_shipping as boolean | null);
  if (!base) return { status: "skipped", detail: "pedido sem valor" };
  const ageDays = order.created_at_remote ? (Date.now() - new Date(order.created_at_remote).getTime()) / 86_400_000 : 0;
  if (ageDays > CASHBACK_MAX_ORDER_AGE_DAYS) return { status: "skipped", detail: `pedido com ${Math.floor(ageDays)} dias` };
  const minPurchase = Number(cfg.min_purchase_value ?? 0);
  if (minPurchase > 0 && base < minPurchase) return { status: "skipped", detail: `abaixo do minimo de compra (${minPurchase})` };

  const orderNumber = String(order.order_number);
  const [{ data: existing }, { data: legacy }] = await Promise.all([
    supabase.from("cashback_credits").select("id").eq("tenant_id", order.tenant_id).eq("order_number", orderNumber).maybeSingle(),
    supabase.from("generated_coupons").select("id").eq("tenant_id", order.tenant_id).eq("order_id", orderNumber).eq("origin_type", "cashback").limit(1).maybeSingle(),
  ]);
  if (existing || legacy) return { status: "skipped", detail: "credito/cupom do pedido ja existe" };

  const cli = (order.raw_json?.cliente ?? {}) as Record<string, string | number | null>;
  const email = String(cli.email ?? "") || null;
  const phone = String(cli.telefone_celular || cli.telefone_principal || "") || null;
  const credit = creditFor(base, cfg as unknown as Parameters<typeof creditFor>[1]);
  const now = Date.now();
  const releaseAt = releaseAtFor(deliveredAt ?? order.created_at_remote, Number(cfg.release_delay_days ?? 0), now);
  const row = {
    tenant_id: order.tenant_id, config_id: cfg.id as string, integration_id: order.integration_id, order_number: orderNumber,
    order_ref: String(order.raw_json?.id ?? order.id), li_customer_id: cli.id != null ? String(cli.id) : null,
    customer_name: (cli.nome as string) || "Cliente", customer_email: email, customer_phone: phone, customer_cpf: (cli.cpf as string) || null,
    base_amount: base, credit_amount: credit, release_at: new Date(releaseAt).toISOString(),
  };

  let skipReason: string | null = null;
  if (!credit) skipReason = "Credito abaixo do minimo configurado";
  else if (await isExcluded(supabase, order.tenant_id, email, phone)) skipReason = "Cliente na lista de exclusao";
  const { data: inserted, error } = await supabase.from("cashback_credits")
    .insert(skipReason ? { ...row, status: "skipped", skip_reason: skipReason } : row).select("id").single();
  if (error) {
    if (error.code === "23505") return { status: "skipped", detail: "credito do pedido ja existe" }; // corrida entre dois eventos
    throw new Error(`cashback_credits: ${error.message}`);
  }
  if (skipReason) return { status: "skipped", detail: skipReason };
  if (releaseAt > now) return { status: "done", detail: `credito pendente ate ${row.release_at}` };

  // carência zerada ou já vencida desde a compra: libera agora (o cron de 15 min é a rede de segurança se esta chamada falhar)
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/li-cashback`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")}` },
    body: JSON.stringify({ credit_id: (inserted as { id: string }).id }),
  });
  if (!res.ok) console.error(`[cashback] liberacao imediata falhou (${res.status}); o cron tenta de novo`);
  return { status: "done", detail: `cashback do pedido ${orderNumber}` };
}
