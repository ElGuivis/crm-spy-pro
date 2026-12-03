// GA4: pedido cancelado/devolvido vira um evento `refund` (Measurement Protocol) com o mesmo transaction_id do `purchase`
// que a tag da loja mandou no checkout. Sem isso o GA4 continua contando como venda o PIX que nunca foi pago.
// Limite do GA4: o refund desconta "Receita total" (coluna Reembolso), mas não reduz o número de transações.
// 02/12/2026: o refund só sai se o GA4 tiver registrado o `purchase` do pedido. Cartão recusado na hora muitas vezes não
// gera purchase (7 de 11 recusas entre 12/11 e 02/12) e o refund sem compra deixava a receita do GA4 negativa ("(not set)").
// Como o GA4 leva horas para mostrar um evento, a decisão espera GA4_PURCHASE_WAIT_HOURS desde a criação do pedido.
import type { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { isReversedStatus } from "../_shared/cashback-rules.ts";
import { loadGa4Config, runGa4Report, type Ga4Config } from "../_shared/ga4-api.ts";
import type { DomainEvent, LiOrderRow, Outcome } from "./consumers.ts";

type Supabase = ReturnType<typeof createClient>;

/** Pedido mais velho que isto não gera refund: o GA4 pode nem ter recebido o purchase (importação de pedidos antigos). */
export const GA4_MAX_ORDER_AGE_DAYS = 30;
/** Espera desde a criação do pedido antes de perguntar ao GA4 se o purchase existe (o processamento do GA4 leva até 24-48 h). */
export const GA4_PURCHASE_WAIT_HOURS = 36;
/** Um único client_id fixo: refunds do servidor não inflam a contagem de usuários do GA4. */
const SERVER_CLIENT_ID = "crm-spy-pro.server";
const ENDPOINT = "https://www.google-analytics.com/mp/collect";

export const GA4_CONSUMER = "ga4_refund";

/** Já mandamos refund deste pedido por outro evento (ex.: cancelado e depois devolvido)? Evita descontar duas vezes. */
async function alreadyRefunded(supabase: Supabase, orderId: string): Promise<boolean> {
  const { data: evs } = await supabase.from("domain_events").select("id").eq("ref_id", orderId);
  const ids = ((evs ?? []) as { id: string }[]).map((e) => e.id);
  if (!ids.length) return false;
  const { data } = await supabase.from("domain_event_deliveries").select("event_id")
    .eq("consumer", GA4_CONSUMER).eq("status", "done").in("event_id", ids).limit(1);
  return !!data?.length;
}

/** O GA4 registrou `purchase` com este transaction_id (desde a véspera da criação do pedido)? */
export async function ga4HasPurchase(cfg: Ga4Config, transactionId: string, createdAt: Date): Promise<boolean> {
  const start = new Date(createdAt.getTime() - 86_400_000).toISOString().slice(0, 10);
  const report = await runGa4Report(cfg, {
    dateRanges: [{ startDate: start, endDate: "today" }],
    dimensions: [{ name: "transactionId" }],
    metrics: [{ name: "eventCount" }],
    dimensionFilter: { andGroup: { expressions: [
      { filter: { fieldName: "eventName", stringFilter: { value: "purchase" } } },
      { filter: { fieldName: "transactionId", stringFilter: { value: transactionId } } },
    ] } },
    limit: 1,
  });
  return (report.rows ?? []).some((r) => Number(r.metricValues?.[0]?.value ?? 0) > 0);
}

export async function ga4RefundConsumer(supabase: Supabase, ev: DomainEvent, order: LiOrderRow | null, now: Date = new Date()): Promise<Outcome> {
  const measurementId = Deno.env.get("GA4_MEASUREMENT_ID")?.trim();
  const apiSecret = Deno.env.get("GA4_API_SECRET")?.trim();
  const tenantId = Deno.env.get("GA4_TENANT_ID")?.trim();
  if (!measurementId || !apiSecret || !tenantId) return { status: "skipped", detail: "GA4 nao configurado" };
  if (ev.tenant_id !== tenantId) return { status: "skipped", detail: "loja sem GA4 configurado" };
  if (!order) return { status: "skipped", detail: "pedido nao existe mais" };
  if (!isReversedStatus(order.status_name)) return { status: "skipped", detail: "pedido nao esta cancelado/devolvido" };
  if (isReversedStatus(ev.payload.prev_status_name)) return { status: "skipped", detail: "ja estava cancelado/devolvido" };

  const created = order.created_at_remote ? new Date(order.created_at_remote) : null;
  const ageDays = created ? (now.getTime() - created.getTime()) / 86_400_000 : 0;
  if (ageDays > GA4_MAX_ORDER_AGE_DAYS) return { status: "skipped", detail: `pedido com ${Math.floor(ageDays)} dias` };
  // O purchase da loja leva o SUBTOTAL dos produtos (sem frete e sem desconto; conferido contra o GA4): o refund tem de ser do mesmo valor.
  const value = Number(order.totals_json?.subtotal ?? 0) || Number(order.totals_json?.total ?? 0);
  if (!(value > 0)) return { status: "skipped", detail: "pedido sem valor" };
  if (await alreadyRefunded(supabase, order.id)) return { status: "skipped", detail: "refund do pedido ja enviado" };

  const cfg = loadGa4Config();
  if (!cfg || !created) return { status: "skipped", detail: "sem leitura do GA4: nao da para saber se a compra foi registrada" };
  const decideAt = new Date(created.getTime() + GA4_PURCHASE_WAIT_HOURS * 3_600_000);
  if (now < decideAt) return { status: "deferred", retryAt: decideAt.toISOString(), detail: "esperando o GA4 processar a compra" };
  if (!(await ga4HasPurchase(cfg, String(order.order_number), created))) {
    return { status: "skipped", detail: `GA4 sem compra do pedido ${order.order_number}: refund nao enviado` };
  }

  const res = await fetch(`${ENDPOINT}?measurement_id=${encodeURIComponent(measurementId)}&api_secret=${encodeURIComponent(apiSecret)}`, {
    method: "POST",
    body: JSON.stringify({
      client_id: SERVER_CLIENT_ID,
      events: [{ name: "refund", params: { transaction_id: String(order.order_number), value, currency: "BRL" } }],
    }),
  });
  if (!res.ok) throw new Error(`GA4 respondeu ${res.status}`);
  return { status: "done", detail: `refund do pedido ${order.order_number} (R$ ${value.toFixed(2)})` };
}
