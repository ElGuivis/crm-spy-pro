// INTERNAL: envia as notificações da fila `push_outbox` (Web Push) para os aparelhos inscritos em `push_subscriptions`.
// Chamada na hora pelo gatilho da fila (pg_net, depois do COMMIT) e pelo cron `push-dispatch` (1 min, só com fila pendente).
// Quem recebe (dono/admin; membro com permissão de vendas ou conversas; responsável da conversa) sai de `get_push_targets`.
// Aparelho que o serviço de push dá como inexistente (404/410) é apagado; falha passageira em todos repete em 1 minuto.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { createLogger, getCorrelationId } from "../_shared/correlation.ts";
import { type PushResult, sendWebPush, vapidFromEnv } from "../_shared/web-push.ts";

const BATCH = 50;
const DEADLINE_MS = 40_000;
// tempo que o serviço de push guarda o aviso se o celular estiver desligado
const TTL_SECONDS: Record<string, number> = { sale: 6 * 3600, attendance: 3600, test: 600 };

interface OutboxRow {
  id: number;
  kind: string;
  title: string;
  body: string;
  url: string;
  tag: string | null;
  created_at: string;
}

interface TargetRow {
  subscription_id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const log = createLogger("push-dispatch", getCorrelationId(req));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    requireInternalAuth(req);
    const vapid = vapidFromEnv();
    if (!vapid) {
      log.error("VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY ausentes em functions.env");
      return json({ error: "VAPID não configurado" }, 500);
    }
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const started = Date.now();
    let processed = 0;
    let delivered = 0;

    while (Date.now() - started < DEADLINE_MS) {
      const { data, error } = await supabase.rpc("claim_push_outbox", { _limit: BATCH });
      if (error) throw new Error(`claim_push_outbox: ${error.message}`);
      const rows = (data ?? []) as OutboxRow[];
      if (rows.length === 0) break;

      for (const row of rows) {
        const { data: targetData, error: targetError } = await supabase.rpc("get_push_targets", { _outbox_id: row.id });
        if (targetError) {
          log.error(`get_push_targets ${row.id}: ${targetError.message}`);
          await supabase.rpc("finish_push_outbox", { _id: row.id, _result: { error: targetError.message }, _retry: true });
          continue;
        }
        const targets = (targetData ?? []) as TargetRow[];
        const payload = JSON.stringify({
          title: row.title,
          body: row.body,
          url: row.url,
          tag: row.tag ?? undefined,
          ts: Date.parse(row.created_at) || Date.now(),
        });
        const results: { target: TargetRow; result: PushResult }[] = await Promise.all(
          targets.map(async (target) => ({
            target,
            result: await sendWebPush(target, payload, vapid, { ttlSeconds: TTL_SECONDS[row.kind] ?? 3600, urgency: "high" }),
          })),
        );

        const ok = results.filter((r) => r.result.ok).map((r) => r.target.subscription_id);
        const gone = results.filter((r) => r.result.gone).map((r) => r.target.subscription_id);
        const failed = results.filter((r) => !r.result.ok && !r.result.gone);
        // só repete se TODOS falharam por motivo passageiro (rede, 429, 5xx); senão quem recebeu receberia de novo
        const retry = results.length > 0 && results.every((r) => !r.result.ok && r.result.retry);
        const summary = {
          targets: results.length,
          ok: ok.length,
          gone: gone.length,
          failed: failed.map((r) => ({ status: r.result.status, detail: r.result.detail ?? null })),
        };
        const { error: finishError } = await supabase.rpc("finish_push_outbox", {
          _id: row.id,
          _result: summary,
          _retry: retry,
          _ok: ok,
          _gone: gone,
          _failed: failed.map((r) => ({ id: r.target.subscription_id, err: `${r.result.status} ${r.result.detail ?? ""}`.trim() })),
        });
        if (finishError) log.error(`finish_push_outbox ${row.id}: ${finishError.message}`);
        if (failed.length) log.warn(`aviso ${row.id} (${row.kind}): ${failed.length} falha(s)`, summary.failed);
        processed++;
        delivered += ok.length;
      }
      if (rows.length < BATCH) break;
    }

    if (processed) log.info(`avisos processados: ${processed}, entregues ao serviço de push: ${delivered}`);
    return json({ processed, delivered });
  } catch (err) {
    if (err instanceof Response) return err;
    const message = err instanceof Error ? err.message : String(err);
    log.error("push-dispatch falhou", message);
    return json({ error: message }, 500);
  }
});
