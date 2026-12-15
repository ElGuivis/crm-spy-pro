// O número tem WhatsApp? Consulta a Evolution (`/chat/whatsappNumbers`) ANTES de gastar algo com ele
// (cupom na loja, token). true/false = resposta da Evolution; null = não deu para conferir (segue o fluxo normal,
// que já trata o `exists:false` do envio).

/** Mensagem gravada quando o número não tem WhatsApp: reconhecida por isPermanentRecipientError (não repete). */
export const NO_WHATSAPP_ERROR = 'Número sem WhatsApp ({"exists":false}): nada enviado';

export async function whatsappExists(baseUrl: string, apiKey: string, instance: string, number: string): Promise<boolean | null> {
  if (!number) return false;
  try {
    const res = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/whatsappNumbers/${encodeURIComponent(instance)}`, {
      method: "POST",
      headers: { apikey: apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ numbers: [number] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return null;
    const list = await res.json() as { exists?: boolean }[];
    return Array.isArray(list) && typeof list[0]?.exists === "boolean" ? list[0].exists : null;
  } catch {
    return null;
  }
}
