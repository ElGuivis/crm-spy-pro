-- Pedidos da loja por (tenant, data do pedido): refresh_abandonment_recovery (roda a cada minuto) procura, para cada
-- abandono, pedidos da mesma loja numa janela de dias. Só havia (tenant_id) e (created_at_remote) separados, e o
-- planejador cruzava os ~9,8 mil pedidos da loja num bitmap para cada abandono (~250 ms por rodada).
-- CONCURRENTLY: não trava a gravação de pedidos da sincronização. Aplicar FORA de transação (sem --single-transaction).
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_li_orders_tenant_created
  ON public.li_orders USING btree (tenant_id, created_at_remote);
