// Formas de pagamento do Bling -> `bling_formas_pagamento` (aba "Lucro real" do dashboard: o pedido do Bling traz só
// `parcelas[].formaPagamento.id`; o relatório get_profit_report usa o nome e, se a conta tiver cadastrado, a taxa).
// GET /formas-pagamentos dá id/descrição/tipo/situação; as taxas da conta (`taxas.aliquota` % e `taxas.valor` R$)
// só vêm no detalhe GET /formas-pagamentos/{id}. Para não gastar chamadas a cada sincronização: no máximo 1x por dia
// por integração. Nunca derruba a sincronização: devolve quantas formas gravou.
import type { ServiceClient } from "./supabase-types.ts";
import { BLING_API_BASE } from "./bling-sync-helpers.ts";

interface FormaLista { id?: number; descricao?: string; tipoPagamento?: number; situacao?: number }
interface FormaDetalhe { taxas?: { aliquota?: number; valor?: number } }
interface FormaSalva { forma_id: number; updated_at: string; taxa_aliquota: number; taxa_valor: number }

const REFRESH_EVERY_MS = 24 * 3600_000;
const MAX_DETAILS = 30;
const DETAIL_PAUSE_MS = 350; // Bling: ~3 requisições por segundo

async function getJson(token: string, path: string): Promise<{ data?: unknown } | null> {
  const r = await fetch(`${BLING_API_BASE}${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
  return r.ok ? await r.json() : null;
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function refreshBlingPaymentMethods(
  supabase: ServiceClient, accessToken: string, integrationId: string, tenantId: string,
): Promise<number> {
  try {
    const { data: saved } = await supabase
      .from("bling_formas_pagamento")
      .select("forma_id, updated_at, taxa_aliquota, taxa_valor")
      .eq("integration_id", integrationId);
    const rows = (saved ?? []) as FormaSalva[];
    const newest = rows.reduce((max, r) => Math.max(max, Date.parse(r.updated_at) || 0), 0);
    if (rows.length && Date.now() - newest < REFRESH_EVERY_MS) return 0;

    const list = await getJson(accessToken, "/formas-pagamentos?limite=100");
    const forms = (Array.isArray(list?.data) ? list!.data : []) as FormaLista[];
    if (!forms.length) return 0;

    const known = new Map(rows.map((r) => [Number(r.forma_id), r]));
    const now = new Date().toISOString();
    const out: Record<string, unknown>[] = [];
    let details = 0;
    for (const f of forms) {
      if (!f?.id) continue;
      const prev = known.get(Number(f.id));
      let aliquota = Number(prev?.taxa_aliquota) || 0;
      let valor = Number(prev?.taxa_valor) || 0;
      if (details < MAX_DETAILS) {
        details++;
        await pause(DETAIL_PAUSE_MS);
        const det = await getJson(accessToken, `/formas-pagamentos/${f.id}`);
        const taxas = (det?.data as FormaDetalhe | undefined)?.taxas;
        if (taxas) {
          aliquota = Number(taxas.aliquota) || 0;
          valor = Number(taxas.valor) || 0;
        }
      }
      out.push({
        integration_id: integrationId, tenant_id: tenantId, forma_id: f.id,
        descricao: (f.descricao || "").trim() || `Forma de pagamento ${f.id}`,
        tipo_pagamento: f.tipoPagamento ?? null, situacao: f.situacao ?? null,
        taxa_aliquota: aliquota, taxa_valor: valor, updated_at: now,
      });
    }
    if (!out.length) return 0;
    const { error } = await supabase.from("bling_formas_pagamento").upsert(out, { onConflict: "integration_id,forma_id" });
    return error ? 0 : out.length;
  } catch {
    return 0;
  }
}
