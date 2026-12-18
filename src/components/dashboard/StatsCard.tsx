import { cn } from "@/lib/utils";
import { LucideIcon } from "lucide-react";

interface StatsCardProps {
  title: string;
  value: string | number;
  change?: string;
  changeType?: "positive" | "negative" | "neutral";
  icon: LucideIcon;
  className?: string;
}

/** Número do painel: rótulo, valor e variação. No celular cabem dois por linha. */
export function StatsCard({
  title,
  value,
  change,
  changeType = "neutral",
  icon: Icon,
  className
}: StatsCardProps) {
  return (
    <div className={cn("card-premium h-full p-4 sm:p-5", className)}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-muted-foreground sm:text-sm">{title}</p>
        <div
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-lg sm:h-9 sm:w-9",
            changeType === "positive" && "bg-accent text-accent-foreground",
            changeType === "negative" && "bg-destructive/10 text-destructive",
            changeType === "neutral" && "bg-muted text-muted-foreground"
          )}
          aria-hidden="true"
        >
          <Icon className="h-4 w-4" />
        </div>
      </div>
      <p className="mt-1 text-xl font-bold tracking-tight text-card-foreground tabular-nums sm:text-2xl">
        {value}
      </p>
      {change && (
        <p className={cn(
          "mt-1 text-xs font-medium",
          changeType === "positive" && "text-primary",
          changeType === "negative" && "text-destructive",
          changeType === "neutral" && "text-muted-foreground"
        )}>
          {change}
        </p>
      )}
    </div>
  );
}
