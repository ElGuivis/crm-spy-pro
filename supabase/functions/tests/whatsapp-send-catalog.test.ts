// Catálogo pelo WhatsApp (16/12/2026): legenda, classificação das falhas da Evolution, ritmo e o laço de envio.
// Sem rede: o laço roda com dependências falsas.
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { buildCaption, cleanProductName, cleanSizes, formatBRL } from "../whatsapp-send-catalog/caption.ts";
import { classifySendFailure, describeMedia, type SendOutcome } from "../whatsapp-send-catalog/evolution.ts";
import { catalogWaitMs, createCatalogPacer, nextAutomationSlot, CATALOG_GAP_MS, CATALOG_GAP_WARM_MS } from "../whatsapp-send-catalog/pace.ts";
import { deleteCollage } from "../whatsapp-send-catalog/record.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { contactSendPhone } from "../whatsapp-send-catalog/target.ts";
import { runCatalogSend, type RunDeps, type RunInput, type RunProduct } from "../whatsapp-send-catalog/run.ts";

// ---------- legenda ----------
Deno.test("caption: nome em negrito, preço com milhar, tamanhos e código só quando pedidos", () => {
  const p = { name: "Camiseta Blunt Premium - Homer - Preto", price: 1299.9, sizes: ["P", "M", "G"], sku: "CAM-01" };
  assertEquals(buildCaption(p, { includePrice: true, includeSizes: true, includeCode: true }),
    "*Camiseta Blunt Premium - Homer - Preto*\n💰 R$ 1.299,90\n📏 Tamanhos: P, M, G\n🔖 Cód.: CAM-01");
  assertEquals(buildCaption(p, { includePrice: false, includeSizes: false, includeCode: false }), "*Camiseta Blunt Premium - Homer - Preto*");
  assertEquals(buildCaption({ ...p, sizes: ["M"] }, { includePrice: false, includeSizes: true, includeCode: false }).split("\n")[1], "📏 Tamanho: M");
});
Deno.test("caption: sem preço (null/0/texto) não sai linha de preço; nome sem marcadores do WhatsApp", () => {
  for (const price of [null, 0, "abc", undefined]) {
    assertEquals(buildCaption({ name: "X", price }, { includePrice: true, includeSizes: true, includeCode: true }), "*X*");
  }
  assertEquals(cleanProductName("Camiseta *Colab*  Mano_Fler ~x~"), "Camiseta Colab ManoFler x");
  assertEquals(cleanProductName(""), "Produto");
  assertEquals(formatBRL(79.9), "R$ 79,90");
});
Deno.test("caption: tamanhos limpos (texto, sem repetir, curtos, no máximo 20)", () => {
  assertEquals(cleanSizes(["P", "P", " M ", 42, null, {}, "", "X".repeat(40)]), ["P", "M", "42", "X".repeat(12)]);
  assertEquals(cleanSizes("P,M"), []);
  assertEquals(cleanSizes(Array.from({ length: 30 }, (_, i) => String(i))).length, 20);
});

// ---------- falhas da Evolution ----------
Deno.test("classifySendFailure: casos reais do log (09–15/12/2026)", () => {
  assertEquals(classifySendFailure(400, '{"status":400,"error":"Bad Request","response":{"message":[{"jid":"5518998249747@s.whatsapp.net","exists":false,"number":"5518998249747"}]}}'), "recipient_missing");
  assertEquals(classifySendFailure(500, '{"status":500,"error":"Internal Server Error","response":{"message":["AxiosError: Request failed with status code 403"]}}'), "media_unavailable");
  assertEquals(classifySendFailure(400, '{"status":400,"response":{"message":["Error: Connection Closed"]}}'), "instance_down");
  assertEquals(classifySendFailure(404, '{"status":404,"response":{"message":["The \\"UseChronic\\" instance does not exist"]}}'), "instance_down");
  assertEquals(classifySendFailure(null, "TimeoutError: Signal timed out."), "uncertain");
  assertEquals(classifySendFailure(null, "TypeError: error sending request: Connection refused"), "refused");
  assertEquals(classifySendFailure(500, '{"status":500,"response":{"message":["something else"]}}'), "refused");
});
Deno.test("describeMedia: nunca o base64 inteiro nem a assinatura do link", () => {
  assertEquals(describeMedia("A".repeat(4096), true), "colagem (3 KB)");
  assertEquals(describeMedia("https://orgbling.s3.amazonaws.com/a/t/b?AWSAccessKeyId=K&Signature=S", false), "https://orgbling.s3.amazonaws.com/a/t/b?…");
});

