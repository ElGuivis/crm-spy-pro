import { useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ChevronDown, Clock, Repeat, Wallet, Layers, Archive } from 'lucide-react';
import type { RFMOverview } from '@/lib/rfm/types';
import { brl, int } from '@/lib/rfm/format';
import { cn } from '@/lib/utils';

const STORAGE_KEY = 'rfm-howto-open';

function readOpen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

interface Item {
  icon: typeof Clock;
  title: string;
  text: string;
}

function items(o: RFMOverview): Item[] {
  const e = o.effective;
  if (!e) return [];
  const { recency: r, frequency: f, monetary: m } = e.bounds;
  const months = o.settings.window_months;
  const valueText = o.settings.monetary_mode === 'auto'
    ? `Nota 5 = está entre os 20% que mais gastaram (${brl(m[3])} ou mais).`
    : `Nota 5 = gastou ${brl(m[3])} ou mais.`;
  return [
    {
      icon: Clock,
      title: 'Recência (R)',
      text: `Há quanto tempo foi a última compra. Nota 5 = comprou nos últimos ${int(r[0])} dias; nota 1 = há mais de ${int(r[3])} dias.`,
    },
    {
      icon: Repeat,
      title: 'Frequência (F)',
      text: `Quantos pedidos a pessoa fez nos últimos ${months} meses. ${f[0] === 2 ? '1 pedido' : `Até ${f[0] - 1} pedidos`} = nota 1; ${int(f[3])} ou mais = nota 5.`,
    },
    {
      icon: Wallet,
      title: 'Valor (M)',
      text: `Quanto a pessoa gastou em ${months} meses comparado aos outros clientes. ${valueText}`,
    },
    {
      icon: Layers,
      title: 'Segmento',
      text: 'Cada cliente fica em um grupo só. Se comprou, sobe; se ficou sem comprar, desce sozinho com o tempo.',
    },
    {
      icon: Archive,
      title: 'Base histórica',
      text: `Sem compra há mais de ${months} meses. Fica fora da matriz para não esconder quem ainda está ativo.`,
    },
  ];
}

/** "Como ler esta página": aberto na primeira visita; a escolha fica guardada no aparelho. */
export function RFMHowToRead({ overview }: { overview: RFMOverview }) {
  const [open, setOpen] = useState(readOpen);
  const list = items(overview);
  const e = overview.effective;
  if (list.length === 0 || !e) return null;

  const toggle = (next: boolean) => {
    setOpen(next);
    try { localStorage.setItem(STORAGE_KEY, next ? '1' : '0'); } catch { /* sem armazenamento: só não lembra */ }
  };

  return (
    <Collapsible open={open} onOpenChange={toggle} className="rounded-lg border bg-card">
      <CollapsibleTrigger className="flex w-full items-center justify-between gap-3 rounded-lg px-4 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="font-medium">Como ler esta página</span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 transition-transform motion-reduce:transition-none', open && 'rotate-180')} aria-hidden />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pb-4">
        <p className="mb-3 max-w-prose text-sm text-muted-foreground">
          Cada cliente ganha três notas de 1 a 5 e, com elas, entra em um segmento. As notas usam a régua da sua loja:
        </p>
        <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map(({ icon: Icon, title, text }) => (
            <div key={title} className="flex gap-3 rounded-md bg-muted/50 p-3">
              <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <div>
                <dt className="text-sm font-medium">{title}</dt>
                <dd className="text-sm text-muted-foreground">{text}</dd>
              </div>
            </div>
          ))}
        </dl>
        {e.recency_source === 'auto' && e.cycle_days && (
          <p className="mt-3 max-w-prose text-xs text-muted-foreground">
            Ciclo da loja: metade de quem voltou a comprar fez a 2ª compra em até {int(e.cycle_days)} dias
            (medido em {int(e.cycle_sample)} clientes). A régua de recência sai desse número.
          </p>
        )}
        {e.recency_source === 'fallback' && (
          <p className="mt-3 max-w-prose text-xs text-muted-foreground">
            A loja ainda tem poucas segundas compras ({int(e.cycle_sample)}) para medir o próprio ciclo; por isso usa a régua padrão.
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
