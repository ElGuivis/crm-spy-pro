import { assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import { isPermanentRecipientError } from "../_shared/outbound-errors.ts";

Deno.test("numero sem WhatsApp (Evolution 400 exists:false) e falha definitiva", () => {
  const msg = 'Evolution API error: {"status":400,"error":"Bad Request","response":{"message":[{"jid":"5500000000001@s.whatsapp.net","exists":false,"number":"5500000000001"}]}}';
  assertEquals(isPermanentRecipientError(msg), true);
});

Deno.test("Meta 131026 (destinatario sem WhatsApp) e definitiva", () => {
  assertEquals(isPermanentRecipientError('Meta API error: {"error":{"code":131026,"message":"Message undeliverable"}}'), true);
});

Deno.test("falha do provedor continua repetivel", () => {
  assertEquals(isPermanentRecipientError("Evolution API error: {\"status\":500}"), false);
  assertEquals(isPermanentRecipientError("fetch failed"), false);
  assertEquals(isPermanentRecipientError('Evolution API error: {"exists":true}'), false);
});

import { isAmbiguousSendError } from "../_shared/outbound-errors.ts";

Deno.test("tempo esgotado e ambiguo (nao repete); erro 500 nao", () => {
  assertEquals(isAmbiguousSendError("TimeoutError: Signal timed out."), true);
  assertEquals(isAmbiguousSendError("The signal has been aborted"), true);
  assertEquals(isAmbiguousSendError('Evolution API error: {"status":500}'), false);
  assertEquals(isAmbiguousSendError('Evolution API error: {"exists":false}'), false);
});

Deno.test("Evolution respondeu 400 Connection Closed: recusou, nao e ambiguo (repete quando o numero voltar)", () => {
  assertEquals(isAmbiguousSendError('HTTP 400: {"status":400,"error":"Bad Request","response":{"message":["Error: Connection Closed"]}}'), false);
  assertEquals(isAmbiguousSendError('Evolution API error: {"status":400,"error":"Bad Request","response":{"message":["Error: Connection Closed"]}}'), false);
  // sem resposta do provedor continua ambiguo
  assertEquals(isAmbiguousSendError("Error: Connection Closed"), true);
  assertEquals(isAmbiguousSendError('HTTP 504: upstream timed out'), true);
});

import { isInstanceDown } from "../_shared/outbound-errors.ts";

Deno.test("numero da loja caido (Evolution respondeu Connection Closed com 500 ou 400): espera, nao e ambiguo", () => {
  const e500 = 'HTTP 500: {"status":500,"error":"Internal Server Error","response":{"message":"Connection Closed"}}';
  const e400 = 'HTTP 400: {"status":400,"error":"Bad Request","response":{"message":["Error: Connection Closed"]}}';
  for (const m of [e500, e400, 'Evolution API error: {"status":500,"response":{"message":"Connection Closed"}}']) {
    assertEquals(isInstanceDown(m), true);
    assertEquals(isAmbiguousSendError(m), false);
  }
  // sem resposta do provedor nao e numero caido
  assertEquals(isInstanceDown("Error: Connection Closed"), false);
  assertEquals(isInstanceDown('HTTP 500: {"status":500}'), false);
});
