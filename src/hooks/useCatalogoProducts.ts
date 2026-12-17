import { useState, useMemo, useCallback, useDeferredValue } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import {
  type CatalogProduct, type BlingProductRow, type LiCatalogRow, buildBlingCatalog, normalizeLiCatalogRows,
} from "@/components/catalogo/catalogoHelpers";
import {
  type CatalogFilterState, DEFAULT_CATALOG_FILTERS, applyCatalogFilters, baseCatalog, buildCatalogFilterOptions,
} from "@/components/catalogo/catalogFilters";
import { fetchBlingStockRows } from "@/components/catalogo/blingStockRows";

const BLING_PAGE = 1000; // limite de linhas por resposta do PostgREST

async function fetchAllBling(integrationId: string): Promise<BlingProductRow[]> {
  const all: BlingProductRow[] = [];
  for (let from = 0; ; from += BLING_PAGE) {
    const { data, error } = await supabase.from("bling_products")
      .select("id, bling_id, nome, preco, estoque_atual, imagem_url, imagens, codigo, variacoes, created_at, situacao, marca")
      .eq("integration_id", integrationId).is("produto_pai_id", null)
      .order("id").range(from, from + BLING_PAGE - 1);
    if (error) throw error;
    all.push(...((data ?? []) as BlingProductRow[]));
    if (!data || data.length < BLING_PAGE) return all;
  }
}

/** Produtos do Bling no catálogo: pais à venda (excluído no Bling fica de fora), com as variações das linhas. */
async function fetchBlingCatalog(integrationId: string): Promise<CatalogProduct[]> {
  const [parents, rows] = await Promise.all([fetchAllBling(integrationId), fetchBlingStockRows(integrationId)]);
  return buildBlingCatalog(parents, rows);
}

interface Selection { store: string; ids: Set<string>; photos: Record<string, string[]> }
const EMPTY_IDS = new Set<string>();
const EMPTY_PHOTOS: Record<string, string[]> = {};

/** Catálogo WhatsApp (página e envio pelo atendimento): produtos, filtros e seleção. */
export function useCatalogoProducts(integrationId: string, enabled = true) {
  const [filters, setFilters] = useState<CatalogFilterState>(DEFAULT_CATALOG_FILTERS);
  // seleção e fotos escolhidas valem para a loja em que foram feitas: trocar de loja (atendimento) começa do zero
  const [sel, setSel] = useState<Selection>({ store: integrationId, ids: EMPTY_IDS, photos: EMPTY_PHOTOS });
  const current = sel.store === integrationId ? sel : { store: integrationId, ids: EMPTY_IDS, photos: EMPTY_PHOTOS };
  const selectedIds = current.ids;
  /** fotos escolhidas por produto (ordem do envio); sem escolha vale a principal */
  const photoChoice = current.photos;
  const updateSel = useCallback((fn: (s: Selection) => Selection) => {
    setSel(prev => fn(prev.store === integrationId ? prev : { store: integrationId, ids: EMPTY_IDS, photos: EMPTY_PHOTOS }));
  }, [integrationId]);

  const setFilter = useCallback(<K extends keyof CatalogFilterState>(key: K, value: CatalogFilterState[K]) => {
    setFilters(prev => ({ ...prev, [key]: value }));
  }, []);
  const resetFilters = useCallback(() => setFilters(prev => ({ ...DEFAULT_CATALOG_FILTERS, sort: prev.sort })), []);

  const { data: integration, isLoading: integrationLoading } = useQuery({
    queryKey: ["catalogo-integration", integrationId],
    queryFn: async () => {
      const { data } = await supabase.from("integrations").select("name, type").eq("id", integrationId).maybeSingle();
      return data;
    },
    enabled: enabled && !!integrationId,
  });

  const isBling = integration?.type === "bling";

  // Loja Integrada: já agrupado no banco (pai + variações em estoque + fotos); ler li_products direto esbarrava no limite de 1000 linhas
  const { data: liProducts, isLoading: liLoading, error: liError } = useQuery({
    queryKey: ["catalogo-li-products", integrationId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_catalog_products", { p_integration_id: integrationId });
      if (error) throw error;
      return normalizeLiCatalogRows((data ?? []) as LiCatalogRow[]);
    },
    enabled: enabled && !!integration && !isBling,
    staleTime: 60_000,
  });

  const { data: blingProducts, isLoading: blingLoading, error: blingError } = useQuery({
    queryKey: ["catalogo-bling-products", integrationId],
    queryFn: () => fetchBlingCatalog(integrationId),
    enabled: enabled && !!integration && isBling,
    staleTime: 60_000,
  });

  const products: CatalogProduct[] = useMemo(
    () => (isBling ? blingProducts : liProducts) ?? [],
    [isBling, liProducts, blingProducts],
  );

  const base = useMemo(
    () => baseCatalog(products, { onlyInStock: filters.onlyInStock, includeOffSite: filters.includeOffSite }),
    [products, filters.onlyInStock, filters.includeOffSite],
  );
  const filterOptions = useMemo(() => buildCatalogFilterOptions(base.visible), [base.visible]);

  const deferredFilters = useDeferredValue(filters);
  const filtered = useMemo(() => applyCatalogFilters(base.visible, deferredFilters), [base.visible, deferredFilters]);

  const toggleSelect = useCallback((id: string) => {
    updateSel(s => {
      const ids = new Set(s.ids);
      if (ids.has(id)) ids.delete(id); else ids.add(id);
      return { ...s, ids };
    });
  }, [updateSel]);

  /** marca todos os produtos visíveis; se já estão todos marcados, desmarca só eles */
  const allFilteredSelected = filtered.length > 0 && filtered.every(p => selectedIds.has(p.id));
  const selectAll = () => {
    updateSel(s => {
      const ids = new Set(s.ids);
      for (const p of filtered) { if (allFilteredSelected) ids.delete(p.id); else ids.add(p.id); }
      return { ...s, ids };
    });
  };

  const clearSelection = () => updateSel(s => ({ ...s, ids: EMPTY_IDS, photos: EMPTY_PHOTOS }));

  const setPhotos = (id: string, urls: string[]) => updateSel(s => ({ ...s, photos: { ...s.photos, [id]: urls } }));
  const photoCount = (p: CatalogProduct) => photoChoice[p.id]?.length ?? (p.imageUrl ? 1 : 0);

  // a seleção vale para o catálogo inteiro (mudar filtro não tira produto já marcado do envio)
  const selectedProducts: CatalogProduct[] = useMemo(() => products
    .filter(p => selectedIds.has(p.id))
    .map(p => ({ ...p, sendImages: photoChoice[p.id]?.length ? photoChoice[p.id] : (p.imageUrl ? [p.imageUrl] : []) })),
  [products, selectedIds, photoChoice]);

  return {
    // sem a loja carregada as duas consultas ficam paradas: antes a tela mostrava "nenhum produto" nesse meio tempo
    integration, isLoading: integrationLoading || liLoading || blingLoading, error: liError ?? blingError,
    products, filtered, filterOptions, selectedProducts,
    filters, setFilter, resetFilters,
    hiddenWithoutPhoto: base.withoutPhoto, offSiteCount: base.offSite,
    selectedIds, toggleSelect, selectAll, allFilteredSelected, clearSelection,
    photoChoice, setPhotos, photoCount,
  };
}

export type CatalogoState = ReturnType<typeof useCatalogoProducts>;
