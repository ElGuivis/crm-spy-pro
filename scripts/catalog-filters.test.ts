/**
 * Filtros do Catálogo WhatsApp (16/12/2026): tipo, marca, cor, tamanho, busca e listas dependentes.
 * Amostras tiradas dos dados reais (Bling e Loja Integrada da Outback / Use Chronic), com nomes de modelo trocados.
 * Rodar: deno test --no-check scripts/catalog-filters.test.ts   (fora do CI; o src importa sem extensão)
 */
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  applyCatalogFilters, buildCatalogFilterOptions, DEFAULT_CATALOG_FILTERS, facetFilterCount, hasActiveFilters,
  productSizes, type CatalogFilterState,
} from "../src/components/catalogo/catalogFilters.ts";
import { colorFamilies, compareSizes, nameColors, sizeLabel, variantAttrs } from "../src/components/catalogo/catalogFacets.ts";
import { brandWords, resolveBrands } from "../src/components/catalogo/catalogBrands.ts";
import type { CatalogProduct } from "../src/components/catalogo/catalogoHelpers.ts";

let seq = 0;
/** produto do catálogo; `v` = variações como "Tamanho:G;Cor:Preto=2" (estoque depois do =) */
function prod(name: string, v: string[] = [], extra: Partial<CatalogProduct> = {}): CatalogProduct {
  const variants = v.map(s => {
    const [attrsPart, qty] = s.split("=");
    const attrs: Record<string, string> = {};
    for (const kv of attrsPart.split(";")) { const [k, val] = kv.split(":"); attrs[k] = val; }
    return { attrs, stock: qty === undefined ? 1 : Number(qty) };
  });
  seq++;
  return {
    id: `p${seq}`, name, price: 100, stock: variants.reduce((s, x) => s + x.stock, 0) || 1, imageUrl: "x", images: ["x"],
    sku: `SKU-${1000 + seq}`, variations: [], variants, onSite: true, createdAt: `2026-12-${String(seq % 28 + 1).padStart(2, "0")}`,
    source: "bling", ...extra,
  };
}
const F = (f: Partial<CatalogFilterState>): CatalogFilterState => ({ ...DEFAULT_CATALOG_FILTERS, ...f });
const names = (ps: CatalogProduct[]) => ps.map(p => p.name).sort();

// ---------------- o caso do usuário: camisetas da Blunt num tamanho (Outback, Bling) ----------------

const outback = [
  prod("Camiseta Chronic - Ngm Guenta - Preto", ["Tamanho:M;Cor:Preto", "Tamanho:G;Cor:Preto=2"], { brand: "Chronic" }),
  prod("Camiseta Chronic Oversized - Raça - Branco", ["Tamanho:G;Cor:Branco"], { brand: "Chronic" }),
  prod("Camiseta Chronic Plus Size - Santo - Preto", ["Tamanho:X1;Cor:Preto"], { brand: "Chronic" }),
  prod("Camiseta Blunt Boxy - Grillz - Branco", ["Tamanho:G;Cor:Branco=2", "Tamanho:P;Cor:Branco"], { brand: "Blunt" }),
  prod("Camiseta Blunt Basic - Simple - Azul Marinho", ["Tamanho:G;Cor:Blue Zodiac", "Tamanho:M;Cor:Blue Zodiac"], { brand: "Blunt" }),
  prod("Camiseta Plus Size Blunt - Loop - Preto", ["Tamanho:X1;Cor:Preto", "Tamanho:X3;Cor:Preto"], { brand: "Blunt" }),
  prod("Camiseta Blunt Premium - Iron - Preto", ["Tamanho:G;Cor:Preto=0", "Tamanho:P;Cor:Preto"], { brand: "Blunt" }),
  prod("Boné Dad Hat Blunt - Aston - Preto", ["Cor:Preto"], { brand: "Blunt" }),
  prod("Tênis Hocks Puff - Smog", ["Tamanho:39", "Tamanho:41"], { brand: "Hocks" }),
];

