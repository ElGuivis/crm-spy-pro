/**
 * Auditoria do Catálogo WhatsApp: o que entra na lista e com que estoque/variação/foto/preço (23/11/2026; refeita
 * em 16/12/2026 para os dados das 3 lojas: LI Use Chronic, LI Outback e Bling Outback).
 *
 * Monta o catálogo com o MESMO código da tela (LI: RPC get_catalog_products + normalizeLiCatalogRows; Bling:
 * buildBlingCatalog) e confere com fontes independentes:
 *  - LI: linhas de li_products (tipo, pai, ativo, removido, estoque) e li_grade_variations; amostra na API da loja;
 *  - Bling: linhas de bling_products (situação, pai, estoque, fotos); amostra na API do Bling (só GET; usa o token
 *    salvo só se ainda valer por 10 min, nunca renova);
 *  - Outback: estoque da LI x Bling pelo SKU.
 * Regras:
 *  1. removido na LI / excluído no Bling nunca aparece; variação nunca vira produto solto ("Tamanho:P" no nome);
 *  2. estoque do produto = soma das variações à venda (ativas, não removidas/excluídas, > 0) e cada variação à venda
 *     está no produto com os mesmos valores de grade (tamanho e cor);
 *  3. toda variação do catálogo tem tamanho ou cor reconhecidos (Tamanho/Cor);
 *  4. foto: nunca o link assinado do S3 do Bling (vence em < 1 h); preço = o da loja (promocional quando houver);
 *  5. filtro (reprodução do caso "Blunt num tamanho"): busca "camiseta blunt" + cada tamanho devolve exatamente
 *     as camisetas Blunt com esse tamanho em estoque.
 * Só lê. Rodar NA VPS (a chave não sai de lá), por exemplo:
 *   docker run --rm --network supabase_default -v <repo>:/w -w /w -e SUPABASE_URL=http://supabase-gateway:8000 \
 *     -e SERVICE_KEY="$(grep ^SERVICE_ROLE_KEY= /opt/supabase/.env | cut -d= -f2-)" denoland/deno:1.46.3 \
 *     deno run --no-check --allow-env --allow-net --allow-read scripts/audit-catalog-filters.ts
 * LIVE_SAMPLE=0 desliga as amostras nas APIs (padrão 30). RPC_JSON_DIR: ver auditLi.
 */
import { applyCatalogFilters, baseCatalog, DEFAULT_CATALOG_FILTERS } from "../src/components/catalogo/catalogFilters.ts";
import {
  buildBlingCatalog, isBlingSignedUrl, normalizeLiCatalogRows,
  type BlingProductRow, type CatalogProduct, type LiCatalogRow,
} from "../src/components/catalogo/catalogoHelpers.ts";
import type { BlingChildRow } from "../src/components/catalogo/blingVariations.ts";

