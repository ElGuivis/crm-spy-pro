/**
 * Formatação da Matriz RFM: números em pt-BR e as réguas em texto simples para o lojista
 * ("nota 5 = comprou nos últimos 46 dias"). Só funções puras; nada de React aqui.
 */
import { BRT_TZ } from '@/lib/brt';
import type { RFMBounds, RFMEffective, RFMRecencyMode, RFMSettings } from './types';

const brl0 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', maximumFractionDigits: 0 });
const brl2 = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const brlShort = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', notation: 'compact', maximumFractionDigits: 1 });
const int0 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const dec1 = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const dayFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: BRT_TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dayMonthFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: BRT_TZ, day: '2-digit', month: '2-digit' });
const timeFmt = new Intl.DateTimeFormat('pt-BR', { timeZone: BRT_TZ, hour: '2-digit', minute: '2-digit' });

const num = (v: number | null | undefined): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** R$ sem centavos (receita, totais). */
export const brl = (v: number | null | undefined): string => brl0.format(num(v));
/** R$ com centavos (ticket, gasto de um cliente). */
export const brlCents = (v: number | null | undefined): string => brl2.format(num(v));
/** R$ curto para espaços pequenos ("R$ 12,3 mil"); abaixo de mil sai inteiro ("R$ 438", não "R$ 437,7"). */
export const brlCompact = (v: number | null | undefined): string =>
  Math.abs(num(v)) < 1000 ? brl0.format(num(v)) : brlShort.format(num(v));
/** Inteiro com ponto de milhar. */
export const int = (v: number | null | undefined): string => int0.format(num(v));
/** Número com até 1 casa ("1,4"). */
export const dec = (v: number | null | undefined): string => dec1.format(num(v));
/** Percentual já em 0–100 ("12%" ou "12,5%"). */
export const pct = (v: number | null | undefined): string => `${dec1.format(num(v))}%`;

