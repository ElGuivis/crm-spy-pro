// Ritmo de envio por NÚMERO de WhatsApp (16/12/2026). Toda automação que manda WhatsApp ao cliente (aviso de pedido, cashback,
// lembrete, carrinho, aniversário, reativação) pega a vez do número ANTES de enviar: no máximo 1 mensagem a cada ~30 s no mesmo
// número somando todas as automações; ~90 s nas 2 h depois de reconectar e nos 30 min depois de 3 h sem enviar
// (RPC atômica claim_whatsapp_send_slot, migration 20261216000001). Sem a vez = espera a próxima rodada: não é falha.
// Conversa/atendimento, botão de teste e disparo em massa (ritmo próprio) não passam por aqui.
// só o rpc: aceita o cliente de qualquer função sem o conflito de genéricos do SupabaseClient
type RpcClient = { rpc: (fn: string, args: { p_instance: string }) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

export const PACED_NOTE = "aguardando a vez no número (ritmo de envio)";

/** true = pode enviar agora (a vez foi reservada); false = espere a próxima rodada. Erro na consulta = espera (na dúvida, não dispara). */
export async function claimWhatsAppSlot(supabase: RpcClient, instance: string | null | undefined): Promise<boolean> {
  if (!instance) return true;
  const { data, error } = await supabase.rpc("claim_whatsapp_send_slot", { p_instance: instance });
  if (error) {
    console.error(`[WA-PACE] ${instance}: ${error.message}`);
    return false;
  }
  return data === true;
}
