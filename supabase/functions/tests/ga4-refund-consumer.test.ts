// Refund do GA4 so sai quando o GA4 registrou o purchase do pedido (02/12/2026).
// deno test supabase/functions/tests/ga4-refund-consumer.test.ts --allow-env --allow-net --allow-read
import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { GA4_PURCHASE_WAIT_HOURS, ga4RefundConsumer } from "../domain-event-processor/ga4-consumer.ts";
import type { DomainEvent, LiOrderRow } from "../domain-event-processor/consumers.ts";

const TENANT = "t-1";
const CREATED = new Date("2026-12-01T22:14:00Z");

async function fakeServiceAccountB64(): Promise<string> {
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  let s = ""; for (const b of der) s += String.fromCharCode(b);
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(s)}\n-----END PRIVATE KEY-----\n`;
  return btoa(JSON.stringify({ client_email: "sa@test.iam.gserviceaccount.com", private_key: pem }));
}

async function setEnv() {
  Deno.env.set("GA4_MEASUREMENT_ID", "G-TEST");
  Deno.env.set("GA4_API_SECRET", "secret");
  Deno.env.set("GA4_TENANT_ID", TENANT);
  Deno.env.set("GA4_PROPERTY_ID", "123");
  Deno.env.set("GA4_SERVICE_ACCOUNT_B64", await fakeServiceAccountB64());
}

/** supabase falso: nenhum refund anterior. */
const supabase = {
  from: () => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "in"]) q[m] = () => q;
    q.limit = () => Promise.resolve({ data: [] });
    q.then = (ok: (v: unknown) => unknown) => Promise.resolve({ data: [] }).then(ok);
    return q;
  },
} as unknown as Parameters<typeof ga4RefundConsumer>[0];

const ev: DomainEvent = { id: "e1", tenant_id: TENANT, event_type: "order_ingested", ref_id: "o1", created_at: CREATED.toISOString(), attempts: 1,
  payload: { order_number: "9963", status_name: "Pedido Cancelado", prev_status_name: "Aguardando pagamento" } };
const order: LiOrderRow = { id: "o1", order_number: "9963", status_name: "Pedido Cancelado", integration_id: null, tenant_id: TENANT,
  created_at_remote: CREATED.toISOString(), totals_json: { subtotal: 289.9, total: 260.91 }, raw_json: null };

/** fetch falso: token, relatorio do GA4 (com ou sem purchase) e o envio do refund. */
function stubFetch(purchaseRows: number) {
  const calls: { url: string; body?: string }[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    calls.push({ url, body: typeof init?.body === "string" ? init.body : undefined });
    if (url.includes("oauth2.googleapis.com/token")) return Promise.resolve(new Response(JSON.stringify({ access_token: "tok" })));
    if (url.includes("analyticsdata.googleapis.com")) {
      const rows = purchaseRows ? [{ dimensionValues: [{ value: "9963" }], metricValues: [{ value: String(purchaseRows) }] }] : [];
      return Promise.resolve(new Response(JSON.stringify({ dimensionHeaders: [{ name: "transactionId" }], rows })));
    }
    if (url.includes("google-analytics.com/mp/collect")) return Promise.resolve(new Response(null, { status: 204 }));
    return Promise.reject(new Error(`url inesperada ${url}`));
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

Deno.test("ga4 refund: antes da espera, adia sem chamar o GA4", async () => {
  await setEnv();
  const f = stubFetch(1);
  try {
    const out = await ga4RefundConsumer(supabase, ev, order, new Date(CREATED.getTime() + 3_600_000));
    assertEquals(out.status, "deferred");
    assertEquals(out.retryAt, new Date(CREATED.getTime() + GA4_PURCHASE_WAIT_HOURS * 3_600_000).toISOString());
    assertEquals(f.calls.length, 0);
  } finally { f.restore(); }
});

Deno.test("ga4 refund: depois da espera, sem purchase no GA4 nao manda refund", async () => {
  await setEnv();
  const f = stubFetch(0);
  try {
    const out = await ga4RefundConsumer(supabase, ev, order, new Date(CREATED.getTime() + 40 * 3_600_000));
    assertEquals(out.status, "skipped");
    assert(out.detail?.includes("sem compra"));
    assert(!f.calls.some((c) => c.url.includes("mp/collect")));
    const report = f.calls.find((c) => c.url.includes("analyticsdata"));
    assert(report?.body?.includes("\"9963\"") && report.body.includes("2026-11-30"));
  } finally { f.restore(); }
});

Deno.test("ga4 refund: depois da espera, com purchase no GA4 manda refund pelo subtotal", async () => {
  await setEnv();
  const f = stubFetch(1);
  try {
    const out = await ga4RefundConsumer(supabase, ev, order, new Date(CREATED.getTime() + 40 * 3_600_000));
    assertEquals(out.status, "done");
    const sent = f.calls.find((c) => c.url.includes("mp/collect"));
    assert(sent?.body?.includes("\"transaction_id\":\"9963\"") && sent.body.includes("\"value\":289.9"));
  } finally { f.restore(); }
});

Deno.test("ga4 refund: pedido que voltou a ficar ativo nao gera refund", async () => {
  await setEnv();
  const f = stubFetch(1);
  try {
    const out = await ga4RefundConsumer(supabase, ev, { ...order, status_name: "Pedido Pago" }, new Date(CREATED.getTime() + 40 * 3_600_000));
    assertEquals(out.status, "skipped");
    assertEquals(f.calls.length, 0);
  } finally { f.restore(); }
});
