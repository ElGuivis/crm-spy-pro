import { assert, assertEquals } from "https://deno.land/std@0.224.0/assert/mod.ts";
import {
  b64uDecode,
  b64uEncode,
  encryptPayload,
  isAllowedEndpoint,
  p256Jwk,
  vapidAuthorization,
  vapidFromEnv,
} from "../_shared/web-push.ts";

// Exemplo oficial do RFC 8291 (seção 5 e apêndice A): mesmas chaves e sal => mesmo corpo, byte a byte.
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  asPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  asPublic: "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  uaPublic: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  authSecret: "BTBZMqHH6r4Tts7J_aSIgg",
  header: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8",
  ciphertext: "8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ",
};

Deno.test("RFC 8291: corpo cifrado igual ao exemplo oficial", async () => {
  const publicRaw = b64uDecode(RFC.asPublic);
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    p256Jwk(publicRaw, RFC.asPrivate),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  const body = await encryptPayload(new TextEncoder().encode(RFC.plaintext), RFC.uaPublic, RFC.authSecret, {
    salt: b64uDecode(RFC.salt),
    serverKeys: { publicRaw, privateKey },
  });
  assertEquals(body.length, 86 + 58);
  assertEquals(b64uEncode(body.slice(0, 86)), RFC.header);
  assertEquals(b64uEncode(body.slice(86)), RFC.ciphertext);
});

Deno.test("cifra com chave efêmera nova a cada mensagem", async () => {
  const a = await encryptPayload(new TextEncoder().encode("oi"), RFC.uaPublic, RFC.authSecret);
  const b = await encryptPayload(new TextEncoder().encode("oi"), RFC.uaPublic, RFC.authSecret);
  assertEquals(a.length, 86 + 3 + 16);
  assert(b64uEncode(a) !== b64uEncode(b), "sal/chave efêmera não podem se repetir");
});

Deno.test("chave do aparelho inválida é recusada", async () => {
  let failed = false;
  try {
    await encryptPayload(new Uint8Array([1]), "AAAA", RFC.authSecret);
  } catch {
    failed = true;
  }
  assert(failed);
});

Deno.test("VAPID: JWT ES256 assinado com a chave do servidor, aud = origem do serviço", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const publicRaw = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const vapid = { publicKey: b64uEncode(publicRaw), privateKey: jwk.d!, subject: "https://spypro.com.br" };
  const now = 1_800_000_000;

  const value = await vapidAuthorization("https://web.push.apple.com/QGuQyavXutnMH/abc", vapid, now);
  const match = value.match(/^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/);
  assert(match, value);
  const [, header, claims, signature, k] = match;
  assertEquals(k, vapid.publicKey);
  assertEquals(JSON.parse(new TextDecoder().decode(b64uDecode(header))), { typ: "JWT", alg: "ES256" });
  assertEquals(JSON.parse(new TextDecoder().decode(b64uDecode(claims))), {
    aud: "https://web.push.apple.com",
    exp: now + 12 * 3600,
    sub: "https://spypro.com.br",
  });
  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    pair.publicKey,
    b64uDecode(signature),
    new TextEncoder().encode(`${header}.${claims}`),
  );
  assert(ok, "assinatura não confere com a chave pública");
});

Deno.test("só serviços de push conhecidos", () => {
  assert(isAllowedEndpoint("https://web.push.apple.com/QGuQyavXutnMH"));
  assert(isAllowedEndpoint("https://fcm.googleapis.com/fcm/send/abc:def"));
  assert(isAllowedEndpoint("https://updates.push.services.mozilla.com/wpush/v2/gAAA"));
  assert(isAllowedEndpoint("https://wns2-bn3p.notify.windows.com/w/?token=x"));
  assert(!isAllowedEndpoint("http://web.push.apple.com/x"));
  assert(!isAllowedEndpoint("https://supabase-gateway:8000/functions/v1/x"));
  assert(!isAllowedEndpoint("https://web.push.apple.com.evil.example/x"));
  assert(!isAllowedEndpoint("https://evil.example/https://fcm.googleapis.com/"));
});

Deno.test("VAPID do ambiente: sem as duas chaves não envia", () => {
  assertEquals(vapidFromEnv(() => undefined), null);
  assertEquals(vapidFromEnv((n) => (n === "VAPID_PUBLIC_KEY" ? "pub" : undefined)), null);
  assertEquals(vapidFromEnv((n) => ({ VAPID_PUBLIC_KEY: "pub", VAPID_PRIVATE_KEY: "priv" } as Record<string, string>)[n]), {
    publicKey: "pub",
    privateKey: "priv",
    subject: "https://spypro.com.br",
  });
});
