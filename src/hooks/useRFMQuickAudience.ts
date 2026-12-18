import { useCallback, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { useAuth } from '@/contexts/AuthContext';
import type { RFMAudienceRules } from '@/lib/rfm/types';
import {
  AudienceError, ensureRFMAudience, type EnsureAudienceResult,
} from '@/components/rfm/actions/quickAudience';
import { createInFlight } from '@/components/rfm/actions/inflight';
import { stableRulesKey } from '@/components/rfm/actions/rfmActionsLib';

export interface QuickAudienceInput {
  label: string;
  rules: RFMAudienceRules;
  /** Nome completo do público (padrão "RFM · <label>"). */
  name?: string;
  description?: string;
  /** Sem aviso de sucesso (quem chamou vai abrir a campanha logo em seguida). */
  silent?: boolean;
}

/**
 * Acha o público RFM com as mesmas regras (ou cria "RFM · <label>"), recalcula os membros no servidor e
 * devolve id e quantidade. Nunca envia nada: só prepara o público para a tela de campanha.
 */
export function useRFMQuickAudience(integrationId: string) {
  const { tenantId } = useAuth();
  const queryClient = useQueryClient();

  const mutation = useMutation<EnsureAudienceResult, Error, QuickAudienceInput>({
    mutationFn: async (input) => {
      if (!tenantId) throw new AudienceError('Entre de novo na sua conta para criar o público.');
      return ensureRFMAudience({ tenantId, integrationId, ...input });
    },
    onSuccess: (result, input) => {
      if (input.silent) return;
      const people = `${result.count.toLocaleString('pt-BR')} ${result.count === 1 ? 'cliente' : 'clientes'}`;
      toast.success(result.reused ? `Público "${result.name}" atualizado` : `Público "${result.name}" criado`, {
        description: `${people}. Ele já aparece na criação de campanhas de WhatsApp e de e-mail.`,
      });
    },
    onError: (error) => {
      if (error instanceof AudienceError && error.kind === 'empty') {
        toast.info('Público vazio', { description: error.message });
        return;
      }
      toast.error('Não deu para preparar o público', { description: error.message });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['rfm-audiences', integrationId] });
      queryClient.invalidateQueries({ queryKey: ['all-rfm-audiences'] });
    },
  });

  // cliques seguidos com as mesmas regras dividem a mesma preparação (não criam público repetido)
  const inFlight = useRef(createInFlight<EnsureAudienceResult>());
  const { mutateAsync } = mutation;
  const ensureAudience = useCallback(
    (input: QuickAudienceInput) => inFlight.current.run(stableRulesKey(input.rules), () => mutateAsync(input)),
    [mutateAsync],
  );

  return {
    /** Resolve com o público pronto; rejeita com o erro já avisado na tela. */
    ensureAudience,
    isPending: mutation.isPending,
    /** Rótulo do público sendo preparado agora (para mostrar o carregando no botão certo). */
    pendingLabel: mutation.isPending ? mutation.variables?.label ?? null : null,
  };
}
