import { Link } from "react-router-dom";
import { Bell, Gift, Megaphone, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

const fmt = (n: number) => n.toLocaleString("pt-BR");

interface AutomationsProps {
  orderNotifications: number;
  cashback: number;
}

/** Automações ligadas, por tipo (Painel → Visão geral). */
export function AutomationsSummaryCard({ orderNotifications, cashback }: AutomationsProps) {
  const rows = [
    { key: "orders", icon: Bell, label: "Notificações de pedido", value: orderNotifications },
    { key: "cashback", icon: Gift, label: "Cashback", value: cashback },
  ].filter((r) => r.value > 0);

  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base font-semibold">
          <Zap className="h-4 w-4 text-primary" aria-hidden="true" />
          Automações ativas
        </CardTitle>
        <Button asChild variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground">
          <Link to="/automations">Ver automações</Link>
        </Button>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {rows.map(({ key, icon: Icon, label, value }) => (
          <div key={key} className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Icon className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              <span className="text-sm text-foreground">{label}</span>
            </div>
            <span className="text-sm font-medium tabular-nums text-foreground">{fmt(value)}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

interface BulkProps {
  totalCampaigns: number;
  totalSent: number;
  successRate: number;
}

/** Disparos em massa do mês (Painel → Visão geral). */
export function BulkCampaignsSummaryCard({ totalCampaigns, totalSent, successRate }: BulkProps) {
  const items = [
    { label: "Campanhas", value: fmt(totalCampaigns) },
    { label: "Enviadas", value: fmt(totalSent) },
    { label: "Taxa de entrega", value: `${fmt(successRate)}%` },
  ];
  return (
    <Card>
      <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-base font-semibold">
          <Megaphone className="h-4 w-4 text-primary" aria-hidden="true" />
          Disparos em massa no mês
        </CardTitle>
        <Button asChild variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground">
          <Link to="/disparos">Ver todos</Link>
        </Button>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-3 gap-4 text-center">
          {items.map((it) => (
            <div key={it.label} className="flex flex-col-reverse">
              <dt className="text-xs text-muted-foreground">{it.label}</dt>
              <dd className="text-2xl font-bold tabular-nums text-foreground">{it.value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}
