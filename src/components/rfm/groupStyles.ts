/**
 * Cores dos 4 grupos de prioridade (iguais em toda a tela: matriz, segmentos, lista, movimento).
 * Paleta validada (skill dataviz, todos os pares, claro e escuro): azul, verde-água, âmbar e vermelho.
 * A cor nunca vem sozinha: todo lugar que usa a cor também mostra o nome e o ícone do grupo.
 */
import { LifeBuoy, Moon, ShieldCheck, Sprout, Archive, type LucideIcon } from 'lucide-react';
import type { RFMGroupKey } from '@/lib/rfm/types';
import { groupInfo, segmentInfo } from '@/lib/rfm/segments';

export interface GroupStyle {
  /** Marca sólida (barra, bolinha, linha). */
  solid: string;
  /** Fundo claro da célula/cartão. */
  tint: string;
  /** Borda na cor do grupo. */
  border: string;
  /** Cor do traço em gráficos (hex claro / escuro). */
  stroke: { light: string; dark: string };
  icon: LucideIcon;
  /** Nome curto para legendas. */
  short: string;
}

export const GROUP_STYLE: Record<RFMGroupKey, GroupStyle> = {
  proteger: {
    solid: 'bg-[#257de0] dark:bg-[#338ced]',
    tint: 'bg-[#257de0]/10 dark:bg-[#338ced]/20',
    border: 'border-[#257de0] dark:border-[#338ced]',
    stroke: { light: '#257de0', dark: '#338ced' },
    icon: ShieldCheck,
    short: 'Proteger',
  },
  recuperar: {
    solid: 'bg-[#f2a600] dark:bg-[#d28e05]',
    tint: 'bg-[#f2a600]/15 dark:bg-[#d28e05]/20',
    border: 'border-[#f2a600] dark:border-[#d28e05]',
    stroke: { light: '#f2a600', dark: '#d28e05' },
    icon: LifeBuoy,
    short: 'Recuperar',
  },
  desenvolver: {
    solid: 'bg-[#00b894] dark:bg-[#00a888]',
    tint: 'bg-[#00b894]/10 dark:bg-[#00a888]/20',
    border: 'border-[#00b894] dark:border-[#00a888]',
    stroke: { light: '#00b894', dark: '#00a888' },
    icon: Sprout,
    short: '2ª compra',
  },
  reativar: {
    solid: 'bg-[#ec4647] dark:bg-[#ec4647]',
    tint: 'bg-[#ec4647]/10 dark:bg-[#ec4647]/15',
    border: 'border-[#ec4647] dark:border-[#ec4647]',
    stroke: { light: '#ec4647', dark: '#ec4647' },
    icon: Moon,
    short: 'Reativar',
  },
};

/** Base histórica (fora da matriz): neutro de propósito. */
export const HISTORIC_STYLE = {
  solid: 'bg-muted-foreground/60',
  tint: 'bg-muted',
  border: 'border-muted-foreground/40',
  icon: Archive,
} as const;

/** Estilo pelo nome do segmento (null = sem grupo, ex.: base histórica). */
export function styleOfSegment(name: string | null | undefined, inWindow = true): GroupStyle | null {
  if (!inWindow) return null;
  const g = segmentInfo(name)?.group;
  return g ? GROUP_STYLE[g] : null;
}

/** Canal sugerido para o menu "Agir", a partir do canal principal do segmento. */
export function channelHintOf(segmentName: string | null | undefined): 'whatsapp' | 'email' | 'both' {
  const ch = segmentInfo(segmentName)?.channel;
  if (ch === 'email') return 'email';
  if (ch === 'email_depois_whatsapp') return 'both';
  return 'whatsapp';
}

export const groupTitle = (key: RFMGroupKey): string => groupInfo(key).title;
