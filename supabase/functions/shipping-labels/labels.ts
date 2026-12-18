// Etiquetas prontas para imprimir (Enviali e Melhor Envio) no formato que a tela usa. Funções puras (testadas).
import { type DaceData, meDaceData } from "./dace.ts";

export type LabelProvider = "enviali" | "melhor_envio";

export interface ReadyLabel {
  provider: LabelProvider;
  /** Enviali: id da postagem; Melhor Envio: id (uuid) do pedido no ME */
  id: string;
  integrationId: string;
  storeName: string;
  orderNumber: string | null;
  recipient: string | null;
  city: string | null;
  service: string | null;
  trackingCode: string | null;
  createdAt: string | null;
  expiresAt: string | null;
  /** false = ainda falta gerar a etiqueta na plataforma */
  canPrint: boolean;
  /** envio com Declaração de Conteúdo eletrônica (precisa da DACE colada por fora) */
  needsDace: boolean;
  /** 'label' = a DACE já vem no formato de etiqueta (ME); 'a4' = DACE em A4 que a tela recorta e reduz (Enviali) */
  daceFormat: "label" | "a4";
  /** dados da DACE resumida para a tela desenhar junto da etiqueta (ME); null = a tela lê o PDF da DACE */
  dace: DaceData | null;
  note: string | null;
  printedAt: string | null;
  printCount: number;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? v as Obj : {});
const str = (v: unknown): string | null => {
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return typeof v === "string" && v.trim() ? v.trim() : null;
};

/** Item de GET /enviali/v2/postage (só status `billed` tem PDF disponível) */
export function mapEnvialiPostage(raw: unknown, integrationId: string, storeName: string): ReadyLabel | null {
  const r = obj(raw);
  const p = obj(r.postage);
  const id = str(p.id);
  if (!id || !/^\d{1,15}$/.test(id)) return null;
  const status = str(p.status);
  const addr = obj(obj(r.recipient).address);
  const city = str(addr.city);
  const uf = str(addr.state)?.toUpperCase() ?? null;
  return {
    provider: "enviali",
    id,
    integrationId,
    storeName,
    orderNumber: str(obj(r.order).code),
    recipient: str(obj(r.recipient).name),
    city: city ? (uf ? `${city}/${uf}` : city) : null,
    service: str(p.service_name),
    trackingCode: str(p.tracking_code),
    createdAt: str(p.date_time),
    expiresAt: str(p.expires_at),
    canPrint: status === "billed",
    needsDace: true,
    daceFormat: "a4",
    dace: null,
    note: status === "billed" ? null : "O Enviali só entrega o PDF antes da postagem",
    printedAt: null,
    printCount: 0,
  };
}

/** Status do pedido no Melhor Envio que ainda podem ter a etiqueta impressa (pago e não postado) */
export const ME_PRINTABLE_STATUSES = ["released", "generated", "printed"] as const;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Item de GET /api/v2/me/orders */
export function mapMeOrder(raw: unknown, integrationId: string, storeName: string): ReadyLabel | null {
  const r = obj(raw);
  const id = str(r.id);
  if (!id || !UUID_RE.test(id)) return null;
  const status = str(r.status) ?? "";
  if (!(ME_PRINTABLE_STATUSES as readonly string[]).includes(status) || r.posted_at || r.canceled_at) return null;
  const to = obj(r.to);
  const service = obj(r.service);
  const company = str(obj(service.company).name);
  const serviceName = str(service.name);
  const tags = Array.isArray(r.tags) ? r.tags.map(obj) : [];
  // a 1ª etiqueta é o número do pedido da loja (as outras são marcas do ME, ex.: "printed")
  const orderTag = tags.map((t) => str(t.tag)).find((t) => !!t && /^#?\d{1,12}$/.test(t)) ?? null;
  const generated = !!r.generated_at || status === "generated" || status === "printed";
  const city = str(to.city);
  const uf = str(to.state_abbr)?.toUpperCase() ?? null;
  const needsDace = !!r.dce || r.non_commercial === true;
  return {
    provider: "melhor_envio",
    id,
    integrationId,
    storeName,
    orderNumber: orderTag ? orderTag.replace(/^#/, "") : null,
    recipient: str(to.name),
    city: city ? (uf ? `${city}/${uf}` : city) : null,
    service: [company, serviceName].filter(Boolean).join(" ") || null,
    trackingCode: str(r.tracking),
    createdAt: str(r.created_at),
    expiresAt: str(r.expired_at),
    canPrint: generated,
    needsDace,
    daceFormat: "label",
    dace: needsDace ? meDaceData(r) : null,
    note: generated ? null : "Gere a etiqueta no Melhor Envio antes de imprimir",
    printedAt: null,
    printCount: 0,
  };
}

/** Mais recentes primeiro; as que já podem ser impressas antes */
export function sortLabels(labels: ReadyLabel[]): ReadyLabel[] {
  return [...labels].sort((a, b) =>
    Number(b.canPrint) - Number(a.canPrint) || (Date.parse(b.createdAt ?? "") || 0) - (Date.parse(a.createdAt ?? "") || 0));
}

/** Id aceito para baixar o arquivo de cada plataforma (evita repassar lixo para a URL) */
export function isValidLabelId(provider: LabelProvider, id: string): boolean {
  return provider === "enviali" ? /^\d{1,15}$/.test(id) : UUID_RE.test(id);
}

/** O conteúdo é mesmo um PDF? */
export function looksLikePdf(bytes: Uint8Array): boolean {
  return bytes.length > 8 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // %PDF
}

/** Bucket do S3 (bucket.s3.amazonaws.com, bucket.s3.sa-east-1.amazonaws.com, s3-sa-east-1...); não aceita outros serviços da AWS */
const S3_HOST_RE = /^([a-z0-9][a-z0-9.-]*\.)?s3([.-][a-z0-9-]+)?\.amazonaws\.com$/;

/** Link do arquivo do Melhor Envio: só https em hosts do próprio ME / S3 da Amazon, porta padrão (anti-SSRF) */
export function isAllowedMeFileUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" || u.port || u.username || u.password) return false;
    const h = u.hostname.toLowerCase();
    return S3_HOST_RE.test(h) || h === "melhorenvio.com.br" || h.endsWith(".melhorenvio.com.br");
  } catch {
    return false;
  }
}

/** Erro do Enviali em português simples */
export function envialiErrorMessage(status: number, body: string): string {
  let title = "";
  try { title = String(obj(JSON.parse(body)).title ?? ""); } catch { /* corpo não é JSON */ }
  if (/InvalidPostageStatus/i.test(title)) return "Esta etiqueta já foi postada ou cancelada: o Enviali não entrega mais o PDF.";
  if (/Expired/i.test(title)) return "Esta etiqueta venceu no Enviali.";
  if (/NotFound/i.test(title) || status === 404) return "O Enviali não achou o PDF desta etiqueta.";
  if (status === 401 || status === 403) return "A Loja Integrada recusou o acesso (confira o token da loja em Integrações).";
  return `O Enviali não entregou o arquivo (erro ${status}).`;
}
