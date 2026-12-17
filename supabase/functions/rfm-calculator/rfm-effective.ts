/**
 * Régua efetiva de cada cálculo (formato RFMEffective de `src/lib/rfm/types.ts`, gravada em
 * `rfm_settings.effective`). A régua automática fica CONGELADA no mês: muda no máximo uma vez por mês,
 * e quando muda conta como troca de regra (rules_version sobe), para não virar "movimento" de clientes.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
import { brtDate } from '../_shared/brt.ts'
import {
  type Bounds, type CycleStats, type RecencyMode, type RecencySource,
  resolveFrequency, resolveMonetary, resolveRecency, sameBounds, validBounds,
} from './rfm-bounds.ts'

export interface RfmSettings {
  window_months: 12 | 24 | 36
  recency_mode: RecencyMode
  recency_custom: number[] | null
  frequency_custom: number[] | null
  monetary_mode: 'auto' | 'custom'
  monetary_custom: number[] | null
  rules_version: number
  effective: Effective | null
}

export interface Effective {
  bounds: { recency: Bounds; frequency: Bounds; monetary: Bounds }
  cycle_days: number | null
  cycle_sample: number
  recency_source: RecencySource
  rules_version: number
  computed_at: string
  /** Extras (fora do contrato): janela usada no cálculo, lida pelo get_rfm_overview. */
  window_months: number
  window_start: string
  /** Extra: dia (AAAA-MM-DD, Brasília) do cálculo em que a versão da regra mudou pela última vez. */
  rules_changed_on: string
}

export const DEFAULT_SETTINGS: RfmSettings = {
  window_months: 24, recency_mode: 'auto', recency_custom: null, frequency_custom: null,
  monetary_mode: 'auto', monetary_custom: null, rules_version: 2, effective: null,
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null
}

function numArray(v: unknown): number[] | null {
  return Array.isArray(v) ? v.map(Number) : null
}

export function parseEffective(v: unknown): Effective | null {
  const e = asRecord(v)
  const b = asRecord(e?.bounds)
  if (!e || !b || !validBounds(b.recency) || !validBounds(b.frequency) || !validBounds(b.monetary)) return null
  return {
    bounds: { recency: b.recency as Bounds, frequency: b.frequency as Bounds, monetary: b.monetary as Bounds },
    cycle_days: typeof e.cycle_days === 'number' ? e.cycle_days : null,
    cycle_sample: Number(e.cycle_sample) || 0,
    recency_source: (['auto', 'preset', 'custom', 'fallback'].includes(String(e.recency_source)) ? e.recency_source : 'fallback') as RecencySource,
    rules_version: Number(e.rules_version) || 0,
    computed_at: String(e.computed_at ?? ''),
    window_months: Number(e.window_months) || 0,
    window_start: String(e.window_start ?? ''),
    rules_changed_on: String(e.rules_changed_on ?? ''),
  }
}

export function parseSettings(row: unknown): RfmSettings {
  const r = asRecord(row)
  if (!r) return { ...DEFAULT_SETTINGS }
  const wm = Number(r.window_months)
  return {
    window_months: (wm === 12 || wm === 36 ? wm : 24) as 12 | 24 | 36,
    recency_mode: (['auto', 'rapido', 'medio', 'longo', 'custom'].includes(String(r.recency_mode)) ? r.recency_mode : 'auto') as RecencyMode,
    recency_custom: numArray(r.recency_custom),
    frequency_custom: numArray(r.frequency_custom),
    monetary_mode: r.monetary_mode === 'custom' ? 'custom' : 'auto',
    monetary_custom: numArray(r.monetary_custom),
    rules_version: Number(r.rules_version) || 2,
    effective: parseEffective(r.effective),
  }
}

/** Lê a régua da integração; sem linha, cria com os padrões (rules_version 2). */
export async function loadSettings(supabase: SupabaseClient, integrationId: string, tenantId: string): Promise<RfmSettings> {
  const { data, error } = await supabase.from('rfm_settings').select('*').eq('integration_id', integrationId).maybeSingle()
  if (error) throw new Error(`rfm_settings: ${error.message}`)
  if (data) return parseSettings(data)
  const { error: insErr } = await supabase.from('rfm_settings')
    .upsert({ integration_id: integrationId, tenant_id: tenantId }, { onConflict: 'integration_id', ignoreDuplicates: true })
  if (insErr) throw new Error(`rfm_settings (criar): ${insErr.message}`)
  return { ...DEFAULT_SETTINGS }
}

/** Início da janela: `months` meses antes de `now`. */
export function windowStart(now: Date, months: number): Date {
  const d = new Date(now.getTime())
  d.setUTCMonth(d.getUTCMonth() - months)
  return d
}

export interface EffectiveDecision {
  effective: Effective
  /** A régua ou a regra mudou desde o cálculo anterior: não gravar movimento nem alertas hoje. */
  versionChanged: boolean
  /** O cálculo subiu a versão sozinho (régua automática mudou na virada do mês): gravar em rfm_settings. */
  bumpedVersion: boolean
}

export function buildEffective(opts: {
  settings: RfmSettings; cycle: CycleStats; activeRevenues: number[]; now: Date; windowStartDate: Date
}): EffectiveDecision {
  const { settings, cycle, activeRevenues, now, windowStartDate } = opts
  const prev = settings.effective
  const sameRules = !!prev && prev.rules_version === settings.rules_version && prev.window_months === settings.window_months
  const sameMonth = !!prev && prev.computed_at !== '' && brtDate(new Date(prev.computed_at)).slice(0, 7) === brtDate(now).slice(0, 7)
  const base = { computed_at: now.toISOString(), window_months: settings.window_months, window_start: brtDate(windowStartDate) }

  if (prev && sameRules && sameMonth) {
    return { effective: { ...prev, ...base }, versionChanged: false, bumpedVersion: false }
  }

  const rec = resolveRecency(settings.recency_mode, settings.recency_custom, cycle)
  const bounds = {
    recency: rec.bounds,
    frequency: resolveFrequency(settings.frequency_custom),
    monetary: resolveMonetary(settings.monetary_mode, settings.monetary_custom, activeRevenues),
  }
  const changedBounds = !!prev && sameRules && (
    !sameBounds(prev.bounds.recency, bounds.recency) || !sameBounds(prev.bounds.frequency, bounds.frequency)
    || !sameBounds(prev.bounds.monetary, bounds.monetary))
  const version = changedBounds ? settings.rules_version + 1 : settings.rules_version
  const versionChanged = !prev || !sameRules || changedBounds
  return {
    effective: {
      bounds,
      cycle_days: cycle.p50 === null ? null : Math.round(cycle.p50),
      cycle_sample: cycle.sample,
      recency_source: rec.source,
      rules_version: version,
      ...base,
      rules_changed_on: versionChanged || !prev?.rules_changed_on ? brtDate(now) : prev.rules_changed_on,
    },
    versionChanged,
    bumpedVersion: changedBounds,
  }
}

/**
 * Grava a régua usada (e a versão nova, se o cálculo subiu). Só depois que os clientes foram gravados.
 * NÃO mexe em updated_at: a tela usa rfm_settings.updated_at como o dia em que o lojista mudou a régua.
 */
export async function saveEffective(supabase: SupabaseClient, integrationId: string, d: EffectiveDecision): Promise<void> {
  const patch: Record<string, unknown> = { effective: d.effective }
  if (d.bumpedVersion) patch.rules_version = d.effective.rules_version
  const { error } = await supabase.from('rfm_settings').update(patch).eq('integration_id', integrationId)
  if (error) throw new Error(`rfm_settings (régua efetiva): ${error.message}`)
}
