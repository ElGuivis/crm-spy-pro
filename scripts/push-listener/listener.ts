// Ouvinte dos avisos no celular (Web Push). Roda na VPS como container próprio (docker-compose.yml ao lado).
//
// O gatilho da fila public.push_outbox faz NOTIFY no canal "push_outbox" (entregue no COMMIT) e este processo chama a
// edge function push-dispatch NA HORA: o aviso chega ao celular em 1–3 s. Antes o gatilho chamava pelo pg_net, que
// roda em lote junto com os crons (o lote espera o pedido mais lento) e o aviso levava ~30–60 s.
// Se este processo cair, nada se perde: o cron push-dispatch (1 min) continua enviando a fila, só que mais devagar.
//
// Variáveis (arquivo .env da VPS, criado pelo install.sh): PUSH_LISTENER_DB_URL (papel push_listener, que só faz
// LISTEN/NOTIFY), CRON_SECRET (o mesmo das edge functions) e PUSH_DISPATCH_URL (padrão: gateway na rede do Docker).
import postgres from "https://deno.land/x/postgresjs@v3.4.9/mod.js";

const CHANNEL = "push_outbox";
const PING = "ping";
const PING_EVERY_MS = 60_000;
const PING_DEAD_MS = 180_000;
const DISPATCH_TIMEOUT_MS = 60_000;

const dbUrl = Deno.env.get("PUSH_LISTENER_DB_URL") ?? "";
const cronSecret = Deno.env.get("CRON_SECRET") ?? "";
const dispatchUrl = Deno.env.get("PUSH_DISPATCH_URL") || "http://supabase-gateway:8000/functions/v1/push-dispatch";

const log = (...parts: unknown[]) => console.log(new Date().toISOString(), ...parts);
const errorMessage = (err: unknown) => (err instanceof Error ? err.message : String(err));

if (!dbUrl || !cronSecret) {
  log("faltam PUSH_LISTENER_DB_URL e/ou CRON_SECRET no ambiente");
  Deno.exit(2);
}

// Uma chamada por vez: aviso que chega durante uma chamada marca "de novo" e a fila é lida outra vez no fim
// (o push-dispatch esvazia tudo o que estiver vencido em cada chamada).
let running = false;
let again = false;

async function callDispatch(reason: string) {
  const started = Date.now();
  try {
    const res = await fetch(dispatchUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-cron-secret": cronSecret },
      body: "{}",
      signal: AbortSignal.timeout(DISPATCH_TIMEOUT_MS),
    });
    const text = (await res.text()).slice(0, 300);
    const idle = res.ok && /"processed"\s*:\s*0\b/.test(text);
    if (!idle) log(`push-dispatch (${reason}): HTTP ${res.status} em ${Date.now() - started} ms ${text}`);
  } catch (err) {
    log(`push-dispatch (${reason}) falhou em ${Date.now() - started} ms: ${errorMessage(err)}`);
  }
}

async function dispatch(reason: string) {
  if (running) {
    again = true;
    return;
  }
  running = true;
  try {
    do {
      again = false;
      await callDispatch(reason);
    } while (again);
  } finally {
    running = false;
  }
}

const sql = postgres(dbUrl, {
  max: 1,
  connect_timeout: 10,
  connection: { application_name: "spypro-push-listener" },
  onnotice: () => {},
});

let lastPing = Date.now();

await sql.listen(
  CHANNEL,
  (payload: string) => {
    if (payload === PING) {
      lastPing = Date.now();
      return;
    }
    void dispatch("aviso novo");
  },
  () => {
    // roda na 1ª conexão e a cada reconexão: envia o que entrou na fila enquanto estava fora
    log(`ouvindo o canal ${CHANNEL}; despachante ${dispatchUrl}`);
    lastPing = Date.now();
    void dispatch("conexão");
  },
);

// Vigia: a cada minuto manda um "ping" pelo próprio canal. Se o ping não voltar em 3 min (conexão presa ou banco
// fora), o processo sai e o Docker o reinicia (restart: unless-stopped).
setInterval(async () => {
  try {
    await sql.notify(CHANNEL, PING);
  } catch (err) {
    log(`ping falhou: ${errorMessage(err)}`);
  }
  if (Date.now() - lastPing > PING_DEAD_MS) {
    log("o canal não responde há 3 min; saindo para o Docker reiniciar");
    Deno.exit(1);
  }
}, PING_EVERY_MS);