// ---------- ritmo ----------
Deno.test("catalogWaitMs: ~4 s entre fotos, ~10 s no aquecimento; nada se o número estava parado", () => {
  const now = Date.UTC(2026, 11, 16, 20);
  const iso = (ms: number) => new Date(ms).toISOString();
  assertEquals(catalogWaitMs(null, now), 0);
  assertEquals(catalogWaitMs({ next_slot_at: null, last_sent_at: iso(now - 60_000), warm_until: null }, now), 0);
  assertEquals(catalogWaitMs({ next_slot_at: null, last_sent_at: iso(now - 1000), warm_until: null }, now), CATALOG_GAP_MS - 1000);
  assertEquals(catalogWaitMs({ next_slot_at: null, last_sent_at: iso(now), warm_until: iso(now + 3600_000) }, now), CATALOG_GAP_WARM_MS);
  const jittered = catalogWaitMs({ next_slot_at: null, last_sent_at: iso(now), warm_until: null }, now, 0.999);
  assert(jittered > CATALOG_GAP_MS && jittered <= CATALOG_GAP_MS * 1.2);
});
Deno.test("nextAutomationSlot: segura as automações 30 s (90 s no aquecimento) sem adiantar a vez já marcada", () => {
  const now = Date.UTC(2026, 11, 16, 20);
  const iso = (ms: number) => new Date(ms).toISOString();
  assertEquals(nextAutomationSlot(null, now), iso(now + 30_000));
  assertEquals(nextAutomationSlot({ next_slot_at: iso(now + 80_000), last_sent_at: null, warm_until: null }, now), iso(now + 80_000));
  assertEquals(nextAutomationSlot({ next_slot_at: null, last_sent_at: null, warm_until: iso(now + 1000) }, now), iso(now + 90_000));
});

// ---------- telefone do contato ----------
Deno.test("contactSendPhone: contato LID usa o número real coletado; senão o telefone do contato", () => {
  assertEquals(contactSendPhone("5511999990000", null), "5511999990000");
  assertEquals(contactSendPhone("123456789012345@lid", { real_phone: "5511988887777" }), "5511988887777");
  assertEquals(contactSendPhone("123456789012345@lid", {}), "123456789012345@lid");
  assertEquals(contactSendPhone(null, null), "");
});

// ---------- laço de envio ----------
type Call = { number: string; media: string; caption?: string; base64: boolean };
function harness(script: (c: Call, n: number) => SendOutcome, opts: { collageFails?: boolean; clockStep?: number } = {}) {
  const calls: Call[] = [];
  const sent: string[] = [];
  let clock = 0, afterSends = 0;
  const deps: RunDeps = {
    send: (number, media, caption, base64) => { const c = { number, media, caption, base64 }; calls.push(c); return Promise.resolve(script(c, calls.length)); },
    buildCollage: (urls) => opts.collageFails ? Promise.reject(new Error("cpu")) : Promise.resolve(`B64:${urls.join("+")}`),
    waitTurn: () => { clock += opts.clockStep ?? 0; return Promise.resolve(); },
    afterSend: () => { afterSends++; return Promise.resolve(); },
    onProductSent: (p) => { sent.push(p.id); return Promise.resolve(true); },
    sleep: () => Promise.resolve(),
    now: () => clock,
    log: () => {},
  };
  return { deps, calls, sent, afterSends: () => afterSends };
}
const ok: SendOutcome = { ok: true, messageId: "WAID" };
const fail = (kind: "recipient_missing" | "instance_down" | "media_unavailable" | "uncertain" | "refused"): SendOutcome => ({ ok: false, kind, detail: kind });
const prod = (id: string, images: string[]): RunProduct => ({ id, name: `Produto ${id}`, price: 10, images });
const input = (products: RunProduct[], over: Partial<RunInput> = {}): RunInput => ({
  products, number: "5518998249747", isLid: false, useCollage: true,
  caption: { includePrice: true, includeSizes: false, includeCode: false }, productDeadline: 1e9, extrasDeadline: 1e9, ...over,
});

