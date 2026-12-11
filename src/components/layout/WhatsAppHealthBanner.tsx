import { AlertTriangle } from "lucide-react";
import { Link } from "react-router-dom";
import { formatDistanceToNow } from "date-fns";
import { ptBR } from "date-fns/locale";
import { useWhatsAppHealthAlerts } from "@/hooks/useWhatsAppHealthAlerts";

/**
 * Faixa no topo enquanto algum número de WhatsApp estiver com problema (desconectado, caindo, surdo...).
 * Nas telas cheias (Atendimentos) fica no topo da coluna: flutuando no canto de baixo, cobria o botão de enviar.
 */
export function WhatsAppHealthBanner() {
  const { data: alerts } = useWhatsAppHealthAlerts();
  if (!alerts?.length) return null;

  return (
    <div role="alert" className="shrink-0 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 md:px-6 md:py-2">
      {alerts.map((a) => (
        <div key={a.id} className="flex items-start gap-2 py-0.5 text-xs text-destructive md:py-1 md:text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <p className="min-w-0 flex-1">
            <span className="font-semibold">WhatsApp {a.instance_name}:</span> {a.message}{" "}
            <span className="text-xs opacity-80">
              (desde {formatDistanceToNow(new Date(a.created_at), { locale: ptBR, addSuffix: false })})
            </span>
          </p>
          <Link to="/integrations" className="shrink-0 text-xs font-medium underline underline-offset-2">
            Ver integrações
          </Link>
        </div>
      ))}
    </div>
  );
}
