import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/contexts/AuthContext';

export interface RFMAudienceOption {
  id: string;
  name: string;
  description: string | null;
  member_count: number;
  integration_id: string;
  integration_name?: string;
  /** Público da base histórica (sem compra dentro da janela): só e-mail, nunca WhatsApp. */
  email_only: boolean;
}

function isEmailOnly(rules: unknown): boolean {
  return !!rules && typeof rules === 'object' && (rules as { in_window?: unknown }).in_window === false;
}

/**
 * Públicos RFM ativos de todas as lojas do tenant (seletores das campanhas de WhatsApp e de e-mail).
 */
export function useAllRFMAudiences() {
  const { tenantId } = useAuth();

  return useQuery({
    queryKey: ['all-rfm-audiences', tenantId],
    queryFn: async (): Promise<RFMAudienceOption[]> => {
      if (!tenantId) return [];

      const { data: audiences, error } = await supabase
        .from('rfm_audiences')
        .select('id, name, description, member_count, integration_id, rules')
        .eq('tenant_id', tenantId)
        .eq('is_active', true)
        .order('name');
      if (error) throw error;

      const integrationIds = [...new Set((audiences || []).map((a) => a.integration_id))];
      const integrationMap = new Map<string, string>();
      if (integrationIds.length > 0) {
        const { data: integrations } = await supabase
          .from('integrations')
          .select('id, name')
          .in('id', integrationIds);
        (integrations || []).forEach((i) => integrationMap.set(i.id, i.name));
      }

      return (audiences || []).map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        member_count: a.member_count,
        integration_id: a.integration_id,
        integration_name: integrationMap.get(a.integration_id) || 'Desconhecido',
        email_only: isEmailOnly(a.rules),
      }));
    },
    enabled: !!tenantId,
    staleTime: 60_000,
  });
}
