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
 * 18/12/2026: a vez é RESERVADA de forma atômica pela RPC claim_catalog_send_slot (linha travada; antes: ler, esperar e
 * gravar depois deixava dois envios simultâneos saírem juntos). catalogWaitMs/nextAutomationSlot são a mesma conta em
 * TypeScript: testadas e usadas no caminho antigo (RPC ainda não aplicada no banco).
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

async function legacyWait(supabase: SupabaseClient, instance: string, deadlineMs: number): Promise<void> {
  const row = await readPace(supabase, instance).catch(() => null);
  const wait = Math.min(catalogWaitMs(row, Date.now(), Math.random()), Math.max(0, deadlineMs - Date.now()));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

/** Caminho antigo (não atômico): registra a foto enviada no ritmo do número. Falha só vai para o log. */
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

export interface CatalogPacer {
  /** Reserva a vez do catálogo e espera (sem passar do `deadlineMs`). Erro = não trava o atendente. */
  waitTurn(deadlineMs: number): Promise<void>;
  /** Depois de uma foto enviada: registra a saída. Devolve o erro (para o log) ou null. */
  afterSend(): Promise<string | null>;
}

/**
 * Ritmo do catálogo num número. Usa a RPC atômica claim_catalog_send_slot; se ela ainda não existe (migration não aplicada)
 * ou falha, cai no caminho antigo (ler/esperar/gravar), que é o comportamento de antes de 18/12/2026.
 */
export function createCatalogPacer(
  supabase: SupabaseClient, instance: string,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): CatalogPacer {
  let atomic = true;
  const claim = (gap: number, warmGap: number, maxWait: number) => supabase.rpc("claim_catalog_send_slot", {
    p_instance: instance, p_gap_ms: gap, p_warm_gap_ms: warmGap,
    p_hold_s: AUTOMATION_HOLD_S, p_hold_warm_s: AUTOMATION_HOLD_WARM_S, p_max_wait_ms: maxWait,
  });
  return {
    async waitTurn(deadlineMs) {
      if (!atomic) return legacyWait(supabase, instance, deadlineMs);
      const maxWait = Math.max(0, Math.min(deadlineMs - Date.now(), 120_000));
      const { data, error } = await claim(CATALOG_GAP_MS, CATALOG_GAP_WARM_MS, maxWait);
      if (error) { atomic = false; return legacyWait(supabase, instance, deadlineMs); }
      const wait = typeof data === "number" ? Math.min(data, maxWait) : 0;
      if (wait > 0) await sleep(wait);
    },
    async afterSend() {
      if (!atomic) return registerCatalogSend(supabase, instance);
      // só registra a saída (intervalo 0): não espera e não adianta a vez já reservada
      const { error } = await claim(0, 0, 0);
      return error ? error.message : null;
    },
  };
}
