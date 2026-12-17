import { assert, assertEquals, assertThrows } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";
import { collageLayout, collageSourceUrl, composeCollage } from "./catalog-collage.ts";
import { resampleLanczos } from "./image-resample.ts";

const photo = (w: number, h: number, color: number) => new Image(w, h).fill(color);
const near = (a: number, b: number, tol = 2) => Math.abs(a - b) <= tol;
const rgb = (img: Image, x: number, y: number) => { const [r, g, b] = img.getRGBAAt(x + 1, y + 1); return [r, g, b]; };

Deno.test("composeCollage: 3 fotos em pé (682x1024) viram 1027x1024: a 1ª no tamanho original, sem ampliar", () => {
  const c = composeCollage([photo(682, 1024, 0xff0000ff), photo(682, 1024, 0x00ff00ff), photo(1000, 1000, 0x0000ffff)]);
  assertEquals([c.width, c.height], [1027, 1024]);
  assertEquals(rgb(c, 100, 100), [255, 0, 0]);     // grande à esquerda = foto 1
  assertEquals(rgb(c, 900, 100), [0, 255, 0]);     // superior direita = foto 2
  assertEquals(rgb(c, 900, 800), [0, 0, 255]);     // inferior direita = foto 3
});

Deno.test("composeCollage: 2 fotos ficam lado a lado, cada uma do tamanho da 1ª (1370x1024)", () => {
  const c = composeCollage([photo(682, 1024, 0xff0000ff), photo(500, 900, 0x00ff00ff)]);
  assertEquals([c.width, c.height], [1370, 1024]);
  assertEquals(rgb(c, 100, 100), [255, 0, 0]);
  assertEquals(rgb(c, 1200, 100), [0, 255, 0]);
});

Deno.test("composeCollage: foto de referência maior que 1200 px só é reduzida, nunca ampliada", () => {
  const c = composeCollage([photo(1600, 2400, 0xff0000ff), photo(1600, 2400, 0x00ff00ff)]);
  assertEquals([c.width, c.height], [800 * 2 + 6, 1200]);
  const small = composeCollage([photo(300, 400, 0xff0000ff), photo(300, 400, 0x00ff00ff)]);
  assertEquals([small.width, small.height], [606, 400]); // 300x400 não foi esticada
});

Deno.test("composeCollage: foto do Bling em pé (1473x2000, reduzida a 884x1200) fica lado a lado, 1,48:1", () => {
  const c = composeCollage([photo(884, 1200, 0xff0000ff), photo(884, 1200, 0x00ff00ff)]);
  assertEquals([c.width, c.height], [1774, 1200]);
});

Deno.test("collageLayout: em pé (até 4:5) lado a lado; quadrada ou deitada, empilhada", () => {
  assertEquals(collageLayout(682 / 1024, 2), "side-by-side");
  assertEquals(collageLayout(0.8, 2), "side-by-side");
  assertEquals(collageLayout(1, 2), "stacked");
  assertEquals(collageLayout(1.5, 2), "stacked");
  assertEquals(collageLayout(0.7365, 3), "hero-left");
  assertEquals(collageLayout(1, 3), "hero-top");
});

Deno.test("composeCollage: 2 fotos quadradas ficam uma em cima da outra (antes 2:1, cada foto com 1/4 do balão)", () => {
  const c = composeCollage([photo(1000, 1000, 0xff0000ff), photo(1000, 1000, 0x00ff00ff)]);
  assertEquals([c.width, c.height], [1000, 2006]);
  assertEquals(rgb(c, 500, 500), [255, 0, 0]);
  assertEquals(rgb(c, 500, 1500), [0, 255, 0]);
  const wide = composeCollage([photo(2400, 1600, 0xff0000ff), photo(2400, 1600, 0x00ff00ff)]);
  assertEquals([wide.width, wide.height], [1200, 800 * 2 + 6]); // deitada: reduzida a 1200 px e empilhada
});

Deno.test("composeCollage: 3 fotos quadradas: a 1ª grande em cima e as outras duas embaixo", () => {
  const c = composeCollage([photo(1000, 1000, 0xff0000ff), photo(1000, 1000, 0x00ff00ff), photo(800, 800, 0x0000ffff)]);
  assertEquals([c.width, c.height], [1000, 1000 + 6 + 497]);
  assertEquals(rgb(c, 500, 500), [255, 0, 0]);
  assertEquals(rgb(c, 100, 1200), [0, 255, 0]);
  assertEquals(rgb(c, 900, 1200), [0, 0, 255]);
});

