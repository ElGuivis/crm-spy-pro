import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { isAllowedCatalogImageUrl, isExpiredSignedUrl, MAX_CATALOG_PHOTOS, pickCatalogImages } from "./catalog-images.ts";

const A = "https://cdn.awsli.com.br/777/777259/produto/1/a.png";
const B = "https://cdn.awsli.com.br/777/777259/produto/1/b.png";
const C = "https://cdn.awsli.com.br/777/777259/produto/1/c.png";
const D = "https://cdn.awsli.com.br/777/777259/produto/1/d.png";

Deno.test("pickCatalogImages: usa image_urls na ordem escolhida", () => {
  assertEquals(pickCatalogImages({ image_urls: [B, A, C] }), [B, A, C]);
});
Deno.test("pickCatalogImages: limita a 3 fotos", () => {
  assertEquals(MAX_CATALOG_PHOTOS, 3);
  assertEquals(pickCatalogImages({ image_urls: [A, B, C, D] }), [A, B, C]);
});
Deno.test("pickCatalogImages: sem image_urls cai na image_url antiga (compatibilidade)", () => {
  assertEquals(pickCatalogImages({ image_url: A }), [A]);
  assertEquals(pickCatalogImages({ image_url: A, image_urls: [] }), [A]);
});
Deno.test("pickCatalogImages: tira repetidas, vazias, não-texto e endereços que não são https", () => {
  assertEquals(pickCatalogImages({ image_urls: [A, A, "", "  ", null, 5, "http://x.com/a.png", "javascript:alert(1)", B] }), [A, B]);
});
Deno.test("pickCatalogImages: amplia a versão reduzida da CDN da loja para o original", () => {
  assertEquals(pickCatalogImages({ image_urls: ["https://cdn.awsli.com.br/800x800/777/777259/produto/1/a.png"] }), [A]);
});
Deno.test("pickCatalogImages: sem foto nenhuma devolve lista vazia", () => {
  assertEquals(pickCatalogImages({}), []);
  assertEquals(pickCatalogImages({ image_url: null, image_urls: undefined }), []);
});

const STORAGE = "https://api.spypro.com.br";
Deno.test("isAllowedCatalogImageUrl: só CDN da LI, bucket do Bling e fotos públicas do nosso Storage", () => {
  assertEquals(isAllowedCatalogImageUrl(A), true);
  assertEquals(isAllowedCatalogImageUrl("https://orgbling.s3.amazonaws.com/x/t/abc?Expires=1"), true);
  assertEquals(isAllowedCatalogImageUrl(`${STORAGE}/storage/v1/object/public/product-images/t/bling/a.jpg`, STORAGE), true);
  assertEquals(isAllowedCatalogImageUrl(`${STORAGE}/storage/v1/render/image/public/product-images/a.jpg?width=1`, STORAGE), true);
  // endereços internos/arbitrários (o servidor baixaria: SSRF)
  for (const bad of [
    "http://supabase-gateway:8000/storage/v1/object/public/a.jpg", "https://supabase-gateway/rest/v1/", "https://172.18.0.1/x.jpg",
    "https://cdn.awsli.com.br:8443/a.png", "https://user:pw@cdn.awsli.com.br/a.png", "https://evil.com/cdn.awsli.com.br/a.png",
    "https://cdn.awsli.com.br.evil.com/a.png", `${STORAGE}/storage/v1/object/sign/chat-media/a.jpg`, `${STORAGE}/rest/v1/messages`,
  ]) assertEquals(isAllowedCatalogImageUrl(bad, STORAGE), false, bad);
  assertEquals(isAllowedCatalogImageUrl(`${STORAGE}/storage/v1/object/public/a.jpg`), false); // sem a origem do Storage
});
Deno.test("isExpiredSignedUrl: link da AWS com Expires no passado está vencido", () => {
  const now = Date.UTC(2026, 11, 16);
  assertEquals(isExpiredSignedUrl("https://orgbling.s3.amazonaws.com/a?Expires=1797300182", now), true);
  assertEquals(isExpiredSignedUrl(`https://orgbling.s3.amazonaws.com/a?Expires=${now / 1000 + 3600}`, now), false);
  assertEquals(isExpiredSignedUrl(A, now), false);
});
Deno.test("pickCatalogImages: descarta endereço fora da lista e link vencido; aceita o nosso Storage com a origem", () => {
  const own = `${STORAGE}/storage/v1/object/public/product-images/t/bling/a.jpg`;
  const expired = "https://orgbling.s3.amazonaws.com/a?Expires=1797300182";
  const now = Date.UTC(2026, 11, 16);
  assertEquals(pickCatalogImages({ image_urls: ["https://evil.com/a.png", expired, own, A] }, { storageOrigin: STORAGE, nowMs: now }), [own, A]);
  assertEquals(pickCatalogImages({ image_url: own }), []);
});
