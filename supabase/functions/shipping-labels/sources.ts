// Busca nas plataformas: lista de etiquetas prontas e o PDF da etiqueta / DACE.
// Enviali (frete da Loja Integrada): Personal Token da loja; o PDF só sai enquanto a postagem está `billed`.
// Melhor Envio: token do tenant; /imprimir devolve um link assinado do S3 que baixamos aqui (o navegador não acessa o S3).
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { liAuthHeader } from "../_shared/li-auth.ts";
import { ensureFreshMeToken } from "../_shared/me-token.ts";
import {
  envialiErrorMessage, isAllowedMeFileUrl, looksLikePdf, mapEnvialiPostage, mapMeOrder, ME_PRINTABLE_STATUSES,
  type ReadyLabel,
} from "./labels.ts";

const LI_BASE = "https://api.awsli.com.br";
const ME_API = Deno.env.get("MELHOR_ENVIO_ENVIRONMENT") === "sandbox"
  ? "https://sandbox.melhorenvio.com.br/api/v2"
  : "https://melhorenvio.com.br/api/v2";
const ME_UA = "CRM SpyPro (suporte@spypro.com.br)";
const MAX_PDF_BYTES = 8 * 1024 * 1024;

export interface SourceStatus { provider: ReadyLabel["provider"]; integrationId: string; name: string; ok: boolean; error?: string }
export type FileKind = "label" | "dace";
export class LabelFileError extends Error {
  constructor(message: string, readonly status = 502) { super(message); }
}

interface IntegrationRow { id: string; name: string | null; type: string; status: string | null; api_key: string | null }

export async function loadIntegrations(supabase: SupabaseClient, tenantId: string): Promise<IntegrationRow[]> {
  const { data, error } = await supabase.from("integrations").select("id, name, type, status, api_key")
    .eq("tenant_id", tenantId).in("type", ["loja_integrada", "melhor_envio"]);
  if (error) throw new Error(`integrações: ${error.message}`);
  return (data ?? []) as IntegrationRow[];
}

const envialiHeaders = (apiKey: string | null) => ({
  Authorization: liAuthHeader(apiKey),
  "x-correlation-id": crypto.randomUUID(),
  Accept: "application/json, application/pdf",
});

export async function listEnviali(integ: IntegrationRow): Promise<ReadyLabel[]> {
  const res = await fetch(`${LI_BASE}/enviali/v2/postage?status=billed&limit=100`, {
    headers: envialiHeaders(integ.api_key), signal: AbortSignal.timeout(20_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(envialiErrorMessage(res.status, text));
  const arr: unknown = JSON.parse(text);
  if (!Array.isArray(arr)) throw new Error("O Enviali respondeu num formato inesperado");
  return arr.map((x) => mapEnvialiPostage(x, integ.id, integ.name ?? "Loja Integrada")).filter((x): x is ReadyLabel => !!x);
}

export async function listMelhorEnvio(supabase: SupabaseClient, tenantId: string, integ: IntegrationRow): Promise<ReadyLabel[]> {
  const tok = await ensureFreshMeToken(supabase, tenantId);
  if ("error" in tok) throw new Error(tok.error);
  const out = new Map<string, ReadyLabel>();
  for (const status of ME_PRINTABLE_STATUSES) {
    const res = await fetch(`${ME_API}/me/orders?status=${status}&limit=100`, {
      headers: { Authorization: `Bearer ${tok.accessToken}`, Accept: "application/json", "User-Agent": ME_UA },
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 204) continue; // nenhum pedido nesse status
    const text = await res.text();
    if (!res.ok) throw new Error(`O Melhor Envio recusou a lista (erro ${res.status})`);
    const body = JSON.parse(text) as { data?: unknown[] };
    for (const raw of body.data ?? []) {
      const l = mapMeOrder(raw, integ.id, integ.name ?? "Melhor Envio");
      if (l) out.set(l.id, l);
    }
  }
  return [...out.values()];
}

async function readPdf(res: Response, fail: (status: number, body: string) => string): Promise<Uint8Array> {
  if (!res.ok) throw new LabelFileError(fail(res.status, await res.text()), res.status === 404 ? 404 : 502);
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > MAX_PDF_BYTES) throw new LabelFileError("Arquivo grande demais");
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > MAX_PDF_BYTES) throw new LabelFileError("Arquivo grande demais");
  if (!looksLikePdf(bytes)) throw new LabelFileError("A plataforma não devolveu um PDF");
  return bytes;
}

export async function envialiFile(integ: IntegrationRow, id: string, kind: FileKind): Promise<Uint8Array> {
  const url = kind === "label"
    ? `${LI_BASE}/enviali/v2/postage/pdf?ids=${id}&paperType=PdfZpl` // PdfZpl = 10x15 exato
    : `${LI_BASE}/enviali/v2/postage/doc?ids=${id}`; // DACE em A4
  const res = await fetch(url, { headers: envialiHeaders(integ.api_key), signal: AbortSignal.timeout(30_000) });
  return readPdf(res, envialiErrorMessage);
}

export async function melhorEnvioFile(supabase: SupabaseClient, tenantId: string, id: string, kind: FileKind): Promise<Uint8Array> {
  const tok = await ensureFreshMeToken(supabase, tenantId);
  if ("error" in tok) throw new LabelFileError(tok.error, 409);
  const path = kind === "label" ? `imprimir/pdf/${id}` : `imprimir/dace/pdf/${id}`;
  const res = await fetch(`${ME_API}/me/${path}`, {
    headers: { Authorization: `Bearer ${tok.accessToken}`, Accept: "application/json", "User-Agent": ME_UA },
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) {
    const what = kind === "label" ? "a etiqueta" : "a DACE";
    throw new LabelFileError(`O Melhor Envio não entregou ${what} (erro ${res.status}): ${text.slice(0, 160)}`, res.status === 404 ? 404 : 502);
  }
  let link: unknown;
  try {
    const parsed: unknown = JSON.parse(text);
    link = Array.isArray(parsed) ? parsed[0] : (parsed as { url?: unknown })?.url;
  } catch { link = null; }
  if (typeof link !== "string" || !isAllowedMeFileUrl(link)) throw new LabelFileError("O Melhor Envio não devolveu o link do arquivo");
  const file = await fetch(link, { signal: AbortSignal.timeout(30_000) });
  return readPdf(file, (s) => `Não deu para baixar o arquivo do Melhor Envio (erro ${s})`);
}