Deno.test("run: colagem para produto com 2+ fotos, foto única por link; 1 envio por produto", async () => {
  const h = harness(() => ok);
  const r = await runCatalogSend(input([prod("a", ["u1", "u2"]), prod("b", ["u3"])]), h.deps);
  assertEquals([r.sent, r.failed, r.collages, r.imagesSent], [2, 0, 1, 3]);
  assertEquals(h.calls.map((c) => [c.media, c.base64]), [["B64:u1+u2", true], ["u3", false]]);
  assertEquals(h.calls[0].caption, "*Produto a*\n💰 R$ 10,00");
  assertEquals(r.results, [{ id: "a", status: "sent", recorded: true }, { id: "b", status: "sent", recorded: true }]);
  assertEquals(h.afterSends(), 2);
});
Deno.test("run: número da loja caiu no meio: para tudo, nada mais é tentado e o resto não é cobrado", async () => {
  const h = harness((_c, n) => (n === 1 ? ok : fail("instance_down")));
  const r = await runCatalogSend(input([prod("a", ["u1"]), prod("b", ["u2"]), prod("c", ["u3"])]), h.deps);
  assertEquals(r.sent, 1);
  assertEquals(r.fatal?.code, "WHATSAPP_DISCONNECTED");
  assertEquals(h.calls.length, 2);
  assertEquals(r.results.slice(1), [
    { id: "b", status: "failed", reason: "WHATSAPP_DISCONNECTED", retryable: false },
    { id: "c", status: "skipped", reason: "WHATSAPP_DISCONNECTED", retryable: false },
  ]);
});
Deno.test("run: sem WhatsApp tenta 1 vez sem o nono dígito; deu certo, segue nesse número", async () => {
  const h = harness((c) => (c.number === "5518998249747" ? fail("recipient_missing") : ok));
  const r = await runCatalogSend(input([prod("a", ["u1"]), prod("b", ["u2"])]), h.deps);
  assertEquals(r.sent, 2);
  assertEquals(r.resolvedNumber, "551898249747");
  assertEquals(h.calls.map((c) => c.number), ["5518998249747", "551898249747", "551898249747"]);
});
Deno.test("run: sem WhatsApp nas duas formas: para tudo (antes: tentava cada produto, 3 rodadas)", async () => {
  const h = harness(() => fail("recipient_missing"));
  const r = await runCatalogSend(input([prod("a", ["u1", "u2"]), prod("b", ["u3"])]), h.deps);
  assertEquals([r.sent, r.fatal?.code], [0, "RECIPIENT_NOT_ON_WHATSAPP"]);
  assertEquals(h.calls.length, 2); // colagem no número e na variante; o produto b nem é tentado
  assertEquals(r.results.map((x) => x.retryable), [false, false]);
});
Deno.test("run: foto que a Evolution não baixa (link vencido): tenta a próxima do produto; sem nenhuma, falha sem repetir", async () => {
  const h = harness((c) => (c.media === "dead" ? fail("media_unavailable") : ok));
  const r = await runCatalogSend(input([prod("a", ["dead", "u2"]), prod("b", ["dead"])], { useCollage: false }), h.deps);
  assertEquals(r.results, [
    { id: "a", status: "sent", recorded: true },
    { id: "b", status: "failed", reason: "photo_unavailable", retryable: false },
  ]);
  assertEquals(h.calls.find((c) => c.media === "u2")?.caption, "*Produto a*\n💰 R$ 10,00");
});
Deno.test("run: colagem falhou (CPU): manda as fotos separadas, legenda só na 1ª, extras sem cobrar", async () => {
  const h = harness(() => ok, { collageFails: true });
  const r = await runCatalogSend(input([prod("a", ["u1", "u2", "u3"])]), h.deps);
  assertEquals([r.sent, r.imagesSent, r.collages], [1, 3, 0]);
  assertEquals(h.calls.map((c) => !!c.caption), [true, false, false]);
});
Deno.test("run: sem resposta da Evolution: para (pode ter saído), não repete sozinho", async () => {
  const h = harness(() => fail("uncertain"));
  const r = await runCatalogSend(input([prod("a", ["u1"]), prod("b", ["u2"])]), h.deps);
  assertEquals(r.fatal?.code, "WHATSAPP_NOT_RESPONDING");
  assertEquals(h.calls.length, 1);
  assertEquals(r.sent, 0);
});
Deno.test("run: recusa comum é repetível; tempo da chamada esgotado devolve o resto como skipped repetível", async () => {
  const h = harness(() => fail("refused"), { clockStep: 60_000 });
  const r = await runCatalogSend(input([prod("a", ["u1"]), prod("b", ["u2"]), prod("c", ["u3"])], { productDeadline: 100_000 }), h.deps);
  assertEquals(r.results, [
    { id: "a", status: "failed", reason: "refused", retryable: true },
    { id: "b", status: "failed", reason: "refused", retryable: true },
    { id: "c", status: "skipped", reason: "time_budget", retryable: true },
  ]);
});
Deno.test("run: produto sem foto válida falha na hora, sem chamar a Evolution", async () => {
  const h = harness(() => ok);
  const r = await runCatalogSend(input([prod("a", [])]), h.deps);
  assertEquals(r.results, [{ id: "a", status: "failed", reason: "no_photo", retryable: false }]);
  assertEquals(h.calls.length, 0);
});
Deno.test("run: contato LID não tenta variante do nono dígito", async () => {
  const h = harness(() => fail("recipient_missing"));
  const r = await runCatalogSend(input([prod("a", ["u1"])], { number: "123456789012345@lid", isLid: true }), h.deps);
  assertEquals(h.calls.length, 1);
  assertEquals(r.fatal?.code, "RECIPIENT_NOT_ON_WHATSAPP");
});

