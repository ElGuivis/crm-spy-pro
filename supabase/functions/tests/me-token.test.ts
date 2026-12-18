import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { needsRenewal, renewedElsewhere } from "../_shared/me-token.ts";

Deno.test("token do Melhor Envio renova com menos de 5 dias para vencer", () => {
  const now = Date.parse("2026-12-15T13:00:00Z"), day = 86_400_000;
  assertEquals(needsRenewal(new Date(now + 20 * day).toISOString(), now), false);
  assertEquals(needsRenewal(new Date(now + 4 * day).toISOString(), now), true);
  assertEquals(needsRenewal(new Date(now - 5 * day).toISOString(), now), true); // já vencido (caso de 10/12)
  assertEquals(needsRenewal(null, now), true);
});

Deno.test("renovação recusada: usa o token que outra chamada acabou de gravar (refresh token de uso único)", () => {
  const now = Date.parse("2026-12-18T12:00:00Z"), day = 86_400_000;
  const old = new Date(now - 1 * day).toISOString(); // vencido
  const renewed = new Date(now + 30 * day).toISOString();
  assertEquals(renewedElsewhere(old, renewed, now), true);
  assertEquals(renewedElsewhere(old, old, now), false); // ninguém renovou: erro de verdade
  assertEquals(renewedElsewhere(old, new Date(now + 2 * day).toISOString(), now), false); // mudou mas ainda vencendo
  assertEquals(renewedElsewhere(old, null, now), false); // desconectado no meio
});
