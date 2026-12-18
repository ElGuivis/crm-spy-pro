import { useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { RFMIntegrationSelector } from '@/components/rfm/RFMIntegrationSelector';
import { RFMDashboard } from '@/components/rfm/RFMDashboard';
import { Skeleton } from '@/components/ui/skeleton';
import type { RFMSourceType } from '@/hooks/useRFMSettings';

const RFMPage = () => {
  const { integrationId } = useParams<{ integrationId: string }>();
  const navigate = useNavigate();

  const { data: integration, isLoading } = useQuery({
    queryKey: ['integration-type', integrationId],
    queryFn: async () => {
      if (!integrationId) return null;
      const { data, error } = await supabase
        .from('integrations')
        .select('id, type, name')
        .eq('id', integrationId)
        .single();
      if (error) throw error;
      return data;
    },
    enabled: !!integrationId,
  });

  const handleSelectIntegration = (id: string) => {
    navigate(`/rfm/${id}`);
  };

  if (!integrationId) {
    return <RFMIntegrationSelector onSelectIntegration={handleSelectIntegration} />;
  }

  if (isLoading) {
    return (
      <div className="space-y-6 p-4 sm:p-6" aria-busy="true">
        <Skeleton className="h-10 w-64" />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  // Bling aparece como 'bling' (atual) ou 'bling_v3' (antigo); o resto é Loja Integrada
  const sourceType: RFMSourceType = integration?.type === 'bling' || integration?.type === 'bling_v3' ? 'bling' : 'loja_integrada';

  // key: trocar de loja zera filtros, página e quadrado escolhidos (senão ficavam os da loja anterior)
  return <RFMDashboard key={integrationId} integrationId={integrationId} sourceType={sourceType} integrationName={integration?.name || ''} />;
};

export default RFMPage;