Deno.test("composeCollage: so aceita 2 ou 3 fotos", () => {
  assertThrows(() => composeCollage([photo(10, 10, 0xff)]));
  assertThrows(() => composeCollage([photo(10, 10, 0xff), photo(10, 10, 0xff), photo(10, 10, 0xff), photo(10, 10, 0xff)]));
});

Deno.test("composeCollage: o resultado codifica em JPEG de qualidade alta", async () => {
  const c = composeCollage([photo(682, 1024, 0xff0000ff), photo(682, 1024, 0x00ff00ff)]);
  const jpg = await c.encodeJPEG(95);
  assertEquals([jpg[0], jpg[1]], [0xff, 0xd8]);
});

Deno.test("resampleLanczos: cor lisa continua exatamente a mesma ao reduzir e ao ampliar", () => {
  const solid = photo(200, 300, 0x3366ccff);
  for (const [w, h] of [[100, 150], [400, 600], [37, 91]]) {
    const out = resampleLanczos(solid, 0, 0, 200, 300, w, h);
    assertEquals([out.width, out.height], [w, h]);
    assert(near(rgb(out, w >> 1, h >> 1)[0], 0x33) && near(rgb(out, w >> 1, h >> 1)[1], 0x66) && near(rgb(out, w >> 1, h >> 1)[2], 0xcc));
    assert(near(rgb(out, 0, 0)[2], 0xcc) && near(rgb(out, w - 1, h - 1)[2], 0xcc)); // bordas também (pixels repetidos)
  }
});

Deno.test("resampleLanczos: listras finas viram cinza médio ao reduzir (sem serrilhado) e mantém o preto e branco grandes", () => {
  const stripes = new Image(200, 200).fill(0xffffffff);
  for (let x = 0; x < 200; x += 2) for (let y = 0; y < 200; y++) stripes.setPixelAt(x + 1, y + 1, 0x000000ff);
  const half = resampleLanczos(stripes, 0, 0, 200, 200, 100, 100);
  const mid = rgb(half, 50, 50)[0];
  assert(mid > 100 && mid < 160, `esperava cinza médio, veio ${mid}`);
  const blocks = new Image(200, 200).fill(0xffffffff);
  for (let x = 0; x < 100; x++) for (let y = 0; y < 200; y++) blocks.setPixelAt(x + 1, y + 1, 0x000000ff);
  const small = resampleLanczos(blocks, 0, 0, 200, 200, 100, 100);
  assert(rgb(small, 10, 50)[0] < 5 && rgb(small, 90, 50)[0] > 250);
});

Deno.test("resampleLanczos: usa só o retângulo de origem pedido (recorte)", () => {
  const img = new Image(100, 100).fill(0xff0000ff);
  for (let x = 50; x < 100; x++) for (let y = 0; y < 100; y++) img.setPixelAt(x + 1, y + 1, 0x00ff00ff);
  const right = resampleLanczos(img, 50, 0, 50, 100, 25, 50);
  assertEquals(rgb(right, 12, 25), [0, 255, 0]);
});

Deno.test("resampleLanczos: transparência é achatada sobre branco", () => {
  const img = new Image(20, 20).fill(0x00000000); // totalmente transparente
  assertEquals(rgb(resampleLanczos(img, 0, 0, 20, 20, 10, 10), 5, 5), [255, 255, 255]);
});

Deno.test("collageSourceUrl: foto do nosso Storage vem reduzida pelo imgproxy; as outras ficam como estão", () => {
  assertEquals(
    collageSourceUrl("https://api.spypro.com.br/storage/v1/object/public/product-images/t1/bling/abc.jpg"),
    "https://api.spypro.com.br/storage/v1/render/image/public/product-images/t1/bling/abc.jpg?width=1200&height=1200&resize=contain&quality=95",
  );
  const li = "https://cdn.awsli.com.br/777/777259/produto/391746992/foto.jpg";
  assertEquals(collageSourceUrl(li), li);
  const withQuery = "https://api.spypro.com.br/storage/v1/object/public/product-images/a.jpg?v=2";
  assertEquals(collageSourceUrl(withQuery), withQuery);
});
