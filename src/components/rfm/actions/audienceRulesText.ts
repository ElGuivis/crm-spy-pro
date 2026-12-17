import type { RFMAudienceRules } from '@/lib/rfm/types';
import { groupInfo } from '@/lib/rfm/segments';
import { formatBRL } from '@/lib/profit-format';

const CHURN_LABEL: Record<string, string> = {
  saudavel: 'Saudável', atencao: 'Atenção', risco: 'Risco', critico: 'Crítico',
};

function range(min: number | undefined, max: number | undefined, fmt: (v: number) => string): string | null {
  if (min !== undefined && max !== undefined) return `de ${fmt(min)} a ${fmt(max)}`;
  if (min !== undefined) return `a partir de ${fmt(min)}`;
  if (max !== undefined) return `até ${fmt(max)}`;
  return null;
}

/** Regras de um público em português simples, para a lista de públicos e a prévia do formulário. */
export function describeRules(rules: RFMAudienceRules): string[] {
  const parts: string[] = [];
  if (rules.in_window === true) parts.push('Só quem comprou dentro da janela');
  if (rules.in_window === false) parts.push('Base histórica (só e-mail)');
  if (rules.priority_group) parts.push(`Grupo: ${groupInfo(rules.priority_group)?.title ?? rules.priority_group}`);
  const segments = [rules.segment_name, ...(rules.segment_names ?? [])].filter((s): s is string => !!s);
  if (segments.length) parts.push(`${segments.length === 1 ? 'Segmento' : 'Segmentos'}: ${segments.join(', ')}`);
  const num = (v: number) => String(v);
  const r = range(rules.r_min, rules.r_max, num);
  if (r) parts.push(`Nota de recência ${r}`);
  const f = range(rules.f_min, rules.f_max, num);
  if (f) parts.push(`Nota de frequência ${f}`);
  const m = range(rules.m_min, rules.m_max, num);
  if (m) parts.push(`Nota de valor ${m}`);
  const rev = range(rules.min_revenue, rules.max_revenue, formatBRL);
  if (rev) parts.push(`Gastou ${rev}`);
  const ord = range(rules.min_orders, rules.max_orders, num);
  if (ord) parts.push(`Pedidos: ${ord}`);
  const aov = range(rules.min_aov, rules.max_aov, formatBRL);
  if (aov) parts.push(`Ticket médio ${aov}`);
  if (rules.churn_risk) parts.push(`Chance de parar de comprar: ${CHURN_LABEL[rules.churn_risk] ?? rules.churn_risk}`);
  return parts.length ? parts : ['Todos os clientes da loja'];
}
