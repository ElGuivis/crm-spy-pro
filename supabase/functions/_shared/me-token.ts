// Token do Melhor Envio: o de acesso vale 30 dias e é renovado pelo refresh_token ANTES de vencer, pelo cron do ME
// (me-job-processor). Até 15/12/2026 nada renovava: o token venceu em 10/12 e o rastreio, o "Entregue" na loja, o aviso de
// entrega e o cashback pararam sem aviso nenhum (a integração seguia "conectada").
import { readMelhorEnvioTokens, writeMelhorEnvioTokens } from "./credential-helpers.ts";

type ServiceClient = Parameters<typeof readMelhorEnvioTokens>[0];

const ME_ENVIRONMENT = Deno.env.get("MELHOR_ENVIO_ENVIRONMENT") || "production";
const ME_TOKEN_URL = ME_ENVIRONMENT === "sandbox" ? "https://sandbox.melhorenvio.com.br/oauth/token" : "https://melhorenvio.com.br/oauth/token";
/** Renova quando faltar menos que isto para vencer. */
export const RENEW_BEFORE_DAYS = 5;

export type MeTokenResult = { accessToken: string; renewed: boolean } | { error: string };

/** Precisa renovar? (sem data, vencido ou vencendo em menos de RENEW_BEFORE_DAYS) */
export function needsRenewal(expiresAt: string | null | undefined, now = Date.now()): boolean {
  const exp = expiresAt ? Date.parse(expiresAt) : NaN;
  return !Number.isFinite(exp) || exp - now < RENEW_BEFORE_DAYS * 86_400_000;
}

/**
 * Outra chamada renovou o token enquanto esta tentava? (o refresh token do ME é de USO ÚNICO: quando o cron e a tela de
 * etiquetas renovam ao mesmo tempo, a 2ª renovação é recusada; aí vale o token que a 1ª gravou)
 */
export function renewedElsewhere(expiresBefore: string | null | undefined, expiresNow: string | null | undefined, now = Date.now()): boolean {
  return !!expiresNow && expiresNow !== expiresBefore && !needsRenewal(expiresNow, now);
}

type TokenRow = Parameters<typeof readMelhorEnvioTokens>[1] & { expires_at: string };

async function readTokenRow(supabase: ServiceClient, tenantId: string): Promise<TokenRow | null> {
  const { data } = await supabase.from("melhor_envio_tokens")
    .select("tenant_id, access_token_encrypted, refresh_token_encrypted, expires_at").eq("tenant_id", tenantId).maybeSingle();
  return (data as TokenRow | null) ?? null;
}

/** Renovação em andamento por loja neste processo: chamadas ao mesmo tempo esperam a mesma (18/12/2026). */
const inFlight = new Map<string, Promise<MeTokenResult>>();

/**
 * Token de acesso válido do Melhor Envio da loja, renovando-o se estiver para vencer.
 * Falha na renovação com o token atual ainda válido: segue com ele (tenta de novo na próxima rodada).
 * Falha com o token vencido: grava a mensagem de erro na integração (aparece no cartão) e devolve { error }, MENOS
 * quando outra chamada renovou no meio (renovação recusada por uso único): aí usa o token novo, sem aviso falso.
 */
export function ensureFreshMeToken(supabase: ServiceClient, tenantId: string, now = Date.now()): Promise<MeTokenResult> {
  const running = inFlight.get(tenantId);
  if (running) return running;
  const p = ensureFresh(supabase, tenantId, now).finally(() => inFlight.delete(tenantId));
  inFlight.set(tenantId, p);
  return p;
}

async function ensureFresh(supabase: ServiceClient, tenantId: string, now: number): Promise<MeTokenResult> {
  const rec = await readTokenRow(supabase, tenantId);
  if (!rec) return { error: "Melhor Envio não conectado" };
  const tokens = await readMelhorEnvioTokens(supabase, rec);
  const stillValid = !!tokens?.accessToken && Number.isFinite(Date.parse(rec.expires_at)) && Date.parse(rec.expires_at) > now;
  if (tokens?.accessToken && !needsRenewal(rec.expires_at, now)) return { accessToken: tokens.accessToken, renewed: false };

  let failure: string;
  if (!tokens?.refreshToken) failure = "sem refresh token";
  else {
    const res = await fetch(ME_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json", "User-Agent": "CRM SpyPro (suporte@spypro.com.br)" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        client_id: Deno.env.get("MELHOR_ENVIO_CLIENT_ID") ?? "",
        client_secret: Deno.env.get("MELHOR_ENVIO_CLIENT_SECRET") ?? "",
        refresh_token: tokens.refreshToken,
      }).toString(),
    }).catch((e) => new Response(String(e), { status: 599 }));
    const text = await res.text();
    if (res.ok) {
      const t = JSON.parse(text) as { access_token: string; refresh_token: string; expires_in?: number };
      await writeMelhorEnvioTokens(supabase, tenantId, t.access_token, t.refresh_token, {
        expires_at: new Date(now + (t.expires_in || 2_592_000) * 1000).toISOString(),
        updated_at: new Date(now).toISOString(),
      });
      await supabase.from("integrations").update({ error_message: null }).eq("tenant_id", tenantId).eq("type", "melhor_envio");
      return { accessToken: t.access_token, renewed: true };
    }
    failure = `renovação recusada (${res.status}): ${text.slice(0, 200)}`;
    const fresh = await readTokenRow(supabase, tenantId);
    if (fresh && renewedElsewhere(rec.expires_at, fresh.expires_at, now)) {
      const other = await readMelhorEnvioTokens(supabase, fresh);
      if (other?.accessToken) return { accessToken: other.accessToken, renewed: false };
    }
  }

  if (stillValid) return { accessToken: tokens!.accessToken, renewed: false };
  const msg = `Token do Melhor Envio vencido e ${failure}. Reconecte o Melhor Envio em Integrações.`;
  // o status fica como está (o cron continua tentando); a mensagem aparece em vermelho no cartão da integração
  await supabase.from("integrations").update({ error_message: msg.slice(0, 500) }).eq("tenant_id", tenantId).eq("type", "melhor_envio");
  return { error: msg };
}
