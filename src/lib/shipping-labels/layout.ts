/**
 * Matemática da página de etiqueta 10x15 (sem dependências; testes em scripts/shipping-label-layout.test.ts).
 * Coordenadas em pontos PDF, origem embaixo à esquerda, como no pdf-lib.
 */

/** 10 x 15 cm em pontos (retrato). */
export const LABEL_PAGE = { width: 283.465, height: 425.197 } as const;

export interface Size { width: number; height: number }
export interface Box extends Size { x: number; y: number }

/** Parâmetros de `page.drawPage(embedded, { x, y, xScale: scale, yScale: scale, rotate: degrees(rotate) })`. */
export interface Placement { scale: number; rotate: 0 | 90; x: number; y: number }

/** Igual a Placement, mas com qualquer quarto de volta (página de origem com /Rotate). */
export interface DrawParams { scale: number; rotate: 0 | 90 | 180 | 270; x: number; y: number }

/** Caixa em pixels, origem em cima; right/bottom são a borda do último pixel (exclusivos). */
export interface PixelBox { left: number; top: number; right: number; bottom: number }

export interface FitOptions { page?: Size; margin?: number; allowRotate?: boolean }

const SAME_SIZE_TOLERANCE = 0.5;
const ROTATE_MIN_GAIN = 1.03; // só gira se a escala ficar pelo menos 3% maior
const DEFAULT_THRESHOLD = 235;

function assertPositive(size: Size, what: string): void {
  if (!(size.width > 0 && size.height > 0)) throw new RangeError(`${what}: tamanho inválido`);
}

/**
 * Maior escala que cabe na página (com margem), centralizada. Com allowRotate, gira 90° (sentido
 * anti-horário, como o pdf-lib) só se a escala ganhar 3%. Página do mesmo tamanho e sem margem: escala 1.
 */
export function fitToPage(src: Size, opts: FitOptions = {}): Placement {
  const page = opts.page ?? LABEL_PAGE;
  const margin = Math.max(0, opts.margin ?? 0);
  assertPositive(src, "origem");
  assertPositive(page, "página");
  if (
    margin === 0 &&
    Math.abs(src.width - page.width) <= SAME_SIZE_TOLERANCE &&
    Math.abs(src.height - page.height) <= SAME_SIZE_TOLERANCE
  ) {
    return { scale: 1, rotate: 0, x: 0, y: 0 };
  }
  const availW = page.width - 2 * margin;
  const availH = page.height - 2 * margin;
  if (availW <= 0 || availH <= 0) throw new RangeError("Margem maior que a página");

  const upright = Math.min(availW / src.width, availH / src.height);
  const turned = opts.allowRotate ? Math.min(availW / src.height, availH / src.width) : 0;
  const rotate: 0 | 90 = turned >= upright * ROTATE_MIN_GAIN ? 90 : 0;
  const scale = rotate === 90 ? turned : upright;
  const drawnW = (rotate === 90 ? src.height : src.width) * scale;
  const drawnH = (rotate === 90 ? src.width : src.height) * scale;
  const left = margin + (availW - drawnW) / 2;
  const bottom = margin + (availH - drawnH) / 2;
  // Girado 90° em torno de (x, y), o conteúdo fica à ESQUERDA de x: x é a borda direita da área desenhada.
  return rotate === 90 ? { scale, rotate, x: left + drawnW, y: bottom } : { scale, rotate, x: left, y: bottom };
}

/** Área ocupada na página por um Placement aplicado a `src`. */
export function placedBox(src: Size, p: Placement): Box {
  const width = (p.rotate === 90 ? src.height : src.width) * p.scale;
  const height = (p.rotate === 90 ? src.width : src.height) * p.scale;
  return { x: p.rotate === 90 ? p.x - width : p.x, y: p.y, width, height };
}

