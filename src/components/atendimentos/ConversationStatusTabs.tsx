import { useId } from "react";
import { motion } from "framer-motion";
import { cn } from "@/lib/utils";
import { STATUS_TABS, EASE_STANDARD, type ConversationStatusKey } from "./conversation-filter-options";

interface Props {
  value: string;
  onChange: (key: ConversationStatusKey) => void;
  counts: Record<ConversationStatusKey, number>;
}

/** Abas de status das conversas. No celular o fim da faixa esmaece para indicar que dá para rolar. */
export function ConversationStatusTabs({ value, onChange, counts }: Props) {
  const pillId = useId();
  return (
    <div className="relative border-b">
      <div className="flex items-center gap-0.5 px-2 py-1.5 overflow-x-auto">
        {STATUS_TABS.map(tab => {
          const count = counts[tab.key];
          const active = value === tab.key;
          return (
            <button
              key={tab.key}
              onClick={(e) => { onChange(tab.key); e.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" }); }}
              aria-pressed={active}
              className={cn(
                "relative px-3 py-2 md:px-2.5 md:py-1 rounded-md text-sm md:text-xs font-medium whitespace-nowrap touch-manipulation transition-colors duration-fast",
                active ? "text-primary-foreground" : "text-muted-foreground hover:text-foreground hover:bg-foreground/[0.05]"
              )}
            >
              {/* A pílula verde desliza até a aba escolhida */}
              {active && (
                <motion.span
                  layoutId={`status-pill-${pillId}`}
                  className="absolute inset-0 rounded-md bg-primary shadow-sm"
                  transition={{ duration: 0.24, ease: EASE_STANDARD }}
                />
              )}
              <span className="relative">
                {tab.label}
                {count > 0 && (
                  <span className={cn("ml-1 text-[10px] tabular-nums", active ? "text-primary-foreground/80" : "text-muted-foreground")}>
                    {count}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      <div className="pointer-events-none absolute right-0 top-0 h-full w-10 bg-gradient-to-l from-card to-transparent md:hidden" />
    </div>
  );
}