// ---------- 17/12/2026: o que vai na legenda e o histórico ----------
Deno.test("caption: nome também é opcional; tudo desligado = texto vazio (foto sem legenda)", () => {
  const p = { name: "Camiseta X", price: 99.9, sizes: ["P", "M"], sku: "C1" };
  assertEquals(buildCaption(p, { includeName: false, includePrice: true, includeSizes: true, includeCode: false }), "💰 R$ 99,90\n📏 Tamanhos: P, M");
  assertEquals(buildCaption(p, { includeName: false, includePrice: false, includeSizes: false, includeCode: false }), "");
  assertEquals(buildCaption(p, { includePrice: false, includeSizes: false, includeCode: false }), "*Camiseta X*"); // padrão: com nome
});
Deno.test("run: legenda toda desligada manda a foto sem legenda e grava texto vazio", async () => {
  const h = harness(() => ok);
  const captions: string[] = [];
  h.deps.onProductSent = (_p, info) => { captions.push(info.caption); return Promise.resolve(true); };
  await runCatalogSend(input([prod("a", ["u1"])], { caption: { includeName: false, includePrice: false, includeSizes: false, includeCode: false } }), h.deps);
  assertEquals(h.calls[0].caption, undefined);
  assertEquals(captions, [""]);
});
Deno.test("run: fotos separadas: cada foto extra que sai vai para o histórico; colagem informa o layout", async () => {
  const h = harness(() => ok);
  const extras: string[] = [];
  const layouts: string[] = [];
  h.deps.onExtraSent = (_p, photo) => { extras.push(photo); return Promise.resolve(); };
  h.deps.onProductSent = (_p, info) => { layouts.push(info.layout); return Promise.resolve(true); };
  await runCatalogSend(input([prod("a", ["u1", "u2", "u3"])], { useCollage: false }), h.deps);
  await runCatalogSend(input([prod("b", ["u4", "u5"])]), h.deps);
  assertEquals(extras, ["u2", "u3"]);
  assertEquals(layouts, ["separate", "collage"]);
});

