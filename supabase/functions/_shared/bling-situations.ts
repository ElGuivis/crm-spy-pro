// Situações (status) de pedido de venda do Bling, inclusive as personalizadas da conta.
// O pedido traz só `situacao: { id, valor }` (valor = número interno, NÃO é o nome): o nome vem de
// GET /situacoes/modulos/{id do módulo Vendas}. Guardado em `bling_situacoes`; o gatilho de `bling_orders`
// preenche `situacao_nome` a partir dela (migration 20261128000001).
import type { ServiceClient } from "./supabase-types.ts";
import { BLING_API_BASE } from "./bling-sync-helpers.ts";

interface Situacao { id: number; nome: string; idHerdado?: number; cor?: string }

async function getJson(token: string, path: string): Promise<{ data?: unknown } | null> {
  const r = await fetch(`${BLING_API_BASE}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  return r.ok ? await r.json() : null;
}

/** Atualiza os nomes dos status de venda da integração. Nunca derruba a sincronização: devolve quantos gravou. */
export async function refreshBlingSituations(
  supabase: ServiceClient, accessToken: string, integrationId: string, tenantId: string,
): Promise<number> {
  try {
    const mods = await getJson(accessToken, "/situacoes/modulos");
    const list = (Array.isArray(mods?.data) ? mods!.data : []) as Array<{ id: number; nome: string }>;
    const vendas = list.find((m) => /vendas/i.test(m.nome)) ?? list[0];
    if (!vendas) return 0;
    const res = await getJson(accessToken, `/situacoes/modulos/${vendas.id}`);
    const sits = (Array.isArray(res?.data) ? res!.data : []) as Situacao[];
    if (!sits.length) return 0;
    const rows = sits.map((s) => ({
      integration_id: integrationId, tenant_id: tenantId, situacao_id: s.id, nome: s.nome,
      modulo_id: vendas.id, modulo_nome: vendas.nome,
      id_herdado: s.idHerdado || null, cor: s.cor || null, updated_at: new Date().toISOString(), synced_at: new Date().toISOString(),
    }));
    const { error } = await supabase.from("bling_situacoes").upsert(rows, { onConflict: "integration_id,situacao_id" });
    return error ? 0 : rows.length;
  } catch {
    return 0;
  }
}
