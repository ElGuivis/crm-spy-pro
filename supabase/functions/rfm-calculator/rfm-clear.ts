/**
 * Loja sem nenhum cliente com venda: o cálculo não grava nada, então a limpeza "pela marca da rodada"
 * (updated_at < início da rodada) nunca rodava e a matriz antiga ficava na tela. Aqui apaga tudo da integração.
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'

export const RFM_CURRENT_TABLES = ['customer_rfm_snapshots', 'customer_rfm_category_snapshots', 'customer_rfm_profit'] as const

/** Apaga o estado atual da integração. Devolve as tabelas que falharam (vazio = tudo limpo). */
export async function clearIntegrationRfm(supabase: SupabaseClient, integrationId: string): Promise<string[]> {
  const failed: string[] = []
  for (const table of RFM_CURRENT_TABLES) {
    const { error } = await supabase.from(table).delete().eq('integration_id', integrationId)
    if (error) failed.push(`${table}: ${error.message}`)
  }
  return failed
}

/** Só dono/admin dispara o cálculo; chamadas internas (cron) passam. */
export async function canTriggerRfm(
  supabase: SupabaseClient, auth: { isInternal: boolean; userId?: string }, tenantId: string,
): Promise<boolean> {
  if (auth.isInternal) return true
  if (!auth.userId) return false
  const { data, error } = await supabase.rpc('is_tenant_admin', { _user_id: auth.userId, _tenant_id: tenantId })
  return !error && data === true
}
