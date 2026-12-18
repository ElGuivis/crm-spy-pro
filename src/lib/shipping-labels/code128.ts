/**
 * Código de barras CODE-128C (só dígitos, em pares), usado na chave de acesso da DACE (MOC DC-e, DACE 1.2/1.3):
 * Start C (105) + 22 símbolos + dígito verificador (módulo 103, contando o 105) + Stop.
 * Devolve as larguras em módulos, alternando barra e espaço, começando por barra.
 */

// Larguras barra/espaço de cada valor 0..105 (tabela padrão do CODE-128); cada um soma 11 módulos.
const PATTERNS = [
  "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
  "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
  "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
  "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
  "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
  "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
  "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
  "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
  "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
  "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
  "114131", "311141", "411131", "211412", "211214", "211232",
] as const;
const STOP = "2331112"; // 13 módulos
const START_C = 105;

/** Valores do símbolo (Start C, pares, verificador), sem o Stop. */
export function code128cValues(digits: string): number[] {
  if (!/^\d+$/.test(digits) || digits.length % 2 !== 0) throw new RangeError("CODE-128C: só dígitos, em quantidade par");
  const values = [START_C];
  for (let i = 0; i < digits.length; i += 2) values.push(Number(digits.slice(i, i + 2)));
  let sum = START_C;
  for (let i = 1; i < values.length; i++) sum += values[i] * i;
  values.push(sum % 103);
  return values;
}

/** Larguras (em módulos) das barras e espaços, começando por barra; termina com o Stop. */
export function code128cWidths(digits: string): number[] {
  const widths: number[] = [];
  for (const v of code128cValues(digits)) for (const ch of PATTERNS[v]) widths.push(Number(ch));
  for (const ch of STOP) widths.push(Number(ch));
  return widths;
}

/** Margem clara exigida de cada lado, em módulos. */
export const CODE128_QUIET_MODULES = 10;

export const code128PatternsForTest = { PATTERNS, STOP };