Deno.test("Blunt + Camiseta + G: só as camisetas Blunt com G em estoque", () => {
  const r = applyCatalogFilters(outback, F({ type: "Camiseta", brand: "Blunt", size: "G" }));
  assertEquals(names(r), ["Camiseta Blunt Basic - Simple - Azul Marinho", "Camiseta Blunt Boxy - Grillz - Branco"]);
});

Deno.test("listas dependentes: com Camiseta + Blunt o tamanho só oferece o que a Blunt tem (com contagem)", () => {
  const o = buildCatalogFilterOptions(outback);
  assertEquals(o.brands.map(b => `${b.label}:${b.count}`), ["Blunt:5", "Chronic:3", "Hocks:1"]);
  const n = o.narrow!(F({ type: "Camiseta", brand: "Blunt" }));
  assertEquals(n.sizes.map(s => `${s.label}:${s.count}`), ["P:2", "M:1", "G:2", "X1:1", "X3:1"]);
  // marcas que têm X1 em camiseta; tipos que têm G
  assertEquals(o.narrow!(F({ type: "Camiseta", size: "X1" })).brands.map(b => b.label), ["Blunt", "Chronic"]);
  assertEquals(o.narrow!(F({ size: "41" })).types.map(t => t.label), ["Tênis"]);
});

Deno.test("valor escolhido que sumiu da lista continua nela com 0 (o campo não fica em branco)", () => {
  const n = buildCatalogFilterOptions(outback).narrow!(F({ brand: "Hocks", size: "G" }));
  assertEquals(n.sizes.find(s => s.value === "G")?.count, 0);
  assertEquals(n.brands.find(b => b.value === "Hocks")?.count, 0);
});

// ---------------- tipo ----------------

Deno.test("tipo ignora caixa, acento e plural", () => {
  const ps = [prod("CAMISETA CHRONIC - X - Preto"), prod("Camisetas Chronic - Kit - Preto"), prod("Camiseta Blunt - Y - Preto"),
    prod("Short Sarja Stranger - Bege"), prod("Shorts Rip Stop Fire - Preto"), prod("Bone Chronic - A - Preto"), prod("Boné Chronic - B - Preto")];
  const o = buildCatalogFilterOptions(ps);
  assertEquals(o.types.map(t => `${t.label}:${t.count}`), ["Boné:2", "Camiseta:3", "Short:2"]);
  assertEquals(applyCatalogFilters(ps, F({ type: "Camiseta" })).length, 3);
  assertEquals(applyCatalogFilters(ps, F({ type: "Short" })).length, 2);
  assertEquals(applyCatalogFilters(ps, F({ type: "Boné" })).length, 2);
});

// ---------------- tamanho ----------------

Deno.test("grade com a cor no lugar do nome ('Preto:GG', 'Crown Of Thorns:G') ainda tem tamanho e cor", () => {
  assertEquals(variantAttrs({ Preto: "GG" }), { size: "GG", color: "Preto" });
  assertEquals(variantAttrs({ "Crown Of Thorns": "G" }), { size: "G", color: "Crown Of Thorns" });
  assertEquals(variantAttrs({ Gênero: "Unissex", Tamanho: "M" }), { size: "M", color: undefined });
  const basics = [
    prod("Camiseta Regular Basic - Preto", ["Preto:GG", "Preto:P"]),
    prod("Camiseta Oversized Pure Básica - Bordô (Suedine)", ["Thorns:G", "Thorns:M"]),
    prod("Camiseta Oversized Bulk Básica - Marmore (Algodão)", ["Gray:GG"]),
  ];
  assertEquals(names(applyCatalogFilters(basics, F({ size: "GG" }))), ["Camiseta Oversized Bulk Básica - Marmore (Algodão)", "Camiseta Regular Basic - Preto"]);
  assertEquals(names(applyCatalogFilters(basics, F({ color: "Vinho", size: "G" }))), ["Camiseta Oversized Pure Básica - Bordô (Suedine)"]);
  assertEquals(names(applyCatalogFilters(basics, F({ color: "Cinza" }))), ["Camiseta Oversized Bulk Básica - Marmore (Algodão)"]);
});

