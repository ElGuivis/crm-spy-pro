/**
 * Conta da página 10x15 das etiquetas (src/lib/shipping-labels/layout.ts).
 * Rodar: deno test --no-check scripts/shipping-label-layout.test.ts
 */
import { assert, assertAlmostEquals, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  LABEL_PAGE,
  contentBoxFromPixels,
  fitToPage,
  orientPlacement,
  pixelBoxToPdfBox,
  visualSize,
  type DrawParams,
  type Size,
} from "../src/lib/shipping-labels/layout.ts";

const EPS = 1e-6;
const W = LABEL_PAGE.width;
const H = LABEL_PAGE.height;

/** Retângulo ocupado na página pelo drawPage do pdf-lib (giro anti-horário em torno de x, y, depois escala). */
function drawnRect(src: Size, p: DrawParams) {
  const rad = (p.rotate * Math.PI) / 180;
  const cos = Math.round(Math.cos(rad));
  const sin = Math.round(Math.sin(rad));
  const pts = [[0, 0], [src.width, 0], [0, src.height], [src.width, src.height]].map(([u, v]) => [
    p.x + p.scale * (u * cos - v * sin),
    p.y + p.scale * (u * sin + v * cos),
  ]);
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) };
}

function assertInsideCentered(src: Size, p: DrawParams, margin: number) {
  const r = drawnRect(src, p);
  assert(r.minX >= margin - EPS && r.maxX <= W - margin + EPS, `x fora: ${JSON.stringify(r)}`);
  assert(r.minY >= margin - EPS && r.maxY <= H - margin + EPS, `y fora: ${JSON.stringify(r)}`);
  assertAlmostEquals((r.minX + r.maxX) / 2, W / 2, 1e-6);
  assertAlmostEquals((r.minY + r.maxY) / 2, H / 2, 1e-6);
  // Escala máxima: encosta na margem em pelo menos uma direção.
  const touches = Math.abs(r.minX - margin) < 1e-6 || Math.abs(r.minY - margin) < 1e-6;
  assert(touches, "não usou a maior escala");
}

Deno.test("etiqueta 10x15 exata: escala 1 em (0,0), sem mexer", () => {
  assertEquals(fitToPage({ width: 283.465, height: 425.197 }), { scale: 1, rotate: 0, x: 0, y: 0 });
  assertEquals(fitToPage({ width: 283.6, height: 425.0 }, { margin: 0 }), { scale: 1, rotate: 0, x: 0, y: 0 });
  // Nem com rotação liberada ela é girada ou reduzida.
  assertEquals(fitToPage({ width: 283.465, height: 425.197 }, { allowRotate: true }), {
    scale: 1, rotate: 0, x: 0, y: 0,
  });
});

Deno.test("etiqueta do Melhor Envio 577.5x813: ~0.4909, largura inteira, centralizada na altura", () => {
  const src = { width: 577.5, height: 813 };
  const p = fitToPage(src, { margin: 0, allowRotate: false });
  assertEquals(p.rotate, 0);
  assertAlmostEquals(p.scale, 0.4909, 1e-4);
  assertAlmostEquals(p.x, 0, 1e-9);
  assertAlmostEquals(p.y, (H - 813 * p.scale) / 2, 1e-9);
  assertInsideCentered(src, p, 0);
  // Retrato na página retrato: mesmo liberando, não gira.
  assertEquals(fitToPage(src, { allowRotate: true }).rotate, 0);
});

Deno.test("DACE A4 recortada larga (560x380): gira 90° e fica maior, inteira dentro da margem", () => {
  const src = { width: 560, height: 380 };
  const margin = 5.67;
  const upright = fitToPage(src, { margin, allowRotate: false });
  const p = fitToPage(src, { margin, allowRotate: true });
  assertEquals(p.rotate, 90);
  assert(p.scale >= upright.scale * 1.03, `${p.scale} x ${upright.scale}`);
  assertInsideCentered(src, p, margin);
  assertInsideCentered(src, upright, margin);
});

Deno.test("só gira se ganhar pelo menos 3%", () => {
  const margin = 5.67;
  assertEquals(fitToPage({ width: 300, height: 295 }, { margin, allowRotate: true }).rotate, 0); // ~1,7%
  assertEquals(fitToPage({ width: 300, height: 290 }, { margin, allowRotate: true }).rotate, 90); // ~3,4%
  assertEquals(fitToPage({ width: 560, height: 800 }, { margin, allowRotate: true }).rotate, 0); // alta
});

