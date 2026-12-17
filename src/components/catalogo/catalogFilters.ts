import type { CatalogProduct } from "./catalogoHelpers";
import { compareSizes, fold, matchesSearch, searchTokens, sizeKey, sizeLabel, sizeOf, typeKey } from "./catalogFacets.ts";
import { indexCatalog, type ProductFacets } from "./catalogIndex.ts";

// usados fora daqui (cartão, scripts de auditoria): continuam saindo deste arquivo
export { colorOf, compareSizes, fold, productType, sizeOf } from "./catalogFacets.ts";

export type CatalogSort = "recent" | "name" | "price_asc" | "price_desc" | "stock";

export interface CatalogFilterState {
  search: string;
  type: string;
  /** marca (do Bling/loja; sem ela, deduzida do nome) */
  brand: string;
  color: string;
  size: string;
  onlyInStock: boolean;
  /** mostra também produtos desativados na loja que ainda têm estoque */
  includeOffSite: boolean;
  sort: CatalogSort;
}

export const DEFAULT_CATALOG_FILTERS: CatalogFilterState = {
  search: "", type: "", brand: "", color: "", size: "", onlyInStock: true, includeOffSite: false, sort: "recent",
};

export const SORT_LABELS: Record<CatalogSort, string> = {
  recent: "Mais recentes", name: "Nome (A–Z)", price_asc: "Menor preço", price_desc: "Maior preço", stock: "Mais estoque",
};

/** Filtros de tipo/marca/cor/tamanho ligados (o botão "Filtros" do modo compacto mostra esse número). */
export const facetFilterCount = (f: CatalogFilterState) => [f.type, f.brand, f.color, f.size].filter(Boolean).length;

/** Algum filtro diferente do padrão da tela (para o botão "Limpar filtros"). */
export function hasActiveFilters(f: CatalogFilterState, defaults: CatalogFilterState = DEFAULT_CATALOG_FILTERS): boolean {
  return !!f.search.trim() || facetFilterCount(f) > 0
    || f.onlyInStock !== defaults.onlyInStock || f.includeOffSite !== defaults.includeOffSite;
}

/** Produtos que entram na tela antes dos filtros de busca/tipo/marca/cor/tamanho (foto, estoque, fora do site). */
export function baseCatalog(products: CatalogProduct[], f: Pick<CatalogFilterState, "onlyInStock" | "includeOffSite">) {
  const visible: CatalogProduct[] = [];
  let withoutPhoto = 0;
  let offSite = 0;
  for (const p of products) {
    if (f.onlyInStock && p.stock <= 0) continue;
    if (!p.imageUrl) { withoutPhoto++; continue; }
    if (!p.onSite) { offSite++; if (!f.includeOffSite) continue; }
    visible.push(p);
  }
  return { visible, withoutPhoto, offSite };
}

/** Opção de uma lista de filtro; `value` é o texto que fica no filtro (comparado sem caixa/acento/plural). */
export interface FacetOption { value: string; label: string; count: number }
export interface FacetLists { types: FacetOption[]; brands: FacetOption[]; colors: FacetOption[]; sizes: FacetOption[] }
export interface CatalogFilterOptions extends FacetLists {
  /** as mesmas listas com os OUTROS filtros aplicados: cada uma só oferece o que ainda tem resultado, com a contagem */
  narrow?: (f: CatalogFilterState) => FacetLists;
}

interface Compiled { words: string[]; type: string; brand: string; color: string; size: string }
const compile = (f: Partial<CatalogFilterState>): Compiled => ({
  words: searchTokens(f.search ?? ""),
  type: f.type ? typeKey(f.type) : "",
  brand: f.brand ? fold(f.brand) : "",
  color: f.color ? fold(f.color) : "",
  size: f.size ? sizeKey(f.size) : "",
});

/** Cor e tamanho valem para a MESMA variação em estoque (Preto + M = existe M preto). */
function variantMatch(fx: ProductFacets, color: string, size: string): boolean {
  if (!color && !size) return true;
  // produto sem grade (ex.: carteira "... - Azul"): a cor vem do nome; tamanho não se aplica
  if (fx.variants.length === 0) return !size && fx.colorKeys.includes(color);
  return fx.variants.some(v => (!size || v.sizeKey === size) && (!color || v.colorKeys.includes(color)));
}

const matches = (fx: ProductFacets, c: Compiled) =>
  (!c.words.length || matchesSearch(c.words, fx.tokens, fx.text))
  && (!c.type || fx.typeKey === c.type)
  && (!c.brand || fx.brandKey === c.brand)
  && variantMatch(fx, c.color, c.size);

