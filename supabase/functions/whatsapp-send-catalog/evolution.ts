import { isAmbiguousSendError, isInstanceDown, isPermanentRecipientError } from "../_shared/outbound-errors.ts";

/**
 * Envio de uma foto do catálogo pela Evolution (sendMedia) e o que fazer com cada falha (16/12/2026).
 * Antes toda falha era "failed" e o navegador repetia 3 rodadas: número sem WhatsApp e número da loja caído
 * eram tentados produto por produto, e foto do Bling com link vencido (403) era recusada dezenas de vezes.
 */
export type FailureKind =
  /** o cliente não tem WhatsApp neste número (`exists:false`): parar tudo, repetir não adianta */
  | "recipient_missing"
  /** o número da loja caiu/desconectou ("Connection Closed") ou a instância não existe: parar tudo */
  | "instance_down"
  /** a Evolution não conseguiu baixar a foto (403/404): só este produto, repetir não adianta */
  | "media_unavailable"
  /** sem resposta (tempo esgotado/conexão cortada): pode ter saído; não repetir sozinho (duplicaria) */
  | "uncertain"
  /** recusou por outro motivo: pode repetir */
  | "refused";

export type SendOutcome = { ok: true; messageId: string | null } | { ok: false; kind: FailureKind; detail: string };

export interface EvolutionTarget {
  baseUrl: string;
  apiKey: string;
  instance: string;
}

export const SEND_TIMEOUT_MS = 35_000;

/** Classifica a resposta de erro da Evolution (status HTTP ou null quando nem respondeu). */
export function classifySendFailure(status: number | null, detail: string): FailureKind {
  if (status === null) return isAmbiguousSendError(detail) ? "uncertain" : "refused";
  const msg = `HTTP ${status} ${detail}`;
  if (isPermanentRecipientError(detail)) return "recipient_missing";
  if (isInstanceDown(msg) || /instance\W+(does not exist|not found)|not connected/i.test(detail)) return "instance_down";
  if (/request failed with status code\s*(40[34]|410)\b|ENOTFOUND|invalid url/i.test(detail)) {
    return "media_unavailable";
  }
  return "refused";
}

/** Como a mídia aparece no log: nunca o base64 inteiro (o log de 15/12 tinha linhas de 600 KB), link sem a assinatura. */
export function describeMedia(media: string, isBase64: boolean): string {
  if (isBase64) return `colagem (${Math.round((media.length * 3) / 4 / 1024)} KB)`;
  const q = media.indexOf("?");
  return q >= 0 ? `${media.slice(0, q)}?…` : media;
}

function messageIdOf(body: unknown): string | null {
  const key = (body as { key?: { id?: unknown } } | null)?.key;
  return typeof key?.id === "string" && key.id ? key.id : null;
}

export async function sendCatalogMedia(
  t: EvolutionTarget, number: string, media: string, caption: string | undefined, isBase64: boolean,
): Promise<SendOutcome> {
  let res: Response;
  try {
    res = await fetch(`${t.baseUrl}/message/sendMedia/${encodeURIComponent(t.instance)}`, {
      method: "POST",
      headers: { apikey: t.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        number, mediatype: "image", media, ...(caption ? { caption } : {}),
        ...(isBase64 ? { mimetype: "image/jpeg", fileName: "produto.jpg" } : {}),
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (e) {
    const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    return { ok: false, kind: classifySendFailure(null, detail), detail };
  }
  const text = await res.text().catch(() => "");
  if (!res.ok) return { ok: false, kind: classifySendFailure(res.status, text), detail: `HTTP ${res.status} ${text.slice(0, 300)}` };
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* resposta sem JSON: saiu, mas sem id */ }
  return { ok: true, messageId: messageIdOf(body) };
}
