// "Todos" é o padrão: fica primeiro para a aba marcada aparecer ao abrir (no fim ela ficava fora da faixa)
export const STATUS_TABS = [
  { key: 'all', label: 'Todos' },
  { key: 'pending', label: 'Pendentes' },
  { key: 'bot', label: 'Bot' },
  { key: 'ai', label: 'IA' },
  { key: 'open', label: 'Abertos' },
  { key: 'automation', label: 'Automações' },
  { key: 'closed', label: 'Fechados' },
] as const;

export type ConversationStatusKey = (typeof STATUS_TABS)[number]['key'];

export const PRIORITY_OPTIONS = [
  { key: 'all', label: 'Todas', dot: '' },
  { key: 'high', label: 'Alta', dot: 'bg-red-500' },
  { key: 'normal', label: 'Normal', dot: 'bg-amber-400' },
  { key: 'low', label: 'Baixa', dot: 'bg-emerald-500' },
];

/** Mesma curva do token `ease-standard` do Tailwind. */
export const EASE_STANDARD = [0.2, 0, 0, 1] as const;
