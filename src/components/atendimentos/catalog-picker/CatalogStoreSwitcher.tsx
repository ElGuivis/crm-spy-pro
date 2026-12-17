import { Store } from "lucide-react";
import { cn } from "@/lib/utils";
import { type CatalogStore, storeLabel } from "./useCatalogStores";

interface Props {
  stores: CatalogStore[];
  value: string | null;
  onChange: (id: string) => void;
}

/** Escolha da loja dos produtos na conversa: só aparece quando o tenant tem mais de uma. */
export function CatalogStoreSwitcher({ stores, value, onChange }: Props) {
  if (stores.length < 2) return null;
  return (
    <div role="radiogroup" aria-label="Loja dos produtos" className="flex gap-1.5 overflow-x-auto px-3 pb-2 sm:px-4 [scrollbar-width:none]">
      {stores.map(s => {
        const active = s.id === value;
        return (
          <button
            key={s.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(s.id)}
            className={cn(
              "inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              active ? "border-primary bg-primary text-primary-foreground" : "bg-background text-foreground hover:bg-muted",
            )}
          >
            <Store className="h-4 w-4" aria-hidden />
            {storeLabel(s)}
          </button>
        );
      })}
    </div>
  );
}
