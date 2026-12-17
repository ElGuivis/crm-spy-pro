/**
 * Normalização das facetas do catálogo (tipo, tamanho, cor e busca), sem React (16/12/2026).
 * Regras tiradas dos dados reais (Bling e Loja Integrada da Outback e da Use Chronic):
 *  - tipo = 1ª palavra do nome, sem caixa/acento/plural ("CAMISETAS" = "Camiseta");
 *  - tamanho: "u"/"Único"/"UN" = Único, "38-39" = "38/39"; grade sem nome ("Preto:GG", "Crown Of Thorns:G",
 *    o lojista cadastrou a cor como nome da grade) ainda vale como tamanho;
 *  - cor = família em português: "Gray" = Cinza, "Blue Zodiac" = Azul, "Verm" = Vermelho; produto de uma cor só
 *    usa a cor escrita no nome ("... - Azul Marinho"), que é a que o lojista escolheu.
 * Testes: scripts/catalog-filters.test.ts.
 */

/** minúsculas e sem acento, para busca e comparação */
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

const cap = (w: string) => (w ? w.charAt(0).toLocaleUpperCase("pt-BR") + w.slice(1).toLocaleLowerCase("pt-BR") : "");
/** "AZUL marinho" -> "Azul Marinho" */
export const titleCase = (s: string) => s.trim().split(/\s+/).map(cap).join(" ");

/** plural simples ("camisetas" -> "camiseta"); só para chave, nunca para rótulo ("Óculos" vira "oculo") */
export const singularKey = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

// ---------------- tipo ----------------

/** Tipo do produto = primeira palavra do nome ("Camiseta", "Boné"...). */
export function productType(name: string): string {
  return cap(name.trim().split(/\s+/)[0] ?? "");
}
/** chave de comparação do tipo: "Camisetas", "CAMISETA" e "camiseta" são o mesmo tipo */
export const typeKey = (label: string) => singularKey(fold(label));

// ---------------- tamanho ----------------

const SIZE_ALIASES: Record<string, string> = {
  U: "UNICO", UN: "UNICO", UNI: "UNICO", UNICA: "UNICO", TU: "UNICO", TAMANHOUNICO: "UNICO", UNIQUE: "UNICO", ONESIZE: "UNICO",
};
/** "g " -> "G", "Único"/"U"/"UN" -> "UNICO", "38 - 39" -> "38/39" */
export function sizeKey(raw: string): string {
  const k = fold(raw).toUpperCase().replace(/\s+/g, "").replace(/^(\d{1,2})[-_](\d{1,2})$/, "$1/$2");
  return SIZE_ALIASES[k] ?? k;
}
export const sizeLabel = (raw: string) => {
  const k = sizeKey(raw);
  return k === "UNICO" ? "Único" : k;
};
const SIZE_RE = /^(RN|PP|P|M|G|GG|XG|EXG|XGG|EGG|XXG|XS|S|L|XL|XXL|XXXL|[GX][1-6]|[1-6]X?G|UNICO|\d{1,2}(\/\d{1,2})?)$/;
/** valor com cara de tamanho (para grade sem nome reconhecido) */
export const looksLikeSize = (raw: string) => SIZE_RE.test(sizeKey(raw));

const SIZE_ORDER = [
  "RN", "XS", "PP", "S", "P", "M", "L", "G", "XL", "GG", "XG", "EXG", "XXL", "XGG", "EGG", "XXG", "XXXL",
  "G1", "G2", "G3", "G4", "G5", "1XG", "2XG", "3XG", "X1", "X2", "X3", "X4", "X5", "UNICO",
];
/** Ordem de grade: PP, P, M, G, GG... depois numéricos (36, 38, 40/41) e o resto em ordem alfabética. */
export function compareSizes(a: string, b: string): number {
  const ia = SIZE_ORDER.indexOf(sizeKey(a)), ib = SIZE_ORDER.indexOf(sizeKey(b));
  if (ia >= 0 || ib >= 0) return ia < 0 ? 1 : ib < 0 ? -1 : ia - ib;
  const na = parseFloat(a), nb = parseFloat(b);
  if (!isNaN(na) || !isNaN(nb)) return isNaN(na) ? 1 : isNaN(nb) ? -1 : na - nb;
  return a.localeCompare(b, "pt-BR");
}

