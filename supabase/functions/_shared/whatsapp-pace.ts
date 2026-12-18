// Ritmo e proteção do NÚMERO de WhatsApp (16–17/12/2026). Toda automação que manda WhatsApp ao cliente (aviso de pedido,
// cashback, lembrete, carrinho, aniversário, reativação) pega a vez do número ANTES de enviar (RPC atômica
// claim_whatsapp_send_slot, migrations 20261216000001 e 20261217000006), dizendo o TIPO da mensagem:
//   transactional = aviso de pedido, cashback ganho: sem limite por dia, ~30 s entre mensagens;
//   reminder      = carrinho, lembrete de pedido não pago, lembrete de cashback: ~90 s, conta no limite do dia (25);
//   promo         = aniversário, reativação: ~90 s, conta no limite do dia (25) e no de promoções (8).
// Número que volta de uma queda de 1 h+ fica 72 h em RECUPERAÇÃO: só transactional, a cada ~3 min.
// Sem a vez (ritmo, limite do dia ou recuperação) = espera a próxima rodada: não é falha. A vez pega e não usada (nada saiu)
// volta com releaseWhatsAppSlot; whatsAppSlotBlock diz se a espera é de minutos (ritmo) ou de horas (limite do dia, recuperação).
// Por quê: o WhatsApp derrubou o aparelho da UseChronic em 15/12 e 17/12 (device_removed + 24 h de restrição) com
// ~300 mensagens/semana para quem nunca escreveu à loja (aniversário: 1,5% de resposta).
// Conversa/atendimento, botão de teste e disparo em massa (ritmo próprio) não passam por aqui.
export type WaSendKind = "transactional" | "reminder" | "promo";

// só o rpc: aceita o cliente de qualquer função sem o conflito de genéricos do SupabaseClient
type RpcClient = {
  rpc: (fn: string, args: { p_instance: string; p_kind: WaSendKind }) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export const PACED_NOTE = "aguardando a vez no número (ritmo de envio)";

/** true = pode enviar agora (a vez foi reservada); false = espere a próxima rodada. Erro na consulta = espera (na dúvida, não dispara). */
export async function claimWhatsAppSlot(supabase: RpcClient, instance: string | null | undefined, kind: WaSendKind): Promise<boolean> {
  if (!instance) return true;
  const { data, error } = await supabase.rpc("claim_whatsapp_send_slot", { p_instance: instance, p_kind: kind });
  if (error) {
    console.error(`[WA-PACE] ${instance}: ${error.message}`);
    return false;
  }
  return data === true;
}

/** Devolve a vez reservada que não virou mensagem (reserva repetida, cupom recusado, número sem WhatsApp): não gasta o limite do dia. */
export async function releaseWhatsAppSlot(supabase: RpcClient, instance: string | null | undefined, kind: WaSendKind): Promise<void> {
  if (!instance) return;
  const { error } = await supabase.rpc("release_whatsapp_send_slot", { p_instance: instance, p_kind: kind });
  if (error) console.error(`[WA-PACE] devolver a vez de ${instance}: ${error.message}`);
}

/** Por que a vez foi negada: ritmo (volta em minutos), limite do dia (só amanhã às 8h) ou recuperação de 72 h. */
export interface SlotBlock { reason: "pace" | "cap" | "recovery"; until: string | null }

export async function whatsAppSlotBlock(supabase: RpcClient, instance: string, kind: WaSendKind): Promise<SlotBlock> {
  const { data, error } = await supabase.rpc("whatsapp_slot_block", { p_instance: instance, p_kind: kind });
  const row = data as { reason?: string; until?: string } | null;
  if (error || !row || (row.reason !== "cap" && row.reason !== "recovery")) return { reason: "pace", until: row?.until ?? null };
  return { reason: row.reason, until: row.until ?? null };
}

/** Texto do motivo da espera (fila e histórico). */
export function slotBlockNote(block: SlotBlock): string {
  if (block.reason === "cap") return "Limite do dia de lembretes/promoções neste número: sai amanhã a partir das 8h";
  if (block.reason === "recovery") return "Número em recuperação depois de uma queda: só avisos de pedido até lá";
  return PACED_NOTE;
}

/** Tipo de uma mensagem da fila (message_queue) pelo reference_type e metadata.kind. Desconhecido = promo (o mais contido). */
export function queueMessageKind(referenceType: string | null | undefined, metaKind: string | null | undefined): WaSendKind {
  if (referenceType === "order_notification") return metaKind === "followup" ? "reminder" : "transactional";
  if (referenceType === "cashback") return "transactional";
  if (referenceType === "cashback_reminder") return "reminder";
  return "promo";
}

/** Tipo da etapa de um fluxo de abandono: carrinho/pedido = lembrete; navegação/boas-vindas = promoção. */
export function abandonmentKind(flowKind: string): WaSendKind {
  return flowKind === "cart" || flowKind === "order" ? "reminder" : "promo";
}
