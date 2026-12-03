import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { parseSalesOrigin, type SalesOriginReport } from "@/lib/sales-origin";

/** Origem das vendas pagas dos últimos `days` dias (RPC `get_sales_origin`). */
export function useSalesOrigin(days: number) {
  const { tenantId } = useAuth();
  return useQuery<SalesOriginReport>({
    queryKey: ["sales-origin", tenantId, days],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_sales_origin", { _tenant_id: tenantId!, _days: days });
      if (error) throw new Error(/forbidden|permission denied|42501/i.test(error.message) ? "Sua conta não tem acesso às vendas desta loja." : error.message);
      return parseSalesOrigin(data);
    },
    enabled: !!tenantId,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}
