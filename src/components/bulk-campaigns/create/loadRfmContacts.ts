// Contatos de WhatsApp de um público RFM. A base histórica (sem compra dentro da janela da Matriz RFM) fica
// de fora sempre: com ela, o risco de bloqueio do número da loja não compensa (só e-mail).
import { supabase } from "@/integrations/supabase/client";
import { brPhoneMatchKey } from "@/lib/phone-key";
import type { ContactRow } from "../types";

const PAGE = 1000; // limite de linhas por consulta do servidor
const CHUNK = 200;
const MAX_MEMBERS = 5000;

export interface RfmContactsResult {
  contacts: ContactRow[];
  /** Pessoas da base histórica tiradas da lista. */
  skippedHistoric: number;
  /** Público inteiro é da base histórica: nada foi carregado. */
  historicOnly: boolean;
  /** Público maior que o limite de uma campanha: quantos membros ficaram de fora (0 = nenhum). */
  leftOut: number;
}

function isHistoricAudience(rules: unknown): boolean {
  return !!rules && typeof rules === "object" && (rules as { in_window?: unknown }).in_window === false;
}

export async function loadRfmContacts(audienceId: string, tenantId: string): Promise<RfmContactsResult> {
  const { data: audience, error: audError } = await supabase
    .from("rfm_audiences").select("rules").eq("id", audienceId).eq("tenant_id", tenantId).maybeSingle();
  if (audError) throw audError;
  if (isHistoricAudience(audience?.rules)) return { contacts: [], skippedHistoric: 0, historicOnly: true, leftOut: 0 };

  const snapshotIds: string[] = [];
  for (let from = 0; from < MAX_MEMBERS; from += PAGE) {
    const { data, error } = await supabase
      .from("rfm_audience_members").select("snapshot_id")
      .eq("audience_id", audienceId).eq("tenant_id", tenantId)
      .order("snapshot_id").range(from, Math.min(from + PAGE, MAX_MEMBERS) - 1);
    if (error) throw error;
    snapshotIds.push(...(data ?? []).map((m) => m.snapshot_id));
    if (!data || data.length < PAGE) break;
  }
  let leftOut = 0;
  if (snapshotIds.length >= MAX_MEMBERS) {
    const { count } = await supabase.from("rfm_audience_members").select("snapshot_id", { count: "exact", head: true })
      .eq("audience_id", audienceId).eq("tenant_id", tenantId);
    leftOut = Math.max(0, (count ?? 0) - snapshotIds.length);
  }

  const contacts: ContactRow[] = [];
  const seenPhones = new Set<string>();
  let skippedHistoric = 0;
  // não há chave estrangeira entre membros e snapshots (o embed do PostgREST não funciona): busca em lotes
  for (let i = 0; i < snapshotIds.length; i += CHUNK) {
    const { data, error } = await supabase
      .from("customer_rfm_snapshots")
      .select("customer_name, customer_phone, customer_email, revenue_total, in_window")
      .in("id", snapshotIds.slice(i, i + CHUNK));
    if (error) throw error;
    for (const s of data ?? []) {
      if (s.in_window === false) { skippedHistoric++; continue; }
      const name = s.customer_name || "";
      const phone = (s.customer_phone || "").replace(/\D/g, "");
      const key = brPhoneMatchKey(phone);
      if (!phone || phone.length < 10 || seenPhones.has(key)) continue;
      seenPhones.add(key);
      contacts.push({ name, phone, variables: { nome: name, primeiro_nome: name.split(/\s+/)[0] || "", email: s.customer_email || "", total_compras: String(s.revenue_total || 0) } });
    }
  }
  return { contacts, skippedHistoric, historicOnly: false, leftOut };
}
