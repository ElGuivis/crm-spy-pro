/**
 * Catálogo da Matriz RFM: segmentos, grupos de prioridade e o próximo passo de cada um.
 * Os NOMES dos segmentos são usados no banco e em outras telas (painel, públicos de e-mail, campanhas,
 * grupos da loja, fidelidade): não renomear. A regra que põe cada cliente num segmento está no
 * rfm-calculator (`supabase/functions/rfm-calculator/rfm-segments.ts`), que tem de bater com este arquivo
 * (teste `scripts/rfm-segments-sync.test.ts`).
 * Textos com base na pesquisa de 17/12/2026 (Klaviyo, Bloomreach, Braze, Shopify, Optimove, LatentView).
 */
import type { RFMGroupKey } from './types';

export type RFMSegmentName =
  | 'Campeões' | 'Fiéis' | 'Potenciais Fiéis' | 'Promissores' | 'Novos Clientes'
  | 'Precisam Atenção' | 'Não Perder' | 'Em Risco'
  | 'Prestes a Dormir' | 'Hibernando' | 'Perdidos';

export interface RFMSegmentInfo {
  name: RFMSegmentName;
  group: RFMGroupKey;
  /** 1 = melhor. Ordem de valor usada quando não se sabe a causa da mudança. */
  rank: number;
  /** Quem são, em uma frase simples. */
  who: string;
  /** Próximo passo (cartão). */
  action: string;
  /** Por que essa ação. */
  why: string;
  coupon: string;
  /** Limite de contato recomendado. */
  contact: string;
  /** O que medir para saber se funcionou. */
  measure: string;
  /** Canal principal sugerido. */
  channel: 'whatsapp' | 'email' | 'whatsapp_humano' | 'email_depois_whatsapp';
}

export const RFM_SEGMENTS: readonly RFMSegmentInfo[] = [
  {
    name: 'Campeões', group: 'proteger', rank: 1, channel: 'whatsapp',
    who: 'Compraram 3 vezes ou mais e a última foi há pouco tempo.',
    action: 'Avise antes de cada lançamento, ofereça frete grátis ou brinde e peça indicação e avaliação.',
    why: 'Já compram a preço cheio: desconto aqui só tira margem.',
    coupon: 'Sem cupom', contact: 'No máximo 1 WhatsApp por semana', measure: 'Nova compra em 90 dias e % de pedidos sem cupom',
  },
  {
    name: 'Fiéis', group: 'proteger', rank: 2, channel: 'whatsapp',
    who: 'Compraram 3 vezes ou mais, mas a última já passou do ciclo normal da loja.',
    action: 'Mande as novidades da categoria preferida com acesso antecipado.',
    why: 'Ainda gostam da loja, mas estão esfriando: o objetivo é voltar a Campeão.',
    coupon: 'Sem cupom (no máximo frete grátis)', contact: 'No máximo 1 WhatsApp por semana', measure: 'Quantos voltam a Campeões',
  },
  {
    name: 'Potenciais Fiéis', group: 'desenvolver', rank: 3, channel: 'whatsapp',
    who: 'Compraram 2 vezes e a última foi recente.',
    action: 'Sugira uma peça que combine com o que já compraram e lembre do saldo de cashback.',
    why: 'Depois da 2ª compra a chance de voltar quase dobra: falta pouco para virar cliente fiel.',
    coupon: 'Sem cupom (use o cashback)', contact: 'No máximo 1 WhatsApp por semana', measure: '3ª compra em 90 dias',
  },
  {
    name: 'Promissores', group: 'desenvolver', rank: 4, channel: 'whatsapp',
    who: 'Uma compra recente de valor alto, ou cliente antigo que voltou a comprar.',
    action: 'Agradeça e recomende uma peça complementar, com frete grátis na 2ª compra em até 30 dias.',
    why: 'O primeiro mês depois da compra é a melhor hora para conseguir a 2ª.',
    coupon: 'Frete grátis', contact: 'No máximo 1 WhatsApp por semana', measure: '2ª compra em 90 dias',
  },
  {
    name: 'Novos Clientes', group: 'desenvolver', rank: 5, channel: 'whatsapp',
    who: 'Fizeram a primeira compra da vida há pouco tempo.',
    action: 'Acompanhe a entrega, mande guia de tamanho e cuidados e depois sugira um produto complementar.',
    why: 'Desconto pesado logo no começo ensina o cliente a só comprar em promoção.',
    coupon: 'Sem cupom; 10% só se não voltar em 45 dias', contact: 'No máximo 1 WhatsApp por semana', measure: '2ª compra em 90 dias',
  },
  {
    name: 'Precisam Atenção', group: 'recuperar', rank: 6, channel: 'whatsapp',
    who: 'Já compraram 2 vezes (ou 1 compra grande) e passaram do ciclo normal sem voltar.',
    action: 'Mostre as novidades da categoria preferida com cupom pessoal de 10% válido por 7 dias.',
    why: 'Ainda lembram da loja: trazer de volta agora custa pouco.',
    coupon: '10% por 7 dias', contact: 'No máximo 1 WhatsApp por semana', measure: 'Compra em 30 dias',
  },
  {
    name: 'Não Perder', group: 'recuperar', rank: 7, channel: 'whatsapp_humano',
    who: 'Eram dos melhores clientes (várias compras ou gasto alto) e sumiram há meses.',
    action: 'Fale pessoalmente no WhatsApp: pergunte o que faltou, mostre os lançamentos e ofereça brinde ou 15%.',
    why: 'Cada um vale muito: mensagem automática genérica aqui costuma ser ignorada.',
    coupon: '15% ou brinde', contact: 'No máximo 2 contatos por mês', measure: 'Compra em 60 dias e taxa de resposta',
  },
  {
    name: 'Em Risco', group: 'recuperar', rank: 8, channel: 'email_depois_whatsapp',
    who: 'Já tiveram um bom histórico, mas estão há muito tempo sem comprar.',
    action: 'Sequência curta: um e-mail e depois um WhatsApp com os mais vendidos e cupom pessoal com prazo.',
    why: 'Um incentivo com data para acabar é o que mais traz de volta quem esfriou.',
    coupon: '10% a 15% com prazo', contact: 'No máximo 2 contatos por mês', measure: 'Volta a comprar em 30 dias',
  },
  {
    name: 'Prestes a Dormir', group: 'reativar', rank: 9, channel: 'email',
    who: 'Compraram uma vez, valor comum, e já passaram do ciclo normal da loja.',
    action: 'Mande um e-mail com as novidades; WhatsApp só para quem abriu ou clicou.',
    why: 'Uma compra só e já esfriando: o contato precisa custar pouco.',
    coupon: '10% só no 2º contato', contact: '2 contatos no total', measure: 'Compra em 30 dias',
  },
  {
    name: 'Hibernando', group: 'reativar', rank: 10, channel: 'email_depois_whatsapp',
    who: 'Compraram uma vez e estão sem comprar há mais de 6 meses.',
    action: 'No máximo 2 contatos (e-mail e depois WhatsApp) com 15% e prazo curto; sem resposta, só newsletter.',
    why: 'Prioridade baixa: vale uma tentativa, mas não gastar muito.',
    coupon: '15%, uma vez', contact: '2 contatos e depois 90 dias de pausa', measure: 'Volta a comprar',
  },
  {
    name: 'Perdidos', group: 'reativar', rank: 11, channel: 'email',
    who: 'Compraram uma vez há mais de um ano.',
    action: 'Um e-mail de "última chamada"; sem resposta, sai do WhatsApp e das campanhas e fica só na newsletter.',
    why: 'Insistir derruba a entrega dos e-mails e arrisca o número do WhatsApp.',
    coupon: '15%, uma vez', contact: '1 contato', measure: 'Volta a comprar e descadastros',
  },
] as const;

