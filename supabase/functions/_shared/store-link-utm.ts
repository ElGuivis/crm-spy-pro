/**
 * Etiqueta de origem (UTM) nos links da loja que as automações mandam ao cliente.
 *
 * A Loja Integrada guarda no pedido SÓ `utm_campaign` (sem source/medium), então o valor da campanha tem de dizer o
 * canal sozinho: `crm-aniversario`, `crm-cashback`, `crm-cashback-lembrete`, `crm-reativacao`, `crm-disparo-<nome>`.
 * A tela "Origem das vendas" (`get_sales_origin`) lê esses valores. Link que já tem `utm_campaign` não é mexido
 * (o lojista pode ter posto a sua), e só links do domínio da loja são marcados (link curto, rastreio etc. ficam iguais).
 */
import type { ServiceClient } from "./supabase-types.ts";

export interface StoreLinkTag { campaign: string; source?: string; medium?: string }

/** "https://www.usechronic.com.br/" -> "usechronic.com.br" (sem www; vazio se o endereço for inválido). */
export function storeHost(storeUrl?: string | null): string | null {
  const raw = (storeUrl ?? "").trim();
  if (!raw) return null;
  try {
    const host = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, "");
    return host.includes(".") ? host : null;
  } catch {
    return null;
  }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// pontuação e marcas do WhatsApp (*negrito*, _itálico_, ~riscado~) que encostam no fim do link não fazem parte dele
const TRAILING = /[.,!?;:)\]*_~'"]+$/;

/** Acrescenta a etiqueta aos links da loja no texto (com ou sem https://, com ou sem www). */
export function tagStoreLinks(text: string, hosts: string[], tag: StoreLinkTag): string {
  const list = hosts.filter(Boolean);
  if (!text || !list.length || !tag.campaign) return text;
  // não pega e-mail (contato@loja), subdomínio (r.loja) nem domínio maior (loja.com.br.outro)
  const re = new RegExp(
    `(?<![\\w@.\\/-])(?:https?:\\/\\/)?(?:www\\.)?(?:${list.map(escapeRe).join("|")})(?![\\w-]|\\.[a-z])(?:[\\/?#][^\\s<>"]*)?`,
    "gi",
  );
  return text.replace(re, (match) => {
    const tail = match.match(TRAILING)?.[0] ?? "";
    const link = tail ? match.slice(0, -tail.length) : match;
    try {
      const u = new URL(/^https?:\/\//i.test(link) ? link : `https://${link}`);
      if (u.searchParams.has("utm_campaign")) return match;
      u.searchParams.set("utm_source", tag.source ?? "whatsapp");
      u.searchParams.set("utm_medium", tag.medium ?? "crm");
      u.searchParams.set("utm_campaign", tag.campaign);
      return u.toString() + tail;
    } catch {
      return match;
    }
  });
}

/** Endereços das lojas (Loja Integrada) do tenant, lidos uma vez por chamada da função. */
export function storeHostsLoader(supabase: ServiceClient): (tenantId: string) => Promise<string[]> {
  const cache = new Map<string, Promise<string[]>>();
  return (tenantId: string) => {
    let hit = cache.get(tenantId);
    if (!hit) {
      hit = (async () => {
        const { data, error } = await supabase.from("integrations").select("metadata").eq("tenant_id", tenantId).eq("type", "loja_integrada");
        if (error) return [];
        const rows = (data ?? []) as { metadata: { store_url?: string } | null }[];
        return [...new Set(rows.map((r) => storeHost(r.metadata?.store_url)).filter((h): h is string => !!h))];
      })();
      cache.set(tenantId, hit);
    }
    return hit;
  };
}
