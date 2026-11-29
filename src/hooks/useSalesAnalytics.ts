import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";

export interface SalesAnalyticsData {
  revenueByChannel: { name: string; revenue: number; orders: number }[];
  ticketEvolution: { date: string; ticket: number }[];
  topProducts: { name: string; revenue: number; quantity: number }[];
  conversionFunnel: { stage: string; value: number }[];
  totalRevenue: number;
  totalOrders: number;
  avgTicket: number;
}

// A conta é feita no banco (get_sales_analytics, migration 20261129000003) com as mesmas regras de receita do
// dashboard e da aba Lucro real: LI = li_status_is_sale; Bling = sem cancelados e sem as cópias dos pedidos da LI
// que chegam pelo canal LI do Bling. Antes a tela baixava os pedidos de 30 dias e somava o Bling inteiro
// (a Outback via a receita em dobro).
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter(isRec) : []);

export function parseSalesAnalytics(data: unknown): SalesAnalyticsData {
  if (!isRec(data)) throw new Error("As vendas vieram num formato inesperado.");
  return {
    revenueByChannel: list(data.revenueByChannel).map((r) => ({ name: str(r.name), revenue: num(r.revenue), orders: num(r.orders) })),
    ticketEvolution: list(data.ticketEvolution).map((r) => ({ date: str(r.date), ticket: num(r.ticket) })),
    topProducts: list(data.topProducts).map((r) => ({ name: str(r.name), revenue: num(r.revenue), quantity: num(r.quantity) })),
    conversionFunnel: list(data.conversionFunnel).map((r) => ({ stage: str(r.stage), value: num(r.value) })),
    totalRevenue: num(data.totalRevenue),
    totalOrders: num(data.totalOrders),
    avgTicket: num(data.avgTicket),
  };
}

export function useSalesAnalytics() {
  const { tenantId } = useAuth();

  return useQuery({
    queryKey: ["sales-analytics", tenantId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_sales_analytics", { _tenant_id: tenantId! });
      if (error) throw new Error(error.message);
      return parseSalesAnalytics(data);
    },
    enabled: !!tenantId,
    staleTime: 5 * 60 * 1000,
  });
}
