import { useDeferredValue, useId, useMemo, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Search, SlidersHorizontal, X } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  type CatalogFilterOptions, type CatalogFilterState, type CatalogSort, type FacetOption, SORT_LABELS, facetFilterCount,
} from "./catalogFilters";

const ALL = "__all";
type SetFilter = <K extends keyof CatalogFilterState>(key: K, value: CatalogFilterState[K]) => void;
type FacetKey = "type" | "brand" | "color" | "size";

const FACETS: { key: FacetKey; list: keyof Omit<CatalogFilterOptions, "narrow">; name: string; all: string; min: number }[] = [
  { key: "type", list: "types", name: "Tipo", all: "Todos os tipos", min: 2 },
  { key: "brand", list: "brands", name: "Marca", all: "Todas as marcas", min: 2 },
  { key: "color", list: "colors", name: "Cor", all: "Todas as cores", min: 1 },
  { key: "size", list: "sizes", name: "Tamanho", all: "Todos os tamanhos", min: 1 },
];

function FilterSelect({ value, onChange, name, allLabel, options, className }: {
  value: string; onChange: (v: string) => void; name: string; allLabel: string; options: FacetOption[]; className: string;
}) {
  return (
    <Select value={value || ALL} onValueChange={(v) => onChange(v === ALL ? "" : v)}>
      <SelectTrigger className={cn(className, value && "border-primary text-primary")} aria-label={value ? `${name}: ${value}` : name}>
        <SelectValue placeholder={name} />
      </SelectTrigger>
      <SelectContent className="max-h-[min(60vh,360px)]">
        <SelectItem value={ALL}>{allLabel}</SelectItem>
        {options.map(o => (
          <SelectItem key={o.value} value={o.value} translate={name === "Marca" ? "no" : undefined}>
            {o.label} <span className="tabular-nums text-muted-foreground">({o.count})</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

interface Props {
  filters: CatalogFilterState;
  setFilter: SetFilter;
  options: CatalogFilterOptions;
  compact?: boolean;
  /** controles a mais que no celular ficam dentro do painel "Filtros" (ex.: "Só com estoque") */
  mobileExtra?: ReactNode;
  /** quantos desses controles a mais estão fora do padrão (entra no número do botão "Filtros") */
  mobileExtraActive?: number;
}

/**
 * Busca + tipo + marca + cor + tamanho + ordenação: a mesma linha no Catálogo WhatsApp, no atendimento e em Produtos.
 * Cada lista só oferece o que ainda tem resultado com os OUTROS filtros (com a contagem). No celular os filtros
 * ficam atrás do botão "Filtros" e os escolhidos aparecem como etiquetas removíveis.
 */
export function CatalogFilterRow({ filters: f, setFilter, options: o, compact, mobileExtra, mobileExtraActive = 0 }: Props) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const deferred = useDeferredValue(f);
  const lists = useMemo(() => (o.narrow ? o.narrow(deferred) : o), [o, deferred]);
  const active = facetFilterCount(f) + mobileExtraActive;
  const h = compact ? "h-10 sm:h-8 sm:text-xs" : "h-10 sm:h-9";
  const w = compact ? "sm:w-[130px]" : "sm:w-[160px]";
  const shown = FACETS.filter(x => o[x.list].length >= x.min || !!f[x.key]);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className={cn("relative min-w-0 flex-1", compact ? "sm:min-w-[160px]" : "sm:min-w-[220px]")}>
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input
          name="catalog-search" autoComplete="off" spellCheck={false} inputMode="search" enterKeyHint="search"
          placeholder="Buscar nome, marca, SKU…" value={f.search} aria-label="Buscar produto"
          onChange={(e) => setFilter("search", e.target.value)}
          // 16px no celular: menos que isso o iPhone dá zoom ao tocar
          className={cn("pl-8 pr-9 text-base", h, compact ? "sm:text-xs md:text-xs" : "sm:text-sm")}
        />
        {f.search && (
          <button
            type="button" aria-label="Limpar busca" onClick={() => setFilter("search", "")}
            className="absolute right-1 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X className="h-4 w-4" aria-hidden />
          </button>
        )}
      </div>

      <Button
        type="button" variant="outline" className={cn("shrink-0 gap-1.5 px-3 sm:hidden", h, active > 0 && "border-primary text-primary")}
        aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(v => !v)}
      >
        <SlidersHorizontal aria-hidden />
        Filtros
        {active > 0 && <span className="rounded-full bg-primary px-1.5 text-[11px] leading-[18px] text-primary-foreground tabular-nums">{active}</span>}
      </Button>

      <div id={panelId} className={cn("basis-full grid-cols-2 gap-2 sm:contents", open ? "grid" : "hidden")}>
        {shown.map(x => (
          <FilterSelect
            key={x.key} value={f[x.key]} onChange={(v) => setFilter(x.key, v)} name={x.name} allLabel={x.all}
            options={lists[x.list]} className={cn("w-full", w, h)}
          />
        ))}
        <Select value={f.sort} onValueChange={(v) => setFilter("sort", v as CatalogSort)}>
          <SelectTrigger className={cn("w-full", w, h)} aria-label="Ordenar"><SelectValue /></SelectTrigger>
          <SelectContent>
            {(Object.keys(SORT_LABELS) as CatalogSort[]).map(k => <SelectItem key={k} value={k}>{SORT_LABELS[k]}</SelectItem>)}
          </SelectContent>
        </Select>
        {mobileExtra && <div className="col-span-2 flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 sm:hidden">{mobileExtra}</div>}
      </div>

      {!open && facetFilterCount(f) > 0 && (
        <div role="group" className="flex basis-full flex-wrap gap-1.5 sm:hidden" aria-label="Filtros escolhidos">
          {FACETS.filter(x => f[x.key]).map(x => (
            <button
              key={x.key} type="button" onClick={() => setFilter(x.key, "")} aria-label={`Remover filtro ${x.name}: ${f[x.key]}`}
              className="inline-flex min-h-8 items-center gap-1 rounded-full border border-primary/40 bg-primary/5 px-2.5 text-xs text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="text-muted-foreground">{x.name}:</span> {f[x.key]}
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
