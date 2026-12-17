import { useCallback, useState } from "react";

/**
 * O que vai junto da foto no Catálogo WhatsApp (17/12/2026). A escolha fica salva no aparelho e vale para as duas
 * telas (página Catálogo WhatsApp e botão de catálogo na conversa): antes voltava ao padrão a cada envio.
 */
export interface CatalogCaptionPrefs {
  includeName: boolean;
  includePrice: boolean;
  /** só os tamanhos com estoque ("📏 Tamanhos: P, M, G") */
  includeSizes: boolean;
  includeCode: boolean;
  /** várias fotos do mesmo produto numa imagem só (colagem) com a legenda; desligado, uma mensagem por foto */
  joinPhotos: boolean;
}

export const CATALOG_CAPTION_DEFAULTS: CatalogCaptionPrefs = {
  includeName: true, includePrice: true, includeSizes: true, includeCode: false, joinPhotos: true,
};

const KEY = "spypro:catalog-caption:v1";

function readPrefs(): CatalogCaptionPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Record<keyof CatalogCaptionPrefs, unknown>> | null;
    if (!raw || typeof raw !== "object") return CATALOG_CAPTION_DEFAULTS;
    const pick = (k: keyof CatalogCaptionPrefs) => (typeof raw[k] === "boolean" ? raw[k] as boolean : CATALOG_CAPTION_DEFAULTS[k]);
    return {
      includeName: pick("includeName"), includePrice: pick("includePrice"), includeSizes: pick("includeSizes"),
      includeCode: pick("includeCode"), joinPhotos: pick("joinPhotos"),
    };
  } catch {
    return CATALOG_CAPTION_DEFAULTS;
  }
}

export function useCatalogCaptionPrefs() {
  const [prefs, setPrefs] = useState<CatalogCaptionPrefs>(readPrefs);
  const update = useCallback((patch: Partial<CatalogCaptionPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* modo privado: vale só nesta tela */ }
      return next;
    });
  }, []);
  return { prefs, update };
}

/** Campos do corpo da função whatsapp-send-catalog. */
export function captionPayload(p: CatalogCaptionPrefs) {
  return {
    include_name: p.includeName, include_price: p.includePrice, include_sizes: p.includeSizes, include_code: p.includeCode,
    photo_layout: p.joinPhotos ? "collage" as const : "separate" as const,
  };
}
