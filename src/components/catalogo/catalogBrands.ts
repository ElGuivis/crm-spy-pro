/**
 * Marca de cada produto do catálogo (16/12/2026). Ordem: a da fonte (Bling `marca`; LI quando houver) → uma marca da
 * fonte citada no nome → palpite pelo nome. O palpite é a palavra do começo do nome ("Camiseta Blunt Boxy - Grillz -
 * Branco") que mais se repete na lista: marca aparece em dezenas de produtos, nome de modelo em poucos. Medido no
 * Bling da Outback (996 produtos, ignorando a marca cadastrada): ver scripts/catalog-filters.test.ts.
 */
import type { CatalogProduct } from "./catalogoHelpers";
import { fold, searchTokens, titleCase } from "./catalogFacets.ts";

export interface BrandRef { key: string; label: string }

/** Marca vinda da fonte (campo `brand` do produto). */
export function sourceBrand(p: CatalogProduct): string | null {
  if (!("brand" in p)) return null;
  const b: unknown = p.brand;
  return typeof b === "string" && b.trim() ? b.trim() : null;
}

const CONNECTORS = new Set(["de", "do", "da", "dos", "das", "com", "sem", "e", "para", "em"]);
/** palavras de modelo/estilo que vêm entre o tipo e a marca ("Camiseta Oversized Blunt", "Boné Dad Hat Chronic") */
const STYLE_WORDS = new Set([
  "oversized", "oversize", "plus", "size", "boxy", "regular", "basic", "basica", "basico", "premium", "especial", "manga",
  "longa", "curta", "dad", "hat", "five", "panel", "snapback", "strapback", "trucker", "aba", "reta", "curva", "bag",
  "moletom", "sport", "rip", "stop", "ripstop", "tirante", "jogger", "cargo", "sarja", "baggy", "estonada", "colab",
  "collab", "infantil", "feminina", "feminino", "masculina", "masculino", "unissex", "polo", "tie", "dye", "slim",
  "skinny", "wide", "leg", "pure", "bulk", "jersey", "basket", "canelada", "tradicional", "classic", "classica",
  "classico", "cano", "alto", "baixo", "medio", "nylon", "tactel", "taslan", "algodao", "linho", "dry", "fit", "jeans",
  "veludo", "puffer", "fleece", "cropped", "kit", "pack", "combo", "streetwear", "forrado", "forrada", "canguru",
  "careca", "termica", "termico", "slide", "bolso", "bolsos", "armacao", "college", "baseball",
]);

const trimPunct = (w: string) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/** Palavras do começo do nome (antes do 1º " - ") que podem ser marca; "" marca o que não pode (separa vizinhas). */
export function brandWords(name: string): string[] {
  const words = name.split(/\s+-\s+/)[0].trim().split(/\s+/).slice(1);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const clean = trimPunct(words[i]);
    const w = fold(clean).replace(/[^a-z0-9]/g, "");
    // "Óculos De Sol", "Camisa De Time": a palavra depois do conector ainda faz parte do tipo
    if (CONNECTORS.has(w)) { out.push("", ""); i++; continue; }
    const capital = clean.charAt(0) !== clean.charAt(0).toLocaleLowerCase("pt-BR");
    out.push(!w || /^\d/.test(w) || STYLE_WORDS.has(w) || !capital ? "" : clean);
  }
  return out;
}

/** "BLUNT" -> "Blunt"; siglas curtas ("CK", "NBA") ficam */
const titleIfShouting = (s: string) => (s.length > 4 && s === s.toUpperCase() ? titleCase(s) : s);

/** Junta "Fire Apparel" em "Fire" quando as duas existem (mesma marca cadastrada de dois jeitos). */
function brandRefs(labels: Iterable<string>): Map<string, BrandRef> {
  const byKey = new Map<string, string>();
  for (const l of labels) if (!byKey.has(fold(l))) byKey.set(fold(l), l);
  const keys = [...byKey.keys()].sort((a, b) => a.length - b.length);
  const out = new Map<string, BrandRef>();
  for (const k of keys) {
    const parent = keys.find(o => o.length < k.length && k.startsWith(`${o} `));
    out.set(k, (parent && out.get(parent)) || { key: k, label: byKey.get(k) ?? k });
  }
  return out;
}

/** Marca de cada produto da lista (null = sem marca conhecida). */
export function resolveBrands(products: CatalogProduct[]): Map<CatalogProduct, BrandRef | null> {
  const known = [...new Set(products.map(sourceBrand).filter((b): b is string => !!b))]
    .map(label => ({ label, words: ` ${searchTokens(label).join(" ")} ` }))
    .sort((a, b) => b.words.length - a.words.length);
  const chosen = new Map<CatalogProduct, string>();
  const pending = new Map<CatalogProduct, string[]>();
  const df = new Map<string, number>();
  const next = new Map<string, Map<string, number>>();
  for (const p of products) {
    const src = sourceBrand(p);
    if (src) { chosen.set(p, src); continue; }
    const head = ` ${searchTokens(p.name.split(/\s+-\s+/)[0]).join(" ")} `;
    const k = known.find(b => head.includes(b.words));
    if (k) { chosen.set(p, k.label); continue; }
    const ws = brandWords(p.name);
    pending.set(p, ws);
    const seen = new Set<string>();
    ws.forEach((w, i) => {
      const f = fold(w);
      if (!w || seen.has(f)) return;
      seen.add(f);
      df.set(f, (df.get(f) ?? 0) + 1);
      if (ws[i + 1]) {
        const m = next.get(f) ?? new Map<string, number>();
        m.set(fold(ws[i + 1]), (m.get(fold(ws[i + 1])) ?? 0) + 1);
        next.set(f, m);
      }
    });
  }
  for (const [p, ws] of pending) {
    let best = -1;
    ws.forEach((w, i) => { if (w && (best < 0 || (df.get(fold(w)) ?? 0) > (df.get(fold(ws[best])) ?? 0))) best = i; });
    if (best < 0) continue;
    const f = fold(ws[best]), n = df.get(f) ?? 0;
    if (n < 2) continue;
    // marca de duas palavras ("New Era", "Brutal Kill"): a seguinte vem junto em ~todos os produtos
    const follow = ws[best + 1];
    const together = follow ? next.get(f)?.get(fold(follow)) ?? 0 : 0;
    chosen.set(p, together >= 2 && together >= 0.9 * n ? `${ws[best]} ${follow}` : ws[best]);
  }
  const refs = brandRefs([...chosen.values()].map(titleIfShouting));
  const out = new Map<CatalogProduct, BrandRef | null>();
  for (const p of products) {
    const b = chosen.get(p);
    out.set(p, b ? refs.get(fold(titleIfShouting(b))) ?? null : null);
  }
  return out;
}
