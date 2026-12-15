/** Erro do destinatario (numero sem WhatsApp etc.): repetir nao adianta e NAO e falha do provedor. */
export function isPermanentRecipientError(msg: string): boolean {
  return /"exists"\s*:\s*false/.test(msg) || /\b131026\b/.test(msg);
}

/**
 * O provedor RESPONDEU com erro 4xx: recusou a mensagem, ela nao saiu (repetir nao duplica).
 * Ex.: Evolution 400 "Connection Closed" com o numero da loja caido (#105 Outback, 27/11: o aviso nunca mais foi tentado).
 */
export function isRefusedByProvider(msg: string): boolean {
  return /^HTTP 4\d\d\b/.test(msg) || /"status"\s*:\s*4\d\d\b/.test(msg) || isInstanceDown(msg);
}

/**
 * A Evolution RESPONDEU (com qualquer código HTTP) que a sessão do número da loja está fechada: o número caiu ou foi
 * desconectado do WhatsApp (UseChronic 15/12/2026 15:34: 500/400 "Connection Closed"). Nada saiu; repetir em minutos não
 * adianta: a mensagem espera o número voltar sem gastar tentativa.
 */
export function isInstanceDown(msg: string): boolean {
  return (/^HTTP \d{3}\b/.test(msg) || /"status"\s*:\s*\d{3}\b/.test(msg)) && /connection closed/i.test(msg);
}

/** Tempo esgotado ou conexao cortada: nao sabemos se a mensagem saiu. Repetir pode duplicar, entao nao repete. */
export function isAmbiguousSendError(msg: string): boolean {
  return !isRefusedByProvider(msg) && /TimeoutError|AbortError|aborted|timed out|timeout|connection (closed|reset)|unexpected eof/i.test(msg);
}
