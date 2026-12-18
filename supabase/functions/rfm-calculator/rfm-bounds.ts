/**
 * Réguas da Matriz RFM (reforma de 17/12/2026). Contrato: `src/lib/rfm/types.ts` (RFMBounds, RFMEffective).
 * 4 limites crescentes por régua:
 *   recência (dias desde a última compra): R5 <= b0, R4 <= b1, R3 <= b2, R2 <= b3, R1 acima
 *   frequência (pedidos na janela):        F5 >= b3, F4 >= b2, F3 >= b1, F2 >= b0, F1 abaixo
 *   valor (R$ gasto na janela):            M5 >= b3, M4 >= b2, M3 >= b1, M2 >= b0, M1 abaixo
 */

import { brtDate } from '../_shared/brt.ts';

export type Bounds = [number, number, number, number];
export type RecencyMode = 'auto' | 'rapido' | 'medio' | 'longo' | 'custom';
export type RecencySource = 'auto' | 'preset' | 'custom' | 'fallback';

export const RECENCY_PRESETS: Record<'rapido' | 'medio' | 'longo', Bounds> = {
  rapido: [15, 30, 60, 180],
  medio: [45, 90, 180, 365],
  longo: [90, 180, 365, 540],
};
export const DEFAULT_FREQUENCY: Bounds = [2, 3, 4, 5];
/** Sem base ativa para os quantis (loja sem venda na janela). */
export const FALLBACK_MONETARY: Bounds = [100, 200, 400, 800];
/** Mínimo de clientes com 2ª compra para a régua automática valer. */
export const AUTO_MIN_SAMPLE = 100;
/** Ciclo só de quem fez a 1ª compra há 12+ meses (quem comprou há pouco ainda não teve tempo de voltar). */
export const CYCLE_MIN_AGE_DAYS = 365;
export const RECENCY_CAP_DAYS = 365;

const DAY_MS = 86_400_000;

/** Quantil com interpolação linear (igual ao percentile_cont do Postgres). `sorted` em ordem crescente. */
export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Corrige empates/inversões: cada limite fica maior que o anterior (passo mínimo `step(valor)`). */
function strictlyIncreasing(b: number[], step: (v: number) => number): Bounds {
  const out = [...b];
  for (let i = 1; i < 4; i++) if (out[i] <= out[i - 1]) out[i] = out[i - 1] + step(out[i - 1]);
  return [out[0], out[1], out[2], out[3]];
}

export interface CycleStats {
  /** Mediana (dias) entre a 1ª e a 2ª compra; null sem amostra. */
  p50: number | null;
  p75: number | null;
  sample: number;
}

/** true se `later` cai num dia de Brasília depois do dia de `first` (mesmo dia = pedido dividido, não é recompra). */
export function isLaterBrtDay(first: string, later: string): boolean {
  const a = new Date(first);
  const b = new Date(later);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return false;
  return brtDate(b) > brtDate(a);
}

/** Ciclo de recompra da loja: intervalo entre a 1ª e a 2ª compra da vida de quem começou há 12+ meses. */
export function repurchaseCycle(
  customers: ReadonlyArray<{ first_order_at: string; second_order_at: string | null }>,
  nowMs: number,
): CycleStats {
  const limit = nowMs - CYCLE_MIN_AGE_DAYS * DAY_MS;
  const gaps: number[] = [];
  for (const c of customers) {
    if (!c.second_order_at) continue;
    const first = Date.parse(c.first_order_at);
    if (!(first <= limit)) continue;
    // pedido dividido no mesmo dia (Brasília) não é recompra: a 2ª compra só conta em outro dia
    if (!isLaterBrtDay(c.first_order_at, c.second_order_at)) continue;
    gaps.push((Date.parse(c.second_order_at) - first) / DAY_MS);
  }
  if (gaps.length === 0) return { p50: null, p75: null, sample: 0 };
  gaps.sort((a, b) => a - b);
  return { p50: quantile(gaps, 0.5), p75: quantile(gaps, 0.75), sample: gaps.length };
}

