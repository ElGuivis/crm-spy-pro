/**
 * A Matriz RFM tem o catálogo de segmentos em três lugares: a tela (src/lib/rfm/segments.ts), o motor
 * (supabase/functions/rfm-calculator/rfm-segments.ts) e o SQL de get_rfm_overview (a migration MAIS NOVA que a define:
 * a 20261217000002 foi substituída pela 20261217000004; antes o teste lia a velha e não pegava mudança na nova).
 * Este teste confere que nomes, grupos, ordem e ação batem nos três.
 * Rodar: deno test --no-check --allow-read scripts/rfm-segments-sync.test.ts   (fora do CI; o src importa sem extensão)
 */
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { RFM_GROUPS, RFM_HISTORIC, RFM_SEGMENTS } from "../src/lib/rfm/segments.ts";
import { ENGINE_SEGMENTS, HISTORIC_ACTION, HISTORIC_LABEL } from "../supabase/functions/rfm-calculator/rfm-segments.ts";

const MIGRATIONS = new URL("../supabase/migrations/", import.meta.url);

/** Texto da migration mais nova (pelo nome) que cria/troca get_rfm_overview: é a que vale no banco. */
async function latestOverviewSql(): Promise<string> {
  const names: string[] = [];
  for await (const e of Deno.readDir(MIGRATIONS)) if (e.isFile && e.name.endsWith(".sql")) names.push(e.name);
  for (const name of names.sort().reverse()) {
    const sql = await Deno.readTextFile(new URL(name, MIGRATIONS));
    if (sql.includes("FUNCTION public.get_rfm_overview")) return sql;
  }
  throw new Error("nenhuma migration define get_rfm_overview");
}

Deno.test("motor x tela: mesmos segmentos, grupos, ordem de valor e próximo passo", () => {
  const ui = RFM_SEGMENTS.map((s) => ({ name: s.name, group: s.group, rank: s.rank, action: s.action }));
  const engine = ENGINE_SEGMENTS.map((s) => ({ name: s.name, group: s.group, rank: s.rank, action: s.action }));
  assertEquals(engine, ui);
});

Deno.test("motor x tela: cada grupo tem exatamente os segmentos do catálogo", () => {
  for (const g of RFM_GROUPS) {
    const fromEngine = ENGINE_SEGMENTS.filter((s) => s.group === g.key).map((s) => s.name).sort();
    assertEquals(fromEngine, [...g.segments].sort(), g.key);
  }
});

Deno.test("motor x tela: base histórica", () => {
  assertEquals(HISTORIC_LABEL, RFM_HISTORIC.title);
  assertEquals(HISTORIC_ACTION, RFM_HISTORIC.action);
});

Deno.test("SQL (get_rfm_overview) x motor: mesma lista de segmentos, grupos e ordem", async () => {
  const sql = await latestOverviewSql();
  const block = sql.slice(sql.indexOf("WITH cat(name, grp, rank) AS ("), sql.indexOf("), grps(key, ord) AS ("));
  const rows = [...block.matchAll(/\('([^']+)', '([a-z]+)', (\d+)\)/g)].map((m) => ({ name: m[1], group: m[2], rank: Number(m[3]) }));
  assertEquals(rows, ENGINE_SEGMENTS.map((s) => ({ name: s.name, group: s.group, rank: s.rank })));
  const grps = sql.slice(sql.indexOf("), grps(key, ord) AS ("), sql.indexOf("), s AS MATERIALIZED ("));
  assertEquals([...grps.matchAll(/\('([a-z]+)', \d\)/g)].map((m) => m[1]), RFM_GROUPS.map((g) => g.key));
});
