import { Item, Line, Invoice, Move, Category } from './data'

export const START = '2026-11-25', END = '2027-12-31'
const pad = (n: number) => String(n).padStart(2, '0')
export const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const today = () => iso(new Date())
export const addDays = (s: string, n: number) => { const [y, m, d] = s.split('-').map(Number); return iso(new Date(y, m - 1, d + n)) }
export const dayName = (s: string) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'short' }) }
export const N = (v: any) => { const x = parseFloat(v); return isFinite(x) ? x : 0 }
export const f0 = (v: any) => Math.round(N(v)).toLocaleString('en-US')
export const f2 = (v: any) => N(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const dash = (v: any) => (N(v) === 0 ? '–' : f0(v))

const DEFAULT_KW: [string, string][] = [['Alpenliebe', 'Alpenliebe'], ['Juzt Jelly', 'Alpenliebe'], ['Mentos', 'Mentos'], ['Marbles', 'Marbles'],
  ['Center Fresh', 'Center Fresh'], ['Center Fruit', 'Center Fruit'], ['Center Shock', 'Center Shock'], ['Chupa Chups', 'Chupa Chups'],
  ['Lollipop', 'Chupa Chups'], ['Big Babol', 'Big Babol'], ['Happydent', 'Happydent']]
export const PACKS = ['Jar', 'Pouch', 'Display', 'Box', 'Hanger']

export function autoCategory(desc: string, cats: Category[]) {
  const kw: [string, string][] = [...DEFAULT_KW]
  for (const c of cats) for (const k of c.keywords || []) kw.push([k, c.name])
  let out = ''
  const d = (desc || '').toLowerCase()
  for (const [k, c] of kw) if (k && d.includes(k.toLowerCase())) out = c
  return out || 'Other'
}
export function autoPack(desc: string) { let p = ''; for (const k of PACKS) if ((desc || '').toLowerCase().includes(k.toLowerCase())) p = k; return p }

export type Mov = { rec: number; out: number; in: number; dmg: number; exp: number; sbad: number; adj: number }
export const zeroMov = (): Mov => ({ rec: 0, out: 0, in: 0, dmg: 0, exp: 0, sbad: 0, adj: 0 })
export const net = (m: Mov) => m.rec - m.out + m.in - m.dmg - m.exp + m.adj

export type Index = { mv: Record<string, Record<string, Mov>>; uc: Record<string, number>; byCode: Record<string, Item> }

export function buildIndex(items: Item[], invoices: Invoice[], lines: Line[], moves: Iterable<Move>): Index {
  const byCode: Record<string, Item> = Object.fromEntries(items.map(i => [i.code, i]))
  const del: Record<string, string> = Object.fromEntries(invoices.map(i => [i.invoice_no, i.delivery_date]))
  const mv: Index['mv'] = {}, uc: Record<string, number> = {}, last: Record<string, string> = {}
  const add = (c: string, d: string, k: keyof Mov, v: number) => { if (!v || !d) return; (mv[c] ??= {}); (mv[c][d] ??= zeroMov()); mv[c][d][k] += v }
  for (const l of lines) {
    const con = N(byCode[l.item_code]?.case_con), d = del[l.invoice_no]
    add(l.item_code, d, 'rec', Math.round(N(l.qty_cases) * con))
    if (con && N(l.case_price) && d && (!last[l.item_code] || d >= last[l.item_code])) { last[l.item_code] = d; uc[l.item_code] = N(l.case_price) / con }
  }
  for (const m of moves) {
    add(m.item_code, m.move_date, 'out', N(m.qty_out)); add(m.item_code, m.move_date, 'in', N(m.qty_in))
    add(m.item_code, m.move_date, 'dmg', N(m.damaged)); add(m.item_code, m.move_date, 'exp', N(m.expired))
    add(m.item_code, m.move_date, 'sbad', N(m.shop_damaged) + N(m.shop_expired)); add(m.item_code, m.move_date, 'adj', N(m.adjust))
  }
  return { mv, uc, byCode }
}
export function stockAt(ix: Index, code: string, d: string, inclusive = true) {
  let s = N(ix.byCode[code]?.opening_stock); const m = ix.mv[code]
  if (m) for (const k in m) if (inclusive ? k <= d : k < d) s += net(m[k])
  return s
}
export const dayMov = (ix: Index, code: string, d: string) => ix.mv[code]?.[d] || zeroMov()
export type Status = 'OK' | 'LOW' | 'OUT OF STOCK'
export const statusOf = (it: Item, s: number): Status => (s <= 0 ? 'OUT OF STOCK' : s <= N(it.min_level) ? 'LOW' : 'OK')

export function sortItems(items: Item[], cats: Category[], includeInactive = false) {
  const order = cats.map(c => c.name)
  const cat = (i: Item) => i.category || 'Other'
  return items.filter(i => includeInactive || i.active !== false).sort((a, b) => {
    const ca = order.indexOf(cat(a)), cb = order.indexOf(cat(b))
    return (ca < 0 ? 99 : ca) - (cb < 0 ? 99 : cb) || a.short_name.localeCompare(b.short_name)
  })
}
export function invoiceTotals(inv: Invoice, lines: Line[], byCode: Record<string, Item>) {
  let amt = 0, cases = 0, units = 0
  for (const l of lines) { amt += Math.round(N(l.qty_cases) * N(l.case_price) * 100) / 100; cases += N(l.qty_cases); units += Math.round(N(l.qty_cases) * N(byCode[l.item_code]?.case_con)) }
  const netv = N(inv.sub_total) - N(inv.cash_discount) - N(inv.discount)
  return { amt, cases, units, netv, ok: Math.abs(amt - N(inv.sub_total)) < 1 }
}
