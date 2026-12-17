import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import { createLogger } from '@/lib/logger';

const log = createLogger('ChatComposer');

/** IA da caixa de mensagem: sugerir resposta (preenche a caixa) e traduzir a última mensagem do cliente. */
export function useComposerAI(conversationId: string | null | undefined, tenantId: string | null | undefined, onSuggestion: (text: string) => void) {
  const [isSuggesting, setIsSuggesting] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);

  const call = useCallback(async (action: 'suggest' | 'translate') => {
    const { data, error } = await supabase.functions.invoke('ai-assist', {
      body: { action, conversation_id: conversationId, tenant_id: tenantId },
    });
    if (error) throw error;
    if (data?.error === 'no_ai_provider') {
      toast.error('Configure um provedor de IA nas Integrações.');
      return null;
    }
    return typeof data?.result === 'string' ? data.result : null;
  }, [conversationId, tenantId]);

  const suggest = useCallback(async () => {
    if (!conversationId || !tenantId) return;
    setIsSuggesting(true);
    try {
      const result = await call('suggest');
      if (result) {
        onSuggestion(result);
        toast.success('Sugestão gerada pela IA');
      }
    } catch (err) {
      log.error('AI suggest error:', err);
      toast.error('Erro ao gerar sugestão');
    } finally {
      setIsSuggesting(false);
    }
  }, [call, conversationId, tenantId, onSuggestion]);

  const translate = useCallback(async () => {
    if (!conversationId || !tenantId) return;
    setIsTranslating(true);
    try {
      const result = await call('translate');
      if (result) toast.info(`Tradução: ${result}`);
    } catch (err) {
      log.error('Translate error:', err);
      toast.error('Erro ao traduzir');
    } finally {
      setIsTranslating(false);
    }
  }, [call, conversationId, tenantId]);

  return { suggest, translate, isSuggesting, isTranslating };
}
