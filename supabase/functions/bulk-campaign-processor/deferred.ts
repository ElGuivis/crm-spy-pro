// Contato barrado por regra de contato TEMPORÁRIA (limite diário de mensagens por pessoa, prioridade de quem recebeu
// mensagem automática há pouco): até 15/12/2026 virava falha para sempre. Agora fica na fila com `retry_after` e é
// conferido de novo depois; só vira falha se a espera passar de DEFER_MAX_DAYS desde a entrada na lista.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

export const DEFER_HOURS = 6;
export const DEFER_MAX_DAYS = 7;

/** Quando tentar de novo (ISO), ou null se o contato já espera demais (vira falha). */
export function deferUntil(contactCreatedAt: string | null | undefined, now: number = Date.now()): string | null {
  const created = contactCreatedAt ? Date.parse(contactCreatedAt) : NaN;
  if (Number.isFinite(created) && now - created > DEFER_MAX_DAYS * 86_400_000) return null;
  return new Date(now + DEFER_HOURS * 3_600_000).toISOString();
}

/** Filtro PostgREST: contato pendente que já pode ser tentado. */
export const eligibleFilter = (nowIso: string) => `retry_after.is.null,retry_after.lte.${nowIso}`;

/**
 * Sem contato disponível agora: segundos até o próximo adiado poder ser tentado (60 s a 1 h; o agendador reabre a
 * campanha nessa hora), ou null se não sobrou nenhum pendente (campanha concluída).
 */
export async function secondsUntilNextDeferred(supabase: SupabaseClient, campaignId: string, now: number = Date.now()): Promise<number | null> {
  const { data, error } = await supabase.from("campaign_contacts").select("retry_after")
    .eq("campaign_id", campaignId).eq("status", "pending")
    .order("retry_after", { ascending: true, nullsFirst: true }).limit(1).maybeSingle();
  if (error) throw error;
  if (!data) return null;
  const at = (data as { retry_after: string | null }).retry_after ? Date.parse((data as { retry_after: string }).retry_after) : now;
  return Math.min(3600, Math.max(60, Math.ceil((at - now) / 1000)));
}
