import { ensureAutomationConversation } from "../_shared/automation-conversation.ts";
import { replaceVariables } from "../_shared/email-variable-replacer.ts";
import type { IssuedCoupon } from "../_shared/email-coupons.ts";
import { buildCartVars, type FlowStep } from "../_shared/abandonment-render.ts";
import type { Candidate, Ctx, Flow, SendOutcome } from "./types.ts";
import { storeHost, tagStoreLinks } from "../_shared/store-link-utm.ts";
import { isInstanceDown } from "../_shared/outbound-errors.ts";

const TOKENS_PER_MESSAGE = 2; // mesmo custo do disparo em massa
// etiqueta dos links da loja que o texto da etapa tiver ({{store_url}}, produto...); o link do carrinho já sai com a sua
const UTM_BY_KIND: Record<string, string> = { cart: "carrinho-abandonado-crm", browse: "navegacao-abandonada-crm", order: "pedido-abandonado-crm", welcome: "boas-vindas-crm" };

/** 11999998888 / +55 (11) 99999-8888 → 5511999998888 (Brasil por padrão). */
export function formatPhone(phone: string): string | null {
  let d = phone.replace(/\D/g, "");
  if (d.startsWith("0")) d = d.slice(1);
  if (!d.startsWith("55") && d.length <= 11) d = `55${d}`;
  return d.length >= 12 && d.length <= 13 ? d : null;
}

/** Instância Evolution do fluxo (null se desconectada) — uma busca por rodada e fluxo. */
export async function loadWhatsAppInstance(ctx: Ctx, integrationId: string): Promise<string | null> {
  const { data } = await ctx.supabase.from("integrations").select("metadata, status").eq("id", integrationId).maybeSingle();
  const meta = data?.metadata as Record<string, string> | null;
  const name = meta?.instanceName ?? meta?.instance_name; // as outras automações aceitam os dois nomes
  return data?.status === "connected" && name ? name : null;
}

/**
 * O número tem WhatsApp? Consulta a Evolution (`/chat/whatsappNumbers`) ANTES de criar cupom e enviar.
 * true/false = resposta da Evolution; null = não deu para conferir (segue o envio normal, que já trata `exists:false`).
 */
export async function hasWhatsApp(instance: string, phone: string): Promise<boolean | null> {
  const evolutionUrl = Deno.env.get("EVOLUTION_API_URL");
  const evolutionKey = Deno.env.get("EVOLUTION_API_KEY");
  const number = formatPhone(phone);
  if (!number) return false;
  if (!evolutionUrl || !evolutionKey) return null;
  try {
    const res = await fetch(`${evolutionUrl.replace(/\/$/, "")}/chat/whatsappNumbers/${instance}`, {
      method: "POST", headers: { apikey: evolutionKey, "Content-Type": "application/json" },
      body: JSON.stringify({ numbers: [number] }), signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const list = await res.json() as { exists?: boolean }[];
    return Array.isArray(list) && typeof list[0]?.exists === "boolean" ? list[0].exists : null;
  } catch {
    return null;
  }
}

/** Mensagem de WhatsApp de uma etapa. A cobrança de tokens acontece só depois do envio aceito. */
export async function sendWhatsAppStep(ctx: Ctx, flow: Flow, step: FlowStep, cand: Candidate, storeUrl: string, instance: string, coupon: IssuedCoupon): Promise<SendOutcome> {
  const evolutionUrl = Deno.env.get("EVOLUTION_API_URL");
  const evolutionKey = Deno.env.get("EVOLUTION_API_KEY");
  if (!evolutionUrl || !evolutionKey) return { ok: false, error: "Evolution API não configurada no servidor.", abort: true };
  const number = cand.recipient_phone ? formatPhone(cand.recipient_phone) : null;
  if (!number) return { ok: false, error: "Telefone ausente ou inválido." };

  const { data: enough } = await ctx.supabase.rpc("has_enough_tokens", { _tenant_id: flow.tenant_id, _amount: TOKENS_PER_MESSAGE });
  if (!enough) return { ok: false, error: "Tokens insuficientes para enviar WhatsApp.", abort: true };

  const first = (cand.recipient_name ?? "").trim().split(/\s+/)[0] || "";
  const host = storeHost(storeUrl);
  const text = tagStoreLinks(replaceVariables(step.whatsapp!.text, {
    first_name: first ? first[0].toUpperCase() + first.slice(1).toLowerCase() : "", email: cand.recipient_email ?? "", phone: cand.recipient_phone ?? "",
    coupon_code: coupon.code, coupon_value: coupon.discount, coupon_expires: coupon.expires,
    ...buildCartVars(cand.items ?? [], cand.value, storeUrl, cand.cart_link),
  }), host ? [host] : [], { campaign: UTM_BY_KIND[flow.kind] ?? "recuperacao-crm", source: "crm", medium: "recuperacao" });

  try {
    const res = await fetch(`${evolutionUrl.replace(/\/$/, "")}/message/sendText/${instance}`, {
      method: "POST", headers: { apikey: evolutionKey, "Content-Type": "application/json" },
      body: JSON.stringify({ number, text }), signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) {
      const body = (await res.text()).slice(0, 160);
      // número da loja caído (Evolution 500/400 "Connection Closed"): nada saiu; devolve a reserva e espera reconectar (o cupom é reaproveitado)
      if (isInstanceDown(`HTTP ${res.status} ${body}`)) return { ok: false, error: "Número da loja desconectado do WhatsApp: aguardando reconectar", abort: true };
      return { ok: false, error: `WhatsApp recusou (${res.status}): ${body}`, coupon: coupon.code || undefined };
    }
  } catch (e) {
    return { ok: false, error: `Falha ao enviar WhatsApp: ${(e as Error).message}` };
  }
  if (flow.whatsapp_integration_id) {
    await ensureAutomationConversation({ supabase: ctx.supabase, tenantId: flow.tenant_id, customerPhone: number, integrationId: flow.whatsapp_integration_id, messageContent: text, automationType: "abandonment_recovery", metadata: { customer_name: cand.recipient_name } });
  }
  await ctx.supabase.rpc("deduct_tokens", { _tenant_id: flow.tenant_id, _amount: TOKENS_PER_MESSAGE, _type: "abandonment_recovery", _description: `Recuperação (${flow.kind}) por WhatsApp`, _reference_id: cand.id });
  return { ok: true, coupon: coupon.code || undefined };
}
