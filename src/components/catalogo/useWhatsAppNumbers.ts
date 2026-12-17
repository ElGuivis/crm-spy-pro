import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

export interface WhatsAppNumber {
  id: string;
  name: string;
  status: string | null;
}

/** Números de WhatsApp (Evolution) do tenant, na mesma ordem que o servidor usa (whatsapp-send-catalog/target.ts). */
export function useWhatsAppNumbers(enabled: boolean) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["catalog-wa-numbers", tenantId],
    queryFn: async (): Promise<WhatsAppNumber[]> => {
      const { data, error } = await supabase.from("integrations")
        .select("id, name, status")
        .eq("tenant_id", tenantId as string)
        .eq("type", "evolution_whatsapp")
        .order("created_at", { ascending: true });
      if (error) throw error;
      return (data ?? []).map(r => ({ id: r.id, name: r.name || "WhatsApp", status: r.status }));
    },
    enabled: enabled && !!tenantId,
    // status muda quando o número cai: busca de novo ao abrir a janela
    staleTime: 15_000,
  });
}
