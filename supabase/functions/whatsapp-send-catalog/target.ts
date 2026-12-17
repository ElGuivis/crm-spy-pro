import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

/**
 * Por qual número da loja e para qual telefone o catálogo sai (16/12/2026).
 * Antes: sempre o PRIMEIRO número conectado do tenant (loja com 2 números mandava a conversa pelo número errado) e,
 * com o número caído, "No active WhatsApp integration found" em inglês, repetido 3 rodadas pelo navegador.
 *  - Na conversa (`conversation_id`): o número DA CONVERSA (conversations.channel_id → whatsapp_channels → integração)
 *    e o telefone do contato gravado no banco (não o que veio do navegador).
 *  - No menu: `whatsapp_integration_id` escolhido na tela; sem ele, o único número conectado. Com 2+ conectados e sem
 *    escolha, devolve 409 CHOOSE_WHATSAPP_NUMBER com a lista (a tela pergunta).
 */

export interface ConversationRef {
  id: string;
  status: string | null;
  assignedTo: string | null;
}

export interface SendTarget {
  instance: string;
  whatsappIntegrationId: string | null;
  numberName: string;
  phone: string;
  conversation: ConversationRef | null;
}

export class TargetError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

interface IntegrationRow { id: string; name: string | null; status: string | null; metadata: Record<string, unknown> | null }

const instanceOf = (m: Record<string, unknown> | null | undefined): string => {
  const v = m?.instanceName ?? m?.instance_name;
  return typeof v === "string" ? v.trim() : "";
};

const downError = (name: string) => new TargetError(409, "WHATSAPP_DISCONNECTED",
  `O número "${name}" está desconectado do WhatsApp. Reconecte pelo QR Code em Integrações e envie de novo. Nenhum token foi gasto.`);

/** Telefone do contato: contato LID usa o número real coletado (metadata.real_phone/lid_phone), igual ao send-message. */
export function contactSendPhone(phone: string | null | undefined, meta: Record<string, unknown> | null | undefined): string {
  const raw = (phone ?? "").trim();
  if (!raw.includes("@lid")) return raw;
  const real = meta?.real_phone ?? meta?.lid_phone;
  return typeof real === "string" && real.trim() ? real.trim() : raw;
}

async function fromConversation(supabase: SupabaseClient, tenantId: string, conversationId: string): Promise<SendTarget> {
  const { data: conv, error } = await supabase.from("conversations")
    .select("id, status, assigned_to, channel_id, contact:contacts(phone, metadata)")
    .eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
  if (error) throw new TargetError(500, "LOOKUP_FAILED", "Não consegui ler a conversa. Tente de novo.");
  if (!conv) throw new TargetError(403, "CONVERSATION_NOT_FOUND", "Conversa não encontrada nesta loja.");
  const contact = (Array.isArray(conv.contact) ? conv.contact[0] : conv.contact) as { phone?: string | null; metadata?: Record<string, unknown> | null } | null;
  const phone = contactSendPhone(contact?.phone, contact?.metadata);
  if (!phone) throw new TargetError(400, "CONTACT_WITHOUT_PHONE", "O contato desta conversa não tem telefone.");
  if (!conv.channel_id) throw new TargetError(400, "CONVERSATION_WITHOUT_CHANNEL", "Esta conversa não está ligada a um número de WhatsApp da loja.");

  const { data: ch } = await supabase.from("whatsapp_channels")
    .select("provider, provider_account_id, status, display_name, integration_id")
    .eq("id", conv.channel_id).eq("tenant_id", tenantId).maybeSingle();
  if (!ch) throw new TargetError(400, "CONVERSATION_WITHOUT_CHANNEL", "O número de WhatsApp desta conversa não existe mais.");
  if (ch.provider !== "evolution") {
    throw new TargetError(400, "CHANNEL_NOT_SUPPORTED", "O catálogo com fotos só sai por número conectado por QR Code. Esta conversa é do WhatsApp oficial (Meta).");
  }
  let integ: IntegrationRow | null = null;
  if (ch.integration_id) {
    const { data } = await supabase.from("integrations").select("id, name, status, metadata")
      .eq("id", ch.integration_id).eq("tenant_id", tenantId).maybeSingle();
    integ = data as IntegrationRow | null;
  }
  const name = integ?.name || ch.display_name || "WhatsApp";
  const connected = integ ? integ.status === "connected" : ch.status === "connected";
  if (!connected) throw downError(name);
  const instance = (ch.provider_account_id ?? "").trim() || instanceOf(integ?.metadata);
  if (!instance) throw new TargetError(400, "WHATSAPP_NOT_CONFIGURED", `O número "${name}" não tem a instância configurada.`);
  return {
    instance, whatsappIntegrationId: integ?.id ?? null, numberName: name, phone,
    conversation: { id: conv.id, status: conv.status ?? null, assignedTo: conv.assigned_to ?? null },
  };
}

async function fromMenu(supabase: SupabaseClient, tenantId: string, phone: string, chosenId: string | null): Promise<SendTarget> {
  if (!phone) throw new TargetError(400, "MISSING_PHONE", "Informe o número de WhatsApp do cliente.");
  let q = supabase.from("integrations").select("id, name, status, metadata")
    .eq("tenant_id", tenantId).eq("type", "evolution_whatsapp").order("created_at", { ascending: true });
  if (chosenId) q = q.eq("id", chosenId);
  const { data, error } = await q;
  if (error) throw new TargetError(500, "LOOKUP_FAILED", "Não consegui ler os números de WhatsApp. Tente de novo.");
  const rows = (data ?? []) as IntegrationRow[];
  if (chosenId && !rows.length) throw new TargetError(403, "WHATSAPP_NOT_FOUND", "Número de WhatsApp não encontrado nesta loja.");
  if (!rows.length) throw new TargetError(400, "NO_WHATSAPP", "Nenhum número de WhatsApp cadastrado. Conecte um em Integrações.");
  const connected = rows.filter((r) => r.status === "connected");
  if (!connected.length) throw downError(rows.map((r) => r.name || "WhatsApp").join('", "'));
  if (connected.length > 1) {
    throw new TargetError(409, "CHOOSE_WHATSAPP_NUMBER", "A loja tem mais de um número conectado: escolha por qual enviar.",
      { numbers: connected.map((r) => ({ id: r.id, name: r.name || "WhatsApp" })) });
  }
  const integ = connected[0];
  const instance = instanceOf(integ.metadata);
  const name = integ.name || "WhatsApp";
  if (!instance) throw new TargetError(400, "WHATSAPP_NOT_CONFIGURED", `O número "${name}" não tem a instância configurada.`);
  return { instance, whatsappIntegrationId: integ.id, numberName: name, phone, conversation: null };
}

export function resolveTarget(
  supabase: SupabaseClient, tenantId: string, input: { conversationId?: unknown; whatsappIntegrationId?: unknown; phone?: unknown },
): Promise<SendTarget> {
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const conversationId = str(input.conversationId);
  if (conversationId) return fromConversation(supabase, tenantId, conversationId);
  return fromMenu(supabase, tenantId, str(input.phone), str(input.whatsappIntegrationId) || null);
}
