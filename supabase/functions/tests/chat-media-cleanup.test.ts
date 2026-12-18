// deno test --no-check --allow-env --allow-read supabase/functions/tests/chat-media-cleanup.test.ts
import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { isOutFile, MIN_AGE_MS, selectOrphans } from "../chat-media-cleanup/select.ts";

const NOW = Date.parse("2026-12-18T06:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const H = 3600_000;

Deno.test("só a pasta /out/ entra", () => {
  assertEquals(isOutFile("t/c/out/a.jpg"), true);
  assertEquals(isOutFile("t/c/in/a.jpg"), false);
  assertEquals(isOutFile("t/c/audio.ogg"), false);
  assertEquals(isOutFile("t/c/out/"), false);
});

Deno.test("apaga o antigo e solto; poupa o recente, o referenciado e a mídia do cliente", () => {
  const files = [
    { name: "t/c/out/velho-solto.jpg", created_at: ago(30 * H) },
    { name: "t/c/out/velho-na-mensagem.jpg", created_at: ago(30 * H) },
    { name: "t/c/out/na-fila.pdf", created_at: ago(48 * H) },
    { name: "t/c/out/recente.jpg", created_at: ago(2 * H) },
    { name: "t/c/out/quase.jpg", created_at: ago(MIN_AGE_MS - 1000) },
    { name: "t/c/out/exato.jpg", created_at: ago(MIN_AGE_MS) },
    { name: "t/c/cliente.jpg", created_at: ago(90 * H) },
    { name: "t/c/out/data-ruim.jpg", created_at: "nao-e-data" },
  ];
  const referenced = new Set(["t/c/out/velho-na-mensagem.jpg", "t/c/out/na-fila.pdf"]);
  assertEquals(selectOrphans(files, referenced, NOW), ["t/c/out/velho-solto.jpg", "t/c/out/exato.jpg"]);
});

Deno.test("respeita o limite por chamada", () => {
  const files = Array.from({ length: 10 }, (_, i) => ({ name: `t/c/out/${i}.jpg`, created_at: ago(40 * H) }));
  assertEquals(selectOrphans(files, new Set(), NOW, 3).length, 3);
});
