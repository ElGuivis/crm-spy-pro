-- 29/11/2026 — Etiqueta nova do Melhor Envio ficava sem vínculo com o pedido.
-- Só a sincronização completa (_shared/melhor-envio-sync-shipments.ts) preenchia li_order_id/bling_order_id; os
-- caminhos de cron (me-job-processor/check-new.ts, me-job-processor/process-cron.ts, _shared/melhor-envio-cron.ts)
-- gravavam só external_order_number (número do pedido da loja). Sem vínculo, a conferência ME -> LI
-- (reconcileLojaIntegradaStatus, só etiquetas com li_order_id) ignorava a etiqueta: pedido entregue no Melhor Envio
-- ficava "Pedido Enviado" na loja (desde ~10/11: 9922, 9925, 9930, 9931 e 9932 da Use Chronic).
-- O gatilho liga qualquer etiqueta sem vínculo pelo número do pedido (mesma regra da sincronização completa:
-- Loja Integrada primeiro, depois Bling), em todo INSERT/UPDATE, venha de onde vier.

CREATE OR REPLACE FUNCTION public.me_shipments_link_order()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.li_order_id IS NULL AND NEW.bling_order_id IS NULL AND coalesce(NEW.external_order_number, '') <> '' THEN
    SELECT o.id INTO NEW.li_order_id
    FROM public.li_orders o
    WHERE o.tenant_id = NEW.tenant_id AND o.order_number = NEW.external_order_number
    ORDER BY o.created_at_remote DESC NULLS LAST
    LIMIT 1;

    IF NEW.li_order_id IS NULL THEN
      SELECT b.id INTO NEW.bling_order_id
      FROM public.bling_orders b
      WHERE b.tenant_id = NEW.tenant_id AND b.numero = NEW.external_order_number
      ORDER BY b.data_criacao DESC NULLS LAST
      LIMIT 1;
    END IF;
  END IF;
  RETURN NEW;
END
$$;

REVOKE EXECUTE ON FUNCTION public.me_shipments_link_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_me_shipments_link_order ON public.me_shipments;
CREATE TRIGGER trg_me_shipments_link_order
  BEFORE INSERT OR UPDATE ON public.me_shipments
  FOR EACH ROW EXECUTE FUNCTION public.me_shipments_link_order();

-- Etiquetas que já estavam sem vínculo (o UPDATE passa pelo gatilho acima).
UPDATE public.me_shipments
SET updated_at = updated_at
WHERE li_order_id IS NULL AND bling_order_id IS NULL AND coalesce(external_order_number, '') <> '';
