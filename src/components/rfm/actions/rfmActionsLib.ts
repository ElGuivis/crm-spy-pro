/**
 * Regras puras das ações da Matriz RFM: regras de público, canal permitido, grupo mais urgente e URLs
 * das telas de campanha. Sem React e sem banco (fácil de testar).
 */
import type { RFMAudienceRules, RFMGroupKey, RFMOverview, RFMSegmentSummary } from '@/lib/rfm/types';
import { RFM_GROUPS, groupInfo, segmentInfo, type RFMSegmentInfo } from '@/lib/rfm/segments';

/** Parâmetro de URL que abre a criação de campanha já com um público RFM escolhido. */
export const RFM_AUDIENCE_PARAM = 'rfmAudience';

export type CampaignChannel = 'whatsapp' | 'email';
export type ChannelHint = 'whatsapp' | 'email' | 'both';

/** `/disparos?rfmAudience=<id>` (WhatsApp) ou `/email-marketing?rfmAudience=<id>` (e-mail). */
export function campaignUrl(channel: CampaignChannel, audienceId: string): string {
  const base = channel === 'whatsapp' ? '/disparos' : '/email-marketing';
  return `${base}?${RFM_AUDIENCE_PARAM}=${encodeURIComponent(audienceId)}`;
}

/** Regras do público de um segmento. 'Perdidos' existe dentro e fora da janela: aqui só os de dentro. */
export function rulesForSegment(name: string): RFMAudienceRules {
  return name === 'Perdidos' ? { segment_name: name, in_window: true } : { segment_name: name };
}

export function rulesForGroup(key: RFMGroupKey): RFMAudienceRules {
  return { priority_group: key, in_window: true };
}

export const HISTORIC_RULES: RFMAudienceRules = { in_window: false };

/** Chaves que a versão antiga de `rfm_refresh_audience` não conhece (ela as ignora e devolve a base inteira). */
const NEW_RULE_KEYS = ['segment_names', 'priority_group', 'in_window'] as const;

export function hasNewRuleKeys(rules: RFMAudienceRules): boolean {
  return NEW_RULE_KEYS.some((k) => rules[k] !== undefined);
}

/** Tira campos vazios e ordena listas e chaves: duas regras iguais viram o mesmo texto. */
export function normalizeRules(rules: RFMAudienceRules): RFMAudienceRules {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(rules).sort()) {
    const value = (rules as Record<string, unknown>)[key];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      out[key] = [...value].map(String).sort();
    } else {
      out[key] = value;
    }
  }
  return out as RFMAudienceRules;
}

export function stableRulesKey(rules: unknown): string {
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) return '{}';
  return JSON.stringify(normalizeRules(rules as RFMAudienceRules));
}

/** Segmentos citados pelas regras (segmento, lista ou grupo). Vazio = regras sem segmento. */
export function segmentsOfRules(rules: RFMAudienceRules): RFMSegmentInfo[] {
  const names = new Set<string>();
  if (rules.segment_name) names.add(rules.segment_name);
  rules.segment_names?.forEach((n) => names.add(n));
  if (rules.priority_group && names.size === 0) groupInfo(rules.priority_group).segments.forEach((n) => names.add(n));
  return [...names].map((n) => segmentInfo(n)).filter((s): s is RFMSegmentInfo => !!s);
}

function hintForSegments(segments: readonly RFMSegmentInfo[]): ChannelHint {
  if (segments.length === 0) return 'both';
  // Um segmento "só e-mail" (Perdidos, Prestes a Dormir) basta para tirar o WhatsApp do público inteiro.
  if (segments.some((s) => s.channel === 'email')) return 'email';
  if (segments.every((s) => s.channel === 'whatsapp' || s.channel === 'whatsapp_humano')) return 'whatsapp';
  return 'both';
}

/** Canal sugerido para um público. Base histórica nunca recebe WhatsApp. */
export function channelHintForRules(rules: RFMAudienceRules): ChannelHint {
  if (rules.in_window === false) return 'email';
  return hintForSegments(segmentsOfRules(rules));
}

/** Para públicos sem segmento nas regras (ex.: uma célula R×F): passe os segmentos presentes nela. */
export function channelHintForSegmentNames(names: readonly string[]): ChannelHint {
  return hintForSegments(names.map((n) => segmentInfo(n)).filter((s): s is RFMSegmentInfo => !!s));
}

