-- Impressão de etiquetas 10x15 (menu Envios → Imprimir etiquetas, 17/12/2026).
-- A tela junta a etiqueta do Enviali/Melhor Envio com a DACE num PDF só; aqui fica só o registro de que a
-- etiqueta já foi impressa (para a lista mostrar "Impressa às ..." e não sair em dobro). O PDF não é guardado.
-- Só a função `shipping-labels` (service_role) lê e grava: a tabela não tem acesso pela API.

CREATE TABLE IF NOT EXISTS public.shipping_label_prints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('enviali', 'melhor_envio')),
  external_id text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 64),
  integration_id uuid REFERENCES public.integrations(id) ON DELETE CASCADE,
  order_number text,
  first_printed_at timestamptz NOT NULL DEFAULT now(),
  last_printed_at timestamptz NOT NULL DEFAULT now(),
  print_count integer NOT NULL DEFAULT 1,
  last_printed_by uuid,
  CONSTRAINT uq_shipping_label_prints UNIQUE (tenant_id, provider, external_id)
);

COMMENT ON TABLE public.shipping_label_prints IS
  'Etiquetas de envio já impressas pela tela Imprimir etiquetas (Enviali: id da postagem; Melhor Envio: id do pedido no ME). Só service_role.';

ALTER TABLE public.shipping_label_prints ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.shipping_label_prints FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.shipping_label_prints TO service_role;

-- Registra (ou soma) as impressões de um lote. p_items: [{provider, external_id, integration_id?, order_number?}]
CREATE OR REPLACE FUNCTION public.mark_shipping_labels_printed(p_tenant_id uuid, p_user_id uuid, p_items jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_count integer;
BEGIN
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) > 200 THEN
    RAISE EXCEPTION 'itens inválidos' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.shipping_label_prints AS s (tenant_id, provider, external_id, integration_id, order_number, last_printed_by)
  SELECT DISTINCT ON (i.provider, i.external_id)
         p_tenant_id, i.provider, i.external_id,
         -- integração só vale se for da mesma loja
         (SELECT g.id FROM public.integrations g WHERE g.id = i.integration_id AND g.tenant_id = p_tenant_id),
         left(i.order_number, 40), p_user_id
  FROM jsonb_to_recordset(p_items) AS i(provider text, external_id text, integration_id uuid, order_number text)
  WHERE i.provider IN ('enviali', 'melhor_envio') AND i.external_id IS NOT NULL
  ON CONFLICT ON CONSTRAINT uq_shipping_label_prints DO UPDATE
    SET last_printed_at = now(),
        print_count = s.print_count + 1,
        last_printed_by = EXCLUDED.last_printed_by,
        order_number = COALESCE(EXCLUDED.order_number, s.order_number);
  GET DIAGNOSTICS v_count = ROW_COUNT;

  -- etiqueta vence em ~15 dias: registro com mais de 120 dias não serve para nada
  DELETE FROM public.shipping_label_prints WHERE tenant_id = p_tenant_id AND last_printed_at < now() - interval '120 days';
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.mark_shipping_labels_printed(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mark_shipping_labels_printed(uuid, uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
