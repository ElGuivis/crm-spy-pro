// Classificação do status do pedido usada pelas automações de pós-venda.

/** Status de pedido que não virou venda e cujo aviso convida o cliente a tentar de novo (cancelado, aguardando pagamento, recusado). */
export function isNotConcludedStatus(status: string | null | undefined): boolean {
  return /cancel|aguardando|recusad|n[aã]o aprovad|expirad/i.test(status ?? "");
}

/** Mesma regra de `li_status_is_sale` (SQL): pedido que conta como venda. */
export function isSaleStatus(status: string | null | undefined): boolean {
  return !!status && !/(cancel|devolvid|chargeback|estorn|reembols|aguardando|an[aá]lise|efetuado|recusad|n[aã]o aprovad)/i.test(status);
}
