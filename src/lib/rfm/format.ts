/**
 * Formatação da Matriz RFM: números e datas em pt-BR. Só funções puras; nada de React aqui.
 * Réguas em texto: `rulers.ts`.
 */
import { BRT_TZ } from '@/lib/brt';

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
/** Percentual já em 0–100 ("12%" ou "12,5%"). Sem valor (null/undefined/NaN) = "—", nunca "0%". */
export const pct = (v: number | null | undefined): string =>
  typeof v === 'number' && Number.isFinite(v) ? `${dec1.format(v)}%` : '—';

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

export const windowText = (months: number): string => `últimos ${months} meses`;
