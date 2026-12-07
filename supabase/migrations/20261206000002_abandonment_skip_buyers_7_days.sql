-- Pedido do usuário (06/12/2026): "não enviar para quem comprou nos últimos" passa de 3 para 7 dias
-- (havia quem comprou 5,5 dias antes do carrinho e ainda receberia a etapa 2).
ALTER TABLE public.abandonment_flows ALTER COLUMN skip_recent_buyer_days SET DEFAULT 7;

UPDATE public.abandonment_flows SET skip_recent_buyer_days = 7, updated_at = now()
 WHERE skip_recent_buyer_days = 3;

-- aplica já nos abandonos abertos (o processador chama a mesma função a cada minuto)
SELECT public.refresh_abandonment_recovery();
