/**
 * Aba "Origem das vendas" do dashboard (RPC `get_sales_origin`, migration 20261203000001).
 * A Loja Integrada guarda no pedido só `utm_campaign`; as automações marcam os links em
 * `supabase/functions/_shared/store-link-utm.ts` e o lojista gera os dele no `TaggedLinkBuilder`.
 */
export type OriginEvidence = "cupom" | "link" | "mensagem" | "ga4" | "cupom_loja" | "nenhum";

export interface OriginChannelRow { channel: string; orders: number; revenue: number; certain: number }

export interface OriginOrder {
  number: string; at: string; revenue: number; first_name: string | null;
  channel: string; evidence: OriginEvidence; utm: string | null; coupon: string | null; coupon_origin: string | null;
  google_campaign: string | null; touch_channel: string | null; touch_via: string | null; touch_at: string | null;
  /** Origem da visita da compra no GA4 (cron ga4-order-sources); nulo = o GA4 não registrou a compra (ainda). */
  ga4_source: string | null; ga4_medium: string | null; ga4_first_source: string | null; ga4_first_medium: string | null;
}

export type OriginConfidence = "certa" | "provavel" | "desconhecida";
export interface OriginTotals { orders: number; revenue: number }

export interface SalesOriginReport {
  days: number; since: string; store_url: string | null;
  confidence: Record<OriginConfidence, OriginTotals>;
  first_tagged_at: string | null; untagged_before_first: number; ga4_updated_at: string | null;
  orders_total: number; revenue_total: number;
  channels: OriginChannelRow[]; orders: OriginOrder[];
}

const num = (v: unknown): number => (typeof v === "number" ? v : Number(v ?? 0) || 0);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const EVIDENCES: OriginEvidence[] = ["cupom", "link", "mensagem", "ga4", "cupom_loja", "nenhum"];
const totals = (v: unknown): OriginTotals => ({ orders: num(rec(v).orders), revenue: num(rec(v).revenue) });

export function parseSalesOrigin(raw: unknown): SalesOriginReport {
  const r = rec(raw);
  return {
    days: num(r.days), since: str(r.since) ?? "", store_url: str(r.store_url),
    confidence: {
      certa: totals(rec(r.confidence).certa), provavel: totals(rec(r.confidence).provavel), desconhecida: totals(rec(r.confidence).desconhecida),
    },
    first_tagged_at: str(r.first_tagged_at), untagged_before_first: num(r.untagged_before_first), ga4_updated_at: str(r.ga4_updated_at),
    orders_total: num(r.orders_total), revenue_total: num(r.revenue_total),
    channels: list(r.channels).map((c) => {
      const x = rec(c);
      return { channel: str(x.channel) ?? "sem_rastro", orders: num(x.orders), revenue: num(x.revenue), certain: num(x.certain) };
    }),
    orders: list(r.orders).map((o) => {
      const x = rec(o);
      const ev = str(x.evidence) as OriginEvidence | null;
      return {
        number: String(x.number ?? ""), at: str(x.at) ?? "", revenue: num(x.revenue), first_name: str(x.first_name),
        channel: str(x.channel) ?? "sem_rastro", evidence: ev && EVIDENCES.includes(ev) ? ev : "nenhum",
        utm: str(x.utm), coupon: str(x.coupon), coupon_origin: str(x.coupon_origin), google_campaign: str(x.google_campaign),
        touch_channel: str(x.touch_channel), touch_via: str(x.touch_via), touch_at: str(x.touch_at),
        ga4_source: str(x.ga4_source), ga4_medium: str(x.ga4_medium), ga4_first_source: str(x.ga4_first_source), ga4_first_medium: str(x.ga4_first_medium),
      };
    }),
  };
}

/** Nome do canal como o lojista entende. */
export const CHANNEL_LABEL: Record<string, string> = {
  google_ads: "Google Ads",
  google_shopping: "Google Shopping (produto)",
  google_perfil: "Perfil da empresa no Google",
  busca_gratis: "Busca grátis no Google",
  aniversario: "Aniversário",
  cashback: "Cashback",
  reativacao: "Reativação",
  recuperacao: "Recuperação de carrinho (CRM)",
  loja_automatica: "E-mail automático da loja",
  email: "E-mail marketing",
  disparo: "Disparo de WhatsApp",
  fidelidade: "Fidelidade",
  instagram: "Instagram",
  whatsapp_link: "Link no WhatsApp",
  rede_social: "Rede social",
  outro_site: "Outro site",
  atendimento: "Conversa no WhatsApp",
  outro_link: "Outro link",
  cupom_loja: "Cupom da loja",
  sem_rastro: "Sem rastro",
};
export const channelLabel = (c: string | null | undefined): string => (c ? CHANNEL_LABEL[c] ?? c : "");

const daysBetween = (from: string, to: string): number => Math.max(0, Math.round((new Date(to).getTime() - new Date(from).getTime()) / 86_400_000));
const daysText = (n: number): string => (n === 0 ? "no mesmo dia" : n === 1 ? "1 dia antes" : `${n} dias antes`);