Deno.test("run: cobra cada produto logo depois que sai; saldo acabou no meio = para e o resto não sai", async () => {
  const h = harness(() => ok);
  const charges: string[] = [];
  h.deps.charge = (p) => { charges.push(p.id); return Promise.resolve(charges.length < 2); };
  const r = await runCatalogSend(input([prod("a", ["u1"]), prod("b", ["u2", "u3"]), prod("c", ["u4"])], { useCollage: false }), h.deps);
  assertEquals(charges, ["a", "b"]);
  assertEquals([r.sent, r.charged], [2, 1]);
  assertEquals(r.fatal?.code, "INSUFFICIENT_TOKENS");
  assertEquals(h.calls.map((c) => c.media), ["u1", "u2"]); // foto extra de b e o produto c não saem
  assertEquals(r.results[2], { id: "c", status: "skipped", reason: "INSUFFICIENT_TOKENS", retryable: false });
});
Deno.test("run: erro do banco ao cobrar não para o envio (só não conta como cobrado)", async () => {
  const h = harness(() => ok);
  h.deps.charge = () => Promise.resolve(null);
  const r = await runCatalogSend(input([prod("a", ["u1"]), prod("b", ["u2"])]), h.deps);
  assertEquals([r.sent, r.charged, r.fatal], [2, 0, null]);
});
Deno.test("run: produto que não saiu não é cobrado", async () => {
  const h = harness((_c, n) => (n === 1 ? fail("refused") : ok));
  const charges: string[] = [];
  h.deps.charge = (p) => { charges.push(p.id); return Promise.resolve(true); };
  const r = await runCatalogSend(input([prod("a", ["u1"]), prod("b", ["u2"])]), h.deps);
  assertEquals(charges, ["b"]);
  assertEquals([r.sent, r.charged], [1, 1]);
});

// ---------- limite de colagens por chamada (18/12/2026) ----------
Deno.test("run: no máximo 1 colagem por chamada; as demais com colagem voltam skipped collage_limit repetível", async () => {
  const h = harness(() => ok);
  const r = await runCatalogSend(input([prod("a", ["u1", "u2"]), prod("b", ["u3", "u4"]), prod("c", ["u5"]), prod("d", ["u6", "u7"])]), h.deps);
  assertEquals(r.results, [
    { id: "a", status: "sent", recorded: true },
    { id: "b", status: "skipped", reason: "collage_limit", retryable: true },
    { id: "c", status: "sent", recorded: true }, // foto única não gasta CPU de colagem
    { id: "d", status: "skipped", reason: "collage_limit", retryable: true },
  ]);
  assertEquals([r.sent, r.skipped, r.collages], [2, 2, 1]);
  assertEquals(h.calls.map((c) => c.media), ["B64:u1+u2", "u5"]);
});
Deno.test("run: colagem que falhou também conta no limite; modo separadas não tem limite", async () => {
  const h = harness(() => ok, { collageFails: true });
  const r = await runCatalogSend(input([prod("a", ["u1", "u2"]), prod("b", ["u3", "u4"])]), h.deps);
  assertEquals(r.results.map((x) => x.status), ["sent", "skipped"]);
  const h2 = harness(() => ok);
  const r2 = await runCatalogSend(input([prod("a", ["u1", "u2"]), prod("b", ["u3", "u4"])], { useCollage: false }), h2.deps);
  assertEquals([r2.sent, r2.skipped], [2, 0]);
});