/** contagem de produtos por chave; o rótulo é a grafia mais comum */
class Tally {
  private m = new Map<string, { count: number; labels: Map<string, number> }>();
  add(key: string, label: string) {
    const e = this.m.get(key) ?? { count: 0, labels: new Map<string, number>() };
    e.count++;
    e.labels.set(label, (e.labels.get(label) ?? 0) + 1);
    this.m.set(key, e);
  }
  /** `selected` que sumiu da lista continua nela (com 0) para o campo não ficar em branco */
  list(selected: string, keyOf: (v: string) => string, cmp: (a: string, b: string) => number): FacetOption[] {
    const sel = selected ? keyOf(selected) : "";
    const out: FacetOption[] = [];
    for (const [key, e] of this.m) {
      // empate: a grafia com acento ("Boné" e não "Bone") e a mais curta ("Short" e não "Shorts")
      const label = [...e.labels].sort((a, b) => b[1] - a[1] || accents(b[0]) - accents(a[0]) || a[0].length - b[0].length)[0][0];
      out.push({ value: key === sel ? selected : label, label, count: e.count });
    }
    if (sel && !this.m.has(sel)) out.push({ value: selected, label: selected, count: 0 });
    return out.sort((a, b) => cmp(a.label, b.label));
  }
}
// um Collator só: `localeCompare(b, "pt-BR")` cria um a cada comparação (ordenar 500 produtos levava ~20 ms)
const collator = new Intl.Collator("pt-BR");
const byText = collator.compare;
const accents = (s: string) => s.normalize("NFD").length - s.length;

function facetLists(products: CatalogProduct[], idx: Map<CatalogProduct, ProductFacets>, f: Partial<CatalogFilterState>): FacetLists {
  const c = compile(f);
  const types = new Tally(), brands = new Tally(), colors = new Tally(), sizes = new Tally();
  for (const p of products) {
    const fx = idx.get(p);
    if (!fx || (c.words.length && !matchesSearch(c.words, fx.tokens, fx.text))) continue;
    const okType = !c.type || fx.typeKey === c.type;
    const okBrand = !c.brand || fx.brandKey === c.brand;
    const okVariant = variantMatch(fx, c.color, c.size);
    if (okBrand && okVariant && fx.typeKey) types.add(fx.typeKey, fx.typeLabel);
    if (okType && okVariant && fx.brandKey && fx.brand) brands.add(fx.brandKey, fx.brand);
    if (!okType || !okBrand) continue;
    // cores que existem no tamanho escolhido e tamanhos que existem na cor escolhida (mesma variação)
    const cs = new Map<string, string>(), ss = new Map<string, string>();
    if (fx.variants.length === 0) {
      if (!c.size) fx.colors.forEach((l, i) => cs.set(fx.colorKeys[i], l));
    } else {
      for (const v of fx.variants) {
        if (!c.size || v.sizeKey === c.size) v.colors.forEach((l, i) => cs.set(v.colorKeys[i], l));
        if (v.sizeKey && v.size && (!c.color || v.colorKeys.includes(c.color))) ss.set(v.sizeKey, v.size);
      }
    }
    for (const [k, l] of cs) colors.add(k, l);
    for (const [k, l] of ss) sizes.add(k, l);
  }
  return {
    types: types.list(f.type ?? "", typeKey, byText),
    brands: brands.list(f.brand ?? "", fold, byText),
    colors: colors.list(f.color ?? "", fold, byText),
    sizes: sizes.list(f.size ?? "", sizeKey, compareSizes),
  };
}

/**
 * Listas dos filtros (tipo, marca, cor, tamanho) com contagem de produtos. Sem `filters`: tudo o que existe na lista;
 * com `filters` (ou pelo `narrow`): cada lista só com o que sobra aplicando os OUTROS filtros.
 */
export function buildCatalogFilterOptions(products: CatalogProduct[], filters?: Partial<CatalogFilterState>): CatalogFilterOptions {
  const idx = indexCatalog(products);
  return { ...facetLists(products, idx, filters ?? {}), narrow: (f) => facetLists(products, idx, f) };
}

export function applyCatalogFilters(products: CatalogProduct[], f: CatalogFilterState): CatalogProduct[] {
  const idx = indexCatalog(products);
  const c = compile(f);
  const out = products.filter(p => { const fx = idx.get(p); return !!fx && matches(fx, c); });
  const byName = (a: CatalogProduct, b: CatalogProduct) => collator.compare(a.name, b.name);
  const sorters: Record<CatalogSort, (a: CatalogProduct, b: CatalogProduct) => number> = {
    recent: (a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || byName(a, b),
    name: byName,
    price_asc: (a, b) => (a.price ?? Infinity) - (b.price ?? Infinity) || byName(a, b),
    price_desc: (a, b) => (b.price ?? -Infinity) - (a.price ?? -Infinity) || byName(a, b),
    stock: (a, b) => b.stock - a.stock || byName(a, b),
  };
  return out.sort(sorters[f.sort] ?? sorters.recent);
}

/** Tamanhos em estoque de um produto, na ordem de grade (para as etiquetas do cartão). */
export function productSizes(p: CatalogProduct): string[] {
  const set = new Map<string, string>();
  for (const v of p.variants) {
    const s = sizeOf(v.attrs);
    if (s && v.stock > 0 && !set.has(sizeKey(s))) set.set(sizeKey(s), sizeLabel(s));
  }
  return [...set.values()].sort(compareSizes);
}
