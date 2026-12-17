import type { RFMGroupKey } from '@/lib/rfm/types';
import { formatBRLCompact } from '@/lib/profit-format';
import { GROUP_STYLE } from '../groupStyles';

/**
 * Cor de identidade de cada grupo, a MESMA da página (groupStyles.ts). O texto sempre diz o grupo: a cor só
 * reforça. O selo usa fundo claro + texto normal (texto branco no âmbar/verde-água não teria contraste).
 */
export const GROUP_ACCENT: Record<RFMGroupKey, { bar: string; ring: string; badge: string }> = Object.fromEntries(
  (Object.keys(GROUP_STYLE) as RFMGroupKey[]).map((k) => {
    const s = GROUP_STYLE[k];
    return [k, { bar: s.solid, ring: s.border, badge: `${s.tint} ${s.border} text-foreground` }];
  }),
) as Record<RFMGroupKey, { bar: string; ring: string; badge: string }>;

export const GROUP_EMPTY_TEXT: Record<RFMGroupKey, string> = {
  proteger: 'Ninguém aqui ainda. Entram os clientes com 3 compras ou mais que voltaram há pouco.',
  recuperar: 'Nenhum bom cliente esfriando agora.',
  desenvolver: 'Nenhuma compra recente. Quem comprar pela primeira vez aparece aqui.',
  reativar: 'Ninguém esfriando com uma compra só.',
};

export const money = (v: number): string => formatBRLCompact(v);

export const people = (n: number): string => `${n.toLocaleString('pt-BR')} ${n === 1 ? 'cliente' : 'clientes'}`;
