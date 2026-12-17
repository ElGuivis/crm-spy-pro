/**
 * Facetas calculadas uma vez por produto (tipo, marca, cores, tamanhos, palavras da busca), em cache:
 * o filtro e as listas de opções leem daqui em vez de reler nomes e grades a cada tecla.
 */
import type { CatalogProduct } from "./catalogoHelpers";
import {
  anyNameColors, colorFacets, colorFamilies, fold, nameColors, productType, searchTokens, sizeKey, sizeLabel, typeKey, variantAttrs,
} from "./catalogFacets.ts";
import { resolveBrands } from "./catalogBrands.ts";

export { sourceBrand } from "./catalogBrands.ts";

export interface VariantFacet {
  size: string | null;
  sizeKey: string | null;
  /** famílias de cor (rótulos: "Azul", "Off White"...) e as chaves de comparação delas */
  colors: string[];
  colorKeys: string[];
}

export interface ProductFacets {
  typeKey: string;
  typeLabel: string;
  brandKey: string | null;
  brand: string | null;
  /** produto sem grade: cores tiradas do nome */
  colors: string[];
  colorKeys: string[];
  /** só variações com estoque */
  variants: VariantFacet[];
  tokens: string[];
  text: string;
}

type BaseFacets = Omit<ProductFacets, "brandKey" | "brand">;

const baseCache = new WeakMap<CatalogProduct, BaseFacets>();
/**
 * As páginas Produtos remontam os objetos a cada filtro (mesmo produto, objeto novo): reaproveita pelo id quando
 * nome, SKU e variações são os mesmos.
 */
const byId = new Map<string, { sig: string; facets: BaseFacets }>();
const signature = (p: CatalogProduct) =>
  `${p.name}\u0001${p.sku ?? ""}\u0001${p.variants.map(v => `${Object.entries(v.attrs).join(",")}=${v.stock}`).join("|")}`;

function baseFacets(p: CatalogProduct): BaseFacets {
  const hit = baseCache.get(p);
  if (hit) return hit;
  const sig = signature(p);
  const prev = byId.get(p.id);
  if (prev?.sig === sig) {
    baseCache.set(p, prev.facets);
    return prev.facets;
  }
  const raw = p.variants.filter(v => v.stock > 0).map(v => variantAttrs(v.attrs));
  const distinctColors = new Set(raw.map(v => (v.color ? fold(v.color) : "")).filter(Boolean));
  const fromName = nameColors(p.name);
  // sem cor na grade nem no fim do nome: cor em português em qualquer lugar ("Bermuda Chronic Hydronatic Chumbo")
  const colors = fromName.length ? fromName : anyNameColors(p.name);
  // produto de uma cor só: a cor escrita no nome + a da grade quando é cor conhecida ("Blue Zodiac" = Azul);
  // nome de fantasia que não é cor conhecida ("Crown Of Thorns" cortado em "Thorns") fica de fora
  const single = distinctColors.size <= 1 && fromName.length > 0;
  const variants: VariantFacet[] = raw.map(v => {
    const own = v.color ? colorFacets(v.color) : [];
    const known = v.color ? colorFamilies(v.color, true) : [];
    const list = single ? [...new Set([...fromName, ...known])] : own.length ? own : colors;
    return { size: v.size ? sizeLabel(v.size) : null, sizeKey: v.size ? sizeKey(v.size) : null, colors: list, colorKeys: list.map(fold) };
  });
  const typeLabel = productType(p.name);
  const words = [
    p.name, p.sku ?? "", typeLabel, ...colors,
    ...raw.flatMap(v => [v.size ?? "", v.color ?? ""]), ...variants.flatMap(v => v.colors),
  ].join(" ");
  const tokens = [...new Set(searchTokens(words))];
  const facets: BaseFacets = {
    typeKey: typeKey(typeLabel), typeLabel, colors, colorKeys: colors.map(fold), variants, tokens, text: `${tokens.join(" ")} ${fold(words)}`,
  };
  baseCache.set(p, facets);
  if (byId.size > 20_000) byId.clear();
  byId.set(p.id, { sig, facets });
  return facets;
}

const listCache = new WeakMap<CatalogProduct[], Map<CatalogProduct, ProductFacets>>();

/** Facetas de todos os produtos da lista (a marca deduzida depende das marcas que existem na lista). */
export function indexCatalog(products: CatalogProduct[]): Map<CatalogProduct, ProductFacets> {
  const hit = listCache.get(products);
  if (hit) return hit;
  const brands = resolveBrands(products);
  const out = new Map<CatalogProduct, ProductFacets>();
  for (const p of products) {
    const base = baseFacets(p);
    const b = brands.get(p);
    // a marca entra na busca ("blunt" acha a Blunt mesmo quando o nome não diz: Oakley = "Oak RP")
    const extra = b ? searchTokens(b.label) : [];
    out.set(p, {
      ...base, brandKey: b?.key ?? null, brand: b?.label ?? null,
      tokens: extra.length ? [...base.tokens, ...extra] : base.tokens,
      text: extra.length ? `${base.text} ${b?.key}` : base.text,
    });
  }
  listCache.set(products, out);
  return out;
}
