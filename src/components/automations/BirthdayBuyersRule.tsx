import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShoppingBag } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";

/** Padrão escolhido pelo usuário (17/12/2026): só quem comprou nos últimos 2 anos recebe o WhatsApp de aniversário. */
export const DEFAULT_BUYERS_MONTHS = 24;
const OPTIONS = [6, 12, 24, 36, 48];

interface Preview {
  with_birthday: number;
  months: Record<string, number>;
}

const fmt = (n: number) => n.toLocaleString("pt-BR");

function periodLabel(m: number): string {
  if (m % 12 === 0) return m === 12 ? "12 meses (1 ano)" : `${m} meses (${m / 12} anos)`;
  return `${m} meses`;
}

function perMonth(perYear: number): string {
  const m = perYear / 12;
  if (perYear === 0) return "nenhum";
  return m < 1 ? "menos de 1 por mês" : `≈ ${fmt(Math.round(m))} por mês`;
}

interface Props {
  integrationId: string | null;
  value: number | null;
  onChange: (months: number | null) => void;
}

/** Régua do aniversário: o WhatsApp vai só para quem comprou nos últimos N meses (null = todos os aniversariantes). */
export function BirthdayBuyersRule({ integrationId, value, onChange }: Props) {
  const switchId = useId();
  const { data: preview } = useQuery({
    queryKey: ["birthday-buyers-preview", integrationId],
    enabled: !!integrationId,
    staleTime: 10 * 60 * 1000,
    queryFn: async (): Promise<Preview | null> => {
      const { data, error } = await supabase.rpc("get_birthday_buyers_preview", { p_integration_id: integrationId! });
      if (error) throw error;
      return (data as unknown as Preview) ?? null;
    },
  });

  const options = value != null && !OPTIONS.includes(value) ? [...OPTIONS, value].sort((a, b) => a - b) : OPTIONS;
  const total = preview?.with_birthday ?? null;
  const reach = value == null ? total : preview?.months?.[String(value)] ?? null;

  return (
    <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <label htmlFor={switchId} className="flex items-center gap-1.5 text-sm font-medium">
            <ShoppingBag className="h-4 w-4" aria-hidden="true" /> Só para quem comprou
          </label>
          <p className="text-xs text-muted-foreground">
            O WhatsApp de aniversário vai só para clientes com compra no período. Mensagem para quem nunca comprou quase
            não vende e aumenta o risco de o WhatsApp bloquear o número.
          </p>
        </div>
        <Switch
          id={switchId}
          checked={value != null}
          onCheckedChange={(on) => onChange(on ? DEFAULT_BUYERS_MONTHS : null)}
        />
      </div>

      {value != null && (
        <Select value={String(value)} onValueChange={(v) => onChange(Number(v))}>
          <SelectTrigger aria-label="Período da última compra">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((m) => {
              const n = preview?.months?.[String(m)];
              return (
                <SelectItem key={m} value={String(m)}>
                  Comprou nos últimos {periodLabel(m)}
                  {n != null ? ` · ${fmt(n)} por ano` : ""}
                </SelectItem>
              );
            })}
          </SelectContent>
        </Select>
      )}

      {reach != null && total != null && (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {value == null ? (
            <>Todos os <strong className="text-foreground">{fmt(total)}</strong> aniversariantes com data de nascimento recebem ({perMonth(total)}).</>
          ) : (
            <>
              <strong className="text-foreground">{fmt(reach)}</strong> de {fmt(total)} aniversariantes por ano recebem ({perMonth(reach)}).
              Os outros não recebem pelo WhatsApp.
            </>
          )}
        </p>
      )}
    </div>
  );
}
