import { isSaleStatus } from "../_shared/order-status.ts"
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'
type ServiceClient = SupabaseClient;
import { requireUserOrInternalAuth } from "../_shared/auth-guard.ts"
import { requireResource } from "../_shared/resource-guard.ts"
import { getRestrictedCorsHeaders } from "../_shared/cors.ts";
import { getCorrelationId, createLogger } from "../_shared/correlation.ts";
import { scoreRecency, scoreFrequency, scoreMonetary, determineSegment, determineChurnRisk, predictRepurchase } from './rfm-scoring.ts'
import { runRfmBackground } from './rfm-background.ts'
import { loadExistingState, recordHistory } from './rfm-history.ts'
import type { CustomerMetrics } from './rfm-background.ts'
import { brtDate } from "../_shared/brt.ts"

declare const EdgeRuntime: { waitUntil: (promise: Promise<unknown>) => void } | undefined

Deno.serve(async (req) => {
  const corsHeaders = getRestrictedCorsHeaders(req);
  const cid = getCorrelationId(req);
  const log = createLogger("rfm-calculator", cid);
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders })

  try {
    const authResult = await requireUserOrInternalAuth(req)

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
      { db: { schema: 'public' }, global: { headers: { 'x-statement-timeout': '120000' } } }
    )

    const { integration_id, source_type } = await req.json()
    if (!integration_id || !source_type) {
      return new Response(JSON.stringify({ error: 'integration_id and source_type required' }), { status: 400, headers: corsHeaders })
    }

    let tenantId: string

    if (authResult.isInternal) {
      const { data: intData } = await supabaseAdmin
        .from('integrations')
        .select('tenant_id')
        .eq('id', integration_id)
        .single()
      if (!intData?.tenant_id) {
        return new Response(JSON.stringify({ error: 'Integration not found' }), { status: 404, headers: corsHeaders })
      }
      tenantId = intData.tenant_id
    } else {
      tenantId = authResult.tenantId!
      await requireResource(supabaseAdmin, "integrations", integration_id, tenantId, req)
    }

    const now = new Date()
    const referenceDate = brtDate(now)

    async function fetchAllRows<T = Record<string, unknown>>(
      table: string,
      query: (from: ReturnType<typeof supabaseAdmin.from>) => { range: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }> },
      pageSize = 1000
    ): Promise<T[]> {
      const allRows: T[] = []
      let offset = 0
      while (true) {
        const builder = query(supabaseAdmin.from(table))
        const { data, error } = await builder.range(offset, offset + pageSize - 1)
        if (error) throw error
        if (!data || data.length === 0) break
        allRows.push(...data)
        if (data.length < pageSize) break
        offset += pageSize
      }
      return allRows
    }

    const customerMetrics: CustomerMetrics[] = []
    let cachedLiOrders: Record<string, unknown>[] | null = null
    let cachedBlingPaidOrders: Record<string, unknown>[] | null = null

    if (source_type === 'loja_integrada') {
      // venda = tudo que não é cancelado/devolvido/aguardando (_shared/order-status.ts)
      const allLiOrders = await fetchAllRows<Record<string, unknown> & { customer_id: string | null }>('li_orders', (from) =>
        from.select('id, customer_id, totals_json, status_name, created_at_remote, raw_json')
          .eq('integration_id', integration_id).eq('tenant_id', tenantId)
          .order('id') // paginação sem ordem pode pular ou repetir pedidos (a sincronização grava enquanto lemos)
      )
      const orders = allLiOrders.filter((o: Record<string, unknown>) => isSaleStatus(o.status_name as string | null))
      cachedLiOrders = orders

      log.info(`[RFM] LI orders fetched: ${orders.length} (all-time)`)

      const customerByUuid = new Map<string, unknown>()
      const customerByLiId = new Map<string, unknown>()
      for (const order of orders) {
        if (order.customer_id && !customerByUuid.has(order.customer_id)) {
          const c = (order.raw_json as Record<string, unknown>)?.cliente as Record<string, unknown>
          customerByUuid.set(order.customer_id, c ? { name: c.nome || null, email: c.email || null, phone: c.telefone_celular || c.telefone_principal || null, doc: c.cpf || c.cnpj || null } : null)
        }
        const rawCliente = (order.raw_json as Record<string, unknown>)?.cliente as Record<string, unknown>
        if (rawCliente?.id) {
          const liId = String(Math.round(Number(rawCliente.id)))
          if (!customerByLiId.has(liId)) {
            customerByLiId.set(liId, { name: rawCliente.nome || null, email: rawCliente.email || null, phone: rawCliente.telefone_celular || rawCliente.telefone_principal || null, doc: rawCliente.cpf || rawCliente.cnpj || null })
          }
        }
      }

      log.info(`[RFM] Customer data extracted from ${orders.length} orders (no separate customer fetch)`)

      const grouped = new Map<string, { orders: Record<string, unknown>[], customer: Record<string, unknown> | null }>()
      for (const order of orders) {
        let customerKey: string | null = null
        let customerData: Record<string, unknown> | null = null

        if (order.customer_id) {
          customerKey = order.customer_id
          customerData = (customerByUuid.get(order.customer_id) as Record<string, unknown>) || null
        }

        const rawJson = order.raw_json as Record<string, unknown> | null
        const rawCliente = rawJson?.cliente as Record<string, unknown> | null
        if (!customerKey && rawCliente?.id) {
          const liClienteId = String(Math.round(Number(rawCliente.id)))
          customerKey = `li_${liClienteId}`
          customerData = (customerByLiId.get(liClienteId) as Record<string, unknown>) || {
            name: rawCliente.nome || null, email: rawCliente.email || null,
            phone: rawCliente.telefone_celular || rawCliente.telefone_principal || null,
            doc: rawCliente.cpf || rawCliente.cnpj || null,
          }
        }

        if (!customerKey) continue
        if (!grouped.has(customerKey)) grouped.set(customerKey, { orders: [], customer: customerData })
        grouped.get(customerKey)!.orders.push(order)
      }

      log.info(`[RFM] Unique customers found: ${grouped.size}`)

      for (const [custId, { orders: custOrders, customer }] of grouped) {
        const totalRevenue = custOrders.reduce((sum, o) => {
          const totals = o.totals_json as Record<string, unknown>
          const total = totals?.valor_total || totals?.total || 0
          return sum + Number(total)
        }, 0)
        const dates = custOrders.map(o => o.created_at_remote as string).filter(Boolean).sort()
        customerMetrics.push({
          customer_id: custId,
          customer_name: (customer?.name || customer?.nome) as string | null || null,
          customer_email: (customer?.email as string) || null,
          customer_phone: (customer?.phone as string) || null,
          customer_doc: (customer?.doc as string) || null,
          last_order_date: dates[dates.length - 1],
          orders_count: custOrders.length,
          revenue_total: totalRevenue,
          order_dates: dates,
        })
      }
    } else if (source_type === 'bling') {
      const orders = await fetchAllRows('bling_orders', (from) =>
        from.select('id, cliente_id, cliente_nome, cliente_email, cliente_telefone, cliente_cpf_cnpj, valor_total, situacao_nome, data_criacao')
          .eq('integration_id', integration_id).eq('tenant_id', tenantId)
          .order('id')
      )

      const paidKeywords = ['pago', 'faturado', 'enviado', 'entregue', 'atendido', 'completo']
      const paidOrders = orders.filter(o => {
        const status = ((o.situacao_nome || '') as string).toLowerCase()
        return paidKeywords.some(k => status.includes(k))
      })
      cachedBlingPaidOrders = paidOrders

      const grouped = new Map<string, Record<string, unknown>[]>()
      for (const order of paidOrders) {
        const key = String(order.cliente_id || 'unknown')
        if (key === 'unknown') continue
        if (!grouped.has(key)) grouped.set(key, [])
        grouped.get(key)!.push(order)
      }

      for (const [custId, custOrders] of grouped) {
        const first = custOrders[0]
        const totalRevenue = custOrders.reduce((sum, o) => sum + Number(o.valor_total || 0), 0)
        const dates = custOrders.map(o => o.data_criacao as string).filter(Boolean).sort()
        customerMetrics.push({
          customer_id: custId,
          customer_name: (first.cliente_nome as string) || null,
          customer_email: (first.cliente_email as string) || null,
          customer_phone: (first.cliente_telefone as string) || null,
          customer_doc: (first.cliente_cpf_cnpj as string) || null,
          last_order_date: dates[dates.length - 1],
          orders_count: custOrders.length,
          revenue_total: totalRevenue,
          order_dates: dates,
        })
      }
    } else {
      return new Response(JSON.stringify({ error: 'Invalid source_type' }), { status: 400, headers: corsHeaders })
    }

    if (customerMetrics.length === 0) {
      return new Response(JSON.stringify({ success: true, total_processed: 0, segments: {}, message: 'Nenhum cliente com pedidos pagos encontrado nos últimos 12 meses' }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })
    }

    const records = customerMetrics.map((c) => {
      const lastDate = new Date(c.last_order_date)
      const recencyDays = Math.floor((now.getTime() - lastDate.getTime()) / (1000 * 60 * 60 * 24))
      const r = scoreRecency(recencyDays)
      const f = scoreFrequency(c.orders_count)
      const m = scoreMonetary(c.revenue_total)
      const aov = c.orders_count > 0 ? c.revenue_total / c.orders_count : 0

      let avgInterval: number | null = null
      let stdDevInterval: number | null = null
      const intervals: number[] = []
      if (c.order_dates.length > 1) {
        const sortedDates = c.order_dates.map(d => new Date(d).getTime()).sort((a, b) => a - b)
        for (let j = 1; j < sortedDates.length; j++) {
          intervals.push((sortedDates[j] - sortedDates[j-1]) / (1000 * 60 * 60 * 24))
        }
        avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length
        if (intervals.length > 1) {
          const variance = intervals.reduce((sum, v) => sum + Math.pow(v - avgInterval!, 2), 0) / intervals.length
          stdDevInterval = Math.sqrt(variance)
        }
      }

      const segment = determineSegment(r, f, m)
      const churnRisk = determineChurnRisk(recencyDays, avgInterval)

      const firstPurchaseDate = c.order_dates[0]?.slice(0, 10) ?? null
      let ltv_predicted_12m = 0
      if (firstPurchaseDate) {
        const tenureMonths = Math.max(1, (now.getTime() - new Date(firstPurchaseDate).getTime()) / (1000 * 60 * 60 * 24 * 30))
        ltv_predicted_12m = Math.round((c.revenue_total / tenureMonths) * 12 * 100) / 100
      }
      const churn_probability = Math.round(
        Math.min(1, avgInterval && avgInterval > 0 ? recencyDays / (avgInterval * 2.5) : recencyDays / 180) * 100
      ) / 100

      const prediction = c.last_order_date && avgInterval
        ? predictRepurchase(new Date(c.last_order_date), recencyDays, avgInterval, stdDevInterval, now)
        : predictRepurchase(now, 0, 0, null, now)
      const {
        predicted_next_purchase_date, purchase_probability_7d, purchase_probability_15d,
        purchase_probability_30d, ideal_offer_window_start, ideal_offer_window_end,
      } = prediction

      return {
        tenant_id: tenantId, integration_id, source_type,
        customer_id: c.customer_id, customer_name: c.customer_name, customer_email: c.customer_email,
        customer_phone: c.customer_phone, customer_doc: c.customer_doc,
        last_order_date: c.last_order_date, recency_days: recencyDays, orders_count: c.orders_count,
        revenue_total: c.revenue_total, aov: Math.round(aov * 100) / 100,
        avg_order_interval_days: avgInterval ? Math.round(avgInterval * 100) / 100 : null,
        r_score: r, f_score: f, m_score: m, rfm_score: `${r}${f}${m}`,
        segment_name: segment.name, segment_action: segment.action, churn_risk: churnRisk,
        first_purchase_date: firstPurchaseDate, ltv_predicted_12m, churn_probability,
        predicted_next_purchase_date, purchase_probability_7d, purchase_probability_15d,
        purchase_probability_30d, ideal_offer_window_start, ideal_offer_window_end,
        reference_date: referenceDate, updated_at: new Date().toISOString(),
      }
    })

    // Situação atual guardada: base para detectar mudança de segmento e para desfazer em caso de falha
    const before = await loadExistingState(supabaseAdmin, integration_id)

    // Upsert no lugar (1 linha por cliente; o id fica estável e os públicos continuam apontando certo)
    log.info(`[RFM] Upsert de ${records.length} clientes...`)
    const batchSize = 500
    try {
      for (let i = 0; i < records.length; i += batchSize) {
        const batch = records.slice(i, i + batchSize)
        // pool de conexões do banco pode estar cheio por alguns segundos (PGRST003): tenta de novo antes de desistir
        let upsertErr: unknown = null
        for (let attempt = 1; attempt <= 4; attempt++) {
          const res = await supabaseAdmin.from('customer_rfm_snapshots').upsert(batch, { onConflict: 'integration_id,customer_id' })
          upsertErr = res.error
          if (!upsertErr) break
          log.warn(`[RFM] Upsert lote ${i} falhou (tentativa ${attempt}/4):`, upsertErr)
          await new Promise((r) => setTimeout(r, attempt * 2000))
        }
        if (upsertErr) { log.error(`[RFM] Erro no upsert do lote ${i}:`, upsertErr); throw upsertErr }
      }
      // quem deixou de qualificar (sem pedido válido) sai da tabela atual
      const { error: staleErr } = await supabaseAdmin.from('customer_rfm_snapshots').delete().eq('integration_id', integration_id).lt('reference_date', referenceDate)
      if (staleErr) log.error('[RFM] Erro ao remover clientes antigos:', staleErr)
    } catch (err) {
      // as telas leem a data mais recente: devolve as linhas já gravadas hoje para a data anterior (ou remove, se for a 1ª vez)
      log.warn('[RFM] Falha na gravação: revertendo a data das linhas gravadas hoje')
      try {
        if (before.prevDate && before.prevDate !== referenceDate) {
          await supabaseAdmin.from('customer_rfm_snapshots').update({ reference_date: before.prevDate }).eq('integration_id', integration_id).eq('reference_date', referenceDate)
        } else if (!before.prevDate) {
          await supabaseAdmin.from('customer_rfm_snapshots').delete().eq('integration_id', integration_id).eq('reference_date', referenceDate)
        }
      } catch (_) { /* melhor esforço */ }
      throw err
    }

    log.info(`[RFM] ${records.length} clientes gravados`)

    try {
      await recordHistory(supabaseAdmin, { tenantId, integrationId: integration_id, referenceDate, records: records as never, before, log })
    } catch (histErr) {
      log.error('[RFM] Histórico (não fatal):', histErr)
    }

    const segmentSummary: Record<string, number> = {}
    for (const r of records) {
      segmentSummary[r.segment_name] = (segmentSummary[r.segment_name] || 0) + 1
    }

    const backgroundWork = () => runRfmBackground({
      supabase: supabaseAdmin, integration_id, source_type, tenantId, referenceDate,
      records, segmentSummary, now, customerMetrics, cachedLiOrders, cachedBlingPaidOrders, log,
    })

    if (typeof EdgeRuntime !== 'undefined' && EdgeRuntime.waitUntil) {
      EdgeRuntime.waitUntil(backgroundWork())
    } else {
      backgroundWork().catch(err => log.error('[RFM] Background error:', err))
    }

    return new Response(JSON.stringify({ success: true, total_processed: records.length, segments: segmentSummary, reference_date: referenceDate }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

  } catch (err) {
    if (err instanceof Response) return err;
    log.error('RFM Calculator error:', err)
    return new Response(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }), { status: 500, headers: corsHeaders })
  }
})
