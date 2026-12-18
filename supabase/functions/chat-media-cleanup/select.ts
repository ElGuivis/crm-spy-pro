/**
 * Regra de seleção da limpeza do bucket chat-media (função pura, testada em tests/chat-media-cleanup.test.ts).
 * Anexo do atendente que subiu mas nunca virou mensagem (envio cancelado, recusado ou falho antes de gravar) fica
 * em <loja>/<conversa>/out/ para sempre; aqui se decide o que pode ser apagado.
 */

export const MIN_AGE_MS = 24 * 60 * 60 * 1000;

export interface StoredFile {
  name: string;
  /** ISO 8601 (storage.objects.created_at) */
  created_at: string;
}

/** Só a pasta de saída (anexo do atendente e colagem do catálogo); mídia recebida do cliente nunca entra. */
export function isOutFile(name: string): boolean {
  return name.includes("/out/") && !name.endsWith("/");
}

/**
 * Nomes que podem ser apagados: pasta /out/, com mais de 24 h (data inválida = não apaga) e que NÃO aparecem em
 * `referenced` (messages.media_url ou item da fila de saída ainda não enviado).
 */
export function selectOrphans(files: StoredFile[], referenced: Set<string>, nowMs: number, limit = 200): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (out.length >= limit) break;
    if (!isOutFile(f.name) || referenced.has(f.name)) continue;
    const created = Date.parse(f.created_at);
    if (!Number.isFinite(created) || nowMs - created < MIN_AGE_MS) continue;
    out.push(f.name);
  }
  return out;
}
