// Tom do selo de status do pedido (selo suave: fundo claro + texto escuro da mesma cor).
export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** Pelo nome do status (Loja Integrada e Bling): pago/entregue = verde, aguardando = amarelo, cancelado = vermelho, a caminho = azul. */
export function orderStatusTone(status: string | null | undefined): StatusTone {
  if (!status) return "neutral";
  const s = norm(status);
  if (/cancel|estorn|devolv|recusad|nao aprovad|expirad/.test(s)) return "danger";
  if (/pago|aprovad|conclu|complet|entregue|atendid|retirad/.test(s)) return "success";
  if (/enviad|transporte|separa|pronto|produc|faturad/.test(s)) return "info";
  if (/aguard|pendent|aberto|analise/.test(s)) return "warning";
  return "neutral";
}

/** Cor escolhida pelo usuário para um status do Bling. */
export function colorNameTone(color: string): StatusTone {
  const map: Record<string, StatusTone> = { green: "success", yellow: "warning", orange: "warning", red: "danger", blue: "info", purple: "info", gray: "neutral" };
  return map[color] ?? "neutral";
}
