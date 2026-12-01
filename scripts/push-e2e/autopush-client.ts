// Teste de ponta a ponta das notificações (Web Push): usa o serviço de push da Mozilla como se fosse um aparelho.
// Registra um canal com a chave VAPID do SpyPro, grava em /w/sub.sql a inscrição + um aviso de teste (o driver roda no
// banco), espera a notificação, DECIFRA do lado do aparelho (RFC 8291) e imprime o texto.
// Uso (pelo run.sh, na VPS): deno run --allow-net --allow-read=/w --allow-write=/w autopush-client.ts <VAPID_PUBLIC_KEY> <user_id> <tenant_id>
const [vapidPublic, userId, tenantId] = Deno.args;
const te = new TextEncoder();

const b64uEncode = (bytes: Uint8Array) => {
  let s = "";
  for (const x of bytes) s += String.fromCharCode(x);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
const b64uDecode = (value: string) => {
  const b = value.replaceAll("-", "+").replaceAll("_", "/").replaceAll("=", "");
  const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let i = 0;
  for (const p of parts) {
    out.set(p, i);
    i += p.length;
  }
  return out;
};
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, len * 8));
}

const ua = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
const uaPublic = new Uint8Array(await crypto.subtle.exportKey("raw", ua.publicKey));
const authSecret = crypto.getRandomValues(new Uint8Array(16));

async function decrypt(body: Uint8Array): Promise<string> {
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const serverPublic = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  console.log(`corpo: ${body.length} bytes, rs=${recordSize}, chave efêmera ${idlen} bytes`);
  const serverKey = await crypto.subtle.importKey("raw", serverPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: serverKey }, ua.privateKey, 256));
  const ikm = await hkdf(authSecret, secret, concat(te.encode("WebPush: info\x00"), uaPublic, serverPublic), 32);
  const cek = await hkdf(salt, ikm, te.encode("Content-Encoding: aes128gcm\x00"), 16);
  const nonce = await hkdf(salt, ikm, te.encode("Content-Encoding: nonce\x00"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["decrypt"]);
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce }, key, cipher));
  let end = padded.length - 1;
  while (end > 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error("delimitador de registro inválido");
  return new TextDecoder().decode(padded.slice(0, end));
}

const channelID = crypto.randomUUID();
let requestedAt = 0; // quando o pedido de teste foi entregue ao run.sh (para medir o atraso até o "aparelho")
const ws = new WebSocket("wss://push.services.mozilla.com/");
const done = new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error("tempo esgotado esperando a notificação")), 90_000);
  ws.onopen = () => ws.send(JSON.stringify({ messageType: "hello", use_webpush: true, uaid: "" }));
  ws.onerror = (e) => reject(new Error("websocket: " + ((e as ErrorEvent).message ?? "erro")));
  ws.onmessage = async (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.messageType === "hello") {
      console.log("hello", msg.status);
      ws.send(JSON.stringify({ messageType: "register", channelID, key: vapidPublic }));
    } else if (msg.messageType === "register") {
      console.log("register", msg.status, String(msg.pushEndpoint ?? "").slice(0, 55) + "...");
      if (msg.status !== 200 || typeof msg.pushEndpoint !== "string") {
        reject(new Error("registro recusado: " + JSON.stringify(msg)));
        return;
      }
      const sql =
        `INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES ('${userId}', '${msg.pushEndpoint}', '${b64uEncode(uaPublic)}', '${b64uEncode(authSecret)}', 'ZZ teste e2e (Mozilla autopush)');\n` +
        `INSERT INTO public.push_outbox (tenant_id, kind, target_user_id, title, body, url, tag) VALUES ('${tenantId}', 'test', '${userId}', '🔔 ZZ teste de ponta a ponta', 'se chegou decifrado, o envio funciona', '/settings', 'push-test');\n`;
      await Deno.writeTextFile("/w/sub.sql", sql);
      requestedAt = Date.now();
    } else if (msg.messageType === "notification") {
      ws.send(JSON.stringify({ messageType: "ack", updates: [{ channelID: msg.channelID, version: msg.version, code: 100 }] }));
      const delay = requestedAt ? ` (${Date.now() - requestedAt} ms depois de gravar o pedido)` : "";
      console.log("notificação recebida; encoding:", msg.headers?.encoding + delay);
      try {
        console.log("DECIFRADA:", await decrypt(b64uDecode(msg.data)));
        clearTimeout(timer);
        resolve();
      } catch (err) {
        reject(err as Error);
      }
    }
  };
});

try {
  await done;
  console.log("RESULTADO: OK");
} catch (err) {
  console.log("RESULTADO: FALHOU -", (err as Error).message);
} finally {
  ws.close();
}
