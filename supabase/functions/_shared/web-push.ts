// Web Push sem biblioteca: mensagem cifrada (RFC 8291, "aes128gcm") e identificação do servidor (VAPID, RFC 8292, ES256),
// tudo com WebCrypto. A cifra é conferida byte a byte com o exemplo oficial do RFC 8291 (tests/web-push.test.ts).
// Chaves VAPID: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT em /opt/supabase/functions.env; a pública também
// está no front (VAPID_PUBLIC_KEY em src/lib/push.ts) e as duas precisam ser o mesmo par.

export interface PushSubscriptionKeys {
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface VapidKeys {
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface PushResult {
  ok: boolean;
  status: number;
  /** O serviço diz que o aparelho não existe mais (404/410): apagar a inscrição. */
  gone: boolean;
  /** Falha passageira (rede, 429, 5xx): vale tentar de novo. */
  retry: boolean;
  detail?: string;
}

const enc = new TextEncoder();

// Só serviços de push conhecidos (Apple, Google/Chrome, Mozilla, Microsoft). Mesma lista da CHECK em push_subscriptions.
const ALLOWED_ENDPOINT =
  /^https:\/\/(web\.push\.apple\.com|fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9-]+(\.[a-z0-9-]+)*\.notify\.windows\.com)\//;

export function isAllowedEndpoint(endpoint: string): boolean {
  return endpoint.length <= 1024 && ALLOWED_ENDPOINT.test(endpoint);
}

export function b64uDecode(value: string): Uint8Array {
  const b64 = value.replaceAll("-", "+").replaceAll("_", "/").replace(/=+$/, "");
  const bin = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function b64uEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, bytes * 8));
}

/** JWK de uma chave P-256 a partir da pública crua (65 bytes, 0x04 | x | y) e, se houver, do `d` da privada. */
export function p256Jwk(publicRaw: Uint8Array, d?: string): JsonWebKey {
  if (publicRaw.length !== 65 || publicRaw[0] !== 4) throw new Error("chave pública P-256 inválida");
  return {
    kty: "EC",
    crv: "P-256",
    x: b64uEncode(publicRaw.slice(1, 33)),
    y: b64uEncode(publicRaw.slice(33, 65)),
    ...(d ? { d } : {}),
  };
}

export interface EncryptOptions {
  /** Só para teste (RFC 8291): sal e chave efêmera fixos. Em produção os dois são novos a cada mensagem. */
  salt?: Uint8Array;
  serverKeys?: { publicRaw: Uint8Array; privateKey: CryptoKey };
  recordSize?: number;
}

/** Corpo "aes128gcm" (RFC 8188/8291): sal(16) | tamanho do registro(4) | 65 | chave pública efêmera(65) | cifra. */
export async function encryptPayload(
  plaintext: Uint8Array,
  uaPublicB64u: string,
  authSecretB64u: string,
  opts: EncryptOptions = {},
): Promise<Uint8Array> {
  const uaPublic = b64uDecode(uaPublicB64u);
  const authSecret = b64uDecode(authSecretB64u);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error("p256dh inválida");
  if (authSecret.length !== 16) throw new Error("auth inválida");

  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  let serverPublic: Uint8Array;
  let serverPrivate: CryptoKey;
  if (opts.serverKeys) {
    serverPublic = opts.serverKeys.publicRaw;
    serverPrivate = opts.serverKeys.privateKey;
  } else {
    const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
    serverPublic = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
    serverPrivate = pair.privateKey;
  }

  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, serverPrivate, 256));
  const keyInfo = concat(enc.encode("WebPush: info\x00"), uaPublic, serverPublic);
  const ikm = await hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\x00"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\x00"), 12);

  const recordSize = opts.recordSize ?? 4096;
  const padded = concat(plaintext, new Uint8Array([2])); // 0x02 = último (e único) registro
  if (padded.length + 16 > recordSize) throw new Error("mensagem grande demais");
  const aesKey = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, padded));

  const header = new Uint8Array(21 + serverPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, recordSize);
  header[20] = serverPublic.length;
  header.set(serverPublic, 21);
  return concat(header, cipher);
}

let cachedSigner: { privateKey: string; key: CryptoKey } | null = null;

async function vapidSigningKey(vapid: VapidKeys): Promise<CryptoKey> {
  if (cachedSigner?.privateKey === vapid.privateKey) return cachedSigner.key;
  const key = await crypto.subtle.importKey(
    "jwk",
    p256Jwk(b64uDecode(vapid.publicKey), vapid.privateKey),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  cachedSigner = { privateKey: vapid.privateKey, key };
  return key;
}

/** Cabeçalho Authorization do VAPID: JWT ES256 com aud = origem do serviço de push, validade de 12 h. */
export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  const header = b64uEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64uEncode(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSeconds + 12 * 3600, sub: vapid.subject })));
  const unsigned = `${header}.${claims}`;
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await vapidSigningKey(vapid), enc.encode(unsigned)),
  );
  return `vapid t=${unsigned}.${b64uEncode(signature)}, k=${vapid.publicKey}`;
}

export function vapidFromEnv(get: (name: string) => string | undefined = (n) => Deno.env.get(n)): VapidKeys | null {
  const publicKey = get("VAPID_PUBLIC_KEY")?.trim();
  const privateKey = get("VAPID_PRIVATE_KEY")?.trim();
  const subject = get("VAPID_SUBJECT")?.trim() || "https://spypro.com.br";
  return publicKey && privateKey ? { publicKey, privateKey, subject } : null;
}

/** Envia uma notificação. Nunca lança: o resultado diz se deu certo, se o aparelho sumiu ou se vale repetir. */
export async function sendWebPush(
  sub: PushSubscriptionKeys,
  payload: string,
  vapid: VapidKeys,
  opts: { ttlSeconds: number; urgency?: "very-low" | "low" | "normal" | "high"; timeoutMs?: number },
): Promise<PushResult> {
  if (!isAllowedEndpoint(sub.endpoint)) {
    return { ok: false, status: 0, gone: true, retry: false, detail: "serviço de push fora da lista" };
  }
  try {
    const body = await encryptPayload(enc.encode(payload), sub.p256dh, sub.auth);
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers: {
        Authorization: await vapidAuthorization(sub.endpoint, vapid),
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: String(opts.ttlSeconds),
        Urgency: opts.urgency ?? "high",
      },
      body,
      signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
    });
    const detail = res.ok ? undefined : (await res.text().catch(() => "")).slice(0, 300) || res.statusText;
    if (res.ok) await res.body?.cancel().catch(() => {});
    return {
      ok: res.ok,
      status: res.status,
      gone: res.status === 404 || res.status === 410,
      retry: res.status === 429 || res.status >= 500,
      detail,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // chave do aparelho inválida não melhora com o tempo; rede/timeout sim
    const badKey = /p256dh|auth inválida/.test(message);
    return { ok: false, status: 0, gone: badKey, retry: !badKey, detail: message.slice(0, 300) };
  }
}
