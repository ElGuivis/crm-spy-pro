import { blingRowActive, linkBlingVariations, type BlingChildRow } from "./blingVariations.ts";

/** Campos do `raw_json` da Loja Integrada lidos fora do catálogo (ex.: NotificationDropdown). */
export interface LiProductRaw {
  tipo?: string;
  pai?: string | null;
  estoque_quantidade?: number;
  imagem_principal?: { caminho?: string | null; grande?: string | null } | null;
  imagens?: { caminho?: string | null; grande?: string | null; posicao?: number }[];
}

/** Linha da RPC `get_catalog_products` (produto da LI já agrupado com as variações em estoque). */
export interface LiCatalogRow {
  id: string;
  name: string | null;
  price: number | null;
  stock: number | null;
  on_site: boolean | null;
  sku: string | null;
  images: string[] | null;
  created_at: string | null;
  variants: unknown;
  brand?: string | null; // migration 20261216000002 (ausente na versão anterior da RPC)
}

/** Linha de `bling_products` como o catálogo a consulta. */
export interface BlingProductRow {
  id: string;
  bling_id?: number | null;
  nome: string;
  preco: number | null;
  estoque_atual: number | null;
  imagem_url: string | null;
  imagens: unknown;
  codigo: string | null;
  variacoes: unknown;
  created_at?: string | null;
  situacao?: string | null; // A = ativo, I = inativo, E = excluído; ausente = ativo
  marca?: string | null;
}

/** Quantas fotos de um mesmo produto podem ir numa só remessa (igual a supabase/functions/_shared/catalog-images.ts). */
export const MAX_CATALOG_PHOTOS = 3;

/** Variação com estoque: atributos nomeados ({ Tamanho: "M", Cor: "Preto" }, sempre nessa ordem). */
export interface CatalogVariant {
  attrs: Record<string, string>;
  stock: number;
}

export interface CatalogProduct {
  id: string;
  name: string;
  price: number | null;
  stock: number;
  imageUrl: string | null;
  /** todas as fotos do produto (a principal primeiro, no máximo 10), em boa qualidade */
  images: string[];
  /** fotos escolhidas para enviar (na ordem do envio); sem escolha vale a principal */
  sendImages?: string[];
  sku: string | null;
  /** rótulos das variações em estoque ("M · Preto"), enviados junto ao produto */
  variations: string[];
  variants: CatalogVariant[];
  /** false = produto desativado na loja (não aparece no site), mas ainda com estoque */
  onSite: boolean;
  createdAt: string | null;
  source: "li" | "bling";
  /** marca da fonte (Bling `marca`; LI: a do mesmo SKU no Bling da conta); null = deduzir do nome. Opcional: a página Produtos monta à mão */
  brand?: string | null;
}

const foldKey = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const SIZE_KEYS = new Set(["tamanho", "tamanhos", "tam", "tam.", "size", "numeracao", "numero", "num"]);
const COLOR_KEYS = new Set(["cor", "cores", "color", "colour"]);
/** grades que nunca são cor, mesmo com valor de tamanho */
const NOT_COLOR_KEYS = new Set(["genero", "modelo", "material", "estampa", "tipo", "voltagem", "sabor", "fragrancia"]);
const SIZE_VALUE = /^(rn|pp|p|m|g|gg|xg|xgg|eg|egg|exg|xxg|g[1-5]|x[1-5]|u|un|unico|tu|\d{1,2}([/-]\d{1,2})?)$/;

/**
 * Atributos com nomes canônicos e o tamanho primeiro: "TAMANHO"/"Tam"/"Numeração" = Tamanho, "COR"/"Color" = Cor.
 * Grade com o NOME DA COR ("Preto:GG", "Costa Del Sol:M": o lojista cadastrou a cor como nome da grade nas
 * camisetas básicas da Outback) vira { Tamanho: "GG", Cor: "Preto" }; antes o filtro de tamanho não as achava.
 */
