import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { supabase } from '@/integrations/supabase/client';
import type { RFMAudienceRules } from '@/lib/rfm/types';

/** Regras de um público RFM (mesmo formato de `rfm_audiences.rules`; os campos antigos seguem valendo). */
export type AudienceRule = RFMAudienceRules;

export interface RFMAudience {
  id: string;
  tenant_id: string;
  integration_id: string;
  name: string;
  description: string | null;
  rules: AudienceRule;
  member_count: number;
  total_revenue: number;
  is_active: boolean;
  last_calculated_at: string | null;
  created_at: string;
  updated_at: string;
}

function asRules(value: unknown): AudienceRule {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as AudienceRule) : {};
}

/**
 * Públicos RFM de uma loja: listar, recalcular e excluir. Para criar use `useRFMQuickAudience`, que confere
 * se o servidor entendeu as regras antes de deixar o público ir para uma campanha.
 */
export function useRFMAudiences(integrationId: string) {
  const queryClient = useQueryClient();
  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['rfm-audiences', integrationId] });
    queryClient.invalidateQueries({ queryKey: ['all-rfm-audiences'] });
  };

  const { data: audiences, isLoading } = useQuery({
    queryKey: ['rfm-audiences', integrationId],
    queryFn: async (): Promise<RFMAudience[]> => {
      const { data, error } = await supabase
        .from('rfm_audiences')
        .select('id, tenant_id, integration_id, name, description, rules, member_count, total_revenue, is_active, last_calculated_at, created_at, updated_at')
        .eq('integration_id', integrationId)
        .order('created_at', { ascending: false });
      if (error) throw error;
      return (data || []).map((a) => ({ ...a, rules: asRules(a.rules) }));
    },
    enabled: !!integrationId,
  });

  const deleteAudience = useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('rfm_audiences').delete().eq('id', id);
      if (error) throw error;
    },
    onSuccess: () => {
      invalidate();
      toast.success('Público excluído');
    },
    onError: (e: Error) => toast.error('Não deu para excluir o público', { description: e.message }),
  });

  const recalculateAudience = useMutation({
    mutationFn: async (audience: RFMAudience) => {
      // Recálculo no servidor: uma chamada só
      const { data, error } = await supabase.rpc('rfm_refresh_audience', { p_audience_id: audience.id });
      if (error) throw error;
      const row = Array.isArray(data) ? data[0] : data;
      return { count: Number(row?.member_count ?? 0), revenue: Number(row?.total_revenue ?? 0) };
    },
    onSuccess: (data) => {
      invalidate();
      toast.success('Público atualizado', { description: `${data.count.toLocaleString('pt-BR')} clientes agora.` });
    },
    onError: (e: Error) => toast.error('Não deu para atualizar o público', { description: e.message }),
  });

  return {
    audiences: audiences || [],
    isLoading,
    deleteAudience: deleteAudience.mutate,
    isDeleting: deleteAudience.isPending,
    recalculateAudience: recalculateAudience.mutate,
    isRecalculating: recalculateAudience.isPending,
    /** Id do público sendo recalculado agora (spinner só na linha certa). */
    recalculatingId: recalculateAudience.isPending ? recalculateAudience.variables?.id ?? null : null,
  };
}