/** Lê "AAAA-MM-DD" como meio-dia em Brasília (sem escorregar um dia) e qualquer outro texto como data/hora. */
function toDate(value: string): Date {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00-03:00`) : new Date(value);
}

/** dd/mm/aaaa (Brasília). */
export function fmtDay(value: string | null | undefined): string {
  if (!value) return '—';
  const d = toDate(value);
  return Number.isNaN(d.getTime()) ? '—' : dayFmt.format(d);
}

/** dd/mm (Brasília). */
export function fmtDayMonth(value: string | null | undefined): string {
  if (!value) return '—';
  const d = toDate(value);
  return Number.isNaN(d.getTime()) ? '—' : dayMonthFmt.format(d);
}

/** "17/12 às 04:12" (Brasília). Só o dia quando não houver hora. */
export function fmtUpdatedAt(value: string | null | undefined): string {
  if (!value) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return fmtDayMonth(value);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : `${dayMonthFmt.format(d)} às ${timeFmt.format(d)}`;
}

/** "há 12 dias" / "hoje" / "ontem". */
export function daysAgo(days: number | null | undefined): string {
  if (days === null || days === undefined || !Number.isFinite(days)) return '—';
  const d = Math.max(0, Math.round(days));
  if (d === 0) return 'hoje';
  if (d === 1) return 'ontem';
  return `há ${int(d)} dias`;
}

/** "1 pedido" / "3 pedidos". */
export const plural = (n: number, one: string, many: string): string => `${int(n)} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------- réguas

/** Faixa de recência de uma nota (1–5), em dias. R5 <= b0, R4 <= b1, R3 <= b2, R2 <= b3, R1 > b3. */
export function recencyRange(b: RFMBounds, score: number): string {
  if (score >= 5) return `até ${int(b[0])} dias`;
  if (score === 4) return `${int(b[0] + 1)} a ${int(b[1])} dias`;
  if (score === 3) return `${int(b[1] + 1)} a ${int(b[2])} dias`;
  if (score === 2) return `${int(b[2] + 1)} a ${int(b[3])} dias`;
  return `mais de ${int(b[3])} dias`;
}

/** Versão curta para o eixo da matriz ("até 46 d", "47–92 d", "+365 d"). */
export function recencyShort(b: RFMBounds, score: number): string {
  if (score >= 5) return `até ${b[0]} d`;
  if (score === 4) return `${b[0] + 1}–${b[1]} d`;
  if (score === 3) return `${b[1] + 1}–${b[2]} d`;
  if (score === 2) return `${b[2] + 1}–${b[3]} d`;
  return `+${b[3]} d`;
}

function orders(from: number, to: number | null): string {
  if (to === null) return `${from} ou mais pedidos`;
  if (from === to) return plural(from, 'pedido', 'pedidos');
  return `${from} a ${to} pedidos`;
}

/** Faixa de frequência de uma nota. F5 >= b3, F4 >= b2, F3 >= b1, F2 >= b0, F1 abaixo de b0. */
export function frequencyRange(b: RFMBounds, score: number): string {
  if (score >= 5) return orders(b[3], null);
  if (score === 4) return orders(b[2], b[3] - 1);
  if (score === 3) return orders(b[1], b[2] - 1);
  if (score === 2) return orders(b[0], b[1] - 1);
  return orders(1, b[0] - 1);
}

/** Versão curta para o eixo ("1 ped.", "5+ ped."). */
export function frequencyShort(b: RFMBounds, score: number): string {
  const lo = score >= 5 ? b[3] : score === 4 ? b[2] : score === 3 ? b[1] : score === 2 ? b[0] : 1;
  const hi = score >= 5 ? null : score === 4 ? b[3] - 1 : score === 3 ? b[2] - 1 : score === 2 ? b[1] - 1 : b[0] - 1;
  if (hi === null) return `${lo}+ ped.`;
  return lo === hi ? `${lo} ped.` : `${lo}–${hi} ped.`;
}

/** Faixa de valor de uma nota (R$ gasto na janela). M5 >= b3 ... M1 abaixo de b0. */
export function monetaryRange(b: RFMBounds, score: number): string {
  if (score >= 5) return `${brl(b[3])} ou mais`;
  if (score === 4) return `de ${brl(b[2])} a ${brl(b[3])}`;
  if (score === 3) return `de ${brl(b[1])} a ${brl(b[2])}`;
  if (score === 2) return `de ${brl(b[0])} a ${brl(b[1])}`;
  return `abaixo de ${brl(b[0])}`;
}

/** Réguas prontas (iguais às do cálculo). */
export const RECENCY_PRESETS: Record<Exclude<RFMRecencyMode, 'auto' | 'custom'>, RFMBounds> = {
  rapido: [15, 30, 60, 180],
  medio: [45, 90, 180, 365],
  longo: [90, 180, 365, 540],
};
export const DEFAULT_FREQUENCY: RFMBounds = [2, 3, 4, 5];

export const RECENCY_MODE_LABEL: Record<RFMRecencyMode, string> = {
  auto: 'Automática (pelo ciclo da loja)',
  rapido: 'Giro rápido',
  medio: 'Giro médio',
  longo: 'Giro longo',
  custom: 'Personalizada',
};

/** Frase curta da régua de recência usada no último cálculo. */
export function recencySourceText(effective: RFMEffective | null, settings: RFMSettings): string {
  if (!effective) return 'ainda não calculada';
  switch (effective.recency_source) {
    case 'auto':
      return effective.cycle_days ? `automática pelo ciclo de ${int(effective.cycle_days)} dias da loja` : 'automática pelo ciclo da loja';
    case 'fallback':
      return 'padrão (a loja ainda tem poucas recompras para medir o ciclo)';
    case 'custom':
      return 'personalizada';
    case 'preset':
    default:
      return RECENCY_MODE_LABEL[settings.recency_mode]?.toLowerCase() ?? 'padrão';
  }
}

export const windowText = (months: number): string => `últimos ${months} meses`;

/** Confere 4 limites inteiros, positivos e em ordem crescente. Devolve o texto do problema ou null. */
export function boundsProblem(b: ReadonlyArray<number | null>, opts: { min?: number; max?: number } = {}): string | null {
  const min = opts.min ?? 1;
  if (b.length !== 4 || b.some((v) => v === null || !Number.isFinite(v))) return 'Preencha os 4 números.';
  const v = b as number[];
  if (v.some((x) => x < min)) return `Use números a partir de ${int(min)}.`;
  if (opts.max !== undefined && v.some((x) => x > opts.max!)) return `Use números até ${int(opts.max)}.`;
  for (let i = 1; i < 4; i++) if (v[i] <= v[i - 1]) return 'Cada número precisa ser maior que o anterior.';
  return null;
}
