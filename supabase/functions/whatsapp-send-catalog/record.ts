import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import type { ConversationRef } from "./target.ts";

/**
 * Histórico da conversa (16/12/2026). O webhook ignora as mensagens `fromMe`, então as fotos do catálogo nunca apareciam
 * na conversa: só a nota interna amarela "Catálogo enviado" (o cliente respondia "quero essa" e o atendente não via a
 * qual foto). Agora cada produto enviado vira uma mensagem `outbound` com a legenda, o id do WhatsApp (as confirmações
 * de entrega/leitura casam por `metadata.whatsapp_message_id`) e a foto principal em `media_url` (link público do produto).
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
    content: m.caption,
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
