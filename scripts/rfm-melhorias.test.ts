/**
 * Melhorias da Matriz RFM (18/12/2026) no lado da tela e da migration: pct(null), clique duplo em "Agir"
 * e a migration 20261218000010 (2ª compra em outro dia de Brasília).
 * Rodar (o src usa o alias "@/": crie um mapa temporário com o caminho absoluto do repositório):
 *   echo '{"imports":{"@/":"file:///CAMINHO/DO/REPO/src/"}}' > %TEMP%/rfm-map.json
 *   deno test --no-check --unstable-sloppy-imports --allow-read --import-map=%TEMP%/rfm-map.json scripts/rfm-melhorias.test.ts
 */
import { assertEquals, assertStringIncludes } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { pct } from "../src/lib/rfm/format.ts";
import { recencyRange } from "../src/lib/rfm/rulers.ts";
import { createInFlight } from "../src/components/rfm/actions/inflight.ts";

Deno.test("pct: sem valor mostra traço, nunca 0%/NaN%/null%", () => {
  assertEquals(pct(null), "—");
  assertEquals(pct(undefined), "—");
  assertEquals(pct(Number.NaN), "—");
  assertEquals(pct(Number.POSITIVE_INFINITY), "—");
  assertEquals(pct(0), "0%");
  assertEquals(pct(12), "12%");
  assertEquals(pct(12.5), "12,5%");
});

Deno.test("régua em texto continua igual depois da divisão do format.ts", () => {
  assertEquals(recencyRange([46, 92, 186, 365], 5), "até 46 dias");
  assertEquals(recencyRange([46, 92, 186, 365], 1), "mais de 365 dias");
});

Deno.test("clique duplo: mesma chave divide a mesma preparação; chaves diferentes não", async () => {
  const f = createInFlight<number>();
  let started = 0;
  let release!: (n: number) => void;
  const start = () => { started++; return new Promise<number>((r) => { release = r; }); };
  const a = f.run("k", start);
  const b = f.run("k", start);
  assertEquals(started, 1);
  assertEquals(f.size, 1);
  const c = f.run("outra", () => Promise.resolve(7));
  assertEquals(await c, 7);
  release(42);
  assertEquals(await a, 42);
  assertEquals(await b, 42);
  await Promise.resolve();
  assertEquals(f.size, 0);
  // depois de terminar, uma nova chamada começa outra preparação (o servidor reaproveita o público igual)
  assertEquals(await f.run("k", () => Promise.resolve(1)), 1);
  assertEquals(started, 1);
});

Deno.test("clique duplo: erro libera a chave para tentar de novo", async () => {
  const f = createInFlight<number>();
  await f.run("k", () => Promise.reject(new Error("x"))).catch(() => undefined);
  assertEquals(await f.run("k", () => Promise.resolve(5)), 5);
});

Deno.test("migration 20261218000010: 2ª compra em outro dia de Brasília, nas duas origens", async () => {
  const sql = await Deno.readTextFile(new URL("../supabase/migrations/20261218000010_rfm_melhorias.sql", import.meta.url));
  const dayRule = "(d.at AT TIME ZONE 'America/Sao_Paulo')::date > (d.first_c AT TIME ZONE 'America/Sao_Paulo')::date";
  assertEquals(sql.split(dayRule).length - 1, 2); // Bling e Loja Integrada
  assertEquals(sql.includes("first_c + interval '1 day'"), false);
  assertEquals(sql.includes("SECURITY DEFINER"), false);
  assertStringIncludes(sql, "TO service_role");
  assertStringIncludes(sql, "REVOKE ALL ON FUNCTION public.rfm_customer_metrics");
});
