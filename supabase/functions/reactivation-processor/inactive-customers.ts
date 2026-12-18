import { fetchAllRows, type InactiveCustomer } from "./helpers.ts";
import { customerKey } from "./state.ts";
import { isSaleStatus } from "../_shared/order-status.ts";
import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.4";

type LiRawCliente = { id?: number | string; nome?: string; email?: string; telefone_celular?: string; telefone_principal?: string };
type LiOrderRow = {
  customer_id: string | null; created_at_remote: string; status_name: string | null;
  raw_json: { cliente?: LiRawCliente | string | null } | string | null;
};
type BlingOrderRow = {
  cliente_nome: string | null; cliente_telefone: string | null; cliente_email: string | null;
  data_criacao: string; situacao_nome: string | null;
};

/**
 * Clientes cujo último pedido (depois da ativação da regra) é mais antigo que o corte.
 * Loja Integrada: dados do cliente vêm de li_customers, com raw_json do pedido como reserva.
 */
export async function findInactiveCustomers(
  supabase: SupabaseClient,
  storeType: string,
  integrationId: string,
  activatedAt: string,
  cutoffDate: Date,
  now: Date,
): Promise<InactiveCustomer[]> {
  const inactiveCustomers: InactiveCustomer[] = [];

  if (storeType === 'loja_integrada') {
    // LI orders don't have customer_name/phone/email columns directly.
    // Customer data is inside raw_json->'cliente', or we join with li_customers.
    // Strategy: fetch orders with raw_json->cliente fields via li_customers join by customer_id.
    // só pedido que virou venda conta como compra (tentativa cancelada/não paga não é cliente nem adia a contagem de inatividade)
    const orders = (await fetchAllRows<LiOrderRow>(
      supabase
        .from('li_orders')
        .select('customer_id, created_at_remote, raw_json, status_name')
        .eq('integration_id', integrationId)
        .gte('created_at_remote', activatedAt)
        .order('created_at_remote', { ascending: false })
        .order('id') // desempate: com datas iguais a paginação pulava ou repetia linhas entre páginas
    )).filter((o) => isSaleStatus(o.status_name));

    if (orders.length > 0) {
      // Extract unique customer_ids to batch-fetch customer details
      const customerIds = [...new Set(orders.map(o => o.customer_id).filter(Boolean))];

      // Fetch customer details from li_customers
      const customerMap = new Map<string, { name: string; phone: string | null; email: string | null; liId: number | null }>();

      if (customerIds.length > 0) {
        // Fetch in batches of 500 to avoid query size limits
        for (let i = 0; i < customerIds.length; i += 500) {
          const batch = customerIds.slice(i, i + 500);
          const { data: customers } = await supabase
            .from('li_customers')
            .select('id, loja_integrada_customer_id, name, phone, email')
            .eq('integration_id', integrationId)
            .in('id', batch); // li_orders.customer_id é o id (uuid) de li_customers; a consulta antiga usava uma coluna que não existe

          if (customers) {
            for (const c of customers) {
              customerMap.set(String(c.id), {
                name: c.name || 'Cliente',
                phone: c.phone || null,
                email: c.email || null,
                liId: Number.isFinite(Number(c.loja_integrada_customer_id)) ? Number(c.loja_integrada_customer_id) : null,
              });
            }
          }
        }
      }

      // Group orders by customer, tracking last order date
      const lastOrderMap = new Map<string, { name: string; phone: string | null; email: string | null; lastOrder: string; liId: number | null }>();

      for (const o of orders) {
        // Try to get customer info from li_customers first, fallback to raw_json
        let custInfo = o.customer_id ? customerMap.get(String(o.customer_id)) : null;

        if (!custInfo && o.raw_json) {
          const rawJson = (typeof o.raw_json === 'string' ? JSON.parse(o.raw_json) : o.raw_json) as Exclude<LiOrderRow['raw_json'], string>;
          const cliente = rawJson?.cliente;
          if (cliente && typeof cliente === 'object') {
            custInfo = {
              name: cliente.nome || 'Cliente',
              phone: cliente.telefone_celular || cliente.telefone_principal || null,
              email: cliente.email || null,
              liId: Number.isFinite(Number(cliente.id)) ? Number(cliente.id) : null,
            };
          }
        }

        if (!custInfo) continue;

        const key = customerKey(custInfo.phone, custInfo.email);
        if (!key) continue;

        if (!lastOrderMap.has(key)) {
          lastOrderMap.set(key, {
            name: custInfo.name,
            phone: custInfo.phone,
            email: custInfo.email,
            lastOrder: o.created_at_remote,
            liId: custInfo.liId,
          });
        }
        // Already ordered desc, so first occurrence is the latest
      }

      // Filter inactive ones
      for (const [, cust] of lastOrderMap) {
        const lastOrderDate = new Date(cust.lastOrder);
        if (lastOrderDate < cutoffDate) {
          const diffMs = now.getTime() - lastOrderDate.getTime();
          const daysInactive = Math.floor(diffMs / (1000 * 60 * 60 * 24));
          inactiveCustomers.push({
            name: cust.name,
            phone: cust.phone,
            email: cust.email,
            lastOrderDate: cust.lastOrder,
            daysInactive,
            source: 'loja_integrada',
            liCustomerId: cust.liId,
          });
        }
      }
    }
  } else if (storeType === 'bling') {
    const orders = (await fetchAllRows<BlingOrderRow>(
      supabase
        .from('bling_orders')
        .select('cliente_nome, cliente_telefone, cliente_email, data_criacao, situacao_nome')
        .eq('integration_id', integrationId)
        .gte('data_criacao', activatedAt)
        .order('data_criacao', { ascending: false })
        .order('id') // desempate: o Bling grava só o dia (469 pedidos, 111 datas)
    )).filter((o) => !/cancel|devolvid|estorn/i.test(String(o.situacao_nome ?? '')));

    if (orders.length > 0) {
      const customerMap = new Map<string, { name: string; phone: string | null; email: string | null; lastOrder: string }>();

      for (const o of orders) {
        const key = customerKey(o.cliente_telefone, o.cliente_email);
        if (!key) continue;

        if (!customerMap.has(key)) {
          customerMap.set(key, {
            name: o.cliente_nome || 'Cliente',
            phone: o.cliente_telefone,
            email: o.cliente_email,
            lastOrder: o.data_criacao,
          });
        }
      }

      for (const [, cust] of customerMap) {
        const lastOrderDate = new Date(cust.lastOrder);
        if (lastOrderDate < cutoffDate) {
          const diffMs = now.getTime() - lastOrderDate.getTime();
          const daysInactive = Math.floor(diffMs / (1000 * 60 * 60 * 24));
          inactiveCustomers.push({
            name: cust.name,
            phone: cust.phone,
            email: cust.email,
            lastOrderDate: cust.lastOrder,
            daysInactive,
            source: 'bling',
          });
        }
      }
    }
  }

  return inactiveCustomers;
}
