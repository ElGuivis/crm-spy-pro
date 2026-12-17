import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

export interface CatalogStore {
  id: string;
  name: string;
  type: string;
  status: string | null;
}

/** Lojas que o catálogo sabe ler (useCatalogoProducts: Bling ou Loja Integrada; Nuvemshop ainda não). */
const CATALOG_TYPES = ["loja_integrada", "bling"];

/** Lojas de produtos do tenant (consulta leve; o `useIntegrationData` conta pedidos e clientes de cada loja). */
export function useCatalogStores(enabled = true) {
  const { tenantId } = useAuth();
  return useQuery({
    queryKey: ["catalog-stores", tenantId],
    queryFn: async (): Promise<CatalogStore[]> => {
      const { data, error } = await supabase.from("integrations")
        .select("id, name, type, status")
        .eq("tenant_id", tenantId as string)
        .in("type", CATALOG_TYPES)
        .order("created_at");
      if (error) throw error;
      return data ?? [];
    },
    enabled: enabled && !!tenantId,
    staleTime: 5 * 60_000,
  });
}

const TYPE_LABEL: Record<string, string> = { bling: "Bling", loja_integrada: "Loja Integrada", nuvemshop: "Nuvemshop" };

/** Nome que diz de onde vêm os produtos ("Bling ERP" já diz; um nome livre ganha o tipo junto). */
export function storeLabel(s: CatalogStore) {
  const type = TYPE_LABEL[s.type];
  return !type || s.name.toLowerCase().includes(type.toLowerCase()) ? s.name : `${s.name} (${type})`;
}

const readSaved = (key: string | null): string | null => {
  if (!key) return null;
  try { return localStorage.getItem(key); } catch { return null; }
};

/**
 * Loja do catálogo na conversa: a última escolhida para aquela caixa de entrada; sem escolha, a loja da
 * caixa (`inboxes.integration_id`); sem ela, a primeira do tenant. Ex.: a Outback tem a caixa ligada ao
 * Bling e também a Loja Integrada, que antes a conversa nunca mostrava.
 */
export function useCatalogStoreChoice(tenantId: string | null, inboxStoreId: string | null, stores: CatalogStore[], storesLoading: boolean) {
  const key = tenantId ? `spypro:catalog-store:${tenantId}:${inboxStoreId ?? "none"}` : null;
  const [picked, setPicked] = useState<{ key: string | null; id: string | null }>({ key: null, id: null });
  const saved = picked.key === key ? picked.id : readSaved(key);
  // enquanto a lista carrega, confia na escolha guardada (evita buscar os produtos de uma loja e trocar logo depois)
  const usable = (id: string | null): id is string => !!id && (storesLoading || stores.some(s => s.id === id));
  const storeId = [saved, inboxStoreId].find(usable) ?? stores[0]?.id ?? null;

  const choose = useCallback((id: string) => {
    setPicked({ key, id });
    if (key) { try { localStorage.setItem(key, id); } catch { /* sem localStorage: vale até fechar a tela */ } }
  }, [key]);

  return { storeId, choose };
}
