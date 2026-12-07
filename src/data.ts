// Data layer: Supabase (online) + IndexedDB (offline cache + outbox for day entries)
import { createClient } from '@supabase/supabase-js'
import Dexie, { Table } from 'dexie'
import { useSyncExternalStore } from 'react'

export const SUPABASE_URL = 'https://ybohipzxzijxdyuewfnl.supabase.co'
export const SUPABASE_KEY = 'sb_publishable_LFa1AOom_tiEpnkf9txyjw_wBDiahF8' // public key; data is protected by login + RLS
export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true } })

export type Item = { code: string; description: string; short_name: string; category: string | null; pack: string | null
  case_con: number; opening_stock: number; min_level: number; active: boolean; note: string | null }
export type Route = { name: string; sort_order: number; active: boolean }
export type Category = { name: string; sort_order: number; keywords: string[] }
export type Invoice = { invoice_no: string; invoice_date: string | null; delivery_date: string; payment_term: string | null
  sub_total: number; cash_discount: number; discount: number; cheque_no: string | null; cheque_value: number | null; note: string | null }
export type Line = { id?: number; invoice_no: string; item_code: string; mfg_date: string | null; batch_no: string | null
  qty_cases: number; case_price: number; expiry_date: string | null }
export type Move = { move_date: string; route: string; item_code: string; qty_out: number; qty_in: number; damaged: number
  expired: number; shop_damaged: number; shop_expired: number; adjust: number; ref_no: string | null; note: string | null; _v?: number }

export const MOVE_NUM = ['qty_out', 'qty_in', 'damaged', 'expired', 'shop_damaged', 'shop_expired', 'adjust'] as const
export const moveKey = (m: { move_date: string; route: string; item_code: string }) => `${m.move_date}|${m.route}|${m.item_code}`
export const emptyMove = (move_date: string, route: string, item_code: string): Move =>
  ({ move_date, route, item_code, qty_out: 0, qty_in: 0, damaged: 0, expired: 0, shop_damaged: 0, shop_expired: 0, adjust: 0, ref_no: null, note: null })

class LocalDB extends Dexie {
  cache!: Table<{ k: string; v: any }, string>
  outbox!: Table<Move & { k: string }, string>
  constructor() { super('mds-pvm-stock'); this.version(1).stores({ cache: 'k', outbox: 'k' }) }
}
const ldb = new LocalDB()

// ------------------------------------------------------------------ store
export type State = {
  ready: boolean; items: Item[]; routes: Route[]; categories: Category[]; invoices: Invoice[]; lines: Line[]
  moves: Map<string, Move>; outbox: Map<string, Move>; online: boolean; syncing: boolean; lastSync: string | null; error: string | null; ver: number
}
let S: State = { ready: false, items: [], routes: [], categories: [], invoices: [], lines: [], moves: new Map(), outbox: new Map(),
  online: navigator.onLine, syncing: false, lastSync: null, error: null, ver: 0 }
const subs = new Set<() => void>()
const emit = () => { S = { ...S, ver: S.ver + 1 }; subs.forEach(f => f()) }
export const useStore = () => useSyncExternalStore(f => { subs.add(f); return () => subs.delete(f) }, () => S)
export const getState = () => S

export async function loadLocal() {
  const rows = await ldb.cache.toArray()
  const c: any = Object.fromEntries(rows.map(r => [r.k, r.v]))
  const ob = await ldb.outbox.toArray()
  S.items = c.items || []; S.routes = c.routes || []; S.categories = c.categories || []
  S.invoices = c.invoices || []; S.lines = c.lines || []
  S.moves = new Map((c.moves || []).map((m: Move) => [moveKey(m), m]))
  S.outbox = new Map(ob.map(m => [m.k, m]))
  S.lastSync = c.lastSync || null
  S.ready = rows.length > 0
  emit()
}

async function fetchAll<T>(table: string, order: string): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from(table).select('*').order(order).range(from, from + 999)
    if (error) throw error
    out.push(...(data as T[]))
    if (!data || data.length < 1000) break
  }
  return out
}

