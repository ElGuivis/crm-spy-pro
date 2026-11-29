// Lucro real: formatação (R$, %), meses ('AAAA-MM-01') e leitura de números digitados ("4,99" ou "4.99").
import { brtDate, BRT_TZ } from "@/lib/brt";

const BRL = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const BRL_COMPACT = new Intl.NumberFormat("pt-BR", {
  style: "currency", currency: "BRL", notation: "compact", maximumFractionDigits: 1,
});
const PCT = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const INPUT = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 3, useGrouping: false });

export const formatBRL = (v: number): string => BRL.format(v);
export const formatBRLCompact = (v: number): string => BRL_COMPACT.format(v);
export const formatPct = (v: number): string => `${PCT.format(v)}%`;

/** "+R$ 12,00" / "−R$ 12,00" (sinal de menos de verdade, não hífen). */
export function formatSignedBRL(v: number): string {
  const abs = BRL.format(Math.abs(v));
  if (Math.abs(v) < 0.005) return abs;
  return v > 0 ? `+${abs}` : `−${abs}`;
}

export function formatSignedPct(v: number): string {
  const abs = `${PCT.format(Math.abs(v))}%`;
  if (Math.abs(v) < 0.05) return abs;
  return v > 0 ? `+${abs}` : `−${abs}`;
}

/** Custo mostrado como saída de dinheiro na DRE: "−R$ 1.376,01". */
export const formatCost = (v: number): string => (Math.abs(v) < 0.005 ? BRL.format(0) : `−${BRL.format(Math.abs(v))}`);

/** Primeiro dia do mês corrente em Brasília: "2026-11-01". */
export function currentMonth(): string {
  return `${brtDate().slice(0, 7)}-01`;
}

export function addMonths(month: string, delta: number): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 10);
}

const midMonth = (month: string): Date => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 15));
};
const MONTH_LONG = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });
const MONTH_NAME = new Intl.DateTimeFormat("pt-BR", { month: "long", timeZone: "UTC" });
const MONTH_SHORT = new Intl.DateTimeFormat("pt-BR", { month: "short", timeZone: "UTC" });
const DAY_MONTH = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: BRT_TZ });

/** Só a primeira letra maiúscula (a classe `capitalize` faria "Novembro De 2026"). */
export const capitalizeFirst = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** "novembro de 2026" */
export const monthLabel = (month: string): string => MONTH_LONG.format(midMonth(month));
/** "novembro" */
export const monthName = (month: string): string => MONTH_NAME.format(midMonth(month));
/** "nov" */
export const monthShort = (month: string): string => MONTH_SHORT.format(midMonth(month)).replace(".", "");
/** "26/11" no horário de Brasília. */
export const formatDayMonth = (iso: string): string => DAY_MONTH.format(new Date(iso));

/**
 * Número digitado pelo usuário: aceita "4,99", "4.99", "1.500,50" e "R$ 20". Devolve null para campo vazio e NaN
 * para texto que não é número (o formulário mostra o erro).
 */
export function parseDecimal(input: string): number | null {
  const s = input.trim().replace(/\s|R\$|%/g, "");
  if (!s) return null;
  let normalized = s;
  if (s.includes(",")) normalized = s.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(s)) normalized = s.replace(/\./g, "");
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) return Number.NaN;
  return Number(normalized);
}

/** Valor para preencher um campo de texto: 4.99 -> "4,99"; nulo -> "". */
export const toInputValue = (v: number | null | undefined): string => (v == null ? "" : INPUT.format(v));
