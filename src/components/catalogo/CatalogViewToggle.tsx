import { LayoutGrid, List } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CatalogLayout } from "./CatalogProductCard";

const OPTIONS: { value: CatalogLayout; label: string; Icon: typeof List }[] = [
  { value: "list", label: "Ver em lista", Icon: List },
  { value: "grid", label: "Ver em grade", Icon: LayoutGrid },
];

/** Troca entre lista (nome inteiro, foto pequena) e grade (foto grande). */
export function CatalogViewToggle({ value, onChange, className }: { value: CatalogLayout; onChange: (v: CatalogLayout) => void; className?: string }) {
  return (
    <div role="group" aria-label="Modo de exibição" className={cn("inline-flex shrink-0 rounded-md border bg-background p-0.5", className)}>
      {OPTIONS.map(({ value: v, label, Icon }) => (
        <button
          key={v}
          type="button"
          aria-label={label}
          aria-pressed={value === v}
          title={label}
          onClick={() => onChange(v)}
          className={cn(
            "flex h-9 w-10 items-center justify-center rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted",
          )}
        >
          <Icon className="h-4 w-4" aria-hidden />
        </button>
      ))}
    </div>
  );
}
