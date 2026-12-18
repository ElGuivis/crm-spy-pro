import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { liParentId, pickSome } from "../_shared/li-sync-product-save.ts";

Deno.test("liParentId: link do pai vira número; resto é nulo", () => {
  assertEquals(liParentId("/api/v1/produto/405900680"), 405900680);
  assertEquals(liParentId(null), null);
  assertEquals(liParentId("/api/v1/categoria/1"), null);
});

Deno.test("pickSome: cabe no limite = todos na ordem", () => {
  assertEquals(pickSome([3, 2, 1], 10), [3, 2, 1]);
});

Deno.test("pickSome: acima do limite sorteia sem repetir (pai apagado não ocupa sempre a mesma vaga)", () => {
  const list = Array.from({ length: 15 }, (_, i) => 100 - i);
  const a = pickSome(list, 10, () => 0);
  const b = pickSome(list, 10, () => 0.999);
  assertEquals(a.length, 10);
  assertEquals(new Set(a).size, 10);
  assertEquals(a.every((x) => list.includes(x)), true);
  assertEquals(a.join() === b.join(), false);
  // ao longo de várias rodadas, todos acabam sorteados
  const seen = new Set<number>();
  for (let i = 0; i < 50; i++) pickSome(list, 10).forEach((x) => seen.add(x));
  assertEquals(seen.size, 15);
});
