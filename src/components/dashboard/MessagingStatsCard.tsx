import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MessageSquare, ArrowUpRight, ArrowDownLeft } from "lucide-react";

interface MessagingStatsCardProps {
  sent: number;
  received: number;
  isLoading?: boolean;
}

export function MessagingStatsCard({ sent, received, isLoading }: MessagingStatsCardProps) {
  if (isLoading || (sent === 0 && received === 0)) return null;

  const total = sent + received;
  const items = [
    { label: "Enviadas", value: sent, icon: ArrowUpRight, tone: "text-primary" },
    { label: "Recebidas", value: received, icon: ArrowDownLeft, tone: "text-info" },
    { label: "Total", value: total, icon: null, tone: "" },
  ];

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-semibold flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-primary" aria-hidden="true" />
          Mensagens nos últimos 30 dias
        </CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-3 gap-4">
          {items.map(({ label, value, icon: Icon, tone }) => (
            <div key={label} className="flex flex-col-reverse">
              <dt className="flex items-center gap-1 text-xs text-muted-foreground">
                {Icon && <Icon className={`h-3.5 w-3.5 ${tone}`} aria-hidden="true" />}
                {label}
              </dt>
              <dd className="text-2xl font-bold tabular-nums text-foreground">{value.toLocaleString("pt-BR")}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
