// Aviso de pedido NÃO concluído (cancelado, aguardando pagamento, recusado) e o lembrete dele ("quer que eu monte de novo?"):
// vale só para a última tentativa da pessoa. Auditoria de 15/12/2026: 39 de 91 desses avisos foram para quem já tinha pago outro
// pedido minutos depois (cartão recusado e pago em seguida) ou repetiram a cada tentativa recusada (3 avisos + 3 lembretes).
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { brPhoneVariants } from "../_shared/br-phone.ts";
import { isNotConcludedStatus, isSaleStatus } from "../_shared/order-status.ts";

export { isNotConcludedStatus, isSaleStatus };

type Sb = SupabaseClient;

/** Espera depois de o pedido entrar antes de avisar que ele não foi concluído (o cliente costuma tentar de novo ou pagar). */
export const NOT_CONCLUDED_GRACE_MIN = 15;
/** Pedido pago da mesma pessoa a partir de quantos dias antes deste conta como "já comprou". */
const PAID_LOOKBACK_DAYS = 2;

/** Formas do telefone: texto original, só dígitos, com/sem 55 e com/sem o nono dígito. */
export function phoneForms(raw: unknown): string[] {
  const s = typeof raw === "string" || typeof raw === "number" ? String(raw) : "";
  const digits = s.replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length < 10) return [];
  const full = digits.startsWith("55") && digits.length >= 12 ? digits : `55${digits}`;
  const out = new Set<string>([s, digits]);
  for (const v of brPhoneVariants(full)) { out.add(v); out.add(v.slice(2)); }
  return [...out];
}

interface OrderRow { id: string; tenant_id: string; order_number: string | number; status_name: string | null; created_at_remote: string | null; raw_json: { cliente?: Record<string, unknown> } | null }
export type Verdict = { cancel: string } | { deferUntil: number } | null;

/**
 * Decide se o aviso de pedido não concluído ainda vale. Escolha pura (testável): recebe o pedido e os outros pedidos da pessoa.
 * - pedido com menos de NOT_CONCLUDED_GRACE_MIN: espera
 * - a pessoa fez outro pedido depois deste (qualquer status): só a última tentativa recebe
 * - a pessoa tem pedido pago desde PAID_LOOKBACK_DAYS antes deste: já comprou
 */
export function decide(order: Pick<OrderRow, "created_at_remote">, others: Pick<OrderRow, "order_number" | "status_name" | "created_at_remote">[], now = Date.now()): Verdict {
  const created = order.created_at_remote ? Date.parse(order.created_at_remote) : NaN;
  if (!Number.isFinite(created)) return null;
  if (now - created < NOT_CONCLUDED_GRACE_MIN * 60_000) return { deferUntil: created + NOT_CONCLUDED_GRACE_MIN * 60_000 };
  const newer = others.find((o) => o.created_at_remote && Date.parse(o.created_at_remote) > created);
  if (newer) return { cancel: `Cliente fez outro pedido depois deste (#${newer.order_number})` };
  const paid = others.find((o) => isSaleStatus(o.status_name));
  if (paid) return { cancel: `Cliente já tem pedido pago (#${paid.order_number})` };
  return null;
}

/** Busca o pedido e os outros pedidos da mesma pessoa (conta na loja, e-mail ou telefone) e decide. */
export async function notConcludedVerdict(sb: Sb, orderId: string): Promise<Verdict> {
  const { data } = await sb.from("li_orders").select("id, tenant_id, order_number, status_name, created_at_remote, raw_json").eq("id", orderId).maybeSingle();
  const order = data as OrderRow | null;
  if (!order?.created_at_remote) return null; // pedido do Bling ou sem data: segue a regra antiga
  const cli = order.raw_json?.cliente ?? {};
  const conds: string[] = [];
  if (cli.id != null && String(cli.id) !== "") conds.push(`raw_json->cliente->>id.eq.${JSON.stringify(String(cli.id))}`);
  if (typeof cli.email === "string" && cli.email.trim()) conds.push(`raw_json->cliente->>email.eq.${JSON.stringify(cli.email.trim())}`);
  for (const field of ["telefone_celular", "telefone_principal"]) {
    for (const v of phoneForms(cli[field])) conds.push(`raw_json->cliente->>${field}.eq.${JSON.stringify(v)}`);
  }
  if (!conds.length) return decide(order, []);
  const from = new Date(Date.parse(order.created_at_remote) - PAID_LOOKBACK_DAYS * 86_400_000).toISOString();
  const { data: others, error } = await sb.from("li_orders").select("order_number, status_name, created_at_remote")
    .eq("tenant_id", order.tenant_id).neq("id", order.id).gte("created_at_remote", from).or(conds.join(",")).limit(30);
  if (error) throw new Error(`pedidos da pessoa: ${error.message}`);
  return decide(order, (others ?? []) as OrderRow[]);
}

/** O cliente mandou mensagem no WhatsApp desde `sinceIso`? (lembrete não sai para quem já está conversando) */
export async function customerRepliedSince(sb: Sb, tenantId: string, phone: string, sinceIso: string): Promise<boolean> {
  const forms = phoneForms(phone);
  if (!forms.length) return false;
  const { data: contacts } = await sb.from("contacts").select("id").eq("tenant_id", tenantId).in("phone", forms).limit(5);
  const contactIds = (contacts ?? []).map((c) => (c as { id: string }).id);
  if (!contactIds.length) return false;
  const { data: convs } = await sb.from("conversations").select("id").in("contact_id", contactIds).order("created_at", { ascending: false }).limit(20);
  const convIds = (convs ?? []).map((c) => (c as { id: string }).id);
  if (!convIds.length) return false;
  const { count } = await sb.from("messages").select("id", { count: "exact", head: true })
    .in("conversation_id", convIds).eq("direction", "inbound").gte("created_at", sinceIso);
  return (count ?? 0) > 0;
}

/** Lembrete de cashback da fila que perdeu o sentido: cupom usado, desativado ou vencido. null = pode sair. */
export async function staleCashbackReminder(sb: Sb, reminderId: string): Promise<string | null> {
  const { data } = await sb.from("cashback_reminders")
    .select("coupon:generated_coupons(used_at, li_ativo, expires_at)").eq("id", reminderId).maybeSingle();
  const coupon = (data as { coupon?: { used_at: string | null; li_ativo: boolean | null; expires_at: string | null } | null } | null)?.coupon;
  if (!coupon) return null; // sem o vínculo (ou consulta falhou): não barra
  if (coupon.used_at) return "Cupom já usado: lembrete cancelado";
  if (coupon.li_ativo === false) return "Cupom desativado: lembrete cancelado";
  if (coupon.expires_at && Date.parse(coupon.expires_at) < Date.now()) return "Cupom vencido: lembrete cancelado";
  return null;
}
