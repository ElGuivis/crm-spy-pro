import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Calculator, CloudOff, Loader2, ShoppingBag } from 'lucide-react';
import { getErrorMessage } from '@/lib/error-message';
import { isMissingFunctionError } from '@/hooks/useRFMOverview';

export function RFMLoading() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Carregando a Matriz RFM">
      <Skeleton className="h-12 w-full" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28" />)}
      </div>
      <Skeleton className="h-48 w-full" />
      <Skeleton className="h-96 w-full" />
    </div>
  );
}

function Empty({ icon: Icon, title, children }: { icon: typeof Calculator; title: string; children: ReactNode }) {
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-3 py-14 text-center">
        <Icon className="h-10 w-10 text-muted-foreground" aria-hidden />
        <h2 className="text-lg font-semibold">{title}</h2>
        {children}
      </CardContent>
    </Card>
  );
}

/** Loja sem cálculo com a régua nova (primeira visita ou cálculo antigo). */
export function RFMNoCalc({ calculating, canCalculate, onCalculate }: { calculating: boolean; canCalculate: boolean; onCalculate: () => void }) {
  return (
    <Empty icon={Calculator} title={calculating ? 'Calculando a matriz…' : 'A matriz ainda não foi calculada'}>
      <p className="max-w-md text-sm text-muted-foreground">
        {!canCalculate
          ? 'A matriz desta loja ainda não foi calculada. O dono ou um administrador pode calcular; ela também roda sozinha todo dia de madrugada.'
          : calculating
          ? 'Estamos analisando os pedidos pagos da loja. Leva alguns segundos; a tela atualiza sozinha.'
          : 'O cálculo analisa os pedidos pagos e separa os clientes em segmentos. Depois disso ele roda sozinho todo dia de madrugada.'}
      </p>
      {canCalculate && (
        <Button onClick={onCalculate} disabled={calculating} className="gap-2">
          {calculating ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Calculator className="h-4 w-4" aria-hidden />}
          {calculating ? 'Calculando…' : 'Calcular agora'}
        </Button>
      )}
    </Empty>
  );
}

export function RFMLoadError({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const missing = isMissingFunctionError(error);
  return (
    <Empty icon={CloudOff} title={missing ? 'A nova Matriz RFM está sendo instalada' : 'Não foi possível carregar a Matriz RFM'}>
      <p className="max-w-md text-sm text-muted-foreground">
        {missing
          ? 'O servidor ainda não tem a versão nova do cálculo. Tente de novo em alguns minutos.'
          : `${getErrorMessage(error) || 'Erro desconhecido.'} Tente de novo em instantes.`}
      </p>
      <Button variant="outline" onClick={onRetry}>Tentar de novo</Button>
    </Empty>
  );
}

export function RFMEmptyBase() {
  return (
    <Empty icon={ShoppingBag} title="Nenhum cliente com compra paga">
      <p className="max-w-md text-sm text-muted-foreground">
        Assim que a loja tiver pedidos pagos sincronizados, os clientes aparecem aqui. Confira a integração em Integrações.
      </p>
    </Empty>
  );
}
