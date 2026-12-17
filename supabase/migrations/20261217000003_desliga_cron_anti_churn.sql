-- Desliga o cron antigo "churn-campaign-trigger" (process_churn_campaigns, diário às 11:00 UTC).
-- Decisão do usuário em 17/12/2026, junto com a reforma da Matriz RFM: a campanha anti-churn antiga montava um
-- disparo de WhatsApp para até 500 pessoas por dia, sem janela de tempo (pegava quem não compra há anos) e fora
-- das regras de contato. Quem esfriou agora é tratado pelos grupos da matriz e pela Reativação de clientes.
-- Nenhuma configuração estava ligada (churn_campaign_configs vazia). A função e a tabela ficam: o cartão da tela
-- ainda lê a tabela para oferecer desligar algo antigo.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'churn-campaign-trigger') THEN
    PERFORM cron.unschedule('churn-campaign-trigger');
  END IF;
END
$$;
