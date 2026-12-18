import { lazy, Suspense, useState } from "react";
import { StatsCard } from "@/components/dashboard/StatsCard";
import { IntegrationCard } from "@/components/dashboard/IntegrationCard";
import { TokenBalance } from "@/components/tokens/TokenBalance";
import { TokenUsageCard } from "@/components/tokens/TokenUsageCard";
import { PlansCard } from "@/components/tokens/PlansCard";
import { SalesChart } from "@/components/dashboard/SalesChart";
import { TopProductsCard } from "@/components/dashboard/TopProductsCard";
import { RevenueCard } from "@/components/dashboard/RevenueCard";
import { RFMSummaryCard } from "@/components/dashboard/RFMSummaryCard";
import { MessagingStatsCard } from "@/components/dashboard/MessagingStatsCard";
import { AttendanceDashboard } from "@/components/dashboard/AttendanceDashboard";
import { SalesAnalyticsDashboard } from "@/components/dashboard/SalesAnalyticsDashboard";
import { CampaignAnalyticsDashboard } from "@/components/dashboard/CampaignAnalyticsDashboard";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  MessageSquare, Users, TrendingUp, Loader2, PlugZap, Truck, Package, AlertTriangle, CheckCircle2,
  Receipt, LayoutDashboard, Headphones, ShoppingBag, BarChart3, Wallet, Signpost,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { AutomationsSummaryCard, BulkCampaignsSummaryCard } from "@/components/dashboard/OverviewActivityCards";
import { useAuth } from "@/contexts/AuthContext";
import { useDashboardStats, useDashboardIntegrations } from "@/hooks/useDashboardStats";
import { useDashboardHealth } from "@/hooks/useDashboardHealth";
import { DataHealthBanner } from "@/components/dashboard/DataHealthBanner";
import { Link } from "react-router-dom";
import { SetupChecklist } from "@/components/onboarding/SetupChecklist";
import { cn } from "@/lib/utils";

const ProfitDashboard = lazy(() => import("@/components/dashboard/profit/ProfitDashboard")); // aba Lucro real, só dono/admin
const SalesOriginDashboard = lazy(() => import("@/components/dashboard/origin/SalesOriginDashboard")); // aba Origem das vendas

