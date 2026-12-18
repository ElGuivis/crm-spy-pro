import { Calendar, Filter, Tag as TagIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import type { Tag } from "@/hooks/useTags";
import { PRIORITY_OPTIONS } from "./conversation-filter-options";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeCount: number;
  priority: string;
  onPriority: (key: string) => void;
  tags: Tag[];
  selectedTagIds: string[];
  onToggleTag: (id: string) => void;
  dateFrom: string;
  dateTo: string;
  onDateFrom: (v: string) => void;
  onDateTo: (v: string) => void;
  onClear: () => void;
}

/** Filtros extras da lista de conversas: prioridade, tags e período. */
export function ConversationFiltersPopover({
  open, onOpenChange, activeCount, priority, onPriority, tags, selectedTagIds, onToggleTag,
  dateFrom, dateTo, onDateFrom, onDateTo, onClear,
}: Props) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={activeCount > 0 ? `Filtros (${activeCount} ativos)` : "Filtros"}
          className={cn("h-7 w-7 relative", activeCount > 0 && "text-primary")}
        >
          <Filter className="h-3.5 w-3.5" aria-hidden="true" />
          {activeCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 h-3.5 w-3.5 rounded-full bg-primary text-[9px] text-primary-foreground flex items-center justify-center" aria-hidden="true">
              {activeCount}
            </span>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-64 p-3 space-y-3">
        <div>
          <p className="text-xs font-medium text-muted-foreground mb-1.5">Prioridade</p>
          <div className="flex flex-wrap gap-1">
            {PRIORITY_OPTIONS.map(opt => (
              <button
                key={opt.key}
                onClick={() => onPriority(opt.key)}
                aria-pressed={priority === opt.key}
                className={cn(
                  "inline-flex items-center gap-1.5 px-2 py-1 rounded text-xs font-medium transition-colors duration-fast",
                  priority === opt.key
                    ? "bg-primary text-primary-foreground"
                    : "bg-muted text-muted-foreground hover:bg-muted/80"
                )}
              >
                {opt.dot && <span className={cn("h-2 w-2 rounded-full", opt.dot)} aria-hidden="true" />}
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {tags.length > 0 && (
          <div>
            <p className="text-xs font-medium text-muted-foreground mb-1.5">
              <TagIcon className="h-3 w-3 inline mr-1" aria-hidden="true" />
              Tags
            </p>
            <div className="flex flex-wrap gap-1">
              {tags.map(tag => {
                const on = selectedTagIds.includes(tag.id);
                return (
                  <button
                    key={tag.id}
                    onClick={() => onToggleTag(tag.id)}
                    aria-pressed={on}
                    className={cn(
                      "px-2 py-0.5 rounded text-xs font-medium transition-[opacity,box-shadow,border-color] duration-fast border",
                      on ? "border-current shadow-sm" : "border-transparent opacity-70 hover:opacity-100"
                    )}
                    style={{ backgroundColor: tag.color + '20', color: tag.color, borderColor: on ? tag.color : 'transparent' }}
                  >
                    {tag.name}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div>
          <p className="text-xs font-medium text-muted-foreground mb-1.5">
            <Calendar className="h-3 w-3 inline mr-1" aria-hidden="true" />
            Período
          </p>
          <div className="flex gap-1.5">
            <Input type="date" value={dateFrom} onChange={(e) => onDateFrom(e.target.value)} className="h-7 text-xs flex-1" aria-label="De" />
            <Input type="date" value={dateTo} onChange={(e) => onDateTo(e.target.value)} className="h-7 text-xs flex-1" aria-label="Até" />
          </div>
        </div>

        {activeCount > 0 && (
          <Button variant="ghost" size="sm" className="w-full text-xs h-7" onClick={onClear}>
            Limpar todos os filtros
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