/** Régua automática: ½·P50, P50, P75, 2·P75 (teto 365), em dias inteiros. */
export function recencyFromCycle(p50: number, p75: number): Bounds {
  const b = [
    Math.max(1, Math.round(p50 / 2)),
    Math.max(1, Math.round(p50)),
    Math.max(1, Math.round(p75)),
    Math.min(Math.round(2 * p75), RECENCY_CAP_DAYS),
  ];
  return strictlyIncreasing(b, () => 1);
}

export function validBounds(b: unknown, minFirst = 0): b is Bounds {
  if (!Array.isArray(b) || b.length !== 4) return false;
  const n = b.map(Number);
  if (n.some((x) => !Number.isFinite(x)) || n[0] < minFirst || n[0] <= 0) return false;
  return n[1] > n[0] && n[2] > n[1] && n[3] > n[2];
}

export function resolveRecency(
  mode: RecencyMode, custom: unknown, cycle: CycleStats,
): { bounds: Bounds; source: RecencySource } {
  if (mode === 'custom') {
    return validBounds(custom) ? { bounds: (custom as number[]).map(Number) as Bounds, source: 'custom' }
      : { bounds: RECENCY_PRESETS.medio, source: 'fallback' };
  }
  if (mode === 'rapido' || mode === 'medio' || mode === 'longo') return { bounds: RECENCY_PRESETS[mode], source: 'preset' };
  if (cycle.sample >= AUTO_MIN_SAMPLE && cycle.p50 !== null && cycle.p75 !== null && cycle.p75 > 0) {
    return { bounds: recencyFromCycle(cycle.p50, cycle.p75), source: 'auto' };
  }
  return { bounds: RECENCY_PRESETS.medio, source: 'fallback' };
}

export function resolveFrequency(custom: unknown): Bounds {
  return validBounds(custom, 2) ? (custom as number[]).map(Number) as Bounds : DEFAULT_FREQUENCY;
}

/** Passo de arredondamento do valor em R$: 5 até R$ 200, 10 até R$ 1.000, 50 até R$ 5.000, depois 100. */
export function moneyStep(v: number): number {
  if (v < 200) return 5;
  if (v < 1000) return 10;
  if (v < 5000) return 50;
  return 100;
}

export function niceMoney(v: number): number {
  const step = moneyStep(v);
  return Math.max(5, Math.round(v / step) * step);
}

/** Valor automático: quintis (20/40/60/80) do gasto na janela da base ativa, arredondados. */
export function monetaryFromRevenue(revenues: number[]): Bounds {
  if (revenues.length === 0) return FALLBACK_MONETARY;
  const sorted = [...revenues].sort((a, b) => a - b);
  return strictlyIncreasing([0.2, 0.4, 0.6, 0.8].map((q) => niceMoney(quantile(sorted, q))), moneyStep);
}

export function resolveMonetary(mode: 'auto' | 'custom', custom: unknown, activeRevenues: number[]): Bounds {
  if (mode === 'custom' && validBounds(custom)) return (custom as number[]).map(Number) as Bounds;
  return monetaryFromRevenue(activeRevenues);
}

export function scoreRecency(days: number, b: Bounds): number {
  if (days <= b[0]) return 5;
  if (days <= b[1]) return 4;
  if (days <= b[2]) return 3;
  if (days <= b[3]) return 2;
  return 1;
}

/** Serve para pedidos (frequência) e R$ (valor). */
export function scoreAtLeast(v: number, b: Bounds): number {
  if (v >= b[3]) return 5;
  if (v >= b[2]) return 4;
  if (v >= b[1]) return 3;
  if (v >= b[0]) return 2;
  return 1;
}

export function sameBounds(a: Bounds, b: Bounds): boolean {
  return a.length === b.length && a.every((x, i) => Number(x) === Number(b[i]));
}