// ---------------- atributos da variação ----------------

const COLOR_KEYS = new Set(["cor", "cores", "color", "colour"]);
const SIZE_KEYS = new Set(["tamanho", "tamanhos", "tam", "size", "numeracao", "numero", "num"]);

/** Tamanho e cor de uma variação. Grade com nome desconhecido e valor de tamanho ("Preto": "GG") = cor + tamanho. */
export function variantAttrs(attrs: Record<string, string>): { size?: string; color?: string } {
  let size: string | undefined, color: string | undefined;
  for (const [k, v] of Object.entries(attrs)) {
    const fk = fold(k);
    if (!size && SIZE_KEYS.has(fk) && v.trim()) size = v.trim();
    else if (!color && COLOR_KEYS.has(fk) && v.trim()) color = v.trim();
  }
  if (!size) {
    for (const [k, v] of Object.entries(attrs)) {
      const fk = fold(k);
      if (COLOR_KEYS.has(fk) || !looksLikeSize(v)) continue;
      size = v.trim();
      if (!color && !SIZE_KEYS.has(fk) && !looksLikeSize(k)) color = k.trim();
      break;
    }
  }
  return { size, color };
}
export const colorOf = (attrs: Record<string, string>) => variantAttrs(attrs).color;
export const sizeOf = (attrs: Record<string, string>) => variantAttrs(attrs).size;

// ---------------- cor ----------------

/** cor em português (sem acento) -> família; também vale para achar a cor no nome do produto */
const PT_COLORS: Record<string, string> = {
  preto: "Preto", preta: "Preto", negro: "Preto", negra: "Preto", branco: "Branco", branca: "Branco",
  cinza: "Cinza", chumbo: "Cinza", grafite: "Cinza", mescla: "Cinza", azul: "Azul", marinho: "Azul", celeste: "Azul",
  verde: "Verde", oliva: "Verde", vermelho: "Vermelho", vermelha: "Vermelho", amarelo: "Amarelo", amarela: "Amarelo",
  mostarda: "Amarelo", laranja: "Laranja", rosa: "Rosa", roxo: "Roxo", roxa: "Roxo", violeta: "Roxo", lilas: "Roxo",
  marrom: "Marrom", caramelo: "Marrom", bege: "Bege", areia: "Bege", creme: "Bege", nude: "Bege", caqui: "Bege",
  vinho: "Vinho", bordo: "Vinho", marsala: "Vinho", dourado: "Dourado", dourada: "Dourado", prata: "Prata", prateado: "Prata",
};
/** inglês e nomes de fantasia do seletor de cor do Bling/LI ("Scooter", "Tidal"...), só em cor de variação/fim do nome */
const OTHER_COLORS: Record<string, string> = {
  black: "Preto", white: "Branco", gray: "Cinza", grey: "Cinza", nobel: "Cinza", stack: "Cinza", loblolly: "Cinza",
  blue: "Azul", navy: "Azul", scooter: "Azul", horizon: "Azul", bunting: "Azul",
  green: "Verde", olive: "Verde", harlequin: "Verde", tidal: "Verde", crusoe: "Verde", everglade: "Verde",
  red: "Vermelho", scarlet: "Vermelho", yellow: "Amarelo", gorse: "Amarelo", turbo: "Amarelo",
  orange: "Laranja", tangerine: "Laranja", pizazz: "Laranja", pink: "Rosa", rose: "Rosa",
  purple: "Roxo", violet: "Roxo", lilac: "Roxo", plum: "Roxo", brown: "Marrom", chocolate: "Marrom",
  beige: "Bege", tan: "Bege", khaki: "Bege", calico: "Bege", zombie: "Bege",
  burgundy: "Vinho", temptress: "Vinho", gold: "Dourado", silver: "Prata",
};
const COLOR_PHRASES: Record<string, string> = {
  "off white": "Off White", "offwhite": "Off White", "off-white": "Off White",
  "costa del sol": "Verde", "crown of thorns": "Vinho", "mine shaft": "Preto", "dark ebony": "Marrom",
  "chelsea cucumber": "Verde", "daisy bush": "Roxo", "grain brown": "Bege", "cornflower lilac": "Rosa",
  "silver chalice": "Cinza", "hot toddy": "Marrom",
};
const PT_COLOR_LIST = Object.keys(PT_COLORS);
const wordFamily = (w: string) => PT_COLORS[w] ?? OTHER_COLORS[w];

