import { hdImageUrl } from "./product-images.ts";

/** Quantas fotos de um mesmo produto podem ir numa só remessa do catálogo. */
export const MAX_CATALOG_PHOTOS = 3;

/**
 * De onde a função aceita fotos (16/12/2026). As URLs vêm do navegador e a função as BAIXA (colagem) ou as repassa à
 * Evolution, que também baixa: sem esta lista, qualquer usuário logado faria o servidor buscar endereços internos da
 * VPS (http://supabase-gateway, IPs da rede do Docker). Só https, sem usuário/senha nem porta, e só:
 *  - CDN da Loja Integrada (cdn.awsli.com.br);
 *  - bucket do Bling na AWS (orgbling.s3.amazonaws.com; links assinados, vencem);
 *  - fotos públicas do NOSSO Storage (origem de SUPABASE_URL, caminho /storage/v1/object|render/image/public/).
 */
const CATALOG_IMAGE_HOSTS = new Set(["cdn.awsli.com.br", "orgbling.s3.amazonaws.com"]);
const STORAGE_PUBLIC_PATH = /^\/storage\/v1\/(object|render\/image)\/public\//;

export function isAllowedCatalogImageUrl(raw: string, storageOrigin?: string | null): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  if (CATALOG_IMAGE_HOSTS.has(host)) return true;
  if (!storageOrigin) return false;
  let storage: URL;
  try { storage = new URL(storageOrigin); } catch { return false; }
  return storage.protocol === "https:" && host === storage.hostname.toLowerCase() && STORAGE_PUBLIC_PATH.test(u.pathname);
}

/**
 * Link assinado que já venceu (o `imagem_url` do Bling é um link da AWS com `Expires=<segundos>`): a Evolution recebe 403
 * ao baixar e o envio falhava em toda tentativa (log 09–15/12/2026: o mesmo link recusado dezenas de vezes).
 */
export function isExpiredSignedUrl(raw: string, nowMs = Date.now()): boolean {
  let u: URL;
  try { u = new URL(raw); } catch { return false; }
  const exp = Number(u.searchParams.get("Expires"));
  return Number.isFinite(exp) && exp > 0 && exp * 1000 <= nowMs;
}

/**
 * Fotos que serão enviadas de um produto: `image_urls` (na ordem escolhida) ou, se não vier, a `image_url` antiga.
 * Só endereços permitidos (acima), no máximo 3, sem repetidas, cada uma na melhor qualidade (original da CDN),
 * sem links assinados vencidos.
 */
export function pickCatalogImages(
  product: { image_url?: string | null; image_urls?: unknown },
  opts: { storageOrigin?: string | null; nowMs?: number } = {},
): string[] {
  const raw: unknown[] = Array.isArray(product.image_urls) && product.image_urls.length ? product.image_urls : [product.image_url];
  const out: string[] = [];
  for (const u of raw) {
    if (typeof u !== "string") continue;
    const url = hdImageUrl(u.trim()) ?? u.trim();
    if (!url || /\s/.test(url) || out.includes(url)) continue;
    if (!isAllowedCatalogImageUrl(url, opts.storageOrigin) || isExpiredSignedUrl(url, opts.nowMs)) continue;
    out.push(url);
    if (out.length >= MAX_CATALOG_PHOTOS) break;
  }
  return out;
}