const TOUCH_TEXT: Record<string, string> = {
  aniversario: "Recebeu a mensagem de aniversário", cashback: "Recebeu a mensagem de cashback",
  reativacao: "Recebeu a mensagem de reativação", recuperacao: "Recebeu a mensagem de carrinho abandonado",
  email: "Recebeu um e-mail marketing", disparo: "Recebeu um disparo de WhatsApp", atendimento: "Conversou com a loja no WhatsApp",
};
const COUPON_FROM: Record<string, string> = {
  aniversario: "do aniversário", cashback: "do cashback", reativacao: "da reativação",
  recuperacao: "da recuperação de carrinho", email: "do e-mail marketing", fidelidade: "da fidelidade",
};
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** "google" + "cpc" -> "anúncio do Google"; "google" + "organic" -> "busca grátis no Google". */
function ga4Where(source: string | null, medium: string | null): string {
  const s = (source ?? "").toLowerCase(), m = (medium ?? "").toLowerCase();
  if (!s) return "origem desconhecida";
  if (s === "(direct)") return "acesso direto (endereço digitado, favorito ou app)";
  if (s.includes("google") && ["cpc", "ppc", "paid"].includes(m)) return "um anúncio do Google";
  if (m === "organic") return `busca grátis no ${cap(source ?? "")}`;
  return m && m !== "(none)" ? `${source} (${medium})` : `${source}`;
}
const ga4Text = (o: OriginOrder): string => {
  const where = `O Google Analytics registrou a compra numa visita vinda de ${ga4Where(o.ga4_source, o.ga4_medium)}`;
  const first = o.ga4_first_source ? ga4Where(o.ga4_first_source, o.ga4_first_medium) : null;
  return first && first !== ga4Where(o.ga4_source, o.ga4_medium) ? `${where} (a 1ª visita da pessoa veio de ${first})` : where;
};

const touchText = (o: OriginOrder): string =>
  `${TOUCH_TEXT[o.touch_channel ?? ""] ?? "Recebeu mensagem nossa"} ${o.touch_at ? daysText(daysBetween(o.touch_at, o.at)) : "antes"}`;

/** "Como sabemos": a prova usada para dar o canal ao pedido. */
export function evidenceText(o: OriginOrder): string {
  switch (o.evidence) {
    case "cupom": return `Usou o cupom ${o.coupon} ${COUPON_FROM[o.channel] ?? "enviado pelo CRM"}`;
    case "link":
      if (o.channel === "google_ads") return `Clicou no anúncio da campanha ${o.google_campaign ?? o.utm}`;
      if (o.channel === "google_shopping") return "Clicou num produto da loja mostrado pelo Google";
      return `Entrou pelo link marcado ${o.utm}`;
    case "mensagem": return `${touchText(o)}, sem usar link marcado nem cupom`;
    case "ga4": return ga4Text(o);
    case "cupom_loja": return `Usou o cupom ${o.coupon}, que não foi enviado pelo CRM`;
    default:
      return o.ga4_source === "(direct)"
        ? "O pedido não traz etiqueta nem cupom; o Google Analytics viu um acesso direto (endereço digitado, favorito ou app)"
        : "O pedido não traz etiqueta nem cupom";
  }
}

/** Contato nosso que também aconteceu antes da compra, quando o canal dado foi outro. */
export function alsoText(o: OriginOrder): string | null {
  if (!o.touch_channel || o.touch_channel === o.channel || o.evidence === "mensagem") return null;
  return `Antes: ${touchText(o).charAt(0).toLowerCase()}${touchText(o).slice(1)}`;
}

export const isCertain = (e: OriginEvidence): boolean => e === "cupom" || e === "link";

/** Onde o lojista posta o link; o valor vira o `utm_campaign` gravado no pedido. */
export const LINK_PLACES = [
  { value: "instagram-bio", label: "Bio do Instagram", source: "instagram", medium: "social" },
  { value: "instagram-stories", label: "Stories do Instagram", source: "instagram", medium: "social" },
  { value: "instagram-direct", label: "Direct do Instagram", source: "instagram", medium: "social" },
  { value: "whatsapp-status", label: "Status do WhatsApp", source: "whatsapp", medium: "social" },
  { value: "whatsapp-atendimento", label: "Conversa de atendimento no WhatsApp", source: "whatsapp", medium: "atendimento" },
  { value: "whatsapp-grupo", label: "Grupo de WhatsApp", source: "whatsapp", medium: "social" },
  { value: "google-perfil-empresa", label: "Perfil da empresa no Google", source: "google", medium: "perfil" },
] as const;

/** "Promoção de Natal!" -> "promocao-de-natal" (igual ao `utm_slug` do banco). */
export function utmSlug(name: string): string {
  return name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
}

/** Link da loja com a etiqueta. `page` vazio = página inicial; outro domínio = null (a etiqueta só vale na loja). */
export function buildTaggedLink(storeUrl: string, page: string, tag: { campaign: string; source: string; medium: string }): string | null {
  try {
    const base = new URL(/^https?:\/\//i.test(storeUrl) ? storeUrl : `https://${storeUrl}`);
    const raw = page.trim();
    const u = raw ? new URL(/^https?:\/\//i.test(raw) ? raw : raw.startsWith("/") ? `${base.origin}${raw}` : `https://${raw}`) : new URL(base.origin + "/");
    const host = (h: string) => h.toLowerCase().replace(/^www\./, "");
    if (host(u.hostname) !== host(base.hostname)) return null;
    u.searchParams.set("utm_source", tag.source);
    u.searchParams.set("utm_medium", tag.medium);
    u.searchParams.set("utm_campaign", tag.campaign);
    return u.toString();
  } catch {
    return null;
  }
}