export function canonicalAttrs(attrs: Record<string, string>): Record<string, string> {
  let size: string | undefined;
  let color: string | undefined;
  const rest: [string, string][] = [];
  for (const [k, v] of Object.entries(attrs)) {
    const key = foldKey(k), val = String(v ?? "").trim();
    if (!val) continue;
    if (SIZE_KEYS.has(key)) size ??= val;
    else if (COLOR_KEYS.has(key)) color ??= val;
    else rest.push([k.trim(), val]);
  }
  if (!size) {
    const i = rest.findIndex(([k, v]) => !NOT_COLOR_KEYS.has(foldKey(k)) && SIZE_VALUE.test(foldKey(v)));
    if (i >= 0) {
      const [k, v] = rest.splice(i, 1)[0];
      size = v;
      if (!color && !SIZE_VALUE.test(foldKey(k))) color = k;
    }
  }
  const out: Record<string, string> = {};
  if (size) out.Tamanho = size;
  if (color) out.Cor = color;
  for (const [k, v] of rest) if (!(k in out)) out[k] = v;
  return out;
}

/** "Tamanho:M;Cor:Preto" -> { Tamanho: "M", Cor: "Preto" } (último "chave:valor" de cada parte, chave sem espaço) */
export function parseVariationString(v: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of v.split(";")) {
    // último "chave:valor" da parte: o nome do produto vem antes e pode ter ":" ("Colab: Dexter Tamanho:M")
    const m = part.match(/([^\s:]+):([^:]*)$/);
    if (!m) continue;
    const key = m[1].trim(), val = m[2].trim();
    if (key && val) out[key] = val;
  }
  return out;
}

