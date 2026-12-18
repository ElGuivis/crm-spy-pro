import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Mail, MessageCircle } from 'lucide-react';
import type { RFMOverview } from '@/lib/rfm/types';
import { RFM_HISTORIC, segmentInfo } from '@/lib/rfm/segments';
import type { RFMClientRow } from '@/hooks/useRFMClients';
import { brl, brlCents, daysAgo, fmtDay, int, plural } from '@/lib/rfm/format';
import { frequencyRange, monetaryRange, recencyRange } from '@/lib/rfm/rulers';
import { SegmentLabel } from './RFMClientRow';

/** Link do WhatsApp (sem texto pronto: quem escreve é a loja). null sem telefone válido. */
function whatsAppLink(phone: string | null): string | null {
  const digits = (phone ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  const full = digits.startsWith('55') && digits.length >= 12 ? digits : `55${digits}`;
  return `https://wa.me/${full}`;
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-md bg-muted/50 p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium tabular-nums">{value}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/** Por que está no segmento: as 3 notas explicadas com a régua da loja. */
function scoreLines(c: RFMClientRow, o: RFMOverview): string[] {
  const b = o.effective?.bounds;
  if (!b || !c.in_window) return [];
  const months = o.settings.window_months;
  const lines: string[] = [];
  if (c.r_score) {
    lines.push(`Recência ${c.r_score} de 5: última compra ${daysAgo(c.recency_days)} (nota ${c.r_score} = ${recencyRange(b.recency, c.r_score)}).`);
  }
  if (c.f_score) {
    lines.push(`Frequência ${c.f_score} de 5: ${plural(c.orders_in_window ?? 0, 'pedido', 'pedidos')} nos últimos ${months} meses (nota ${c.f_score} = ${frequencyRange(b.frequency, c.f_score)}).`);
  }
  if (c.m_score) {
    lines.push(`Valor ${c.m_score} de 5: gastou ${brl(c.revenue_in_window)} nos últimos ${months} meses (nota ${c.m_score} = ${monetaryRange(b.monetary, c.m_score)}).`);
  }
  return lines;
}

interface Props {
  client: RFMClientRow | null;
  overview: RFMOverview;
  onOpenChange: (open: boolean) => void;
}

/** Detalhe de um cliente: notas explicadas, números, próximo passo e contato (WhatsApp só para quem está ativo). */
export function RFMClientDetailDialog({ client, overview, onOpenChange }: Props) {
  const c = client;
  const info = c?.in_window ? segmentInfo(c.segment_name) : undefined;
  const wa = c?.in_window ? whatsAppLink(c.customer_phone) : null;
  const lines = c ? scoreLines(c, overview) : [];
  const months = overview.settings.window_months;
  const coupon = c && (c.orders_in_window ?? 0) > 0
    ? `${int(c.coupon_orders_in_window ?? 0)} de ${int(c.orders_in_window ?? 0)} pedidos`
    : '—';

  return (
    <Dialog open={!!c} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto overscroll-contain">
        {c && (
          <>
            <DialogHeader>
              <DialogTitle>{c.customer_name || 'Cliente sem nome'}</DialogTitle>
              <DialogDescription className="break-all">
                {[c.customer_email, c.customer_phone].filter(Boolean).join(' / ') || 'Sem e-mail ou telefone'}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-4">
              <SegmentLabel name={c.segment_name} inWindow={c.in_window} />

              {lines.length > 0 && (
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold">Por que está aqui</h3>
                  <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                    {lines.map((l) => <li key={l}>{l}</li>)}
                  </ul>
                </div>
              )}

              <dl className="grid grid-cols-2 gap-2">
                <Fact label="Última compra" value={fmtDay(c.last_order_date)} hint={daysAgo(c.recency_days)} />
                <Fact label="Primeira compra" value={fmtDay(c.first_purchase_date)} />
                <Fact label={`Pedidos (${months} meses)`} value={int(c.orders_in_window ?? 0)} hint={`${int(c.orders_count ?? 0)} desde sempre`} />
                <Fact label={`Gasto (${months} meses)`} value={brl(c.revenue_in_window)} hint={`${brl(c.revenue_total)} desde sempre`} />
                {c.in_window && c.profit_in_window != null ? (
                  <Fact
                    label={`Lucro (${months} meses)`}
                    value={brl(c.profit_in_window)}
                    hint={(c.orders_missing_cost ?? 0) > 0 ? `${int(c.orders_missing_cost)} pedido(s) com produto sem custo` : 'antes dos custos fixos'}
                  />
                ) : null}
                <Fact label="Valor médio por pedido" value={brlCents(c.aov)} />
                <Fact label="Pedidos com cupom" value={coupon} />
                {c.avg_order_interval_days ? (
                  <Fact label="Compra a cada" value={`${int(c.avg_order_interval_days)} dias, em média`} />
                ) : null}
                {c.predicted_next_purchase_date ? (
                  <Fact label="Próxima compra (estimativa)" value={fmtDay(c.predicted_next_purchase_date)} />
                ) : null}
              </dl>

              {info ? (
                <div className="space-y-1 rounded-md border p-3 text-sm">
                  <p className="text-muted-foreground">{info.who}</p>
                  <p><span className="font-medium">Próximo passo: </span>{info.action}</p>
                  <p className="text-xs text-muted-foreground">{info.why}</p>
                  <p className="text-xs text-muted-foreground">Cupom: {info.coupon}. Contato: {info.contact}.</p>
                </div>
              ) : !c.in_window ? (
                <div className="space-y-1 rounded-md border p-3 text-sm">
                  <p className="text-muted-foreground">Sem compra há mais de {months} meses.</p>
                  <p><span className="font-medium">O que fazer: </span>{RFM_HISTORIC.action}</p>
                </div>
              ) : null}

              <div className="flex flex-wrap gap-2">
                {wa && (
                  <Button asChild className="gap-2">
                    <a href={wa} target="_blank" rel="noopener noreferrer">
                      <MessageCircle className="h-4 w-4" aria-hidden />
                      Abrir no WhatsApp
                    </a>
                  </Button>
                )}
                {c.customer_email && (
                  <Button asChild variant="outline" className="gap-2">
                    <a href={`mailto:${c.customer_email}`}>
                      <Mail className="h-4 w-4" aria-hidden />
                      Escrever e-mail
                    </a>
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
