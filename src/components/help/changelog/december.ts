import type { ChangelogEntry } from './types';

/** Dezembro de 2026. Mais recente primeiro. */
export const DECEMBER_CHANGELOG: ChangelogEntry[] = [
  {
    version: '4.11.0',
    date: '01 Dez 2026',
    items: [
      { type: 'feature', text: 'Notificações no celular: aviso de venda confirmada e de cliente esperando atendimento, mesmo com o app fechado. Ative em Configurações → Notificações → Notificações no celular, escolha por aparelho o que receber (vendas, atendimento) e toque em "Enviar teste"' },
      { type: 'feature', text: 'SpyPro na Tela de Início: no iPhone (iOS 16.4 ou mais novo), abra spypro.com.br no Safari → Compartilhar → Adicionar à Tela de Início e entre pelo ícone; no Android funciona direto no Chrome, e dá para instalar pelo menu ⋮' },
      { type: 'improvement', text: 'O aviso chega em cerca de 1 segundo e, ao tocar, abre direto a venda ou a conversa; no Android aparece o ícone do espião na barra de status' },
      { type: 'improvement', text: 'Cada pessoa da equipe só recebe o que pode ver (vendas ou atendimento); conversa com responsável avisa só o responsável, e no máximo 1 aviso por conversa a cada 2 minutos' },
      { type: 'improvement', text: 'Atualizações de segurança das bibliotecas do sistema, sem mudança no uso' },
    ],
  },
];
