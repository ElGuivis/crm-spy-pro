import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import type { ConversationRef } from "./target.ts";

/**
 * Histórico da conversa (16/12/2026). O webhook ignora as mensagens `fromMe`, então as fotos do catálogo nunca apareciam
 * na conversa: só a nota interna amarela "Catálogo enviado" (o cliente respondia "quero essa" e o atendente não via a
 * qual foto). Agora cada produto enviado vira uma mensagem `outbound` com a legenda, o id do WhatsApp (as confirmações
 * de entrega/leitura casam por `metadata.whatsapp_message_id`) e a foto principal em `media_url` (link público do produto).
 * 17/12/2026: com colagem, `media_url` é a PRÓPRIA colagem (guardada no bucket privado chat-media, pasta da conversa):
 * antes ficava a 1ª foto e o atendente achava que só uma foto tinha saído. Fotos extras (modo "separadas") também entram.
 */
export interface CatalogMessage {
  conversationId: string;
  tenantId: string;
  userId: string;
  agentName: string;
  caption: string;
  mainPhoto: string | null;
  providerMessageId: string | null;
  product: { id: string; source: string | null };
  photos: number;
  layout: "collage" | "separate" | "single";
}

export async function recordCatalogMessage(supabase: SupabaseClient, m: CatalogMessage): Promise<string | null> {
  const { error } = await supabase.from("messages").insert({
    conversation_id: m.conversationId,
    tenant_id: m.tenantId,
    sender_type: "agent",
    sender_id: m.userId,
    content: m.caption || "[Imagem]", // sem legenda: o balão mostra só a foto (MessageBubble esconde o marcador)
    content_type: "image", // igual às fotos recebidas (type fica "text" em todas as mensagens do banco)
    type: "text",
    media_url: m.mainPhoto,
    status: "sent",
    direction: "outbound",
    provider_message_id: m.providerMessageId,
    metadata: {
      agent_name: m.agentName,
      ...(m.providerMessageId ? { whatsapp_message_id: m.providerMessageId } : {}),
      catalog: { product_id: m.product.id, source: m.product.source, photos: m.photos, layout: m.layout },
    },
  });
  return error ? error.message : null;
}

/** Guarda a colagem enviada na pasta da conversa (chat-media/<loja>/<conversa>/out/). Devolve o caminho ou null. */
export async function storeCollage(
  supabase: SupabaseClient, tenantId: string, conversationId: string, jpeg: Uint8Array,
): Promise<{ path: string | null; error: string | null }> {
  const path = `${tenantId}/${conversationId}/out/catalogo-${crypto.randomUUID()}.jpg`;
  const { error } = await supabase.storage.from("chat-media").upload(path, jpeg, { contentType: "image/jpeg", upsert: false });
  return error ? { path: null, error: error.message } : { path, error: null };
}

/** Apaga uma colagem guardada que ficou sem mensagem (gravar o histórico falhou). Nunca lança: devolve o erro ou null. */
export async function deleteCollage(supabase: SupabaseClient, path: string): Promise<string | null> {
  try {
    const { error } = await supabase.storage.from("chat-media").remove([path]);
    return error ? error.message : null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/** Foto extra do mesmo produto (modo "separadas"), sem legenda, no histórico. */
export async function recordCatalogExtra(
  supabase: SupabaseClient,
  m: { conversationId: string; tenantId: string; userId: string; agentName: string; photo: string; providerMessageId: string | null; productId: string },
): Promise<string | null> {
  const { error } = await supabase.from("messages").insert({
    conversation_id: m.conversationId, tenant_id: m.tenantId, sender_type: "agent", sender_id: m.userId,
    content: "[Imagem]", content_type: "image", type: "text", media_url: m.photo, status: "sent", direction: "outbound",
    provider_message_id: m.providerMessageId,
    metadata: {
      agent_name: m.agentName,
      ...(m.providerMessageId ? { whatsapp_message_id: m.providerMessageId } : {}),
      catalog: { product_id: m.productId, extra: true },
    },
  });
  return error ? error.message : null;
}

/** Mesma atualização do send-message: horários da conversa, quem respondeu assume, conversa do bot vira aberta. */
export async function touchConversation(supabase: SupabaseClient, conv: ConversationRef, userId: string): Promise<string | null> {
  const now = new Date().toISOString();
  const { error } = await supabase.from("conversations").update({
    last_message_at: now,
    last_outbound_at: now,
    ...(conv.status === "bot" ? { status: "open" } : {}),
    assigned_to: conv.assignedTo || userId,
  }).eq("id", conv.id);
  return error ? error.message : null;
}
