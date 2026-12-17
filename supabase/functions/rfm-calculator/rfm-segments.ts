/**
 * Segmentos da Matriz RFM (reforma de 17/12/2026).
 * Os NOMES são usados no banco e em outras telas (painel, públicos de e-mail, campanhas, grupos da loja,
 * fidelidade): não renomear. Nomes, grupos e ações têm de bater com `src/lib/rfm/segments.ts` e com a lista
 * de `get_rfm_overview` (teste `scripts/rfm-segments-sync.test.ts`).
 *
 * Grade adotada (R pela régua de dias; F = nota de pedidos na janela; M = nota de gasto na janela):
 *   R5/R4: F1 → M4–5 Promissores · M1–3 Novos Clientes (só na 1ª compra da vida; senão Promissores)
 *          F2 → Potenciais Fiéis · F3+ → Campeões
 *   R3:    F1 → M5 Precisam Atenção · M1–4 Prestes a Dormir · F2 → Precisam Atenção · F3+ → Fiéis
 *   R2:    F1 → M5 Em Risco · M1–4 Hibernando · F2 → M5 Não Perder · M1–4 Em Risco · F3+ → Não Perder
 *   R1:    F1 → Perdidos · F2 → M5 Não Perder · M1–4 Em Risco · F3+ → Não Perder
 *   Sem compra na janela: base histórica (segment_name 'Perdidos', in_window = false, sem grupo).
 */

export type RFMGroupKey = 'proteger' | 'recuperar' | 'desenvolver' | 'reativar';

export type RFMSegmentName =
  | 'Campeões' | 'Fiéis' | 'Potenciais Fiéis' | 'Promissores' | 'Novos Clientes'
  | 'Precisam Atenção' | 'Não Perder' | 'Em Risco'
  | 'Prestes a Dormir' | 'Hibernando' | 'Perdidos';

export interface EngineSegment {
  name: RFMSegmentName;
  group: RFMGroupKey;
  /** 1 = melhor (ordem de valor). */
  rank: number;
  /** Próximo passo (vai para customer_rfm_snapshots.segment_action). */
  action: string;
}

export const ENGINE_SEGMENTS: readonly EngineSegment[] = [
  { name: 'Campeões', group: 'proteger', rank: 1,
    action: 'Avise antes de cada lançamento, ofereça frete grátis ou brinde e peça indicação e avaliação.' },
  { name: 'Fiéis', group: 'proteger', rank: 2,
    action: 'Mande as novidades da categoria preferida com acesso antecipado.' },
  { name: 'Potenciais Fiéis', group: 'desenvolver', rank: 3,
    action: 'Sugira uma peça que combine com o que já compraram e lembre do saldo de cashback.' },
  { name: 'Promissores', group: 'desenvolver', rank: 4,
    action: 'Agradeça e recomende uma peça complementar, com frete grátis na 2ª compra em até 30 dias.' },
  { name: 'Novos Clientes', group: 'desenvolver', rank: 5,
    action: 'Acompanhe a entrega, mande guia de tamanho e cuidados e depois sugira um produto complementar.' },
  { name: 'Precisam Atenção', group: 'recuperar', rank: 6,
    action: 'Mostre as novidades da categoria preferida com cupom pessoal de 10% válido por 7 dias.' },
  { name: 'Não Perder', group: 'recuperar', rank: 7,
    action: 'Fale pessoalmente no WhatsApp: pergunte o que faltou, mostre os lançamentos e ofereça brinde ou 15%.' },
  { name: 'Em Risco', group: 'recuperar', rank: 8,
    action: 'Sequência curta: um e-mail e depois um WhatsApp com os mais vendidos e cupom pessoal com prazo.' },
  { name: 'Prestes a Dormir', group: 'reativar', rank: 9,
    action: 'Mande um e-mail com as novidades; WhatsApp só para quem abriu ou clicou.' },
  { name: 'Hibernando', group: 'reativar', rank: 10,
    action: 'No máximo 2 contatos (e-mail e depois WhatsApp) com 15% e prazo curto; sem resposta, só newsletter.' },
  { name: 'Perdidos', group: 'reativar', rank: 11,
    action: 'Um e-mail de "última chamada"; sem resposta, sai do WhatsApp e das campanhas e fica só na newsletter.' },
] as const;

/** Quem não comprou dentro da janela (fora da matriz; nas mudanças de segmento aparece com este nome). */
export const HISTORIC_LABEL = 'Base histórica';
export const HISTORIC_ACTION = 'Só newsletter por e-mail. Nunca WhatsApp: o risco para o número da loja não compensa.';

const BY_NAME = new Map<string, EngineSegment>(ENGINE_SEGMENTS.map((s) => [s.name, s]));

export function segmentGroup(name: string): RFMGroupKey | null {
  return BY_NAME.get(name)?.group ?? null;
}

export function segmentAction(name: string): string {
  return BY_NAME.get(name)?.action ?? '';
}

/**
 * Segmento de quem comprou dentro da janela.
 * @param r nota de recência (1–5) · @param f nota de frequência (1–5) · @param m nota de valor (1–5)
 * @param ordersAll pedidos da vida inteira: com mais de 1, uma compra recente de valor comum é
 *   "Promissores" (cliente antigo que voltou), nunca "Novos Clientes".
 */
export function determineSegment(r: number, f: number, m: number, ordersAll: number): RFMSegmentName {
  const fg = f <= 1 ? 1 : f === 2 ? 2 : 3;
  const m5 = m >= 5;
  if (r >= 4) {
    if (fg === 1) return m >= 4 || ordersAll > 1 ? 'Promissores' : 'Novos Clientes';
    return fg === 2 ? 'Potenciais Fiéis' : 'Campeões';
  }
  if (r === 3) {
    if (fg === 1) return m5 ? 'Precisam Atenção' : 'Prestes a Dormir';
    return fg === 2 ? 'Precisam Atenção' : 'Fiéis';
  }
  if (r === 2) {
    if (fg === 1) return m5 ? 'Em Risco' : 'Hibernando';
    if (fg === 2) return m5 ? 'Não Perder' : 'Em Risco';
    return 'Não Perder';
  }
  if (fg === 1) return 'Perdidos';
  if (fg === 2) return m5 ? 'Não Perder' : 'Em Risco';
  return 'Não Perder';
}

/** Direção de uma mudança de segmento: comprou de novo = subiu; senão foi o tempo = caiu. */
export function changeDirection(prevOrders: number, currOrders: number): 'up' | 'down' {
  return currOrders > prevOrders ? 'up' : 'down';
}