export async function refresh() {
  try {
    const [items, routes, categories, invoices, lines, moves] = await Promise.all([
      fetchAll<Item>('items', 'code'), fetchAll<Route>('routes', 'sort_order'), fetchAll<Category>('categories', 'sort_order'),
      fetchAll<Invoice>('company_invoices', 'delivery_date'), fetchAll<Line>('invoice_lines', 'id'), fetchAll<Move>('stock_moves', 'move_date')])
    S.items = items.map(i => ({ ...i, case_con: +i.case_con, opening_stock: +i.opening_stock, min_level: +i.min_level }))
    S.routes = routes; S.categories = categories
    S.invoices = invoices.map(i => ({ ...i, sub_total: +i.sub_total, cash_discount: +i.cash_discount, discount: +i.discount }))
    S.lines = lines.map(l => ({ ...l, qty_cases: +l.qty_cases, case_price: +l.case_price }))
    S.moves = new Map(moves.map(m => [moveKey(m), m]))
    S.lastSync = new Date().toISOString(); S.online = true; S.ready = true; S.error = null
    await ldb.cache.bulkPut([{ k: 'items', v: S.items }, { k: 'routes', v: routes }, { k: 'categories', v: categories },
      { k: 'invoices', v: S.invoices }, { k: 'lines', v: S.lines }, { k: 'moves', v: moves }, { k: 'lastSync', v: S.lastSync }])
    emit()
  } catch (e: any) {
    if (isNetErr(e)) S.online = false; else S.error = e?.message || String(e)
    emit()
  }
}
const isNetErr = (e: any) => !navigator.onLine || /fetch|network|Failed to fetch|Load failed/i.test(String(e?.message || e))

// ------------------------------------------------------------------ day entries (offline-safe)
export async function editMove(base: Move, field: keyof Move, value: any) {
  const k = moveKey(base)
  const cur = S.outbox.get(k) || S.moves.get(k) || base
  const next: Move = { ...cur, [field]: value, _v: (cur._v || 0) + 1 }
  S.outbox = new Map(S.outbox).set(k, next)
  emit()
  await ldb.outbox.put({ ...next, k })
  scheduleSync()
}
let t: any = null
export function scheduleSync(ms = 1200) { clearTimeout(t); t = setTimeout(syncOutbox, ms) }
export async function syncOutbox() {
  if (S.syncing || !S.outbox.size) return
  S.syncing = true; emit()
  const batch = [...S.outbox.entries()]
  const rows = batch.map(([, m]) => {
    const r: any = { move_date: m.move_date, route: m.route, item_code: m.item_code, ref_no: m.ref_no || null, note: m.note || null }
    for (const f of MOVE_NUM) r[f] = Math.max(f === 'adjust' ? -1e9 : 0, Math.round(+m[f] || 0))
    return r
  })
  const { error } = await sb.from('stock_moves').upsert(rows, { onConflict: 'move_date,route,item_code' })
  if (error) {
    if (isNetErr(error)) S.online = false; else S.error = 'Save error: ' + error.message
    S.syncing = false; emit(); scheduleSync(S.online ? 5000 : 30000); return
  }
  const ob = new Map(S.outbox), mv = new Map(S.moves)
  for (const [k, m] of batch) { mv.set(k, { ...m, _v: undefined }); if (ob.get(k)?._v === m._v) { ob.delete(k); await ldb.outbox.delete(k) } }
  S.outbox = ob; S.moves = mv; S.online = true; S.error = null; S.syncing = false
  await ldb.cache.put({ k: 'moves', v: [...mv.values()] })
  emit()
  if (S.outbox.size) scheduleSync(500)
}
export const allMoves = (): Map<string, Move> => { const m = new Map(S.moves); S.outbox.forEach((v, k) => m.set(k, v)); return m }

window.addEventListener('online', () => { S.online = true; emit(); syncOutbox(); refresh() })
window.addEventListener('offline', () => { S.online = false; emit() })
setInterval(() => { if (S.outbox.size) syncOutbox() }, 30000)
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) { syncOutbox().then(refresh) } })

// ------------------------------------------------------------------ online-only saves
export async function saveItem(it: Item) {
  const { error } = await sb.from('items').upsert(it); if (error) throw error; await refresh()
}
export async function saveInvoice(inv: Invoice, lines: Line[], isNew: boolean) {
  if (isNew) { const { data } = await sb.from('company_invoices').select('invoice_no').eq('invoice_no', inv.invoice_no); if (data?.length) throw new Error('Me Invoice No eka dan thiyenawa.') }
  const { error } = await sb.from('company_invoices').upsert(inv); if (error) throw error
  const d = await sb.from('invoice_lines').delete().eq('invoice_no', inv.invoice_no); if (d.error) throw d.error
  if (lines.length) { const { error: e2 } = await sb.from('invoice_lines').insert(lines.map(({ id, ...l }) => ({ ...l, invoice_no: inv.invoice_no }))); if (e2) throw e2 }
  await refresh()
}
export async function deleteInvoice(no: string) { const { error } = await sb.from('company_invoices').delete().eq('invoice_no', no); if (error) throw error; await refresh() }
export async function saveRoute(r: Route) { const { error } = await sb.from('routes').upsert(r); if (error) throw error; await refresh() }
export async function saveCategory(c: Category) { const { error } = await sb.from('categories').upsert(c); if (error) throw error; await refresh() }
