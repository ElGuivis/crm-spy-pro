// Régua do aniversário por WhatsApp (17/12/2026, pedido do usuário): só quem COMPROU nos últimos N meses
// (birthday_configs.whatsapp_buyers_months, padrão 24) recebe pelo WhatsApp. Motivo: o número da UseChronic caiu 2x
// com ~21 mensagens de aniversário por dia para quem nunca falou com a loja (1,5% de resposta).
// Quem fica de fora só recebe pelo e-mail, se a configuração tiver e-mail ligado.
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

export interface BuyerRef {
  liRowId?: string | null; // li_customers.id (= li_orders.customer_id)
  blingId?: number | null; // bling_customers.bling_id (= bling_orders.cliente_id)
  email?: string | null;
}

export interface BuyerRow { kind: string; ref: string }

const cleanEmail = (e?: string | null): string => (e ?? "").trim().toLowerCase();

/** Data de corte: agora menos N meses (mês civil, como o `interval 'N months'` do Postgres). */
export function buyersSince(months: number, now = new Date()): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/** Marca quem comprou a partir das linhas da RPC (cliente da loja, cliente do Bling ou e-mail do pedido). */
export function markBuyers(refs: BuyerRef[], rows: BuyerRow[]): boolean[] {
  const li = new Set<string>(), bling = new Set<string>(), email = new Set<string>();
  for (const r of rows) {
    if (r.kind === "li") li.add(r.ref);
    else if (r.kind === "bling") bling.add(r.ref);
    else if (r.kind === "email") email.add(r.ref);
  }
  return refs.map((c) =>
    (!!c.liRowId && li.has(c.liRowId)) ||
    (c.blingId != null && bling.has(String(c.blingId))) ||
    (cleanEmail(c.email) !== "" && email.has(cleanEmail(c.email)))
  );
}

/**
 * null = sem régua (todos recebem pelo WhatsApp, como antes).
 * Erro na consulta lança: a configuração é pulada nesta rodada (ninguém recebe sem a conferência).
 */
export async function recentBuyerFlags(
  supabase: SupabaseClient,
  tenantId: string,
  months: number | null | undefined,
  refs: BuyerRef[],
): Promise<boolean[] | null> {
  if (months == null || refs.length === 0) return null;
  const liIds = [...new Set(refs.map((r) => r.liRowId).filter((x): x is string => !!x))];
  const blingIds = [...new Set(refs.map((r) => r.blingId).filter((x): x is number => x != null))];
  const emails = [...new Set(refs.map((r) => cleanEmail(r.email)).filter((e) => e !== ""))];
  const { data, error } = await supabase.rpc("birthday_recent_buyers", {
    p_tenant_id: tenantId,
    p_since: buyersSince(months).toISOString(),
    p_li_ids: liIds,
    p_bling_ids: blingIds,
    p_emails: emails,
  });
  if (error) throw new Error(`birthday_recent_buyers: ${error.message}`);
  return markBuyers(refs, (data ?? []) as BuyerRow[]);
}
