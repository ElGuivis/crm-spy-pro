import { Loader2, Mail, MessageCircle, UsersRound, Zap } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { RFMAudienceRules } from '@/lib/rfm/types';
import { channelOrder, effectiveHint, type ChannelHint } from './rfmActionsLib';
import { useAudienceAction } from './useAudienceAction';

interface RFMSegmentActionsProps {
  integrationId: string;
  /** Nome curto do público (vira "RFM · <label>"). */
  label: string;
  rules: RFMAudienceRules;
  size?: 'sm' | 'default';
  /** Canal recomendado. Sem WhatsApp quando for 'email' ou quando as regras pegarem a base histórica. */
  channelHint?: ChannelHint;
}

const CHANNEL_ITEM = {
  whatsapp: { icon: MessageCircle, text: 'Campanha no WhatsApp' },
  email: { icon: Mail, text: 'Campanha por e-mail' },
} as const;

/** Menu "Agir": cria o público com essas regras ou já abre a campanha com ele escolhido. Não envia nada. */
export function RFMSegmentActions({ integrationId, label, rules, size = 'sm', channelHint }: RFMSegmentActionsProps) {
  const { run, isPending } = useAudienceAction(integrationId);
  const channels = channelOrder(effectiveHint(rules, channelHint));
  const emailOnly = !channels.includes('whatsapp');

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size={size}
          className="gap-1.5"
          disabled={isPending}
          aria-label={`Agir sobre ${label}`}
          onClick={(e) => e.stopPropagation()}
        >
          {isPending ? <Loader2 className="animate-spin" aria-hidden /> : <Zap aria-hidden />}
          {isPending ? 'Preparando…' : 'Agir'}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64" onClick={(e) => e.stopPropagation()}>
        <DropdownMenuLabel className="truncate font-normal text-muted-foreground">{label}</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => void run(label, rules, 'audience')}>
          <UsersRound className="mr-2 h-4 w-4" aria-hidden />
          <span className="truncate">Criar público “{label}”</span>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {channels.map((channel) => {
          const item = CHANNEL_ITEM[channel];
          return (
            <DropdownMenuItem key={channel} onSelect={() => void run(label, rules, channel)}>
              <item.icon className="mr-2 h-4 w-4" aria-hidden />
              {item.text}
            </DropdownMenuItem>
          );
        })}
        {emailOnly && (
          <p className="px-2 pb-1.5 pt-1 text-xs text-muted-foreground">
            Só e-mail: WhatsApp aqui arrisca o número da loja.
          </p>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
