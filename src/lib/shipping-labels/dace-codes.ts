/**
 * Parte de baixo da DACE compacta: QR-Code à esquerda (com a margem clara dele); declarações legais,
 * "CHAVE DE ACESSO DC-E", CODE-128C e a chave em 11 blocos à direita.
 * Código de barras com módulo de 2 pontos de impressora de 203 dpi (~0,25 mm; o mínimo é 0,2 mm).
 */
import QRCode from "qrcode";
import { CODE128_QUIET_MODULES, code128cWidths } from "./code128";
import { keyBlocks, type DaceData } from "./dace-data";
import { BORDER, DaceDrawError, GAP, LINE, PAD, SIZE, printable, textWidth, wrap, type DaceFonts, type Op } from "./dace-text";

const LEGAL = [
  "É contribuinte de ICMS qualquer pessoa física ou jurídica, que realize, com habitualidade ou em volume que caracterize intuito comercial, operações de circulação de mercadoria ou prestações de serviços de transportes interestadual e intermunicipal e de comunicação, ainda que as operações e prestações se iniciem no exterior, conforme art. 4o da Lei Complementar no 87/96.",
  "Constitui crime contra a ordem tributária suprimir ou reduzir tributo, ou contribuição social e qualquer acessório: quando negar ou deixar de fornecer, quando obrigatório, nota fiscal ou documento equivalente, relativa a venda de mercadoria ou prestação de serviço, efetivamente realizada ou fornecê-la em desacordo com a legislação, sob pena de reclusão de dois a cinco anos, e multa, conforme inciso V do art. 1o da Lei no 8.137/90.",
];

/** 2 pontos de uma impressora térmica de 203 dpi (≈ 0,25 mm). */
export const BAR_MODULE = (2 * 72) / 203;
const MIN_MODULE = (0.2 * 72) / 25.4; // 0,2 mm (MOC DC-e, DACE 1.2)
const BAR_HEIGHT = 14.2; // 5 mm
const QR_SIDE = 45; // ~16 mm
const QR_QUIET_MODULES = 4;

function qrModules(text: string): { size: number; dark: (r: number, c: number) => boolean } {
  const qr = QRCode.create(text, { errorCorrectionLevel: "M" });
  const { size, data } = qr.modules;
  return { size, dark: (r, c) => data[r * size + c] === 1 };
}

/** Monta a parte dos códigos a partir de `y` (linha divisória de cima). Devolve onde a faixa termina. */
export function layoutCodes(data: DaceData, fonts: DaceFonts, width: number, y: number): { ops: Op[]; bottom: number; barModule: number } {
  const { regular, bold } = fonts;
  const ops: Op[] = [];

  const qr = qrModules(data.qrUrl);
  const qrModule = QR_SIDE / qr.size;
  const qrQuiet = QR_QUIET_MODULES * qrModule;
  const qrX = BORDER + qrQuiet;
  const qrY = y + qrQuiet;
  for (let r = 0; r < qr.size; r++) {
    let c = 0;
    while (c < qr.size) {
      if (!qr.dark(r, c)) { c++; continue; }
      const start = c;
      while (c < qr.size && qr.dark(r, c)) c++;
      ops.push({ kind: "rect", x: qrX + start * qrModule, y: qrY + r * qrModule, w: (c - start) * qrModule, h: qrModule });
    }
  }
  const rightX = qrX + QR_SIDE + qrQuiet;
  const rightW = width - rightX - PAD;
  let ry = y + GAP;
  const legalAscent = regular.heightAtSize(SIZE.legal, { descender: false });
  for (const [i, paragraph] of LEGAL.entries()) {
    if (i > 0) ry += 1.2;
    for (const text of wrap(printable(regular, paragraph), regular, SIZE.legal, rightW)) {
      ops.push({ kind: "text", text, x: rightX, y: ry + legalAscent, size: SIZE.legal, font: regular });
      ry += LINE.legal;
    }
  }
  ry += 1.6;

  const keyLabel = "CHAVE DE ACESSO DC-E";
  const keyLabelW = textWidth(bold, keyLabel, SIZE.keyLabel);
  ops.push({ kind: "text", text: keyLabel, x: rightX + (rightW - keyLabelW) / 2, y: ry + bold.heightAtSize(SIZE.keyLabel, { descender: false }), size: SIZE.keyLabel, font: bold });
  ry += SIZE.keyLabel + 1.4;

  const bars = code128cWidths(data.key);
  const modules = bars.reduce((a, b) => a + b, 0);
  const span = modules + 2 * CODE128_QUIET_MODULES;
  const barModule = Math.min(BAR_MODULE, rightW / span);
  if (barModule < MIN_MODULE) throw new DaceDrawError("Sem espaço para o código de barras no tamanho mínimo");
  let bx = rightX + (rightW - modules * barModule) / 2;
  for (const [i, w] of bars.entries()) {
    if (i % 2 === 0) ops.push({ kind: "rect", x: bx, y: ry, w: w * barModule, h: BAR_HEIGHT });
    bx += w * barModule;
  }
  ry += BAR_HEIGHT + 1.2;

  const digits = keyBlocks(data.key);
  const digitsW = textWidth(regular, digits, SIZE.keyDigits);
  ops.push({ kind: "text", text: digits, x: rightX + (rightW - digitsW) / 2, y: ry + regular.heightAtSize(SIZE.keyDigits, { descender: false }), size: SIZE.keyDigits, font: regular });
  ry += SIZE.keyDigits + 1;

  return { ops, bottom: Math.max(qrY + QR_SIDE + qrQuiet, ry), barModule };
}