/** /Rotate do PDF (sentido horário, múltiplo de 90) normalizado para 0/90/180/270. */
export function normalizeRotation(deg: number): 0 | 90 | 180 | 270 {
  return ((((Math.round(deg / 90) * 90) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
}

/** Tamanho como aparece na tela: com /Rotate 90 ou 270, largura e altura se trocam. */
export function visualSize(src: Size, pageRotation: number): Size {
  return normalizeRotation(pageRotation) % 180 === 0 ? src : { width: src.height, height: src.width };
}

/**
 * Página de origem com /Rotate: `fit` foi calculado sobre o tamanho VISÍVEL (visualSize); `src` é o
 * tamanho sem girar. Devolve o drawPage equivalente (o conteúdo aparece como no leitor de PDF).
 */
export function orientPlacement(src: Size, fit: Placement, pageRotation: number): DrawParams {
  const turn = normalizeRotation(pageRotation);
  const visual = visualSize(src, turn);
  const box = placedBox(visual, fit);
  const rotate = ((((fit.rotate - turn) % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const w = src.width * fit.scale;
  const h = src.height * fit.scale;
  // Ponto (x, y) de cada giro anti-horário para o desenho ocupar exatamente `box`.
  const origin: Record<0 | 90 | 180 | 270, [number, number]> = {
    0: [box.x, box.y],
    90: [box.x + h, box.y],
    180: [box.x + w, box.y + h],
    270: [box.x, box.y + w],
  };
  const [x, y] = origin[rotate];
  return { scale: fit.scale, rotate, x, y };
}

/** Caixa dos pixels "não brancos" (algum canal < threshold e alfa > 0). null = tudo branco. */
export function contentBoxFromPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { threshold?: number } = {},
): PixelBox | null {
  const threshold = opts.threshold ?? DEFAULT_THRESHOLD;
  let left = width;
  let right = -1;
  let top = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    let rowLeft = -1;
    let rowRight = -1;
    for (let x = 0; x < width; x++) {
      const i = row + x * 4;
      if (rgba[i + 3] === 0) continue;
      if (rgba[i] < threshold || rgba[i + 1] < threshold || rgba[i + 2] < threshold) {
        if (rowLeft < 0) rowLeft = x;
        rowRight = x;
      }
    }
    if (rowLeft < 0) continue;
    if (top < 0) top = y;
    bottom = y;
    left = Math.min(left, rowLeft);
    right = Math.max(right, rowRight);
  }
  if (top < 0) return null;
  return { left, top, right: right + 1, bottom: bottom + 1 };
}

/**
 * Converte a caixa em pixels (origem em cima) para pontos PDF (origem embaixo), com folga de `padPt`
 * em volta, sem passar dos limites da página. `canvasSize` = tamanho do desenho em pixels.
 */
export function pixelBoxToPdfBox(px: PixelBox, canvasSize: Size, pageSize: Size, padPt = 4): Box {
  const sx = pageSize.width / canvasSize.width;
  const sy = pageSize.height / canvasSize.height;
  const left = Math.max(0, px.left * sx - padPt);
  const right = Math.min(pageSize.width, px.right * sx + padPt);
  const top = Math.min(pageSize.height, pageSize.height - px.top * sy + padPt);
  const bottom = Math.max(0, pageSize.height - px.bottom * sy - padPt);
  return { x: left, y: bottom, width: Math.max(0, right - left), height: Math.max(0, top - bottom) };
}

/**
 * Etiqueta na parte de cima da folha (acima da DACE): maior escala que cabe em `region`, sem passar de
 * `maxScale` (o tamanho que ela teria sozinha na folha), centralizada na largura e encostada no topo.
 */
export function placeInRegion(src: Size, region: Box, maxScale: number): Placement {
  assertPositive(src, "origem");
  assertPositive(region, "área");
  const scale = Math.min(region.width / src.width, region.height / src.height, maxScale > 0 ? maxScale : Infinity);
  const width = src.width * scale;
  const height = src.height * scale;
  return { scale, rotate: 0, x: region.x + (region.width - width) / 2, y: region.y + region.height - height };
}