Deno.test("tamanhos equivalentes viram um só e seguem a ordem de grade", () => {
  assertEquals(["u", "Único", "UN", "TU"].map(sizeLabel), ["Único", "Único", "Único", "Único"]);
  assertEquals(sizeLabel("38-39"), "38/39");
  assertEquals(sizeLabel(" g "), "G");
  assertEquals(["Único", "X1", "GG", "44", "P", "EXG", "G", "38/39", "M", "PP"].sort(compareSizes),
    ["PP", "P", "M", "G", "GG", "EXG", "X1", "Único", "38/39", "44"]);
  const ps = [prod("Meia Chronic - A - Preto", ["Tamanho:U"]), prod("Meia Blunt - B - Preto", ["TAMANHO:Único"]),
    prod("Camiseta Chronic - C - Preto", ["Tamanho:g", "Tamanho:G=3"])];
  assertEquals(buildCatalogFilterOptions(ps).sizes.map(s => `${s.label}:${s.count}`), ["G:1", "Único:2"]);
  assertEquals(applyCatalogFilters(ps, F({ size: "Único" })).length, 2);
  assertEquals(productSizes(ps[2]), ["G"]);
});

Deno.test("tamanho com estoque zero não conta; produto sem grade não entra no filtro de tamanho", () => {
  const ps = [prod("Camiseta Blunt - A - Preto", ["Tamanho:G=0", "Tamanho:M"]), prod("Carteira Chronic - Logo - Preto")];
  assertEquals(applyCatalogFilters(ps, F({ size: "G" })).length, 0);
  assertEquals(applyCatalogFilters(ps, F({ size: "M" })).length, 1);
  assertEquals(buildCatalogFilterOptions(ps).sizes.map(s => s.label), ["M"]);
});

// ---------------- cor ----------------

Deno.test("cor em família: inglês, nome de fantasia, nome cortado e mais de uma cor", () => {
  assertEquals(colorFamilies("Gray"), ["Cinza"]);
  assertEquals(colorFamilies("Blue Zodiac"), ["Azul"]);
  assertEquals(colorFamilies("Azul Marinho"), ["Azul"]);
  assertEquals(colorFamilies("Verm", true), ["Vermelho"]);
  assertEquals(nameColors("Camiseta Chronic - 'Amar e Resistir' Preto"), ["Preto"]); // "Amar" não é Amarelo
  assertEquals(colorFamilies("Costa Del Sol"), ["Verde"]);
  assertEquals(colorFamilies("Off White (Algodão)"), ["Off White"]);
  assertEquals(colorFamilies("Preto/Amarelo"), ["Preto", "Amarelo"]);
  assertEquals(colorFamilies("Smog"), []);
  assertEquals(nameColors("Camiseta Chronic Plus Size - A Fé na Vitória Tem que Ser Inabalável"), []);
  assertEquals(nameColors("Camiseta Blunt Premium - Homer - Preto Tamanho:P;Cor:Preto"), ["Preto"]);
});

Deno.test("produto de uma cor usa a cor do nome; de várias cores, a de cada variação", () => {
  const one = prod("Camiseta Blunt Basic - Simple - Azul Marinho", ["Tamanho:G;Cor:Blue Zodiac"]);
  const sizeOnly = prod("Camiseta Chronic - 420 - Preto", ["Tamanho:M"]);
  const multi = prod("Camiseta Chronic Básica", ["Tamanho:M;Cor:Preto", "Tamanho:G;Cor:Branco"]);
  const cap = prod("Boné Snapback Fire - Box Logo - Preto/Amarelo");
  const ps = [one, sizeOnly, multi, cap];
  assertEquals(names(applyCatalogFilters(ps, F({ color: "Azul" }))), [one.name]);
  assertEquals(names(applyCatalogFilters(ps, F({ color: "Preto" }))), [cap.name, multi.name, sizeOnly.name].sort());
  assertEquals(applyCatalogFilters(ps, F({ color: "Preto", size: "G" })).length, 0); // G só existe em branco
  assertEquals(names(applyCatalogFilters(ps, F({ color: "Amarelo" }))), [cap.name]);
  assertEquals(applyCatalogFilters(ps, F({ color: "Amarelo", size: "M" })).length, 0);
  const colors = buildCatalogFilterOptions(ps).colors.map(c => c.label);
  assert(!colors.includes("Blue Zodiac") && colors.includes("Azul"));
});