export interface RFMGroupInfo {
  key: RFMGroupKey;
  title: string;
  /** Objetivo do grupo em poucas palavras. */
  goal: string;
  /** Explicação curta para o lojista. */
  description: string;
  segments: RFMSegmentName[];
}

/** Ordem de prioridade da tela. */
export const RFM_GROUPS: readonly RFMGroupInfo[] = [
  {
    key: 'proteger', title: 'Proteger os melhores', goal: 'Manter e transformar em divulgadores',
    description: 'Quem mais compra. Não dê desconto à toa: acesso antecipado, frete grátis, brinde e indicação.',
    segments: ['Campeões', 'Fiéis'],
  },
  {
    key: 'recuperar', title: 'Recuperar quem está esfriando', goal: 'Evitar a perda de quem já foi bom cliente',
    description: 'Já compraram bem e pararam. Contato pessoal ou benefício pontual para voltar.',
    segments: ['Não Perder', 'Em Risco', 'Precisam Atenção'],
  },
  {
    key: 'desenvolver', title: 'Garantir a 2ª compra', goal: 'Transformar compra única em hábito',
    description: 'Compraram há pouco tempo. Pós-compra caprichado e sugestão de peça complementar.',
    segments: ['Novos Clientes', 'Promissores', 'Potenciais Fiéis'],
  },
  {
    key: 'reativar', title: 'Reativar ou limpar', goal: 'Tentar pouco e economizar',
    description: 'Compraram uma vez e esfriaram. No máximo 1 ou 2 tentativas; sem resposta, pare de gastar com eles.',
    segments: ['Prestes a Dormir', 'Hibernando', 'Perdidos'],
  },
] as const;

/** Quem não comprou dentro da janela de análise. */
export const RFM_HISTORIC = {
  title: 'Base histórica',
  who: 'Sem compra dentro da janela de análise.',
  action: 'Só newsletter por e-mail. Nunca WhatsApp: o risco para o número da loja não compensa.',
  why: 'Fica fora da matriz para não esconder quem ainda está ativo.',
} as const;

/** Abaixo disso a matriz oscila muito: a tela avisa que a base ainda é pequena. */
export const RFM_MIN_CUSTOMERS = 500;

const BY_NAME = new Map<string, RFMSegmentInfo>(RFM_SEGMENTS.map((s) => [s.name, s]));
const GROUP_BY_KEY = new Map<RFMGroupKey, RFMGroupInfo>(RFM_GROUPS.map((g) => [g.key, g]));

export function segmentInfo(name: string | null | undefined): RFMSegmentInfo | undefined {
  return name ? BY_NAME.get(name) : undefined;
}

export function groupInfo(key: RFMGroupKey): RFMGroupInfo {
  return GROUP_BY_KEY.get(key) as RFMGroupInfo;
}

export function groupOfSegment(name: string | null | undefined): RFMGroupKey | null {
  return segmentInfo(name)?.group ?? null;
}
