import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import { encodeBase64 } from "https://deno.land/std@0.224.0/encoding/base64.ts";
import { resampleLanczos } from "./image-resample.ts";
import { isAllowedCatalogImageUrl } from "./catalog-images.ts";

/**
 * Colagem das fotos de um produto numa única imagem (a Evolution API 2.3 não manda álbum do WhatsApp: uma mídia por mensagem).
 * Prioridade: NÃO perder definição. A 1ª foto entra no tamanho original (sem ampliar nem recortar); as demais só são reduzidas,
 * com Lanczos, e só recortadas o mínimo para caber na célula.
 *
 * Formato (16/12/2026): o balão do WhatsApp tem largura fixa no celular e mostra a imagem inteira, então quanto mais a
 * colagem foge do quadrado/retrato (4:5), menor cada foto aparece. Foto em pé (largura/altura ≤ 0,8, o caso das duas lojas:
 * 682x1024 na LI, 1473x2000 no Bling) fica lado a lado; foto quadrada ou deitada vai EMPILHADA (lado a lado dava uma faixa
 * 2:1 com cada foto em 1/4 da área do balão).
 *  - 2 fotos em pé: lado a lado (ex.: 884x1200 cada → 1774x1200, 1,48:1).
 *  - 2 fotos quadradas/deitadas: uma em cima da outra (1000x1000 → 1000x2006).
 *  - 3 fotos em pé: a 1ª grande à esquerda e as outras duas empilhadas à direita, como o álbum do WhatsApp (≈1,1:1).
 *  - 3 fotos quadradas/deitadas: a 1ª grande em cima e as outras duas lado a lado embaixo (≈1:1,5).
 */
export const COLLAGE_MAX_SOURCE_PIXELS = 12_000_000; // acima disso não decodifica (limite de memória da função)
export const COLLAGE_MAX_SOURCE_BYTES = 8_000_000;
export const COLLAGE_JPEG_QUALITY = 95;
/** largura/altura da 1ª foto até onde as fotos ficam lado a lado (acima disso, empilhadas) */
export const COLLAGE_PORTRAIT_MAX_ASPECT = 0.8;
const GAP = 6;
const MAX_SIDE = 1200; // lado maior da foto de referência (nunca amplia)

/** Preenche a célula w x h com a foto, recortando o mínimo (um pouco acima do centro, onde costuma estar a peça). */
function fillCell(img: Image, w: number, h: number): Image {
  const cellAspect = w / h, imgAspect = img.width / img.height;
  let sw = img.width, sh = img.height;
  if (imgAspect > cellAspect) sw = Math.round(img.height * cellAspect); // foto mais larga que a célula: corta dos lados
  else sh = Math.round(img.width / cellAspect); // mais alta: corta em cima/embaixo
  const sx = Math.floor((img.width - sw) / 2);
  const sy = Math.max(0, Math.min(img.height - sh, Math.floor((img.height - sh) * 0.35)));
  if (sw === w && sh === h && img.width === w && img.height === h) return img;
  return resampleLanczos(img, sx, sy, sw, sh, w, h);
}

export type CollageLayout = "side-by-side" | "stacked" | "hero-left" | "hero-top";

/** Arranjo da colagem pela proporção (largura/altura) da 1ª foto e pela quantidade de fotos. */
export function collageLayout(refAspect: number, count: 2 | 3): CollageLayout {
  const portrait = refAspect <= COLLAGE_PORTRAIT_MAX_ASPECT;
  if (count === 2) return portrait ? "side-by-side" : "stacked";
  return portrait ? "hero-left" : "hero-top";
}

