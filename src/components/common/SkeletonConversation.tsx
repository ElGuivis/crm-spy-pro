import { forwardRef } from "react";
import { cn } from "@/lib/utils";

interface SkeletonConversationProps {
  count?: number;
  className?: string;
}

/** Linhas de conversa carregando, no mesmo formato do cartão (avatar, nome + hora, prévia). */
export const SkeletonConversation = forwardRef<HTMLDivElement, SkeletonConversationProps>(
  ({ count = 6, className }, ref) => {
    return (
      <div ref={ref} className={cn("space-y-0.5", className)} aria-busy="true" aria-label="Carregando conversas">
        {Array.from({ length: count }).map((_, i) => (
          <div key={i} className="flex items-start gap-2.5 px-2.5 py-2">
            <div className="skeleton h-10 w-10 rounded-full shrink-0" />
            <div className="flex-1 space-y-2 min-w-0 pt-1">
              <div className="flex items-center justify-between gap-2">
                <div className="skeleton h-3.5 rounded" style={{ width: `${45 + ((i * 17) % 30)}%` }} />
                <div className="skeleton h-2.5 w-12 rounded shrink-0" />
              </div>
              <div className="skeleton h-3 rounded" style={{ width: `${60 + ((i * 23) % 30)}%` }} />
            </div>
          </div>
        ))}
      </div>
    );
  }
);
SkeletonConversation.displayName = "SkeletonConversation";
