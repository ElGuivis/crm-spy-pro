/**
 * Chamadas da Matriz RFM ao banco que não estão nos tipos gerados (funções da migration 20261217000002).
 * Depois de regenerar `src/integrations/supabase/types.ts` estas chamadas continuam válidas.
 */
import { supabase } from '@/integrations/supabase/client';
import type { RFMOverview, RFMSettings } from './types';

type RpcResult = { data: unknown; error: { message: string } | null };
type LooseRpc = (fn: string, args: Record<string, unknown>) => PromiseLike<RpcResult>;

/** `supabase.rpc` sem a checagem do nome da função (a função ainda não está nos tipos gerados). */
function rpc(fn: string, args: Record<string, unknown>): PromiseLike<RpcResult> {
  return (supabase.rpc as unknown as LooseRpc).call(supabase, fn, args);
}

/** Visão geral (agregados da base ativa, réguas, movimento e alertas). null = ainda sem cálculo. */
export async function fetchRFMOverview(integrationId: string): Promise<RFMOverview | null> {
  const { data, error } = await rpc('get_rfm_overview', { p_integration_id: integrationId });
  if (error) throw new Error(error.message);
  return (data as RFMOverview | null) ?? null;
}

/** Salva a régua (só dono/admin). Depois disso é preciso recalcular para a tela mudar. */
export async function saveRFMSettings(integrationId: string, s: RFMSettings): Promise<void> {
  const { error } = await rpc('save_rfm_settings', {
    p_integration_id: integrationId,
    p_window_months: s.window_months,
    p_recency_mode: s.recency_mode,
    p_recency_custom: s.recency_custom,
    p_frequency_custom: s.frequency_custom,
    p_monetary_mode: s.monetary_mode,
    p_monetary_custom: s.monetary_custom,
  });
  if (error) throw new Error(error.message);
}
