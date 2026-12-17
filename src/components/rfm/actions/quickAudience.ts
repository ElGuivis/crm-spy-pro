/**
 * Cria (ou reaproveita) um público RFM e recalcula os membros no servidor.
 *
 * Trava de segurança: a versão antiga de `rfm_refresh_audience` ignora `segment_names`, `priority_group`
 * e `in_window` e põe a BASE INTEIRA no público (inclusive quem não compra há anos). Por isso a contagem
 * esperada é conferida aqui antes e depois: se o servidor devolver bem mais gente, o público é desfeito
 * e nada segue para a campanha.
 */
import { supabase } from '@/integrations/supabase/client';
import type { RFMAudienceRules } from '@/lib/rfm/types';
import { hasNewRuleKeys, normalizeRules, stableRulesKey } from './rfmActionsLib';

export interface EnsureAudienceInput {
  tenantId: string;
  integrationId: string;
  label: string;
  rules: RFMAudienceRules;
  /** Nome completo (padrão "RFM · <label>"). */
  name?: string;
  description?: string;
}

export interface EnsureAudienceResult {
  id: string;
  name: string;
  count: number;
  reused: boolean;
}

/** Erro com texto pronto para o lojista. `kind` = empty quando não há ninguém com essas regras. */
export class AudienceError extends Error {
  constructor(message: string, readonly kind: 'empty' | 'not_ready' | 'failed' = 'failed') {
    super(message);
  }
}

/** Quantos clientes da loja batem com as regras (mesma lógica de `rfm_refresh_audience`). */
export async function countSnapshotsForRules(integrationId: string, rules: RFMAudienceRules): Promise<number> {
  let q = supabase
    .from('customer_rfm_snapshots')
    .select('id', { count: 'exact', head: true })
    .eq('integration_id', integrationId);
  const r = rules;
  if (r.segment_name) q = q.eq('segment_name', r.segment_name);
  if (r.segment_names?.length) q = q.in('segment_name', r.segment_names);
  if (r.priority_group) q = q.eq('priority_group', r.priority_group);
  if (r.in_window !== undefined) q = q.eq('in_window', r.in_window);
  if (r.churn_risk) q = q.eq('churn_risk', r.churn_risk);
  if (r.r_min !== undefined) q = q.gte('r_score', r.r_min);
  if (r.r_max !== undefined) q = q.lte('r_score', r.r_max);
  if (r.f_min !== undefined) q = q.gte('f_score', r.f_min);
  if (r.f_max !== undefined) q = q.lte('f_score', r.f_max);
  if (r.m_min !== undefined) q = q.gte('m_score', r.m_min);
  if (r.m_max !== undefined) q = q.lte('m_score', r.m_max);
  if (r.min_revenue !== undefined) q = q.gte('revenue_total', r.min_revenue);
  if (r.max_revenue !== undefined) q = q.lte('revenue_total', r.max_revenue);
  if (r.min_orders !== undefined) q = q.gte('orders_count', r.min_orders);
  if (r.max_orders !== undefined) q = q.lte('orders_count', r.max_orders);
  if (r.min_aov !== undefined) q = q.gte('aov', r.min_aov);
  if (r.max_aov !== undefined) q = q.lte('aov', r.max_aov);
  const { count, error } = await q;
  if (error) {
    throw new AudienceError('A Matriz RFM desta loja ainda está sendo atualizada. Tente de novo mais tarde.', 'not_ready');
  }
  return count ?? 0;
}

async function refresh(audienceId: string): Promise<number> {
  const { data, error } = await supabase.rpc('rfm_refresh_audience', { p_audience_id: audienceId });
  if (error) throw new AudienceError(`Não deu para calcular o público: ${error.message}`);
  const row: unknown = Array.isArray(data) ? data[0] : data;
  const count = row && typeof row === 'object' && 'member_count' in row ? Number(row.member_count) : 0;
  return Number.isFinite(count) ? count : 0;
}

/** Folga para diferenças pequenas (cliente que mudou de segmento entre uma conta e outra). */
function tooMany(count: number, expected: number): boolean {
  return count > expected + Math.max(5, Math.ceil(expected * 0.05));
}

export async function ensureRFMAudience(input: EnsureAudienceInput): Promise<EnsureAudienceResult> {
  const rules = normalizeRules(input.rules);
  const key = stableRulesKey(rules);

  const [expected, existingRes] = await Promise.all([
    countSnapshotsForRules(input.integrationId, rules),
    supabase
      .from('rfm_audiences')
      .select('id, name, rules, is_active')
      .eq('integration_id', input.integrationId)
      .order('created_at', { ascending: true }),
  ]);
  if (expected === 0) throw new AudienceError('Nenhum cliente se encaixa nessas regras agora.', 'empty');
  if (existingRes.error) throw new AudienceError(`Não deu para ler os públicos: ${existingRes.error.message}`);

  const existing = (existingRes.data ?? []).find((a) => stableRulesKey(a.rules) === key);
  let id: string;
  let name: string;
  if (existing) {
    id = existing.id;
    name = existing.name;
  } else {
    const { data, error } = await supabase
      .from('rfm_audiences')
      .insert([{
        tenant_id: input.tenantId,
        integration_id: input.integrationId,
        name: input.name?.trim() || `RFM · ${input.label}`,
        description: input.description?.trim() || null,
        rules: JSON.parse(JSON.stringify(rules)),
      }])
      .select('id, name')
      .single();
    if (error || !data) throw new AudienceError(`Não deu para criar o público: ${error?.message ?? 'sem resposta'}`);
    id = data.id;
    name = data.name;
  }

  const count = await refresh(id);
  if (hasNewRuleKeys(rules) && tooMany(count, expected)) {
    // O servidor ainda não entende as regras novas: desfaz para ninguém usar esse público por engano.
    if (existing) await supabase.from('rfm_audiences').update({ is_active: false }).eq('id', id);
    else await supabase.from('rfm_audiences').delete().eq('id', id);
    throw new AudienceError(
      'O servidor ainda não sabe separar este público (atualização pendente). Nada foi criado; tente de novo mais tarde.',
      'not_ready',
    );
  }
  if (existing && existing.is_active === false) {
    await supabase.from('rfm_audiences').update({ is_active: true }).eq('id', id);
  }
  return { id, name, count, reused: !!existing };
}
