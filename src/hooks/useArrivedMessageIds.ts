import { useEffect, useMemo, useState } from "react";

interface WithId { id: string }

/**
 * Mensagens que chegaram DEPOIS que a conversa abriu (enviada agora ou recebida em tempo real), para entrarem
 * com uma animação curta. As que já estavam na tela ao abrir não animam.
 */
export function useArrivedMessageIds(conversationId: string | null, messages: WithId[], isLoading: boolean) {
  const [baseline, setBaseline] = useState<{ conversationId: string; ids: Set<string> } | null>(null);

  useEffect(() => {
    if (!conversationId || isLoading) return;
    if (baseline?.conversationId === conversationId) return;
    setBaseline({ conversationId, ids: new Set(messages.map((m) => m.id)) });
  }, [conversationId, isLoading, messages, baseline]);

  return useMemo(() => {
    if (!baseline || baseline.conversationId !== conversationId) return new Set<string>();
    return new Set(messages.filter((m) => !baseline.ids.has(m.id)).map((m) => m.id));
  }, [baseline, conversationId, messages]);
}
