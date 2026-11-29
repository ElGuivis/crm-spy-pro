import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { parseProfitReport, type ProfitReport, type ProfitSource } from "@/lib/profit-types";

const FORBIDDEN = "Só o dono ou um administrador da loja pode ver o lucro.";

function friendly(message: string): string {
  if (/forbidden|permission denied|42501/i.test(message)) return FORBIDDEN;
  if (/check constraint/i.test(message)) return "Algum valor está fora do permitido (porcentagem de 0 a 100, valores a partir de zero).";
  return message;
}

export function useProfitReport(month: string) {
  const { tenantId } = useAuth();
  return useQuery<ProfitReport>({
    queryKey: ["profit-report", tenantId, month],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_profit_report", { _tenant_id: tenantId!, _month: month });
      if (error) throw new Error(friendly(error.message));
      return parseProfitReport(data);
    },
    enabled: !!tenantId,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

export interface ProfitSettingsInput {
  tax_percent: number; platform_fee_percent: number; packaging_cost: number; free_shipping_cost: number;
}
export interface PaymentFeeInput {
  source: ProfitSource; code: string; name: string; fee_percent: number | null; fee_fixed: number; installment_percent: number;
}
export interface ShippingCostInput { source: ProfitSource; code: string; name: string; cost_per_shipment: number | null }
export interface FixedCostInput { month: string; name: string; category: string; amount: number; recurring: boolean; id?: string }

/** Gravações da aba Lucro real; todas recalculam o relatório (qualquer mês) ao terminar. */
export function useProfitMutations() {
  const { tenantId } = useAuth();
  const qc = useQueryClient();
  const refresh = () => qc.invalidateQueries({ queryKey: ["profit-report", tenantId] });
  const fail = (e: Error) => toast.error(friendly(e.message));

  const saveSettings = useMutation({
    mutationFn: async (input: { settings: ProfitSettingsInput; fees: PaymentFeeInput[]; shipping: ShippingCostInput[] }) => {
      const { error } = await supabase.rpc("save_profit_settings", {
        _tenant_id: tenantId!,
        _settings: { ...input.settings },
        _payment_fees: input.fees.map((f) => ({ ...f })),
        _shipping_costs: input.shipping.map((s) => ({ ...s })),
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Taxas e custos salvos"); return refresh(); },
    onError: fail,
  });

  const saveFixedCost = useMutation({
    mutationFn: async (input: FixedCostInput) => {
      const { error } = await supabase.rpc("save_profit_fixed_cost", {
        _tenant_id: tenantId!, _month: input.month, _name: input.name, _category: input.category,
        _amount: input.amount, _recurring: input.recurring, ...(input.id ? { _id: input.id } : {}),
      });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Custo salvo"); return refresh(); },
    onError: fail,
  });

  const removeFixedCost = useMutation({
    mutationFn: async (input: { id: string; month: string }) => {
      const { error } = await supabase.rpc("remove_profit_fixed_cost", { _tenant_id: tenantId!, _id: input.id, _month: input.month });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => { toast.success("Custo removido"); return refresh(); },
    onError: fail,
  });

  return { saveSettings, saveFixedCost, removeFixedCost };
}
