// INTERNAL: cron diário. Apaga do bucket chat-media os anexos de saída (/out/) com mais de 24 h que nunca viraram
// mensagem (upload cancelado, recusado ou sem envio) e que não estão na fila de saída. Regra em select.ts.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { Client } from "https://deno.land/x/postgres@v0.17.0/mod.ts";
import { requireInternalAuth } from "../_shared/auth-guard.ts";
import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { createLogger, getCorrelationId } from "../_shared/correlation.ts";
import { type StoredFile, selectOrphans } from "./select.ts";

const MAX_PER_RUN = 500;
const REMOVE_BATCH = 50;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  const log = createLogger("chat-media-cleanup", getCorrelationId(req));
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

  try {
    requireInternalAuth(req);
    const dbUrl = Deno.env.get("SUPABASE_DB_URL");
    if (!dbUrl) throw new Error("SUPABASE_DB_URL not set");
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Candidatos: pasta /out/, mais de 24 h, sem mensagem nem item de fila pendente (o anti-join evita reler sempre
    // os mesmos arquivos legítimos). A conferência abaixo repete a checagem só para estes nomes, logo antes de apagar.
    const db = new Client(dbUrl);
    await db.connect();
    let candidates: StoredFile[];
    let referenced: Set<string>;
    try {
      await db.queryArray("SET statement_timeout = 60000");
      const found = await db.queryObject<{ name: string; created_at: Date }>(
        `SELECT o.name, o.created_at FROM storage.objects o
          WHERE o.bucket_id = 'chat-media' AND o.name LIKE '%/out/%' AND o.created_at < now() - interval '24 hours'
            AND NOT EXISTS (SELECT 1 FROM public.messages m WHERE m.media_url = o.name)
            AND NOT EXISTS (SELECT 1 FROM public.outbound_queue q
                             WHERE q.status <> 'sent' AND q.payload_json->'media'->>'path' = o.name)
          ORDER BY o.created_at LIMIT $1`,
        [MAX_PER_RUN],
      );
      candidates = found.rows.map((r) => ({ name: r.name, created_at: new Date(r.created_at).toISOString() }));
      const names = candidates.map((c) => c.name);
      referenced = new Set<string>();
      if (names.length > 0) {
        const refs = await db.queryObject<{ name: string }>(
          `SELECT media_url AS name FROM public.messages WHERE media_url = ANY($1::text[])
           UNION
           SELECT payload_json->'media'->>'path' FROM public.outbound_queue
            WHERE status <> 'sent' AND payload_json->'media'->>'path' = ANY($1::text[])`,
          [names],
        );
        for (const r of refs.rows) if (r.name) referenced.add(r.name);
      }
    } finally {
      await db.end();
    }

    const orphans = selectOrphans(candidates, referenced, Date.now(), MAX_PER_RUN);
    let removed = 0;
    let failedBatches = 0;
    for (let i = 0; i < orphans.length; i += REMOVE_BATCH) {
      const batch = orphans.slice(i, i + REMOVE_BATCH);
      const { data, error } = await supabase.storage.from("chat-media").remove(batch);
      if (error) {
        failedBatches++;
        log.warn("Falha ao apagar lote", { size: batch.length, error: error.message });
      } else {
        removed += data?.length ?? 0;
      }
    }

    log.info("Limpeza do chat-media", { candidates: candidates.length, selected: orphans.length, removed, failedBatches });
    return json({ success: true, candidates: candidates.length, selected: orphans.length, removed, failed_batches: failedBatches });
  } catch (err) {
    if (err instanceof Response) return err;
    log.error("chat-media-cleanup falhou", err instanceof Error ? err.message : String(err));
    return json({ error: "Falha na limpeza" }, 500);
  }
});
