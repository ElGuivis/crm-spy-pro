import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { RFMOverview } from '@/lib/rfm/types';
import { RFMRepeatFunnel } from './RFMRepeatFunnel';
import { RFMUpcoming } from './RFMUpcoming';
import { ChurnCampaignCard } from './ChurnCampaignCard';

/**
 * Análises extras (o que sobrou das abas antigas depois da auditoria de 17/12/2026):
 * compras repetidas (da própria matriz), quem deve comprar logo (50 primeiros, ordenados no servidor)
 * e a mensagem automática para quem está esfriando.
 */
export function RFMAnalyses({ integrationId, overview }: { integrationId: string; overview: RFMOverview }) {
  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold leading-none tracking-tight">Mais análises</h2>
        <CardDescription>Detalhes que ajudam a decidir o próximo passo.</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs defaultValue="repeat">
          <TabsList className="h-auto w-full flex-wrap justify-start gap-1 sm:w-auto">
            <TabsTrigger value="repeat">Compras repetidas</TabsTrigger>
            <TabsTrigger value="upcoming">Quem deve comprar logo</TabsTrigger>
            <TabsTrigger value="auto">Mensagem automática</TabsTrigger>
          </TabsList>
          <TabsContent value="repeat" className="mt-4">
            <RFMRepeatFunnel overview={overview} />
          </TabsContent>
          <TabsContent value="upcoming" className="mt-4">
            <RFMUpcoming integrationId={integrationId} overview={overview} />
          </TabsContent>
          <TabsContent value="auto" className="mt-4">
            <div className="max-w-xl">
              <ChurnCampaignCard />
            </div>
          </TabsContent>
        </Tabs>
      </CardContent>
    </Card>
  );
}
