import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { needsRenewal } from "../_shared/me-token.ts";

Deno.test("token do Melhor Envio renova com menos de 5 dias para vencer", () => {
  const now = Date.parse("2026-12-15T13:00:00Z"), day = 86_400_000;
  assertEquals(needsRenewal(new Date(now + 20 * day).toISOString(), now), false);
  assertEquals(needsRenewal(new Date(now + 4 * day).toISOString(), now), true);
  assertEquals(needsRenewal(new Date(now - 5 * day).toISOString(), now), true); // já vencido (caso de 10/12)
  assertEquals(needsRenewal(null, now), true);
});
