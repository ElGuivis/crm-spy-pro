import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Check, X } from "lucide-react";
import type { CatalogoState } from "@/hooks/useCatalogoProducts";
import { CatalogFilterRow } from "./CatalogFilterRow";
import { DEFAULT_CATALOG_FILTERS, hasActiveFilters } from "./catalogFilters";

interface Props {
  c: CatalogoState;
  /** versão menor para o diálogo do atendimento */
  compact?: boolean;
  /** chaves extras na segunda linha */
  extra?: ReactNode;
  idPrefix: string;
}

/** "Só com estoque" e "Incluir fora do site": no celular ficam dentro do painel "Filtros", no computador na 2ª linha. */
function StockSwitches({ c, compact, id }: { c: CatalogoState; compact?: boolean; id: string }) {
  const { filters: f, setFilter } = c;
  const label = compact ? "text-xs" : "text-sm";
  return (
    <>
      <div className="flex min-h-8 items-center gap-1.5">
        <Switch id={`${id}-stock`} checked={f.onlyInStock} onCheckedChange={(v) => setFilter("onlyInStock", v)} />
        <Label htmlFor={`${id}-stock`} className={label}>Só com estoque</Label>
      </div>
      {(c.offSiteCount > 0 || f.includeOffSite) && (
        <div className="flex min-h-8 items-center gap-1.5">
          <Switch id={`${id}-offsite`} checked={f.includeOffSite} onCheckedChange={(v) => setFilter("includeOffSite", v)} />
          <Label htmlFor={`${id}-offsite`} className={label} title="Produtos desativados na loja (não aparecem no site) que ainda têm estoque">
            Incluir fora do site (<span className="tabular-nums">{c.offSiteCount}</span>)
          </Label>
        </div>
      )}
    </>
  );
}

/** Filtros do catálogo WhatsApp, usados na página do catálogo e no envio pelo atendimento. */
export function CatalogFilterControls({ c, compact, extra, idPrefix }: Props) {
  const { filters: f, setFilter, filterOptions: o } = c;
  const anyFilter = hasActiveFilters(f);
  const switchesActive = Number(f.onlyInStock !== DEFAULT_CATALOG_FILTERS.onlyInStock)
    + Number(f.includeOffSite !== DEFAULT_CATALOG_FILTERS.includeOffSite);
  const n = c.filtered.length;

  return (
    <div className="space-y-2">
      <CatalogFilterRow
        filters={f} setFilter={setFilter} options={o} compact={compact}
        mobileExtra={<StockSwitches c={c} compact={compact} id={`${idPrefix}-m`} />} mobileExtraActive={switchesActive}
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <div className="hidden flex-wrap items-center gap-x-4 gap-y-2 sm:flex">
          <StockSwitches c={c} compact={compact} id={idPrefix} />
        </div>
        {extra}
        <div className="ml-auto flex items-center gap-2">
          {anyFilter && (
            <Button variant="ghost" size="sm" onClick={c.resetFilters} className="h-8 px-2 text-xs">
              <X className="mr-1 h-3 w-3" aria-hidden />Limpar filtros
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={c.selectAll} disabled={n === 0} className="h-8 px-2 text-xs">
            <Check className="mr-1 h-3 w-3" aria-hidden />
            {c.allFilteredSelected ? "Desmarcar visíveis" : "Marcar visíveis"}
          </Button>
          <Badge variant="secondary" className="text-xs tabular-nums" aria-live="polite">{n} produto{n === 1 ? "" : "s"}</Badge>
        </div>
      </div>

      {c.hiddenWithoutPhoto > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {c.hiddenWithoutPhoto} produto{c.hiddenWithoutPhoto > 1 ? "s" : ""} com estoque não aparece{c.hiddenWithoutPhoto > 1 ? "m" : ""} por não ter foto na loja (o catálogo é enviado como imagem).
        </p>
      )}
    </div>
  );
}
