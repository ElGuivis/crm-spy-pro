import type { LucideIcon } from "lucide-react";
import { integrationTypeIcon } from "@/lib/integration-icons";
import { cn } from "@/lib/utils";

interface IntegrationTypeIconProps {
  type: string;
  fallback?: LucideIcon;
  className?: string;
}

/** Ícone decorativo do tipo de integração (loja, WhatsApp, Bling...), ao lado do nome. */
export function IntegrationTypeIcon({ type, fallback, className }: IntegrationTypeIconProps) {
  const Icon = integrationTypeIcon(type, fallback);
  return <Icon aria-hidden="true" className={cn("h-4 w-4 shrink-0 text-muted-foreground", className)} />;
}
