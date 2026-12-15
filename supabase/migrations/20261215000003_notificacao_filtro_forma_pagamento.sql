-- Auditoria das automações (15/12/2026), M4: a configuração "Pagamento na Entrega - OUT/BACK" dispara no status
-- "Pagamento em análise", que também é o status do CARTÃO na análise antifraude: o cliente de cartão receberia
-- "vamos combinar a entrega/pagamento na entrega". Filtro opcional por forma de pagamento na configuração
-- (código de raw_json.pagamentos[0].forma_pagamento.codigo; NULL ou vazio = todas as formas).

BEGIN;

ALTER TABLE public.order_notification_configs ADD COLUMN IF NOT EXISTS payment_codes text[];
COMMENT ON COLUMN public.order_notification_configs.payment_codes IS
  'Só pedidos com estas formas de pagamento (código da loja, ex.: proxy-entrega-v1-entrega). NULL/vazio = todas.';

UPDATE public.order_notification_configs
SET payment_codes = ARRAY['proxy-entrega-v1-entrega']
WHERE id = '3bf5d07b-edcb-4fa9-89f4-a6552f19effe' AND payment_codes IS NULL;

COMMIT;
