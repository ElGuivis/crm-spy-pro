import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import type { RFMAudienceRules } from '@/lib/rfm/types';
import { useRFMQuickAudience } from '@/hooks/useRFMQuickAudience';
import { campaignUrl, type CampaignChannel } from './rfmActionsLib';

export type AudienceTarget = 'audience' | CampaignChannel;

/**
 * Prepara o público e, se pedido, abre a tela de campanha com ele já escolhido.
 * Só leva até a tela de criação: o envio continua passando pelas regras de contato da campanha.
 */
export function useAudienceAction(integrationId: string) {
  const navigate = useNavigate();
  const { ensureAudience, isPending, pendingLabel } = useRFMQuickAudience(integrationId);

  const run = useCallback(async (label: string, rules: RFMAudienceRules, target: AudienceTarget) => {
    try {
      const result = await ensureAudience({ label, rules, silent: target !== 'audience' });
      if (target !== 'audience') navigate(campaignUrl(target, result.id));
    } catch {
      // o aviso de erro já foi mostrado pelo useRFMQuickAudience
    }
  }, [ensureAudience, navigate]);

  return { run, isPending, pendingLabel };
}