const Index = () => {
  const { profile, isOwner, isAdmin } = useAuth();
  const stats = useDashboardStats();
  const healthProblems = useDashboardHealth();
  const { integrations, isLoading: integrationsLoading } = useDashboardIntegrations();
  const [activeTab, setActiveTab] = useState(() => (new URLSearchParams(window.location.search).get("tab") === "profit" ? "profit" : "overview")); // ?tab=profit vem da Matriz RFM

  const formatNumber = (num: number) => num.toLocaleString('pt-BR');

  const formatCurrency = (value: number) => {
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: 'BRL'
    }).format(value);
  };

  const userName = profile?.company_name || 'Usuário';

  const statsData = [
    {
      title: "Conversas ativas",
      value: stats.isLoading ? "…" : formatNumber(stats.activeConversations),
      change: stats.conversationChange !== 0 
        ? `${stats.conversationChange > 0 ? '+' : ''}${stats.conversationChange}% vs mês passado` 
        : "Igual ao mês passado",
      changeType: stats.conversationChange > 0 ? "positive" as const : 
                  stats.conversationChange < 0 ? "negative" as const : "neutral" as const,
      icon: MessageSquare
    },
    {
      title: "Contatos",
      value: stats.isLoading ? "…" : formatNumber(stats.totalContacts),
      change: stats.newContactsThisMonth > 0 
        ? `+${formatNumber(stats.newContactsThisMonth)} novos este mês` 
        : "Nenhum novo este mês",
      changeType: stats.newContactsThisMonth > 0 ? "positive" as const : "neutral" as const,
      icon: Users
    },
    {
      title: "Ticket médio",
      value: stats.isLoading ? "…" : formatCurrency(
        stats.avgTicket > 0 ? stats.avgTicket : 
        (stats.totalOrders30d > 0 ? stats.totalRevenue30d / stats.totalOrders30d : 0)
      ),
      change: stats.totalOrdersThisMonth > 0 
        ? `${stats.totalOrdersThisMonth} pedidos este mês` 
        : stats.totalOrders30d > 0 
          ? `${stats.totalOrders30d} pedidos (30 dias)` 
          : "Sem pedidos recentes",
      changeType: (stats.totalOrdersThisMonth > 0 || stats.totalOrders30d > 0) ? "positive" as const : "neutral" as const,
      icon: Receipt
    },
    {
      title: "Respostas da IA",
      value: stats.isLoading ? "…" : stats.aiResponseRate === null ? "—" : `${stats.aiResponseRate}%`,
      change: stats.aiResponseRate === null ? "IA sem uso no período" : stats.aiResponseRate >= 90 ? "Excelente" :
              stats.aiResponseRate >= 70 ? "Bom" : "Precisa atenção",
      changeType: stats.aiResponseRate === null ? "neutral" as const : stats.aiResponseRate >= 90 ? "positive" as const :
                  stats.aiResponseRate >= 70 ? "neutral" as const : "negative" as const,
      icon: TrendingUp
    }
  ];

  const shipmentStats = [
    {
      title: "Envios",
      value: stats.isLoading ? "…" : formatNumber(stats.totalShipments),
      change: "Todos os sincronizados",
      changeType: "neutral" as const,
      icon: Package
    },
    {
      title: "Em trânsito",
      value: stats.isLoading ? "…" : stats.shipmentsInTransit.toString(),
      change: "Postados e em transporte",
      changeType: stats.shipmentsInTransit > 0 ? "positive" as const : "neutral" as const,
      icon: Truck
    },
    {
      title: "Entregues no mês",
      value: stats.isLoading ? "…" : (
        stats.shipmentsDeliveredThisMonth > 0 
          ? stats.shipmentsDeliveredThisMonth.toString()
          : stats.shipmentsDelivered30d.toString()
      ),
      change: stats.shipmentsDeliveredThisMonth > 0 
        ? "Entregas concluídas este mês" 
        : stats.shipmentsDelivered30d > 0 
          ? "Entregas nos últimos 30 dias"
          : "Nenhuma entrega recente",
      changeType: (stats.shipmentsDeliveredThisMonth > 0 || stats.shipmentsDelivered30d > 0) ? "positive" as const : "neutral" as const,
      icon: CheckCircle2
    },
    {
      title: "Atrasados",
      value: stats.isLoading ? "…" : stats.shipmentsDelayed.toString(),
      change: stats.shipmentsDelayed > 0 ? "Precisam atenção" : "Tudo em dia",
      changeType: stats.shipmentsDelayed > 0 ? "negative" as const : "positive" as const,
      icon: AlertTriangle,
      href: "/envios-atrasados"
    }
  ];

  const hasSalesData = stats.salesData7d.some(d => d.total > 0) || stats.totalRevenueThisMonth > 0 || stats.totalRevenue30d > 0;
  const hasBulkCampaigns = stats.bulkCampaignStats.totalCampaigns > 0;

  return (
    <div className="space-y-6 md:space-y-8">
      {/* Welcome Section */}
      <div className="animate-fade-in">
        <h2 className="text-xl md:text-2xl font-bold text-foreground">
          Bem-vindo de volta, {userName}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Aqui está um resumo do seu atendimento de hoje
        </p>
      </div>

      <DataHealthBanner problems={healthProblems} loadFailed={stats.hasError} />

      {/* Dashboard Tabs */}
      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="h-auto gap-1 sm:justify-start">
          <TabsTrigger value="overview" className="gap-1.5 text-xs">
            <LayoutDashboard className="h-3.5 w-3.5" aria-hidden="true" />
            Visão geral
          </TabsTrigger>
          <TabsTrigger value="attendance" className="gap-1.5 text-xs">
            <Headphones className="h-3.5 w-3.5" aria-hidden="true" />
            Atendimento
          </TabsTrigger>
          <TabsTrigger value="sales" className="gap-1.5 text-xs">
            <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
            Vendas
          </TabsTrigger>
          <TabsTrigger value="origin" className="gap-1.5 text-xs">
            <Signpost className="h-3.5 w-3.5" aria-hidden="true" />
            Origem das vendas
          </TabsTrigger>
          {(isOwner || isAdmin) && (
            <TabsTrigger value="profit" className="gap-1.5 text-xs">
              <Wallet className="h-3.5 w-3.5" aria-hidden="true" />
              Lucro real
            </TabsTrigger>
          )}
          <TabsTrigger value="campaigns" className="gap-1.5 text-xs">
            <BarChart3 className="h-3.5 w-3.5" aria-hidden="true" />
            Campanhas
          </TabsTrigger>
        </TabsList>

        {/* Overview Tab (existing dashboard) */}
        <TabsContent value="overview" className="space-y-6 mt-4">
          {/* Setup Checklist */}
          <SetupChecklist />
          
          {/* Revenue Card (prominent) */}
          {hasSalesData && (
            <div className="animate-slide-up">
              <RevenueCard
                totalRevenue={stats.totalRevenueThisMonth}
                revenueChange={stats.revenueChange}
                totalOrders={stats.totalOrdersThisMonth}
                totalRevenue30d={stats.totalRevenue30d}
                totalOrders30d={stats.totalOrders30d}
                isLoading={stats.isLoading}
              />
            </div>
          )}

          {/* Token Balance and Stats Grid */}
          <div className="grid gap-4 grid-cols-1 lg:grid-cols-4 animate-slide-up" style={{ animationDelay: "100ms" }}>
            <TokenBalance variant="card" className="lg:col-span-1" />
            <div className="lg:col-span-3 grid gap-3 sm:gap-4 grid-cols-2 lg:grid-cols-4">
              {statsData.map((stat) => (
                <StatsCard key={stat.title} {...stat} />
              ))}
            </div>
          </div>

          {/* Sales Charts Row */}
          {hasSalesData && (
            <div className="grid gap-4 md:gap-6 grid-cols-1 lg:grid-cols-2 animate-slide-up" style={{ animationDelay: "150ms" }}>
              <SalesChart 
                data={stats.salesData7d} 
                isLoading={stats.isLoading}
                title="Vendas (últimos 7 dias)"
                period="7d"
              />
              <TopProductsCard 
                products={stats.topProducts.length > 0 ? stats.topProducts : stats.topProducts30d}
                isLoading={stats.isLoading}
                period={stats.topProducts.length > 0 ? 'month' : '30d'}
              />
            </div>
          )}

          {/* RFM à esquerda; mensagens, automações e disparos empilhados à direita (sem cartão vazio esticado) */}
          {(stats.rfmSummary.length > 0 || stats.msgsSent30d > 0 || stats.msgsReceived30d > 0 || stats.activeAutomations > 0 || hasBulkCampaigns) && (
            <div className="grid gap-4 md:gap-6 grid-cols-1 lg:grid-cols-2 lg:items-start animate-slide-up" style={{ animationDelay: "175ms" }}>
              <RFMSummaryCard segments={stats.rfmSummary} isLoading={stats.isLoading} />
              <div className="space-y-4 md:space-y-6">
                <MessagingStatsCard sent={stats.msgsSent30d} received={stats.msgsReceived30d} isLoading={stats.isLoading} />
                {stats.activeAutomations > 0 && <AutomationsSummaryCard {...stats.automationBreakdown} />}
                {hasBulkCampaigns && <BulkCampaignsSummaryCard {...stats.bulkCampaignStats} />}
              </div>
            </div>
          )}

          {/* Shipment Stats */}
          {stats.totalShipments > 0 && (
            <div className="animate-slide-up" style={{ animationDelay: "200ms" }}>
              <div className="section-divider">
                <h3>Envios</h3>
              </div>
              <div className="grid gap-3 sm:gap-4 grid-cols-2 lg:grid-cols-4">
                {shipmentStats.map((stat) => {
                  const { href, ...statProps } = stat;
                  return href ? (
                    <Link key={stat.title} to={href} className="block rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2">
                      <StatsCard {...statProps} className={cn("card-interactive", stat.changeType === 'negative' && 'border-destructive/40 hover:border-destructive/70')} />
                    </Link>
                  ) : (
                    <StatsCard key={stat.title} {...statProps} />
                  );
                })}
              </div>
            </div>
          )}

          {/* Three Column Layout */}
          <div className="grid gap-4 md:gap-6 grid-cols-1 lg:grid-cols-2">
            <section className="animate-slide-up" style={{ animationDelay: "350ms" }}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">Uso de tokens</h3>
              </div>
              <div className="space-y-4">
                <TokenUsageCard limit={4} />
                <PlansCard />
              </div>
            </section>

            <section className="animate-slide-up" style={{ animationDelay: "400ms" }}>
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-foreground">Integrações</h3>
                <Button asChild variant="ghost" size="sm" className="text-muted-foreground hover:text-foreground">
                  <Link to="/integrations">Gerenciar</Link>
                </Button>
              </div>
              <div className="space-y-3">
                {integrationsLoading ? (
                  <div className="flex items-center justify-center py-8" role="status" aria-label="Carregando integrações">
                    <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" aria-hidden="true" />
                  </div>
                ) : integrations.length > 0 ? (
                  integrations.slice(0, 4).map((integration) => (
                    <IntegrationCard 
                      key={integration.id} 
                      name={integration.name}
                      type={integration.type}
                      description={integration.description}
                      logo={integration.logo}
                      status={integration.status}
                    />
                  ))
                ) : (
                  <div className="flex flex-col items-center justify-center py-8 text-center">
                    <PlugZap className="h-10 w-10 text-muted-foreground mb-2" aria-hidden="true" />
                    <p className="text-sm text-muted-foreground">Nenhuma integração configurada</p>
                    <Button asChild variant="outline" size="sm" className="mt-3">
                      <Link to="/integrations">Configurar integrações</Link>
                    </Button>
                  </div>
                )}
              </div>
            </section>
          </div>
        </TabsContent>

        {/* Attendance Dashboard Tab */}
        <TabsContent value="attendance" className="mt-4">
          <AttendanceDashboard />
        </TabsContent>

        {/* Sales Analytics Tab */}
        <TabsContent value="sales" className="mt-4">
          <SalesAnalyticsDashboard />
        </TabsContent>

        <TabsContent value="origin" className="mt-4">
          <Suspense fallback={<div className="skeleton h-64 rounded-xl" role="status" aria-label="Carregando…" />}>
            <SalesOriginDashboard />
          </Suspense>
        </TabsContent>

        {(isOwner || isAdmin) && (
          <TabsContent value="profit" className="mt-4">
            <Suspense fallback={<div className="skeleton h-64 rounded-xl" role="status" aria-label="Carregando…" />}>
              <ProfitDashboard />
            </Suspense>
          </TabsContent>
        )}

        {/* Campaigns Analytics Tab */}
        <TabsContent value="campaigns" className="mt-4">
          <CampaignAnalyticsDashboard />
        </TabsContent>
      </Tabs>
    </div>
  );
};

export default Index;
