import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
type ServiceClient = SupabaseClient;

declare const EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => void };
import { liAuthHeader } from "../_shared/li-auth.ts";
import { timingSafeEqual } from "../_shared/timing-safe.ts";
import { publicCorsHeaders as corsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { processOrderNotificationsInJob } from "../_shared/order-notifications.ts";
import { fetchLiStock } from "../_shared/li-product-stock.ts";

const LI_API_BASE = 'https://api.awsli.com.br/v1';
// logger de módulo: as funções de processamento (processOrder etc.) rodam fora do handler e também registram
const log = createLogger("li-webhook", "bg");

Deno.serve(async (req) => {

  const cid = getCorrelationId(req);
  const reqLog = createLogger("li-webhook", cid);
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
  const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const supabase = createClient(supabaseUrl, supabaseKey);
  const rawBody = await req.text();

  // Parse payload first
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid JSON' }), {
      status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // Validate webhook token - prioritize payload token (LI sends it in body)
  // Header Authorization may contain Supabase JWT, so payload.token is more reliable
  const payloadToken = payload.token || null;
  
  // Only use Bearer from header if it's short (not a JWT) and payload token is missing
  const authHeaderValue = req.headers.get('authorization') || '';
  const bearerMatch = authHeaderValue.match(/^Bearer\s+(.+)$/i);
  const bearerToken = bearerMatch ? bearerMatch[1] : null;
  const isJWT = bearerToken && bearerToken.length > 100;
  
  const tokenToValidate = payloadToken || (isJWT ? null : bearerToken);

  if (!tokenToValidate) {
    reqLog.error('[WEBHOOK] No token found in Authorization header or payload');
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // Look up integration by webhook_token in metadata
  // Fetch all connected LI integrations and match by webhook_token in metadata
  const { data: integrations, error: lookupError } = await supabase
    .from('integrations')
    .select('id, api_key, tenant_id, metadata')
    .eq('type', 'loja_integrada')
    .eq('status', 'connected');

  const integration = (integrations || []).find((i: Record<string, unknown>) => {
    const meta = i.metadata;
    if (!meta || typeof meta !== 'object') return false;
    const stored = (meta as Record<string, unknown>).webhook_token;
    return typeof stored === 'string' && timingSafeEqual(stored, String(tokenToValidate));
  });

  if (lookupError || !integration) {
    reqLog.error('[WEBHOOK] Invalid token - no matching integration found', { count: integrations?.length });
    return new Response(JSON.stringify({ error: 'Invalid token' }), {
      status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const integrationId = integration.id;
  const tenantId = integration.tenant_id;
  const authHeader = liAuthHeader(integration.api_key as string);

  // Determine event type from LI payload format
  let eventType = 'unknown';
  let resourceType = 'unknown';
  let resourceId = String(payload.id || '');

  const tipo = String(payload.tipo || '').toLowerCase();
  if (tipo.includes('pedido') || payload.numero !== undefined) {
    eventType = 'order';
    resourceType = 'order';
    resourceId = String(payload.numero || payload.id || '');
  } else if (tipo.includes('produto')) {
    eventType = 'product';
    resourceType = 'product';
  } else if (tipo.includes('cliente')) {
    eventType = 'customer';
    resourceType = 'customer';
  }

  // Chave estável: a loja manda o mesmo aviso várias vezes; o que muda de verdade muda data_modificacao (ou a situação do pedido).
  // Sem nenhuma dessas informações, agrupa em janelas de 10 s.
  const situacaoId = (payload.situacao as Record<string, unknown> | undefined)?.id;
  const version = String(payload.data_modificacao ?? (situacaoId !== undefined ? `s${situacaoId}` : Math.floor(Date.now() / 10_000)));
  const dedupeKey = `${integrationId}:${eventType}:${resourceType}:${resourceId}:${version}`;

  // Rate limiting: check recent events count (100/min per integration)
  const oneMinuteAgo = new Date(Date.now() - 60000).toISOString();
  const { count } = await supabase.from('li_webhook_events')
    .select('id', { count: 'exact', head: true })
    .eq('integration_id', integrationId)
    .gte('received_at', oneMinuteAgo);

  if ((count || 0) >= 100) {
    reqLog.warn('[WEBHOOK] Rate limit exceeded');
    return new Response(JSON.stringify({ error: 'Rate limit exceeded' }), {
      status: 429, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  // Persist raw event (idempotent via dedupe_key)
  const { data: eventData, error: insertError } = await supabase.from('li_webhook_events')
    .upsert({
      integration_id: integrationId,
      tenant_id: tenantId,
      event_type: eventType,
      resource_type: resourceType,
      resource_id: resourceId,
      payload_json: payload,
      status: 'received',
      dedupe_key: dedupeKey,
    }, { onConflict: 'dedupe_key', ignoreDuplicates: true })
    .select('id, status')
    .maybeSingle();

  if (insertError) {
    reqLog.error('[WEBHOOK] Failed to persist event:', insertError.message);
  }

  // If event already existed (processed/processing), skip
  if (eventData && eventData.status !== 'received') {
    return new Response(JSON.stringify({ success: true, deduplicated: true }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }

  const eventId = eventData?.id;

  // Respond 200 immediately, process async
  const response = new Response(JSON.stringify({ success: true, eventId }), {
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });

  if (eventId) {
    EdgeRuntime.waitUntil(processEventAsync(supabase, eventId, integrationId, tenantId, authHeader, resourceType, resourceId, supabaseUrl, supabaseKey));
  }

  return response;
});

async function processEventAsync(
  supabase: ServiceClient, eventId: string, integrationId: string, tenantId: string,
  authHeader: string, resourceType: string, resourceId: string,
  supabaseUrl: string, supabaseKey: string
) {
  try {
    await supabase.from('li_webhook_events')
      .update({ status: 'processing' }).eq('id', eventId);

    if (resourceType === 'order') {
      await processOrder(supabase, authHeader, resourceId, integrationId, tenantId, supabaseUrl, supabaseKey);
    } else if (resourceType === 'product') {
      await processProduct(supabase, authHeader, resourceId, integrationId, tenantId);
    } else if (resourceType === 'customer') {
      await processCustomer(supabase, authHeader, resourceId, integrationId, tenantId);
    }

    await supabase.from('li_webhook_events')
      .update({ status: 'processed', processed_at: new Date().toISOString() }).eq('id', eventId);

    await supabase.from('integrations')
      .update({ last_sync_at: new Date().toISOString() }).eq('id', integrationId);

    log.info(`[WEBHOOK] Event ${eventId} processed successfully`);
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Unknown error';
    log.error(`[WEBHOOK] Event ${eventId} failed:`, msg);
    await supabase.from('li_webhook_events')
      .update({ status: 'failed', error: msg, retry_count: 1 }).eq('id', eventId);
  }
}

async function processOrder(
  supabase: ServiceClient, authHeader: string, orderId: string,
  integrationId: string, tenantId: string, supabaseUrl: string, supabaseKey: string
) {
  const response = await fetch(`${LI_API_BASE}/pedido/${orderId}`, {
    headers: { 'Authorization': authHeader }
  });
  if (!response.ok) throw new Error(`API error fetching order ${orderId}: ${response.status}`);
  const order = await response.json();

  // Upsert customer if available - handle both URI string and object format
  let customerId: string | null = null;
  // cadastro do cliente: o objeto do pedido ou, quando a loja manda só o link, o que foi buscado abaixo (usado no aviso)
  let customer: Record<string, unknown> | null = order.cliente && typeof order.cliente === 'object' ? order.cliente : null;
  if (order.cliente) {
    let clienteLiId: number | null = null;
    if (typeof order.cliente === 'string') {
      const match = order.cliente.match(/\/cliente\/(\d+)/);
      clienteLiId = match ? parseInt(match[1]) : null;
    } else if (order.cliente.id) {
      clienteLiId = Number(order.cliente.id);
    }
    
    if (clienteLiId) {
      const clienteRes = await fetch(`${LI_API_BASE}/cliente/${clienteLiId}`, {
        headers: { 'Authorization': authHeader }
      });
      if (clienteRes.ok) {
        const cliente = await clienteRes.json();
        customer = cliente;
        const { data: customerData } = await supabase.from('li_customers')
          .upsert({
            integration_id: integrationId, tenant_id: tenantId,
            loja_integrada_customer_id: cliente.id,
            name: cliente.nome || 'Sem nome',
            email: cliente.email,
            phone: cliente.telefone_celular || cliente.telefone_principal,
            doc: cliente.cpf || cliente.cnpj || null,
            address_json: cliente.endereco_principal || null,
            raw_json: cliente,
            updated_at_remote: cliente.data_modificacao || null,
            updated_at_local: new Date().toISOString(),
          }, { onConflict: 'integration_id,loja_integrada_customer_id' })
          .select('id').single();
        customerId = customerData?.id || null;
      }
    }
  }

  // Extract payment info
  const paymentJson: Record<string, unknown> = {};
  if (order.pagamentos?.length > 0) {
    const pag = order.pagamentos[0];
    paymentJson.method = pag.forma_pagamento?.nome || pag.nome;
    paymentJson.gateway = pag.gateway || null;
    paymentJson.installments = pag.parcelamento?.numero_parcelas || 1;
    paymentJson.transaction_id = pag.transacao_id || null;
    paymentJson.brand = pag.bandeira || null;
  }

  // Extract shipping info
  const shippingJson: Record<string, unknown> = {};
  if (order.envios?.length > 0) {
    const envio = order.envios[0];
    shippingJson.method = envio.forma_envio?.nome || null;
    shippingJson.tracking_code = envio.objeto || null;
    shippingJson.tracking_url = envio.url_rastreio || null;
  }
  if (order.endereco_entrega) {
    shippingJson.address = order.endereco_entrega;
  }

  // Build items snapshot
  const itemsJson = (order.itens || []).map((item: Record<string, unknown>) => {
    const productMatch = typeof item.produto === 'string' ? item.produto.match(/\/produto\/(\d+)/) : null;
    return {
      product_id: productMatch ? parseInt(productMatch[1]) : null,
      sku: item.sku || null,
      name: item.nome || 'Item',
      qty: parseInt(String(item.quantidade)) || 1,
      price: parseFloat(String(item.preco_venda || item.preco_cheio)) || 0,
    };
  });

  // status anterior: a notificação só sai quando o pedido é novo ou mudou de status
  const { data: prevOrder } = await supabase.from('li_orders').select('status_name')
    .eq('integration_id', integrationId).eq('loja_integrada_order_id', order.id).maybeSingle();

  // Upsert order
  const { data: orderData } = await supabase.from('li_orders')
    .upsert({
      integration_id: integrationId, tenant_id: tenantId,
      loja_integrada_order_id: order.id,
      order_number: String(order.numero),
      status_id: order.situacao?.id || null,
      status_name: order.situacao?.nome || null,
      customer_id: customerId,
      totals_json: {
        subtotal: parseFloat(order.valor_subtotal) || 0,
        total: parseFloat(order.valor_total) || 0,
        shipping: parseFloat(order.valor_envio) || 0,
        discount: parseFloat(order.valor_desconto) || 0,
      },
      shipping_json: shippingJson,
      payment_json: paymentJson,
      items_json: itemsJson,
      created_at_remote: order.data_criacao || null,
      updated_at_remote: order.data_modificacao || null,
      raw_json: order,
      updated_at_local: new Date().toISOString(),
    }, { onConflict: 'integration_id,loja_integrada_order_id' })
    .select('id').single();

  // Upsert order items
  if (orderData?.id && itemsJson.length > 0) {
    await supabase.from('li_order_items').delete().eq('order_id', orderData.id);
    const items = itemsJson.map((item: Record<string, unknown>) => ({
      order_id: orderData.id,
      tenant_id: tenantId,
      loja_integrada_product_id: item.product_id,
      sku: item.sku, name: item.name, qty: item.qty, price: item.price,
      raw_json: item,
    }));
    await supabase.from('li_order_items').insert(items);
  }

  // cashback, recuperação e atribuição reagem ao evento 'order_ingested' (gatilho em li_orders → domain-event-processor)

  // Notificação de status ao cliente. Sem isto, pedido que chega JÁ no novo status pelo webhook nunca notificava:
  // o polling de 5 min compara com o que está no banco e não via mudança. A reserva em order_notification_executions evita duplicar.
  const situacaoNome = order.situacao?.nome || '';
  if (orderData?.id && situacaoNome && prevOrder?.status_name !== situacaoNome) {
    await processOrderNotificationsInJob(
      supabase as never, order,
      {
        ...orderData, numero: order.numero,
        cliente_nome: customer?.nome || 'Cliente',
        cliente_telefone: customer?.telefone_celular || customer?.telefone_principal || '',
        cliente_email: customer?.email || '',
        codigo_rastreio: shippingJson.tracking_code || '', url_rastreio: shippingJson.tracking_url || '',
        valor_total: order.valor_total ? parseFloat(order.valor_total) : 0,
        created_at_remote: order.data_criacao || null, li_id: order.id,
      },
      situacaoNome, tenantId, integrationId, { statusChange: !!prevOrder },
    );
  }

  log.info(`[WEBHOOK] Order ${order.numero} upserted`);
}

async function processProduct(
  supabase: ServiceClient, authHeader: string, productId: string,
  integrationId: string, tenantId: string
) {
  const response = await fetch(`${LI_API_BASE}/produto/${productId}`, {
    headers: { 'Authorization': authHeader }
  });
  if (!response.ok) throw new Error(`API error fetching product ${productId}: ${response.status}`);
  const product = await response.json();
  // estoque pela API de estoque (o produto não tem `estoque`: lia esse campo e gravava 0 em todo produto com estoque controlado)
  const { stock, managed } = await fetchLiStock(authHeader, product.id, product);

  await supabase.from('li_products').upsert({
    integration_id: integrationId, tenant_id: tenantId,
    loja_integrada_product_id: product.id,
    sku: product.sku || null,
    name: product.nome || 'Sem nome',
    price: parseFloat(product.preco_cheio) || null,
    promotional_price: parseFloat(product.preco_promocional) || null,
    cost_price: parseFloat(product.preco_custo) || null,
    stock,
    stock_managed: managed,
    active: product.ativo !== false,
    variations_json: product.variacoes || null,
    image_url: product.imagem_principal?.grande || product.imagem_principal?.media || null,
    raw_json: product,
    updated_at_remote: product.data_modificacao || null,
    updated_at_local: new Date().toISOString(),
  }, { onConflict: 'integration_id,loja_integrada_product_id' });

  log.info(`[WEBHOOK] Product ${product.id} upserted`);
}

async function processCustomer(
  supabase: ServiceClient, authHeader: string, customerId: string,
  integrationId: string, tenantId: string
) {
  const response = await fetch(`${LI_API_BASE}/cliente/${customerId}`, {
    headers: { 'Authorization': authHeader }
  });
  if (!response.ok) throw new Error(`API error fetching customer ${customerId}: ${response.status}`);
  const customer = await response.json();

  await supabase.from('li_customers').upsert({
    integration_id: integrationId, tenant_id: tenantId,
    loja_integrada_customer_id: customer.id,
    name: customer.nome || 'Sem nome',
    email: customer.email,
    phone: customer.telefone_celular || customer.telefone_principal,
    doc: customer.cpf || customer.cnpj || null,
    address_json: customer.endereco_principal || null,
    raw_json: customer,
    updated_at_remote: customer.data_modificacao || null,
    updated_at_local: new Date().toISOString(),
  }, { onConflict: 'integration_id,loja_integrada_customer_id' });

  log.info(`[WEBHOOK] Customer ${customer.id} upserted`);
}