export function channelHintForGroup(key: RFMGroupKey): ChannelHint {
  return channelHintForSegmentNames(groupInfo(key).segments);
}

/** Junta a dica de quem chamou com a regra: a mais restritiva vence (e-mail > ambos > WhatsApp). */
export function effectiveHint(rules: RFMAudienceRules, hint?: ChannelHint): ChannelHint {
  const fromRules = channelHintForRules(rules);
  if (fromRules === 'email' || hint === 'email') return 'email';
  return hint ?? fromRules;
}

/** Ordem dos botões de campanha: o canal recomendado primeiro. */
export function channelOrder(hint: ChannelHint): CampaignChannel[] {
  if (hint === 'email') return ['email'];
  return hint === 'whatsapp' ? ['whatsapp', 'email'] : ['email', 'whatsapp'];
}

export function segmentsOfGroup(overview: RFMOverview, key: RFMGroupKey): RFMSegmentSummary[] {
  const order = groupInfo(key).segments as readonly string[];
  return overview.segments
    .filter((s) => s.group === key)
    .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name));
}

/** Segmento que guia o próximo passo do grupo: o de maior receita na janela (empate: mais clientes). */
export function leadSegment(overview: RFMOverview, key: RFMGroupKey): RFMSegmentSummary | undefined {
  return segmentsOfGroup(overview, key)
    .filter((s) => s.customers > 0)
    .sort((a, b) => b.revenue - a.revenue || b.customers - a.customers)[0];
}

/** Clientes, receita e lucro do grupo (lucro null = quem vê não é admin ou ainda não calculado). */
export function groupTotals(overview: RFMOverview, key: RFMGroupKey): { customers: number; revenue: number; profit: number | null } {
  const g = overview.groups.find((x) => x.key === key);
  return { customers: g?.customers ?? 0, revenue: g?.revenue ?? 0, profit: g?.profit ?? null };
}

/**
 * Grupo por onde começar. Recuperar vem antes (dinheiro de quem já foi bom cliente indo embora);
 * depois a 2ª compra (tem prazo), depois proteger; reativar só se não houver mais nada.
 */
const URGENCY: readonly RFMGroupKey[] = ['recuperar', 'desenvolver', 'proteger', 'reativar'];

export function pickUrgentGroup(groups: ReadonlyArray<{ key: RFMGroupKey; customers: number }>): RFMGroupKey | null {
  for (const key of URGENCY) {
    if ((groups.find((g) => g.key === key)?.customers ?? 0) > 0) return key;
  }
  return null;
}

export function urgencyReason(
  key: RFMGroupKey, customers: number, revenue: number, money: (v: number) => string, months?: number,
): string {
  const n = customers.toLocaleString('pt-BR');
  const one = customers === 1;
  const when = months ? `nos últimos ${months} meses` : 'na loja';
  switch (key) {
    case 'recuperar':
      return one
        ? `1 bom cliente está esfriando. Ele gastou ${money(revenue)} ${when}.`
        : `${n} bons clientes estão esfriando. Juntos, gastaram ${money(revenue)} ${when}.`;
    case 'desenvolver':
      return `${one ? '1 cliente comprou' : `${n} clientes compraram`} há pouco. Agora é a melhor hora para a 2ª compra.`;
    case 'proteger':
      return `${one ? '1 cliente é quem mais compra' : `${n} clientes são os que mais compram`}. Cuide deles antes de buscar novos.`;
    default:
      return `${one ? '1 cliente esfriou' : `${n} clientes esfriaram`}. Tente pouco e pare se não responderem.`;
  }
}

/** Automação pronta que combina com o grupo (todas ficam em Automação → Pós Venda). */
export interface AutomationLink { label: string; href: string }

const AUTOMATIONS: Record<RFMGroupKey, AutomationLink[]> = {
  proteger: [{ label: 'Cashback', href: '/automations' }, { label: 'Aniversário', href: '/automations' }],
  recuperar: [{ label: 'Reativação de clientes', href: '/automations' }],
  desenvolver: [{ label: 'Cashback', href: '/automations' }],
  reativar: [{ label: 'Reativação de clientes', href: '/automations' }],
};

export function automationsForGroup(key: RFMGroupKey): AutomationLink[] {
  return AUTOMATIONS[key];
}

export const GROUP_KEYS: readonly RFMGroupKey[] = RFM_GROUPS.map((g) => g.key);
