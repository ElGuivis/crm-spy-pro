/**
 * Loja Integrada — processOrder: upsert one order with customer, items, cashback, notifications.
 */

import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";
import { createLogger } from "./correlation.ts";
import { processOrderNotificationsInJob } from "./li-sync-carts.ts";

const log = createLogger("li-sync-orders", "shared");
type ServiceClient = SupabaseClient;

const LI_API_BASE = "https://api.awsli.com.br/v1";

/** Campos do pedido da API da loja usados aqui (o pedido inteiro segue em raw_json). */
type LiCliente = { id?: number | string; nome?: string; email?: string; telefone_celular?: string; telefone_principal?: string; cpf?: string; cnpj?: string };
type LiOrderFields = {
  id?: number; numero?: number | string;
  cliente?: LiCliente | string | number | null;
  situacao?: { id?: number; nome?: string } | null;
  endereco_entrega?: { cep?: string; endereco?: string; numero?: string; bairro?: string; cidade?: string; estado?: string } | null;
  valor_subtotal?: string | number; valor_desconto?: string | number; valor_envio?: string | number; valor_total?: string | number;
  data_criacao?: string; data_modificacao?: string;
};

export async function processOrder(
  supabase: ServiceClient,
  orderIn: Record<string, unknown>,
  tenantId: string | null,
  supabaseUrl: string,
  supabaseKey: string,
  authHeader: string,
  integrationId?: string | null
) {
  const order = orderIn as Record<string, unknown> & LiOrderFields;
  let clienteId = null;
  let clienteNome = null;
  let clienteEmail = null;
  let clienteTelefone = null;
  let clienteCpf = null;

  if (order.cliente) {
    log.info(`[DEBUG] Order ${order.numero} cliente field:`, JSON.stringify(order.cliente));

    if (typeof order.cliente === "object" && order.cliente !== null) {
      clienteId = order.cliente.id ? parseInt(String(order.cliente.id)) : null;
      clienteNome = order.cliente.nome || null;
      clienteEmail = order.cliente.email || null;
      clienteTelefone = order.cliente.telefone_celular || order.cliente.telefone_principal || null;
      clienteCpf = order.cliente.cpf || null;

      log.info(`[DEBUG] Cliente from object: id=${clienteId}, nome=${clienteNome}`);

      if (clienteId) {
        await supabase.from("li_customers").upsert({
          loja_integrada_customer_id: clienteId,
          integration_id: integrationId,
          tenant_id: tenantId,
          name: clienteNome || "Sem nome",
          email: clienteEmail || null,
          phone: order.cliente.telefone_celular || order.cliente.telefone_principal || null,
          doc: clienteCpf || order.cliente.cnpj || null,
          raw_json: order.cliente,
          updated_at_local: new Date().toISOString(),
        }, { onConflict: "integration_id,loja_integrada_customer_id" });
      }
    } else if (typeof order.cliente === "string") {
      const clienteMatch = order.cliente.match(/\/cliente\/(\d+)/);
      if (clienteMatch) {
        clienteId = parseInt(clienteMatch[1]);
        try {
          const clienteRes = await fetch(`${LI_API_BASE}/cliente/${clienteId}`, {
            headers: { "Authorization": authHeader },
          });
          if (clienteRes.ok) {
            const cliente = await clienteRes.json();
            clienteNome = cliente.nome;
            clienteEmail = cliente.email;
            clienteTelefone = cliente.telefone_celular || cliente.telefone_principal;
            clienteCpf = cliente.cpf || null;
            log.info(`[DEBUG] Cliente from API: id=${clienteId}, nome=${clienteNome}`);
            await supabase.from("li_customers").upsert({
              loja_integrada_customer_id: cliente.id,
              integration_id: integrationId,
              tenant_id: tenantId,
              name: cliente.nome || "Sem nome",
              email: cliente.email || null,
              phone: cliente.telefone_celular || cliente.telefone_principal || null,
              doc: cliente.cpf || cliente.cnpj || null,
              raw_json: cliente,
              updated_at_local: new Date().toISOString(),
            }, { onConflict: "integration_id,loja_integrada_customer_id" });
          }
        } catch (e) {
          log.info(`[DEBUG] Could not fetch customer ${clienteId}:`, e);
        }
      }
    } else if (typeof order.cliente === "number") {
      clienteId = order.cliente;
      try {
        const clienteRes = await fetch(`${LI_API_BASE}/cliente/${clienteId}`, {
          headers: { "Authorization": authHeader },
        });
        if (clienteRes.ok) {
          const cliente = await clienteRes.json();
          clienteNome = cliente.nome;
          clienteEmail = cliente.email;
          clienteTelefone = cliente.telefone_celular || cliente.telefone_principal;
          clienteCpf = cliente.cpf || null;
          log.info(`[DEBUG] Cliente from API (numeric id): id=${clienteId}, nome=${clienteNome}`);
          await supabase.from("li_customers").upsert({
            loja_integrada_customer_id: cliente.id,
            integration_id: integrationId,
            tenant_id: tenantId,
            name: cliente.nome || "Sem nome",
            email: cliente.email || null,
            phone: cliente.telefone_celular || cliente.telefone_principal || null,
            doc: cliente.cpf || cliente.cnpj || null,
            raw_json: cliente,
            updated_at_local: new Date().toISOString(),
          }, { onConflict: "integration_id,loja_integrada_customer_id" });
        }
      } catch (e) {
        log.info(`[DEBUG] Could not fetch customer ${clienteId}:`, e);
      }
    }
  } else {
    log.info(`[DEBUG] Order ${order.numero} has no cliente field`);
  }

  let formaPagamento = null;
  let pagamentoTipo = null;
  let pagamentoParcelas = 1;
  let pagamentoBandeira = null;
  let pagamentoCodigo = null;

  if (order.pagamentos && Array.isArray(order.pagamentos) && order.pagamentos.length > 0) {
    const pagamento = order.pagamentos[0];
    formaPagamento = pagamento.forma_pagamento?.nome || pagamento.nome || null;
    pagamentoTipo = pagamento.pagamento_tipo || null;
    pagamentoCodigo = pagamento.forma_pagamento?.codigo || null;
    pagamentoBandeira = pagamento.bandeira || null;
    if (pagamento.parcelamento && typeof pagamento.parcelamento === "object") {
      pagamentoParcelas = pagamento.parcelamento.numero_parcelas || pagamento.parcelamento.parcelas || 1;
    }
  }

  let formaEnvio = null;
  if (order.envios && Array.isArray(order.envios) && order.envios.length > 0) {
    formaEnvio = order.envios[0].forma_envio?.nome || null;
  }

  const rawJsonData = {
    ...order,
    cliente: typeof order.cliente === "object" ? order.cliente : {
      id: clienteId, nome: clienteNome, email: clienteEmail, telefone_celular: clienteTelefone, cpf: clienteCpf,
    },
  };

  const { data: orderData } = await supabase
    .from("li_orders")
    .upsert({
      loja_integrada_order_id: order.id,
      order_number: String(order.numero),
      tenant_id: tenantId,
      integration_id: integrationId,
      status_id: order.situacao?.id || null,
      status_name: order.situacao?.nome || null,
      customer_id: clienteId ? String(clienteId) : null,
      totals_json: {
        subtotal: order.valor_subtotal ? parseFloat(String(order.valor_subtotal)) : null,
        discount: order.valor_desconto ? parseFloat(String(order.valor_desconto)) : null,
        shipping: order.valor_envio ? parseFloat(String(order.valor_envio)) : null,
        total: order.valor_total ? parseFloat(String(order.valor_total)) : null,
      },
      payment_json: {
        forma_pagamento: formaPagamento, tipo: pagamentoTipo, parcelas: pagamentoParcelas,
        bandeira: pagamentoBandeira, codigo: pagamentoCodigo,
      },
      shipping_json: {
        forma_envio: formaEnvio,
        cep: order.endereco_entrega?.cep || null,
        endereco: order.endereco_entrega?.endereco || null,
        numero: order.endereco_entrega?.numero || null,
        bairro: order.endereco_entrega?.bairro || null,
        cidade: order.endereco_entrega?.cidade || null,
        estado: order.endereco_entrega?.estado || null,
      },
      items_json: order.itens || null,
      created_at_remote: order.data_criacao || null,
      updated_at_remote: order.data_modificacao || null,
      raw_json: rawJsonData,
      updated_at_local: new Date().toISOString(),
      last_status_check_at: new Date().toISOString(),
    }, { onConflict: "integration_id,loja_integrada_order_id" })
    .select()
    .single();

  if (order.itens && Array.isArray(order.itens) && orderData) {
    await supabase.from("li_order_items").delete().eq("order_id", orderData.id);
    const itemsData = order.itens.map((item: Record<string, unknown>) => {
      let productId = null;
      const productMatch = typeof item.produto === "string" ? item.produto.match?.(/\/produto\/(\d+)/) : null;
      if (productMatch) productId = parseInt(productMatch[1]);
      return {
        order_id: orderData.id, tenant_id: tenantId,
        loja_integrada_product_id: productId,
        name: item.nome || "Item", sku: item.sku || null,
        qty: parseInt(String(item.quantidade)) || 1,
        price: parseFloat(String(item.preco_venda || item.preco_cheio)) || 0,
        raw_json: item,
      };
    });
    if (itemsData.length > 0) await supabase.from("li_order_items").insert(itemsData);
  }

  const situacaoNome = order.situacao?.nome || "";
  const clienteObj = typeof order.cliente === "object" ? order.cliente : null;

  // cashback, recuperação e atribuição reagem ao evento 'order_ingested' (gatilho em li_orders → domain-event-processor)

  if (situacaoNome && tenantId && integrationId && orderData) {
    log.info(`[NEW-ORDER-NOTIFICATION] Checking notifications for new order #${order.numero}, status: "${situacaoNome}"`);
    await processOrderNotificationsInJob(
      supabase,
      order,
      {
        ...orderData,
        numero: order.numero,
        // cliente pode vir só como endereço (string): aí vale o que foi lido da API acima
        cliente_nome: clienteObj?.nome || clienteNome || "Cliente",
        cliente_telefone: clienteObj?.telefone_celular || clienteObj?.telefone_principal || clienteTelefone || "",
        cliente_email: clienteObj?.email || clienteEmail || "",
        codigo_rastreio: "", url_rastreio: "",
        valor_total: order.valor_total ? parseFloat(String(order.valor_total)) : 0,
        li_id: order.id,
      },
      situacaoNome, tenantId, integrationId,
    );
  }
}
