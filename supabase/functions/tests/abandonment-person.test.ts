import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { phoneForms } from "../abandonment-processor/person.ts";

Deno.test("mesmo celular com/sem 55 e com/sem o nono dígito", () => {
  const a = new Set(phoneForms("3182916988"));    // 10 dígitos, sem o 9
  const b = new Set(phoneForms("31982916988"));   // 11 dígitos, com o 9
  for (const v of ["3182916988", "31982916988", "553182916988", "5531982916988"]) {
    assertEquals(a.has(v), true, `sem 9 deveria casar ${v}`);
    assertEquals(b.has(v), true, `com 9 deveria casar ${v}`);
  }
  assertEquals(new Set(phoneForms("5531982916988")).has("3182916988"), true);
  assertEquals(phoneForms("(31) 98291-6988").includes("(31) 98291-6988"), true); // texto original também entra
});

Deno.test("telefone curto ou vazio não gera formas", () => {
  assertEquals(phoneForms(null), []);
  assertEquals(phoneForms("12345"), []);
});