/** Monta a colagem de 2 ou 3 imagens já decodificadas. */
export function composeCollage(imgs: Image[]): Image {
  if (imgs.length !== 2 && imgs.length !== 3) throw new Error(`colagem precisa de 2 ou 3 fotos, recebeu ${imgs.length}`);
  const ref = imgs[0];
  const k = Math.min(1, MAX_SIDE / Math.max(ref.width, ref.height)); // só reduz, nunca amplia
  const rw = Math.round(ref.width * k), rh = Math.round(ref.height * k);
  const layout = collageLayout(rw / rh, imgs.length as 2 | 3);

  if (layout === "side-by-side" || layout === "stacked") {
    const across = layout === "side-by-side";
    const canvas = new Image(across ? rw * 2 + GAP : rw, across ? rh : rh * 2 + GAP).fill(0xffffffff);
    canvas.composite(fillCell(imgs[0], rw, rh), 0, 0);
    canvas.composite(fillCell(imgs[1], rw, rh), across ? rw + GAP : 0, across ? 0 : rh + GAP);
    return canvas;
  }
  if (layout === "hero-left") {
    const ch = Math.floor((rh - GAP) / 2);
    const cw = Math.round(ch * (rw / rh)); // mesma proporção da foto grande
    const canvas = new Image(rw + GAP + cw, rh).fill(0xffffffff);
    canvas.composite(fillCell(imgs[0], rw, rh), 0, 0);
    canvas.composite(fillCell(imgs[1], cw, ch), rw + GAP, 0);
    canvas.composite(fillCell(imgs[2], cw, ch), rw + GAP, ch + GAP);
    return canvas;
  }
  const cw = Math.floor((rw - GAP) / 2);
  const ch = Math.round(cw * (rh / rw));
  const canvas = new Image(rw, rh + GAP + ch).fill(0xffffffff);
  canvas.composite(fillCell(imgs[0], rw, rh), 0, 0);
  canvas.composite(fillCell(imgs[1], cw, ch), 0, rh + GAP);
  canvas.composite(fillCell(imgs[2], cw, ch), rw - cw, rh + GAP);
  return canvas;
}

/**
 * Foto do nosso Storage (as do Bling, copiadas em até 2000 px): pede ao imgproxy do servidor a versão já reduzida para
 * MAX_SIDE (o imgproxy não amplia foto menor). Decodificar e reduzir a original em JavaScript gastava ~2,4 s de CPU por
 * produto e o runtime cancelava o envio ("CPU time hard limit", 04/12/2026); assim fica em ~0,7 s, com a mesma imagem final.
 */
export function collageSourceUrl(url: string): string {
  const m = url.match(/^(https:\/\/[^/?#]+)\/storage\/v1\/object\/public\/([^?#]+)$/i);
  return m ? `${m[1]}/storage/v1/render/image/public/${m[2]}?width=${MAX_SIDE}&height=${MAX_SIDE}&resize=contain&quality=95` : url;
}

/** Baixa sem seguir redirecionamento para fora dos endereços permitidos (no máximo 2 saltos). */
async function safeFetch(url: string, storageOrigin: string | null | undefined): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 3; hop++) {
    if (!isAllowedCatalogImageUrl(current, storageOrigin)) throw new Error("endereço de foto não permitido");
    const res = await fetch(current, { signal: AbortSignal.timeout(10_000), redirect: "manual" });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!location) return res;
    await res.body?.cancel();
    current = new URL(location, current).toString();
  }
  throw new Error("redirecionamentos demais na foto");
}

async function fetchPhoto(url: string, storageOrigin: string | null | undefined): Promise<Response> {
  const reduced = collageSourceUrl(url);
  if (reduced !== url) {
    const res = await safeFetch(reduced, storageOrigin).catch(() => null);
    if (res?.ok) return res;
    await res?.body?.cancel(); // sem a versão reduzida: tenta a original
  }
  return safeFetch(url, storageOrigin);
}

async function load(url: string, storageOrigin: string | null | undefined): Promise<Image> {
  const res = await fetchPhoto(url, storageOrigin);
  if (!res.ok) { await res.body?.cancel(); throw new Error(`foto indisponível (HTTP ${res.status})`); }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > COLLAGE_MAX_SOURCE_BYTES) throw new Error("foto grande demais para a colagem");
  const img = await Image.decode(bytes);
  if (img.width * img.height > COLLAGE_MAX_SOURCE_PIXELS) throw new Error("foto com resolução alta demais para a colagem");
  return img;
}

/**
 * Baixa as fotos e devolve a colagem em JPEG. Lança erro se qualquer foto falhar.
 * `storageOrigin` = SUPABASE_URL (fotos do nosso Storage); os demais endereços seguem `isAllowedCatalogImageUrl`.
 */
export async function buildCollageJpeg(urls: string[], storageOrigin?: string | null): Promise<Uint8Array> {
  const imgs = await Promise.all(urls.map((u) => load(u, storageOrigin)));
  return await composeCollage(imgs).encodeJPEG(COLLAGE_JPEG_QUALITY);
}

/** A colagem em base64, pronta para o sendMedia. */
export async function buildCollageBase64(urls: string[], storageOrigin?: string | null): Promise<string> {
  return encodeBase64(await buildCollageJpeg(urls, storageOrigin));
}