// ---------- foto extra que falha (18/12/2026) ----------
Deno.test("run: foto extra que não sai é contada em extras_failed e vai para o log; o produto continua enviado", async () => {
  const h = harness((c) => (c.media === "u2" ? fail("refused") : ok));
  const logs: string[] = [];
  h.deps.log = (m) => logs.push(m);
  const r = await runCatalogSend(input([prod("a", ["u1", "u2", "u3"]), prod("b", ["u4", "u5"])], { useCollage: false }), h.deps);
  assertEquals(r.results[0], { id: "a", status: "sent", recorded: true, extras_failed: 1 });
  assertEquals(r.results[1], { id: "b", status: "sent", recorded: true });
  assertEquals(r.imagesSent, 4);
  assert(logs.some((m) => m.includes("a") && m.includes("extra")));
});
Deno.test("run: extras que ficam sem mandar (tempo esgotado) também entram em extras_failed", async () => {
  const h = harness(() => ok);
  const r = await runCatalogSend(input([prod("a", ["u1", "u2", "u3"])], { useCollage: false, extrasDeadline: -1 }), h.deps);
  assertEquals(r.results[0].extras_failed, 2);
});

// ---------- colagem órfã ----------
Deno.test("deleteCollage: apaga do bucket chat-media e nunca lança", async () => {
  const removed: string[][] = [];
  const okClient = { storage: { from: (b: string) => ({ remove: (p: string[]) => { assertEquals(b, "chat-media"); removed.push(p); return Promise.resolve({ error: null }); } }) } };
  assertEquals(await deleteCollage(okClient as unknown as SupabaseClient, "t/c/out/catalogo-1.jpg"), null);
  assertEquals(removed, [["t/c/out/catalogo-1.jpg"]]);
  const bad = { storage: { from: () => ({ remove: () => Promise.reject(new Error("rede")) }) } };
  assertEquals(await deleteCollage(bad as unknown as SupabaseClient, "x"), "rede");
});

// ---------- ritmo atômico ----------
Deno.test("pacer: reserva a vez pela RPC e espera o que ela devolve; erro da RPC cai no caminho antigo sem travar", async () => {
  const calls: Record<string, unknown>[] = [];
  const slept: number[] = [];
  const rpcOk = { rpc: (_n: string, a: Record<string, unknown>) => { calls.push(a); return Promise.resolve({ data: 2500, error: null }); } };
  const p = createCatalogPacer(rpcOk as unknown as SupabaseClient, "inst", (ms) => { slept.push(ms); return Promise.resolve(); });
  await p.waitTurn(Date.now() + 60_000);
  assertEquals(slept, [2500]);
  assertEquals([calls[0].p_instance, calls[0].p_gap_ms, calls[0].p_warm_gap_ms], ["inst", CATALOG_GAP_MS, CATALOG_GAP_WARM_MS]);
  assertEquals(await p.afterSend(), null);
  assertEquals([calls[1].p_gap_ms, calls[1].p_max_wait_ms], [0, 0]); // só registra a saída
  // espera nunca passa do prazo da chamada
  slept.length = 0;
  await p.waitTurn(Date.now() + 1000);
  assert(slept[0] <= 1000);
  // RPC inexistente (migration não aplicada): cai no leitor antigo, que aqui não acha linha e não espera
  const legacy = {
    rpc: () => Promise.resolve({ data: null, error: { message: "function not found" } }),
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null }) }) }) }),
  };
  const p2 = createCatalogPacer(legacy as unknown as SupabaseClient, "inst", (ms) => { slept.push(ms); return Promise.resolve(); });
  slept.length = 0;
  await p2.waitTurn(Date.now() + 60_000);
  assertEquals(slept, []);
});