// ---------------- marca ----------------

Deno.test("marca: fonte > marca conhecida no nome > palpite pela palavra que mais se repete", () => {
  const ps = [
    prod("Camiseta Streetwear Chronic - Anjo - Preto"), prod("Camiseta Chronic Oversized Colab. Dexter - Paz - Preto"),
    prod("Boné Five Panel Chronic - Tag - Preto"), prod("Óculos De Sol Chronic - Quadrado - Preto"),
    prod("Boné New Era - 9Forty - Preto"), prod("Camiseta New Era - NFL - Preto"),
    prod("Camiseta Regular Basic - Preto"), prod("Tênis Hocks Puff - Smog"), prod("Tênis Hocks Flat Lite - Ginger"),
    prod("Calça Jogger Cargo Survafel - Areia"),
  ];
  const b = resolveBrands(ps);
  assertEquals(ps.map(p => b.get(p)?.label ?? null),
    ["Chronic", "Chronic", "Chronic", "Chronic", "New Era", "New Era", null, "Hocks", "Hocks", null]);
  assertEquals(brandWords("Óculos De Sol Oak RP Juliet - Lentes Black"), ["", "", "Oak", "RP", "Juliet"]);
});

Deno.test("marca da fonte vale e marca citada no nome alcança produto sem marca; 'Fire Apparel' = 'Fire'", () => {
  const a = prod("Camiseta Fire - Lighter - Branco", [], { brand: "Fire" });
  const c = prod("Boné Snapback Fire - Box Logo - Preto", [], { brand: "Fire Apparel" });
  const d = prod("Camiseta Oversized Fire - Essentials - Preto"); // sem marca na fonte (LI)
  const e = prod("Óculos de Sol Oak RP Juliet - Lentes Black", [], { brand: "Oakley" });
  const o = buildCatalogFilterOptions([a, c, d, e]);
  assertEquals(o.brands.map(x => `${x.label}:${x.count}`), ["Fire:3", "Oakley:1"]);
  assertEquals(applyCatalogFilters([a, c, d, e], F({ brand: "Fire" })).length, 3);
  // a marca entra na busca mesmo quando o nome não diz ("Oak RP")
  assertEquals(names(applyCatalogFilters([a, c, d, e], F({ search: "oakley" }))), [e.name]);
});

// ---------------- busca ----------------

Deno.test("busca sem plural, sem feminino de cor, por SKU e por tamanho", () => {
  const ps = [prod("Camiseta Chronic - Ngm Guenta - Preto", ["Tamanho:GG"], { sku: "CAM-0420-P" }), prod("Boné Chronic - Logo - Branco")];
  assertEquals(applyCatalogFilters(ps, F({ search: "camisetas pretas" })).length, 1);
  assertEquals(applyCatalogFilters(ps, F({ search: "camiseta preta" })).length, 1);
  assertEquals(applyCatalogFilters(ps, F({ search: "bone branca" })).length, 1);
  assertEquals(applyCatalogFilters(ps, F({ search: "0420" })).length, 1);
  assertEquals(applyCatalogFilters(ps, F({ search: "guenta gg" })).length, 1);
  assertEquals(applyCatalogFilters(ps, F({ search: "camiseta branca" })).length, 0);
});

// ---------------- estado ----------------

Deno.test("contagem de filtros e 'Limpar filtros'", () => {
  assertEquals(hasActiveFilters(DEFAULT_CATALOG_FILTERS), false);
  assertEquals(hasActiveFilters(F({ brand: "Blunt" })), true);
  assertEquals(hasActiveFilters(F({ onlyInStock: false })), true);
  assertEquals(hasActiveFilters({ ...DEFAULT_CATALOG_FILTERS, onlyInStock: false }, { ...DEFAULT_CATALOG_FILTERS, onlyInStock: false }), false);
  assertEquals(facetFilterCount(F({ type: "Camiseta", brand: "Blunt", size: "G", search: "x" })), 3);
});
