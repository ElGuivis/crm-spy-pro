import type { LucideIcon } from "lucide-react";
import {
  Bot, Cloud, MessageCircle, Package, Plug, ShoppingBag, ShoppingCart, Smartphone, Store, Truck,
} from "lucide-react";

// Ícone de cada tipo de integração, no mesmo traço dos ícones do menu (lucide). A interface não usa emoji.
const BY_TYPE: Record<string, LucideIcon> = {
  loja_integrada: ShoppingCart,
  nuvemshop: Cloud,
  shopify: ShoppingBag,
  woocommerce: Store,
  bling: Package,
  melhor_envio: Truck,
  evolution_whatsapp: Smartphone,
  whatsapp_api: MessageCircle,
  z_api: Plug,
};

/** Ícone do tipo; `fallback` quando o tipo é desconhecido (loja = Store, WhatsApp = MessageCircle). */
export function integrationTypeIcon(type: string, fallback: LucideIcon = Store): LucideIcon {
  if (type.startsWith("ai_")) return Bot;
  return BY_TYPE[type] ?? fallback;
}

export { MessageCircle as WhatsAppFallbackIcon };
