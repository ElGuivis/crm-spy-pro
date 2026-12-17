import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { saveRFMSettings } from '@/lib/rfm/api';
import type { RFMSettings } from '@/lib/rfm/types';
import { getErrorMessage } from '@/lib/error-message';
import { int } from '@/lib/rfm/format';
import { invalidateRFM } from './useRFMOverview';

export type RFMSourceType = 'loja_integrada' | 'bling';

interface CalcResult {
  total_processed?: number;
  message?: string;
}

function isCalcResult(v: unknown): v is CalcResult & { error?: string } {
  return !!v && typeof v === 'object';
}

/** Roda o rfm-calculator da loja (o mesmo que o cálculo diário chama). */
async function runCalculator(integrationId: string, sourceType: RFMSourceType): Promise<CalcResult> {
  const { data, error } = await supabase.functions.invoke('rfm-calculator', {
    body: { integration_id: integrationId, source_type: sourceType },
  });
  if (error) throw error;
  if (isCalcResult(data) && typeof data.error === 'string' && data.error) throw new Error(data.error);
  return isCalcResult(data) ? data : {};
}

function doneText(r: CalcResult): string {
  if (typeof r.total_processed === 'number') return `${int(r.total_processed)} clientes analisados.`;
  return r.message ?? 'A matriz foi atualizada.';
}

/** "Recalcular agora". `silent` = sem aviso de sucesso (cálculo automático da primeira visita). */
export function useRFMRecalculate(integrationId: string, sourceType: RFMSourceType) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (_opts: { silent?: boolean } = {}) => runCalculator(integrationId, sourceType),
    onSuccess: (result, opts) => {
      invalidateRFM(queryClient, integrationId);
      if (!opts?.silent) toast({ title: 'Matriz recalculada', description: doneText(result) });
    },
    onError: (err) => {
      toast({
        title: 'Não foi possível recalcular a matriz',
        description: getErrorMessage(err) || 'Tente de novo em alguns minutos.',
        variant: 'destructive',
      });
    },
  });
}

/** Salva a régua e recalcula na sequência (a tela só muda depois do cálculo). */
export function useSaveRFMSettings(integrationId: string, sourceType: RFMSourceType) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (settings: RFMSettings) => {
      await saveRFMSettings(integrationId, settings);
      try {
        return { recalculated: true as const, result: await runCalculator(integrationId, sourceType) };
      } catch (err) {
        // a régua ficou salva; o cálculo diário aplica se o recálculo agora falhar
        return { recalculated: false as const, error: getErrorMessage(err) };
      }
    },
    onSuccess: (out) => {
      invalidateRFM(queryClient, integrationId);
      if (out.recalculated) {
        toast({ title: 'Régua salva e matriz recalculada', description: doneText(out.result) });
      } else {
        toast({
          title: 'Régua salva, mas o recálculo falhou',
          description: `${out.error || 'Erro desconhecido.'} Use “Recalcular agora” ou espere o cálculo da madrugada.`,
          variant: 'destructive',
        });
      }
    },
    onError: (err) => {
      toast({
        title: 'Não foi possível salvar a régua',
        description: getErrorMessage(err) || 'Tente de novo.',
        variant: 'destructive',
      });
    },
  });
}