Deno.test("página com /Rotate: o desenho ocupa o mesmo lugar e no sentido certo", () => {
  const src = { width: 400, height: 200 }; // deitada no arquivo, /Rotate 90 = em pé na tela
  for (const rotation of [0, 90, 180, 270, -90, 450]) {
    const visual = visualSize(src, rotation);
    const fit = fitToPage(visual, { margin: 5.67, allowRotate: true });
    const draw = orientPlacement(src, fit, rotation);
    assertInsideCentered(src, draw, 5.67);
    assertAlmostEquals(draw.scale, fit.scale, 1e-12);
  }
  // /Rotate 90 (horário na tela) = 270 anti-horário no drawPage; a borda esquerda do arquivo vai para cima.
  const fit = fitToPage(visualSize(src, 90), { margin: 0 });
  const draw = orientPlacement(src, fit, 90);
  assertEquals(draw.rotate, 270);
  assertAlmostEquals(draw.y, drawnRect(src, draw).maxY, 1e-9);
  // Sem /Rotate, devolve exatamente o fit.
  const plain = fitToPage({ width: 560, height: 380 }, { margin: 5.67, allowRotate: true });
  assertEquals(orientPlacement({ width: 560, height: 380 }, plain, 0), plain);
});

function image(width: number, height: number, fill: [number, number, number, number]) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) data.set(fill, i);
  return data;
}
function paint(data: Uint8ClampedArray, width: number, x0: number, y0: number, x1: number, y1: number, rgba: number[]) {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) data.set(rgba, (y * width + x) * 4);
}

Deno.test("contentBoxFromPixels: branco = null, bloco preto = caixa certa", () => {
  assertEquals(contentBoxFromPixels(image(40, 30, [255, 255, 255, 255]), 40, 30), null);
  assertEquals(contentBoxFromPixels(image(40, 30, [0, 0, 0, 0]), 40, 30), null); // transparente
  const img = image(40, 30, [255, 255, 255, 255]);
  paint(img, 40, 10, 5, 20, 15, [0, 0, 0, 255]);
  assertEquals(contentBoxFromPixels(img, 40, 30), { left: 10, top: 5, right: 20, bottom: 15 });
  // Cinza bem claro (240) não conta no limiar padrão (235), mas conta com limiar 250.
  paint(img, 40, 35, 25, 37, 28, [240, 240, 240, 255]);
  assertEquals(contentBoxFromPixels(img, 40, 30), { left: 10, top: 5, right: 20, bottom: 15 });
  assertEquals(contentBoxFromPixels(img, 40, 30, { threshold: 250 }), { left: 10, top: 5, right: 37, bottom: 28 });
  // Um canal escuro basta (vermelho puro).
  const red = image(10, 10, [255, 255, 255, 255]);
  paint(red, 10, 9, 9, 10, 10, [255, 0, 0, 255]);
  assertEquals(contentBoxFromPixels(red, 10, 10), { left: 9, top: 9, right: 10, bottom: 10 });
});

Deno.test("pixelBoxToPdfBox: inverte o Y, aplica a folga e respeita a página", () => {
  const canvas = { width: 900, height: 1200 }; // página 600x800 desenhada em 1,5x
  const page = { width: 600, height: 800 };
  const px = { left: 150, top: 300, right: 450, bottom: 600 };
  assertEquals(pixelBoxToPdfBox(px, canvas, page, 0), { x: 100, y: 400, width: 200, height: 200 });
  assertEquals(pixelBoxToPdfBox(px, canvas, page), { x: 96, y: 396, width: 208, height: 208 });
  // Conteúdo no topo: a folga não passa da borda de cima.
  const top = pixelBoxToPdfBox({ left: 0, top: 0, right: 900, bottom: 300 }, canvas, page, 4);
  assertEquals(top, { x: 0, y: 596, width: 600, height: 204 });
  assertEquals(pixelBoxToPdfBox({ left: 0, top: 0, right: 900, bottom: 1200 }, canvas, page, 4), {
    x: 0, y: 0, width: 600, height: 800,
  });
});
