/**
 * Leitura das métricas já agregadas no banco (migration 20261217000002): o cálculo não baixa mais
 * pedidos, itens nem raw_json (antes passava do limite de ~3 s de CPU do runtime).
 */
import type { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.4'

export interface CustomerMetricRow {
  customer_id: string
  customer_name: string | null
  customer_email: string | null
  customer_phone: string | null
  customer_doc: string | null
  first_order_at: string
  second_order_at: string | null
  last_order_at: string
  orders_all: number
  revenue_all: number
  orders_window: number
  revenue_window: number
  /** null = a origem não informa cupom (Bling). */
  coupon_orders_window: number | null
  avg_interval_days: number | null
  stddev_interval_days: number | null
}

export interface CategoryMetricRow {
  customer_id: string
  category_id: string | null
  category_name: string | null
  last_order_at: string
  orders_all: number
  revenue_all: number
  orders_window: number
  revenue_window: number
}

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null)
const num = (v: unknown): number => (v === null || v === undefined || v === '' ? 0 : Number(v) || 0)
const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v))

function rec(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' ? v as Record<string, unknown> : {}
}

export function toCustomerMetric(v: unknown): CustomerMetricRow | null {
  const r = rec(v)
  const id = str(r.customer_id)
  const first = str(r.first_order_at)
  const last = str(r.last_order_at)
  if (!id || !first || !last) return null
  return {
    customer_id: id,
    customer_name: str(r.customer_name), customer_email: str(r.customer_email),
    customer_phone: str(r.customer_phone), customer_doc: str(r.customer_doc),
    first_order_at: first, second_order_at: str(r.second_order_at), last_order_at: last,
    orders_all: num(r.orders_all), revenue_all: num(r.revenue_all),
    orders_window: num(r.orders_window), revenue_window: num(r.revenue_window),
    coupon_orders_window: numOrNull(r.coupon_orders_window),
    avg_interval_days: numOrNull(r.avg_interval_days), stddev_interval_days: numOrNull(r.stddev_interval_days),
  }
}

export function toCategoryMetric(v: unknown): CategoryMetricRow | null {
  const r = rec(v)
  const id = str(r.customer_id)
  const last = str(r.last_order_at)
  if (!id || !last) return null
  return {
    customer_id: id, category_id: r.category_id == null ? null : String(r.category_id),
    category_name: str(r.category_name), last_order_at: last,
    orders_all: num(r.orders_all), revenue_all: num(r.revenue_all),
    orders_window: num(r.orders_window), revenue_window: num(r.revenue_window),
  }
}

const PAGE = 1000 // o PostgREST devolve no máximo 1.000 linhas por chamada

/** 1 linha por cliente com venda, em páginas por cursor (customer_id). */
export async function fetchCustomerMetrics(
  supabase: SupabaseClient, integrationId: string, windowStartIso: string,
): Promise<CustomerMetricRow[]> {
  const out: CustomerMetricRow[] = []
  let after: string | null = null
  for (let guard = 0; guard < 500; guard++) {
    const { data, error } = await supabase.rpc('rfm_customer_metrics', {
      p_integration_id: integrationId, p_window_start: windowStartIso, p_after: after, p_limit: PAGE,
    })
    if (error) throw new Error(`rfm_customer_metrics: ${error.message}`)
    const rows = Array.isArray(data) ? data : []
    for (const r of rows) {
      const m = toCustomerMetric(r)
      if (m) out.push(m)
    }
    if (rows.length < PAGE) break
    after = str(rec(rows[rows.length - 1]).customer_id)
    if (!after) break
  }
  return out
}

/** Métricas por cliente+categoria (um jsonb só, sem paginar). */
export async function fetchCategoryMetrics(
  supabase: SupabaseClient, integrationId: string, windowStartIso: string,
): Promise<CategoryMetricRow[]> {
  const { data, error } = await supabase.rpc('rfm_category_metrics', {
    p_integration_id: integrationId, p_window_start: windowStartIso,
  })
  if (error) throw new Error(`rfm_category_metrics: ${error.message}`)
  const out: CategoryMetricRow[] = []
  for (const r of Array.isArray(data) ? data : []) {
    const m = toCategoryMetric(r)
    if (m) out.push(m)
  }
  return out
}

/**
 * Nome legível da categoria da Loja Integrada. Algumas lojas usam códigos no nome para ordenar o menu
 * (Use Chronic: "23131", "000", "003"); nesse caso o nome vem do endereço da categoria
 * (".../camisetas-streetwear-chronic" -> "Camisetas Streetwear Chronic"). Se o endereço também for
 * só código (".../08"), sai "Categoria sem nome (08)" para o lojista saber qual renomear.
 */
export function liCategoryName(nome: unknown, url: unknown): string | null {
  const raw = typeof nome === 'string' ? nome.trim() : ''
  if (raw && !/^[\d\s.\-_]+$/.test(raw)) return raw
  const slug = typeof url === 'string' ? (url.split('?')[0].replace(/\/+$/, '').split('/').pop() ?? '') : ''
  const words = slug.split('-').filter(Boolean)
  if (words.length === 0) return raw || null
  if (words.every((w) => /^\d+$/.test(w))) return `Categoria sem nome (${slug})`
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

/** Nomes das categorias da Loja Integrada (`id` -> nome); falha silenciosa: sem nome vale `cat_<id>`. */
export async function fetchLiCategoryNames(
  supabase: SupabaseClient,
  integrationId: string,
  log: { warn: (msg: string, ...a: unknown[]) => void },
): Promise<Map<string, string>> {
  const names = new Map<string, string>()
  try {
    const { data } = await supabase.from('integrations').select('api_key').eq('id', integrationId).maybeSingle()
    const apiKey = rec(data).api_key
    const token = typeof apiKey === 'string' ? apiKey.trim().replace(/^Basic\s+/i, '') : ''
    if (!token) return names
    for (let offset = 0; offset < 1000; offset += 100) {
      const res = await fetch(`https://api.awsli.com.br/v1/categoria?limit=100&offset=${offset}`, {
        headers: { Authorization: `Basic ${token}` },
      })
      if (!res.ok) { log.warn(`[RFM] categorias da loja: HTTP ${res.status}`); break }
      const body = rec(await res.json())
      const objects = Array.isArray(body.objects) ? body.objects : []
      for (const o of objects) {
        const c = rec(o)
        const name = liCategoryName(c.nome, c.url)
        if (c.id && name) names.set(String(c.id), name)
      }
      if (!rec(body.meta).next) break
    }
  } catch (e) {
    log.warn('[RFM] categorias da loja indisponíveis:', e)
  }
  return names
}