/** família de UMA cor ("azul marinho" -> Azul; "verm" -> Vermelho); null = desconhecida */
function familyOfPart(part: string, truncated: boolean): string | null {
  const p = part.replace(/\s+/g, " ").trim();
  if (!p) return null;
  if (COLOR_PHRASES[p]) return COLOR_PHRASES[p];
  const words = p.split(/[^a-z0-9]+/).filter(Boolean);
  for (const w of words) if (wordFamily(w)) return wordFamily(w);
  // nome cortado pelo Bling ("Verm", "Vermel"): só em cor de grade e quando é uma palavra solta ("Amar e Resistir" não)
  const full = truncated && words.length === 1 && words[0].length >= 4 ? PT_COLOR_LIST.find(c => c.startsWith(words[0])) : undefined;
  return full ? PT_COLORS[full] : null;
}

/**
 * Famílias de uma cor escrita ("Preto/Amarelo" -> [Preto, Amarelo]); vazio = não reconheceu.
 * `fromGrade` = valor da grade de cor (aceita nome cortado: "Verm"); no nome do produto não.
 */
export function colorFamilies(raw: string, fromGrade = false): string[] {
  const f = fold(raw).replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  if (COLOR_PHRASES[f]) return [COLOR_PHRASES[f]];
  const out: string[] = [];
  for (const part of f.split(/\s*(?:\/|\+|,|&|\be\b)\s*/)) {
    const fam = familyOfPart(part, fromGrade);
    if (fam && !out.includes(fam)) out.push(fam);
  }
  return out;
}

/** Cor escrita no fim do nome ("Camiseta X - Grillz - Azul Marinho" -> [Azul]); vazio se o fim não é cor. */
export function nameColors(name: string): string[] {
  const parts = name.split(/\s+-\s+/);
  if (parts.length < 2) return [];
  // "Preto Tamanho:P;Cor:Preto" (variação gravada como produto): tira os pares chave:valor
  return colorFamilies(parts[parts.length - 1].replace(/\S+:\S*/g, " "));
}

/** Produto sem grade e sem cor no fim do nome: cor em português em qualquer lugar do nome ("Carteira Azul"). */
export function anyNameColors(name: string): string[] {
  const out: string[] = [];
  for (const w of fold(name).split(/[^a-z0-9]+/)) {
    const fam = PT_COLORS[w];
    if (fam && !out.includes(fam)) out.push(fam);
  }
  return out;
}

/** Família da cor de uma variação; nome de fantasia desconhecido fica como está ("Smog"). */
export function colorFacets(raw: string | undefined): string[] {
  if (!raw) return [];
  const fams = colorFamilies(raw, true);
  return fams.length ? fams : [titleCase(raw)];
}

// ---------------- busca ----------------

const FEMININE: Record<string, string> = {
  preta: "preto", branca: "branco", vermelha: "vermelho", amarela: "amarelo", roxa: "roxo",
  escura: "escuro", clara: "claro", dourada: "dourado", prateada: "prateado",
};
const canonToken = (t: string) => {
  const s = singularKey(t);
  return FEMININE[s] ?? s;
};
/** palavras para busca: sem acento, sem plural e sem feminino de cor ("Camisetas Pretas" -> camiseta, preto) */
export const searchTokens = (s: string) => fold(s).split(/[^a-z0-9]+/).filter(Boolean).map(canonToken);

/** Cada palavra buscada tem de começar alguma palavra do produto (ou aparecer no meio, com 3+ letras: SKU). */
export function matchesSearch(queryWords: string[], tokens: string[], text: string): boolean {
  return queryWords.every(q => tokens.some(t => t.startsWith(q)) || (q.length >= 3 && text.includes(q)));
}
