import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

/**
 * Ritmo do catálogo no número da loja (16/12/2026). O envio é pedido pelo atendente, então NÃO espera a vez das automações
 * (claim_whatsapp_send_slot, ~30 s): só garante um intervalo mínimo entre fotos no mesmo número, medido pela tabela
 * whatsapp_send_pace (vale entre chamadas: o navegador manda 1 produto com colagem por chamada).
 * Antes: 1,5 s entre produtos na mesma chamada e nenhum entre chamadas (rajadas de 18 fotos em 90 s, 15/12/2026).
 *  - normal ~4 s (±20%); nas 2 h depois de o número reconectar (warm_until, gravado pelo gatilho do ritmo) e nas 72 h de
 *    recuperação depois de uma queda longa (recovery_until, 17/12/2026) ~10 s;
 *  - fotos extras do mesmo produto (modo "separadas") ~2 s.
 * Cada foto enviada também empurra a próxima vez das automações (next_slot_at) para daqui a 30 s (90 s no aquecimento):
 * avisos de pedido/carrinho não saem no meio de um catálogo.
 */
export const CATALOG_GAP_MS = 4_000;
export const CATALOG_GAP_WARM_MS = 10_000;
export const EXTRA_PHOTO_GAP_MS = 2_000;
const AUTOMATION_HOLD_S = 30;
const AUTOMATION_HOLD_WARM_S = 90;

export interface PaceRow {
  next_slot_at: string | null;
  last_sent_at: string | null;
  warm_until: string | null;
  recovery_until?: string | null;
}

const ms = (v: string | null | undefined) => (v ? Date.parse(v) : NaN);
const isWarm = (row: PaceRow | null, nowMs: number) =>
  (ms(row?.warm_until) || 0) > nowMs || (ms(row?.recovery_until) || 0) > nowMs;

/** Quanto esperar antes da próxima foto do catálogo neste número. `rand` em [0,1) dá a variação de ±20%. */
export function catalogWaitMs(row: PaceRow | null, nowMs: number, rand = 0.5): number {
  const last = ms(row?.last_sent_at);
  if (!Number.isFinite(last)) return 0;
  const gap = (isWarm(row, nowMs) ? CATALOG_GAP_WARM_MS : CATALOG_GAP_MS) * (0.8 + rand * 0.4);
  return Math.max(0, Math.min(gap, last + gap - nowMs));
}

/** Próxima vez livre das automações depois de uma foto do catálogo (nunca adianta a que já estava marcada). */
export function nextAutomationSlot(row: PaceRow | null, nowMs: number): string {
  const hold = (isWarm(row, nowMs) ? AUTOMATION_HOLD_WARM_S : AUTOMATION_HOLD_S) * 1000;
  return new Date(Math.max(ms(row?.next_slot_at) || 0, nowMs + hold)).toISOString();
}

async function readPace(supabase: SupabaseClient, instance: string): Promise<PaceRow | null> {
  const { data } = await supabase.from("whatsapp_send_pace").select("next_slot_at, last_sent_at, warm_until, recovery_until")
    .eq("instance_name", instance).maybeSingle();
  return (data as PaceRow | null) ?? null;
}

/** Espera a vez do catálogo (sem passar do `deadlineMs`). Erro na leitura = não espera (não trava o atendente). */
export async function waitCatalogTurn(supabase: SupabaseClient, instance: string, deadlineMs: number): Promise<void> {
  const row = await readPace(supabase, instance).catch(() => null);
  const wait = Math.min(catalogWaitMs(row, Date.now(), Math.random()), Math.max(0, deadlineMs - Date.now()));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

/** Registra a foto enviada no ritmo do número (última saída + segura as automações). Falha aqui só vai para o log. */
export async function registerCatalogSend(supabase: SupabaseClient, instance: string): Promise<string | null> {
  try {
    const row = await readPace(supabase, instance);
    const now = Date.now();
    const { error } = await supabase.from("whatsapp_send_pace").upsert({
      instance_name: instance,
      last_sent_at: new Date(now).toISOString(),
      next_slot_at: nextAutomationSlot(row, now),
      updated_at: new Date(now).toISOString(),
    }, { onConflict: "instance_name" });
    return error ? error.message : null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}