/** " Tamanho:M;Cor:Costa Del Sol" -> pares; null se alguma parte não for "chave:valor" */
function parsePairs(tail: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const part of tail.split(";")) {
    const i = part.indexOf(":");
    const k = i > 0 ? part.slice(0, i).trim() : "", val = i > 0 ? part.slice(i + 1).trim() : "";
    if (!k || !val) return null;
    out[k] = val;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * Atributos de uma variação pelo nome "<nome do pai> Chave:Valor;Chave:Valor" (Bling; LI sem mapa de grade).
 * Tirando o nome do pai, a chave pode ter espaço ("Costa Del Sol:M"; antes virava "Sol"); sem o pai no começo
 * do nome (pai renomeado), vale o último "chave:valor" de cada parte.
 */
export function variationAttrs(name: string, parentName?: string | null): Record<string, string> {
  const n = name.trim(), pn = (parentName ?? "").trim();
  if (pn && n.length > pn.length && n.toLowerCase().startsWith(pn.toLowerCase())) {
    const pairs = parsePairs(n.slice(pn.length));
    if (pairs) return canonicalAttrs(pairs);
  }
  return canonicalAttrs(parseVariationString(pn ? n.replace(pn, "") : n));
}

export const variantLabel = (attrs: Record<string, string>) => Object.values(attrs).join(" · ");

export const formatCatalogCurrency = (value: number | null) => {
  if (!value) return "-";
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(value);
};

/** Miniatura para grades: CDN da LI (380x380) ou nosso Storage (reduzida pelo imgproxy); outras origens como estão. */
export function thumbUrl(url: string, size = 500): string {
  const li = url.match(/^(https?:\/\/cdn\.awsli\.com\.br)\/(?!\d+x\d+\/)(.+)$/i);
  if (li) return `${li[1]}/380x380/${li[2]}`;
  if (url.includes("/storage/v1/object/public/") && !url.includes("?")) {
    return `${url.replace("/storage/v1/object/public/", "/storage/v1/render/image/public/")}?width=${size}&height=${size}&resize=contain&quality=80`;
  }
  return url;
}

/**
 * Link assinado do S3 do Bling (`imagemURL` da listagem: miniatura de ~2 KB que vence em < 1 h). 16/12/2026: 7 produtos
 * com estoque só tinham esse link, vencido; foto quebrada no cartão e envio falhando. Só vale a cópia no Storage.
 */
export const isBlingSignedUrl = (url: string) => /^https?:\/\/[^/]*orgbling\.s3[^/]*\.amazonaws\.com\//i.test(url);

const cleanBrand = (v: string | null | undefined) => (v ?? "").trim() || null;

export function normalizeLiCatalogRows(rows: LiCatalogRow[]): CatalogProduct[] {
  return rows.map(r => {
    const name = r.name ?? "";
    const rawVariants = Array.isArray(r.variants) ? r.variants as { name?: string; attrs?: Record<string, string>; stock?: number }[] : [];
    const variants: CatalogVariant[] = rawVariants.map(v => {
      // nomes vêm do mapa de grades; sem ele, do sufixo do nome da variação ("<nome do pai> Tamanho:M;Cor:Preto")
      const attrs = v.attrs && Object.keys(v.attrs).length ? canonicalAttrs(v.attrs) : variationAttrs(v.name ?? "", name);
      return { attrs, stock: Number(v.stock) || 0 };
    });
    const images = (r.images ?? []).filter(Boolean);
    return {
      id: r.id,
      name,
      price: r.price == null ? null : Number(r.price),
      stock: Number(r.stock) || 0,
      imageUrl: images[0] ?? null,
      images,
      sku: r.sku,
      variations: variants.map(v => variantLabel(v.attrs)).filter(Boolean),
      variants,
      onSite: r.on_site !== false,
      createdAt: r.created_at,
      source: "li" as const,
      brand: cleanBrand(r.brand),
    };
  });
}

/**
 * Produtos do Bling no catálogo: pai excluído no Bling fica de fora e variação (mesmo sem produto_pai_id) não
 * vira produto próprio (sairia duplicado, com "Tamanho:P" no nome). Usado pelo hook e pela auditoria.
 */
export function buildBlingCatalog(parents: BlingProductRow[], rows: BlingChildRow[]): CatalogProduct[] {
  const { kids, variantIds } = linkBlingVariations(parents, rows);
  const own = parents.filter(p => p.situacao !== "E" && (p.bling_id == null || !variantIds.has(Number(p.bling_id))));
  return normalizeBlingProducts(own, kids);
}

/**
 * `kids` = linhas das variações por bling_id do pai. Com linhas, estoque/tamanho/cor vêm delas (as que o Bling
 * atualiza a cada venda), só das ativas; o JSON `variacoes` do pai só vale sem linhas. Saída 1:1 com a entrada.
 */
export function normalizeBlingProducts(blingProducts: BlingProductRow[], kids?: Map<number, BlingChildRow[]>): CatalogProduct[] {
  return blingProducts.map(p => {
    const imagens = Array.isArray(p.imagens) ? p.imagens as Array<{ link?: string | null } | null> : [];
    const rows = p.bling_id != null ? kids?.get(Number(p.bling_id)) : undefined;
    const variacoes = rows?.length
      ? rows.filter(k => blingRowActive(k.situacao)).map(k => ({ nome: k.nome ?? "", estoque: { saldoVirtualTotal: Number(k.estoque_atual) || 0 } }))
      : p.variacoes as Array<{ nome?: string; estoque?: { saldoVirtualTotal?: number } }> | null;
    const variants: CatalogVariant[] = (Array.isArray(variacoes) ? variacoes : [])
      .map(v => ({ attrs: variationAttrs(v.nome || "", p.nome), stock: Math.max(v.estoque?.saldoVirtualTotal || 0, 0) }))
      .filter(v => v.stock > 0 && Object.keys(v.attrs).length > 0);
    const inlineStock = (Array.isArray(variacoes) ? variacoes : [])
      .reduce((sum, v) => sum + Math.max(v.estoque?.saldoVirtualTotal || 0, 0), 0);
    const links = imagens.map(i => i?.link).filter((u): u is string => !!u && !isBlingSignedUrl(u));
    const listThumb = p.imagem_url && !isBlingSignedUrl(p.imagem_url) ? p.imagem_url : null;
    const first = links[0] ?? listThumb;
    return {
      id: p.id,
      name: p.nome,
      price: p.preco,
      stock: Math.max(p.estoque_atual || 0, 0) + inlineStock,
      imageUrl: first,
      images: [...new Set([first, ...links].filter((u): u is string => !!u))].slice(0, 10),
      sku: p.codigo,
      variations: variants.map(v => variantLabel(v.attrs)),
      variants,
      onSite: blingRowActive(p.situacao),
      createdAt: p.created_at ?? null,
      source: "bling" as const,
      brand: cleanBrand(p.marca),
    };
  });
}
