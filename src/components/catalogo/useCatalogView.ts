import { useCallback, useState } from "react";
import type { CatalogLayout } from "./CatalogProductCard";

const KEY = "spypro:catalog-view";

function initialView(): CatalogLayout {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "list" || saved === "grid") return saved;
  } catch { /* navegador sem localStorage */ }
  // celular: lista (foto pequena, nome inteiro); computador: grade
  return typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches ? "list" : "grid";
}

/** Lista ou grade no Catálogo WhatsApp; a escolha fica guardada no aparelho (vale para a página e a conversa). */
export function useCatalogView() {
  const [view, setView] = useState<CatalogLayout>(initialView);
  const change = useCallback((v: CatalogLayout) => {
    setView(v);
    try { localStorage.setItem(KEY, v); } catch { /* sem localStorage: vale só nesta tela */ }
  }, []);
  return [view, change] as const;
}
