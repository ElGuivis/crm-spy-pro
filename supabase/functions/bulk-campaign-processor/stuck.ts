// Contato preso em "enviando": a chamada anterior caiu no meio do envio e não dá para saber se a
// mensagem saiu. Ele NÃO volta para a fila (mandar duas vezes irrita o cliente e aumenta o risco de
// restrição do número). Só é chamado com a trava da campanha na mão, então nenhum envio está em curso.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

export const STUCK_SENDING_MESSAGE =
  "Envio não confirmado: o servidor parou durante o envio. Não foi reenviado para não duplicar (conferir se chegou).";

/** Marca os contatos presos como falha e devolve quantos eram. */
export async function settleStuckSending(supabase: SupabaseClient, campaignId: string): Promise<number> {
  const { data, error } = await supabase
    .from("campaign_contacts")
    .update({ status: "failed", error_message: STUCK_SENDING_MESSAGE })
    .eq("campaign_id", campaignId)
    .eq("status", "sending")
    .select("id");
  if (error) throw error;
  return data?.length ?? 0;
}
