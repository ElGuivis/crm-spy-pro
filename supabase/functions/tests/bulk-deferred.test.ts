import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { deferUntil, DEFER_HOURS, eligibleFilter } from "../bulk-campaign-processor/deferred.ts";

Deno.test("disparo: barrado por regra temporária espera 6 h; depois de 7 dias na lista vira falha", () => {
  const now = Date.parse("2026-12-15T15:00:00Z");
  assertEquals(deferUntil("2026-12-14T10:00:00Z", now), new Date(now + DEFER_HOURS * 3_600_000).toISOString());
  assertEquals(deferUntil(null, now), new Date(now + DEFER_HOURS * 3_600_000).toISOString());
  assertEquals(deferUntil("2026-12-07T14:00:00Z", now), null);
});

Deno.test("disparo: filtro de contato disponível", () => {
  assertEquals(eligibleFilter("2026-12-15T15:00:00.000Z"), "retry_after.is.null,retry_after.lte.2026-12-15T15:00:00.000Z");
});