const URL_ = Deno.env.get("SUPABASE_URL") ?? "https://api.spypro.com.br";
const KEY = Deno.env.get("SERVICE_KEY") ?? "";
const H = { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" };
const LIVE = Number(Deno.env.get("LIVE_SAMPLE") ?? "30");
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function rest<T>(path: string): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const r = await fetch(`${URL_}/rest/v1/${path}`, { headers: { ...H, Range: `${from}-${from + 999}` } });
    if (!r.ok) throw new Error(`${path.slice(0, 60)}: ${r.status} ${await r.text()}`);
    const d = await r.json() as T[];
    out.push(...d);
    if (d.length < 1000) return out;
  }
}
async function rpc<T>(fn: string, body: unknown): Promise<T> {
  const r = await fetch(`${URL_}/rest/v1/rpc/${fn}`, { method: "POST", headers: H, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${fn}: ${r.status} ${await r.text()}`);
  return await r.json() as T;
}

let failures = 0;
const problems: string[] = [];
const perStore = new Map<string, number>();
/** guarda até 30 mensagens por loja (o total conta tudo) */
function fail(msg: string) {
  failures++;
  const store = msg.split(":")[0];
  perStore.set(store, (perStore.get(store) ?? 0) + 1);
  if ((perStore.get(store) ?? 0) <= 30) problems.push(msg);
}
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
/** valores da grade, sem ordem nem caixa ("GG|preto") — compara sem depender do nome das chaves */
const valuesKey = (vals: string[]) => vals.map(v => fold(v)).filter(Boolean).sort().join("|");
const GENERIC_KEYS = new Set(["tamanho", "tamanhos", "tam", "size", "numeracao", "numero", "num", "cor", "cores", "color", "colour"]);
/** chave da variação: valores + nome de chave que não é Tamanho/Cor ("Branco:M" = branco|m, igual a Tamanho:M;Cor:Branco) */
const attrsKey = (attrs: Record<string, string>) =>
  valuesKey(Object.entries(attrs).flatMap(([k, v]) => GENERIC_KEYS.has(fold(k)) ? [v] : [k, v]));
const SIZE_RE = /^(rn|pp|p|m|g|gg|xg|xgg|eg|egg|exg|xxg|g[1-5]|x[1-5]|u|un|unico|tu|\d{1,2}([/-]\d{1,2})?)$/;
/** tamanho da variação pela fonte: chave Tamanho/Numeração, senão o valor com cara de tamanho ("Preto:GG") */
function truthSize(pairs: Record<string, string>): string | undefined {
  for (const [k, v] of Object.entries(pairs)) if (/^(tamanho|tam|size|numeracao|numero)$/.test(fold(k))) return v.trim();
  for (const v of Object.values(pairs)) if (SIZE_RE.test(fold(v))) return v.trim();
  return undefined;
}
const sumStock = (vs: { stock: number }[]) => vs.reduce((s, v) => s + v.stock, 0);

interface TruthVariant { values: string; size?: string; stock: number; ref: string }
interface Truth { name: string; stock: number; variants: TruthVariant[]; price: number | null; brand?: string | null }

/** Confere o catálogo montado pela tela com a verdade do banco (regras 1 a 4). */
function compare(label: string, products: CatalogProduct[], truth: Map<string, Truth>, forbidden: Set<string>) {
  const base = baseCatalog(products, DEFAULT_CATALOG_FILTERS);
  const withStock = products.filter(p => p.stock > 0);
  console.log(`\n=== ${label}: ${products.length} no catálogo, ${withStock.length} com estoque; na tela (padrão): ${base.visible.length}` +
    ` | sem foto ocultos ${base.withoutPhoto} | fora do site ${base.offSite}`);
  let wrongStock = 0, missingVar = 0, extraVar = 0, noAttr = 0, badPrice = 0;
  for (const p of products) {
    if (forbidden.has(p.id)) fail(`${label}: "${p.name}" está removido/excluído na loja e aparece no catálogo`);
    if (/\b(tamanho|cor):\S/i.test(p.name) && p.stock > 0) fail(`${label}: variação solta como produto: "${p.name}"`);
    for (const u of p.images) if (isBlingSignedUrl(u)) fail(`${label}: "${p.name}" usa link assinado do Bling (vence em < 1 h)`);
    for (const v of p.variants) if (v.stock > 0 && !v.attrs.Tamanho && !v.attrs.Cor) { noAttr++; if (noAttr <= 5) console.log(`  (aviso) variação sem tamanho/cor em "${p.name}": ${JSON.stringify(v.attrs)}`); }
    const t = truth.get(p.id);
    if (!t) continue;
    if (Math.abs(p.stock - t.stock) > 0.001) { wrongStock++; fail(`${label}: estoque de "${p.name}" ${p.stock}, fonte ${t.stock}`); }
    const got = new Map<string, number>();
    for (const v of p.variants) got.set(attrsKey(v.attrs), (got.get(attrsKey(v.attrs)) ?? 0) + v.stock);
    for (const tv of t.variants) {
      if (tv.stock <= 0) continue;
      if (got.get(tv.values) !== tv.stock) { missingVar++; fail(`${label}: "${p.name}" variação ${tv.values} (${tv.stock}) ausente ou com outro estoque (${got.get(tv.values) ?? 0})`); }
    }
    for (const [k, n] of got) if (n > 0 && !t.variants.some(tv => tv.values === k && tv.stock > 0)) { extraVar++; fail(`${label}: "${p.name}" oferece ${k} (${n}) que a fonte não tem à venda`); }
    if (t.price != null && p.stock > 0 && Math.abs((p.price ?? 0) - t.price) > 0.009) { badPrice++; fail(`${label}: preço de "${p.name}" ${p.price}, fonte ${t.price}`); }
  }
  let absent = 0;
  for (const [id, t] of truth) if (t.stock > 0 && !products.some(p => p.id === id)) { absent++; fail(`${label}: "${t.name}" tem ${t.stock} à venda e não está no catálogo`); }
  const brands = new Map<string, number>();
  for (const p of base.visible) brands.set(p.brand ?? "(sem marca da fonte)", (brands.get(p.brand ?? "(sem marca da fonte)") ?? 0) + 1);
  console.log(`  estoque errado ${wrongStock} | variação faltando ${missingVar} | variação a mais ${extraVar} | variação sem tamanho/cor ${noAttr}` +
    ` | preço errado ${badPrice} | à venda fora do catálogo ${absent}`);
  console.log(`  marcas na tela: ${[...brands].sort((a, b) => b[1] - a[1]).map(([b, n]) => `${b} ${n}`).join(", ")}`);
  console.log(`  sem foto (ocultos): ${withStock.filter(p => !p.imageUrl).map(p => p.name).slice(0, 60).join(" | ")}`);
  return base.visible;
}

/** Regra 5: "camiseta blunt" + cada tamanho = exatamente as camisetas Blunt com o tamanho em estoque. */
function blunt(label: string, visible: CatalogProduct[], truth: Map<string, Truth>) {
  const out: string[] = [];
  for (const size of ["P", "M", "G", "GG", "EXG", "X1", "X2", "X3"]) {
    const expected = new Set(visible.filter(p => /^camiseta\b/.test(fold(p.name)) && fold(p.name).includes("blunt")
      && (truth.get(p.id)?.variants ?? []).some(v => v.stock > 0 && v.size && fold(v.size) === fold(size))).map(p => p.id));
    let got: CatalogProduct[] = [];
    try { got = applyCatalogFilters(visible, { ...DEFAULT_CATALOG_FILTERS, search: "camiseta blunt", size }); }
    catch (e) { fail(`${label}: filtro quebrou (${e instanceof Error ? e.message : e})`); return; }
    const ids = new Set(got.map(p => p.id));
    for (const id of expected) if (!ids.has(id)) fail(`${label}: [blunt ${size}] "${visible.find(p => p.id === id)?.name}" tem ${size} e ficou de fora`);
    for (const p of got) if (!expected.has(p.id)) fail(`${label}: [blunt ${size}] "${p.name}" não é camiseta Blunt com ${size} em estoque`);
    out.push(`${size} ${got.length}/${expected.size}`);
  }
  console.log(`  filtro "camiseta blunt" + tamanho (achou/esperado): ${out.join(", ")}`);
}

// ---------------- Loja Integrada ----------------
interface LiRow {
  id: string; lid: number; name: string | null; active: boolean; stock: number | null; price: number | null;
  promotional_price: number | null; sku: string | null; tipo: string | null; pai: string | null; variacoes: string[] | null;
  qty: number | null; removido: boolean | null; updated_at_local: string | null;
}
interface Grade { variation_id: number; grade_name: string; name: string }
const LI_COLS = "id,lid:loja_integrada_product_id,name,active,stock,price,promotional_price,sku,updated_at_local," +
  "tipo:raw_json->>tipo,pai:raw_json->>pai,variacoes:raw_json->variacoes,qty:raw_json->estoque_quantidade,removido:raw_json->removido";

async function auditLi(integrationId: string, label: string, liveSample: number) {
  // RPC_JSON_DIR: confere a saída de uma versão nova da RPC antes de aplicar (<dir>/<integração>.json = json_agg do corpo)
  const dir = Deno.env.get("RPC_JSON_DIR");
  const rows = dir ? JSON.parse(await Deno.readTextFile(`${dir}/${integrationId}.json`)) as LiCatalogRow[]
    : await rpc<LiCatalogRow[]>("get_catalog_products", { p_integration_id: integrationId });
  const products = normalizeLiCatalogRows(rows);
  const li = await rest<LiRow>(`li_products?integration_id=eq.${integrationId}&select=${LI_COLS}&order=id`);
  const grades = new Map((await rest<Grade>(`li_grade_variations?integration_id=eq.${integrationId}&select=variation_id,grade_name,name`)).map(g => [g.variation_id, g]));
  const qty = (r: LiRow) => Math.max(Number(r.qty ?? r.stock) || 0, 0);
  const eff = (r: LiRow) => (Number(r.promotional_price) > 0 ? Number(r.promotional_price) : r.price == null ? null : Number(r.price));
  const parents = new Map(li.filter(r => r.tipo !== "atributo_opcao").map(r => [r.lid, r]));
  const forbidden = new Set(li.filter(r => r.removido === true).map(r => r.id));
  const truth = new Map<string, Truth>();
  const orphanGroups = new Map<number, LiRow[]>();
  const sample: { lid: number; parent: string; stock: number }[] = [];
  for (const r of li) if (r.tipo !== "atributo_opcao" && !r.removido) truth.set(r.id, { name: r.name ?? "", stock: r.tipo === "atributo" ? 0 : qty(r), variants: [], price: eff(r) });
  for (const r of li) {
    if (r.tipo !== "atributo_opcao" || !r.active || r.removido || qty(r) <= 0) continue;
    const paiId = Number(String(r.pai ?? "").match(/(\d+)$/)?.[1]);
    const parent = parents.get(paiId);
    if (parent?.removido) continue;
    const pairs: Record<string, string> = {};
    for (const v of r.variacoes ?? []) { const g = grades.get(Number(String(v).match(/(\d+)$/)?.[1])); if (g) pairs[g.grade_name] = g.name; }
    if (!Object.keys(pairs).length) {
      const tail = (r.name ?? "").slice((parent?.name ?? "").length);
      for (const part of tail.split(";")) { const i = part.indexOf(":"); if (i > 0) pairs[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
    }
    const tv = { values: attrsKey(pairs), size: truthSize(pairs), stock: qty(r), ref: String(r.lid) };
    sample.push({ lid: r.lid, parent: parent?.name ?? r.name ?? "", stock: qty(r) });
    if (!parent) { orphanGroups.set(paiId, [...(orphanGroups.get(paiId) ?? []), r]); continue; }
    const t = truth.get(parent.id)!;
    t.variants.push(tv);
    t.stock += tv.stock;
  }
  // variações sem pai: depois da migration 20261216000002, UM produto por pai ausente (antes, um por tamanho)
  const looseIds = new Set([...orphanGroups.values()].flat().map(r => r.id));
  const looseInCatalog = products.filter(p => looseIds.has(p.id));
  console.log(`\n(${label}: ${li.length} linhas; removidas ${forbidden.size}; pais ausentes com variação à venda: ${orphanGroups.size}` +
    ` (${looseIds.size} variações) → no catálogo como ${looseInCatalog.length} produto(s)${looseInCatalog.length > orphanGroups.size ? " = SOLTAS (RPC antiga)" : ""})`);
  for (const [pai, rows] of orphanGroups) {
    const ids = new Set(rows.map(r => r.id));
    const inCat = products.filter(p => ids.has(p.id));
    const want = rows.map(r => ({ stock: qty(r), values: attrsKey(Object.fromEntries((r.variacoes ?? [])
      .map(v => grades.get(Number(String(v).match(/(\d+)$/)?.[1]))).filter((g): g is Grade => !!g).map(g => [g.grade_name, g.name]))) }));
    const one = inCat.length === 1 ? inCat[0] : null;
    const ok = !!one && /\b(tamanho|cor):/i.test(one.name) === false && want.every(w => one.variants.some(v => v.stock === w.stock && attrsKey(v.attrs) === w.values));
    console.log(`   pai ${pai} ausente (${rows.length} variações, ${sumStock(want)} peças): ${ok ? `OK, 1 produto "${one!.name}"` : `${inCat.length} produto(s) soltos`} — ${rows[0].name}`);
    if (!ok) fail(`${label}: variações do pai ausente ${pai} saem como ${inCat.length} produto(s) soltos ("${rows[0].name}")`);
  }
  const fresh = li.filter(r => r.tipo === "atributo_opcao" && qty(r) > 0).map(r => Date.parse(r.updated_at_local ?? "") || 0);
  if (fresh.length) console.log(`  frescor: variação com estoque mais antiga atualizada há ${Math.round((Date.now() - Math.min(...fresh)) / 60_000)} min`);
  const visible = compare(label, products.filter(p => !looseIds.has(p.id)), truth, forbidden);
  blunt(label, visible, truth);
  if (liveSample) await liveLi(integrationId, label, sample, liveSample, products, li);
  return li;
}

async function liveLi(integrationId: string, label: string, sample: { lid: number; parent: string; stock: number }[], n: number, products: CatalogProduct[], li: LiRow[]) {
  const tok = (await rest<{ api_key: string }>(`integrations?id=eq.${integrationId}&select=api_key`))[0]?.api_key;
  if (!tok) return;
  const auth = { Authorization: `Basic ${tok.trim().replace(/^Basic\s+/i, "")}` };
  let soldOut = 0, diff = 0, priceBad = 0, checked = 0;
  for (const k of sample.sort(() => Math.random() - 0.5).slice(0, n)) {
    const r = await fetch(`https://api.awsli.com.br/v1/produto_estoque/${k.lid}`, { headers: auth });
    await sleep(700);
    if (!r.ok) { await r.body?.cancel(); continue; }
    const d = await r.json() as { quantidade_disponivel?: number; quantidade?: number };
    const live = Number(d.quantidade_disponivel ?? d.quantidade ?? 0);
    checked++;
    if (live <= 0) { soldOut++; fail(`${label}: variação ${k.lid} de "${k.parent}" ESGOTADA na loja e o catálogo oferece (${k.stock})`); }
    else if (live !== k.stock) diff++;
  }
  const lidOf = new Map(li.map(r => [r.id, r.lid]));
  const priced = products.filter(p => p.stock > 0 && p.imageUrl && p.onSite).sort(() => Math.random() - 0.5).slice(0, Math.ceil(n / 2));
  for (const p of priced) {
    const r = await fetch(`https://api.awsli.com.br/v1/produto_preco/${lidOf.get(p.id)}`, { headers: auth });
    await sleep(700);
    if (!r.ok) { await r.body?.cancel(); continue; }
    const d = await r.json() as { cheio?: string; promocional?: string | null };
    const live = Number(d.promocional) > 0 ? Number(d.promocional) : Number(d.cheio);
    if (live && p.price && Math.abs(live - p.price) > 0.009) { priceBad++; fail(`${label}: preço de "${p.name}" na loja agora ${live}, catálogo ${p.price}`); }
  }
  console.log(`  API da loja: ${checked} variações (esgotadas oferecidas ${soldOut}, quantidade diferente mas > 0 ${diff}); ${priced.length} preços (diferentes ${priceBad})`);
}

// ---------------- Bling ----------------
type BlingRow = BlingChildRow & { codigo: string | null; synced_at: string | null; id: string };

async function auditBling(integrationId: string, label: string, liveSample: number, liOutback?: LiRow[]) {
  const parents = await rest<BlingProductRow>(`bling_products?integration_id=eq.${integrationId}&produto_pai_id=is.null&select=id,bling_id,nome,preco,estoque_atual,imagem_url,imagens,codigo,variacoes,created_at,situacao,marca&order=id`);
  const rows = await rest<BlingRow>(`bling_products?integration_id=eq.${integrationId}&select=id,bling_id,produto_pai_id,nome,estoque_atual,situacao,codigo,synced_at&order=id`);
  const products = buildBlingCatalog(parents, rows);
  // verdade independente: filhos por produto_pai_id OU pelo id no JSON do pai; só situação A conta
  const byBling = new Map(rows.map(r => [Number(r.bling_id), r]));
  const kidsOf = new Map<number, BlingRow[]>();
  for (const r of rows) if (r.produto_pai_id != null) kidsOf.set(Number(r.produto_pai_id), [...(kidsOf.get(Number(r.produto_pai_id)) ?? []), r]);
  for (const p of parents) for (const v of (Array.isArray(p.variacoes) ? p.variacoes as { id?: number }[] : [])) {
    const r = byBling.get(Number(v?.id));
    if (r && r.produto_pai_id == null) kidsOf.set(Number(p.bling_id), [...(kidsOf.get(Number(p.bling_id)) ?? []), r]);
  }
  const kidIds = new Set([...kidsOf.values()].flat().map(r => Number(r.bling_id)));
  const forbidden = new Set(parents.filter(p => p.situacao === "E").map(p => p.id));
  const truth = new Map<string, Truth>();
  for (const p of parents) {
    if (p.situacao === "E" || kidIds.has(Number(p.bling_id))) continue;
    const kids = (kidsOf.get(Number(p.bling_id)) ?? []).filter(k => k.situacao === "A" && Number(k.estoque_atual) > 0);
    const variants = kids.map(k => {
      const pairs: Record<string, string> = {};
      const tail = (k.nome ?? "").startsWith(p.nome) ? (k.nome ?? "").slice(p.nome.length) : (k.nome ?? "").replace(/^.*\s(?=\S+:)/, "");
      for (const part of tail.split(";")) { const i = part.indexOf(":"); if (i > 0) pairs[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
      return { values: attrsKey(pairs), size: truthSize(pairs), stock: Number(k.estoque_atual), ref: String(k.bling_id) };
    });
    truth.set(p.id, { name: p.nome, stock: Math.max(Number(p.estoque_atual) || 0, 0) + sumStock(variants), variants, price: p.preco, brand: p.marca });
  }
  const excludedKids = rows.filter(r => r.situacao !== "A" && r.produto_pai_id != null && Number(r.estoque_atual) > 0);
  const stale = rows.filter(r => Number(r.estoque_atual) > 0).map(r => Date.parse(r.synced_at ?? "") || 0);
  console.log(`\n(${label}: ${parents.length} pais, ${rows.length - parents.length} variações; excluídos no Bling: ${forbidden.size} pais,` +
    ` ${excludedKids.length} variações com saldo (${sumStock(excludedKids.map(k => ({ stock: Number(k.estoque_atual) })))} peças) que NÃO podem contar;` +
    ` estoque mais antigo conferido há ${stale.length ? Math.round((Date.now() - Math.min(...stale)) / 60_000) : "?"} min)`);
  const signedOnly = parents.filter(p => p.situacao !== "E" && (truth.get(p.id)?.stock ?? 0) > 0
    && !(Array.isArray(p.imagens) && p.imagens.length) && p.imagem_url && isBlingSignedUrl(p.imagem_url));
  console.log(`  com estoque e só a miniatura assinada do Bling (sem cópia no Storage): ${signedOnly.map(p => p.nome).join(" | ") || "nenhum"}`);
  const visible = compare(label, products, truth, forbidden);
  for (const p of products) { const t = truth.get(p.id); if (t && (t.brand ?? null) !== (p.brand ?? null) && (t.brand ?? "").trim() !== (p.brand ?? "")) fail(`${label}: marca de "${p.name}" ${p.brand}, Bling ${t.brand}`); }
  blunt(label, visible, truth);
  if (liOutback) crossStores(label, rows, liOutback);
  if (liveSample) await liveBling(integrationId, label, rows, signedOnly, liveSample);
}

/** Outback: o mesmo SKU na LI e no Bling (o Bling manda o estoque para a loja). */
function crossStores(label: string, rows: BlingRow[], li: LiRow[]) {
  const bySku = new Map(rows.filter(r => r.codigo && r.situacao === "A").map(r => [r.codigo!, r]));
  let same = 0;
  const diffs: string[] = [];
  for (const r of li) {
    if (r.tipo === "atributo" || !r.sku || r.removido) continue;
    const b = bySku.get(r.sku);
    if (!b) continue;
    const lq = Math.max(Number(r.qty ?? r.stock) || 0, 0), bq = Math.max(Number(b.estoque_atual) || 0, 0);
    if (lq === bq) same++; else diffs.push(`${r.name} LI ${lq} x Bling ${bq}`);
  }
  console.log(`  LI x Bling pelo SKU: ${same} iguais, ${diffs.length} diferentes${diffs.length ? `: ${diffs.slice(0, 10).join(" | ")}` : ""}`);
}

async function liveBling(integrationId: string, label: string, rows: BlingRow[], signedOnly: BlingProductRow[], n: number) {
  const integ = (await rest<{ tenant_id: string }>(`integrations?id=eq.${integrationId}&select=tenant_id`))[0];
  const conn = (await rest<{ access_token_encrypted: string | null; token_expires_at: string }>(
    `bling_connections?tenant_id=eq.${integ?.tenant_id}&status=eq.connected&select=access_token_encrypted,token_expires_at&order=created_at.desc&limit=1`))[0];
  if (!conn?.access_token_encrypted || Date.parse(conn.token_expires_at) < Date.now() + 10 * 60_000) {
    console.log("  API do Bling: token vence em menos de 10 min (o job renova); amostra pulada"); return;
  }
  const token = await rpc<string | null>("decrypt_secret", { _ciphertext: conn.access_token_encrypted });
  if (!token) { console.log("  API do Bling: token ilegível; amostra pulada"); return; }
  const get = async (id: number) => {
    const r = await fetch(`https://api.bling.com.br/Api/v3/produtos/${id}`, { headers: { Authorization: `Bearer ${token}`, Accept: "application/json" } });
    await sleep(400); // limite do Bling: 3 por segundo
    if (!r.ok) { await r.body?.cancel(); return null; }
    return (await r.json() as { data?: Record<string, unknown> }).data ?? null;
  };
  const kids = rows.filter(r => r.produto_pai_id != null && r.situacao === "A");
  const pick = [...kids.filter(r => Number(r.estoque_atual) > 0).sort(() => Math.random() - 0.5).slice(0, n),
    ...kids.filter(r => Number(r.estoque_atual) <= 0).sort(() => Math.random() - 0.5).slice(0, Math.ceil(n / 3))];
  let checked = 0, diff = 0, soldOut = 0, appeared = 0;
  for (const r of pick) {
    const d = await get(Number(r.bling_id));
    if (!d) continue;
    checked++;
    const live = Number((d.estoque as { saldoVirtualTotal?: number } | undefined)?.saldoVirtualTotal ?? 0);
    const ours = Math.max(Number(r.estoque_atual) || 0, 0);
    if (live !== ours) {
      diff++;
      if (ours > 0 && live <= 0) { soldOut++; fail(`${label}: "${r.nome}" ESGOTADA no Bling e o catálogo oferece (${ours}; conferido há ${Math.round((Date.now() - Date.parse(r.synced_at ?? "")) / 60_000)} min)`); }
      if (ours <= 0 && live > 0) appeared++;
    }
  }
  console.log(`  API do Bling: ${checked} variações (diferentes ${diff}: esgotadas oferecidas ${soldOut}, voltaram ao estoque e não aparecem ${appeared})`);
  for (const p of signedOnly.slice(0, 10)) {
    const d = await get(Number(p.bling_id));
    const imgs = (d?.midia as { imagens?: { internas?: unknown[]; externas?: unknown[] } } | undefined)?.imagens;
    const nImg = (imgs?.internas?.length ?? 0) + (imgs?.externas?.length ?? 0);
    console.log(`   "${p.nome}": ${nImg} foto(s) no detalhe do Bling${nImg ? " → a cópia para o Storage falhou (rodar o enriquecimento de novo)" : " → cadastrar foto no Bling"}`);
  }
}

if (!KEY) { console.error("SERVICE_KEY ausente"); Deno.exit(2); }
await auditLi("be7cd06d-da27-47af-b632-84f5aece5d92", "LI Use Chronic", LIVE);
const liOutback = await auditLi("692d790d-aee7-47ef-a68f-8462d85df052", "LI Outback", Math.min(LIVE, 10));
await auditBling("5e7570b5-5763-449f-b585-1bcf43da8d6c", "Bling Outback", LIVE, liOutback);

console.log(`\n==== ${failures === 0 ? "OK: nenhum problema" : `${failures} problema(s): ${[...perStore].map(([k, n]) => `${k} ${n}`).join(", ")}`} ====`);
for (const p of problems) console.log(" - " + p);
Deno.exit(failures ? 1 : 0);
