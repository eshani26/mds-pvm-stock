import { useEffect, useMemo, useState } from 'react'
import { sb, useStore, loadLocal, refresh, syncOutbox, editMove, allMoves, emptyMove, moveKey, Move, Item, Invoice, Line,
  saveItem, saveInvoice, deleteInvoice, saveRoute, saveCategory, getState, MOVE_NUM } from './data'
import { START, END, today, addDays, dayName, N, f0, f2, dash, buildIndex, stockAt, dayMov, statusOf, sortItems, invoiceTotals,
  autoCategory, autoPack, PACKS, net, zeroMov, Index } from './calc'

type View = 'day' | 'stock' | 'report' | 'card' | 'invoices' | 'items' | 'print'
const TABS: [View, string][] = [['day', 'Day page'], ['stock', 'Stock'], ['report', 'Daily report'], ['card', 'Stock card'],
  ['invoices', 'Company invoices'], ['items', 'Items'], ['print', 'Print / Excel']]
const LS = { get: (k: string, d: any) => { try { const v = localStorage.getItem('pvm.' + k); return v ? JSON.parse(v) : d } catch { return d } },
  set: (k: string, v: any) => { try { localStorage.setItem('pvm.' + k, JSON.stringify(v)) } catch {} } }

function useIndex() {
  const S = useStore()
  return useMemo(() => {
    const moves = allMoves()
    return { S, moves, ix: buildIndex(S.items, S.invoices, S.lines, moves.values()) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [S.ver])
}
const Tag = ({ s }: { s: string }) => <span className={'tag ' + (s === 'OK' ? 't-ok' : s === 'LOW' ? 't-low' : 't-out')}>{s}</span>
function DateBar({ value, onChange }: { value: string; onChange: (d: string) => void }) {
  return <div className="datebar">
    <button className="ghost" onClick={() => onChange(addDays(value, -1))} aria-label="Previous day">‹</button>
    <input type="date" value={value} min={START} max={END} onChange={e => e.target.value && onChange(e.target.value)} />
    <button className="ghost" onClick={() => onChange(addDays(value, 1))} aria-label="Next day">›</button>
    <button className={value === today() ? 'pri' : ''} onClick={() => onChange(today())}>Ada</button>
  </div>
}

// =============================================================== LOGIN
function Login() {
  const [email, setEmail] = useState(''), [pw, setPw] = useState(''), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const go = async (e: any) => {
    e.preventDefault(); setBusy(true); setErr('')
    const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password: pw })
    if (error) setErr(/Invalid/i.test(error.message) ? 'Email hari password hari waradi.' : error.message)
    setBusy(false)
  }
  return <div className="login"><form onSubmit={go} className="card">
    <div className="logo">PVM</div><h1>MDS PVM Stock</h1><p className="note">Perfetti Van Melle · Badulla territory</p>
    <label>Email<input type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
    <label>Password<input type="password" autoComplete="current-password" value={pw} onChange={e => setPw(e.target.value)} required /></label>
    {err && <p className="bad">{err}</p>}
    <button className="pri" disabled={busy}>{busy ? 'Login wenawa…' : 'Login'}</button>
  </form></div>
}

// =============================================================== APP SHELL
export default function App() {
  const [session, setSession] = useState<any>(undefined)
  const [view, setView] = useState<View>(() => (location.hash.slice(1) as View) || 'day')
  const S = useStore()
  useEffect(() => {
    sb.auth.getSession().then(({ data }) => setSession(data.session))
    const { data } = sb.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => data.subscription.unsubscribe()
  }, [])
  useEffect(() => { if (session) { loadLocal().then(() => syncOutbox()).then(refresh) } }, [session?.user?.id])
  useEffect(() => { const f = () => setView(((location.hash.slice(1) as View) || 'day')); addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  if (session === undefined) return <p className="msg">Loading…</p>
  if (!session) return <Login />
  const n = S.outbox.size
  const pill = S.error ? '⚠ ' + S.error : !S.online ? (n ? `Offline · ${n} entries phone eke` : 'Offline') : S.syncing ? 'Sync wenawa…' : n ? `${n} sync wenna thiyenawa` : '✓ Saved'
  return <>
    <header className="top no-print">
      <div className="bar"><div className="brand">MDS PVM Stock<small>{session.user.email}</small></div>
        <span className={'pill' + (S.error || !S.online || n ? ' warn' : '')} title={S.lastSync ? 'Last sync ' + new Date(S.lastSync).toLocaleString() : ''}>{pill}</span>
        <button className="out" onClick={() => { if (!n || confirm('Sync wenna nathi entries thiyenawa. Logout wennada?')) sb.auth.signOut() }}>Logout</button></div>
      <nav className="tabs">{TABS.map(([k, t]) => <a key={k} href={'#' + k} className={view === k ? 'on' : ''}>{t}</a>)}</nav>
    </header>
    <main>
      {!S.ready ? <p className="msg">{S.online ? 'Data load wenawa…' : 'Mulinma ekaparak signal thiyena thanaka open karanna (data download wenna).'}</p> :
        view === 'stock' ? <StockView /> : view === 'report' ? <ReportView /> : view === 'card' ? <CardView /> :
        view === 'invoices' ? <InvoicesView /> : view === 'items' ? <ItemsView /> : view === 'print' ? <PrintView /> : <DayView />}
    </main>
  </>
}

// =============================================================== DAY PAGE
function DayView() {
  const { S, moves, ix } = useIndex()
  const [date, setDate] = useState(today())
  const routes = S.routes.filter(r => r.active).map(r => r.name)
  const [route, setRoute] = useState<string>(() => LS.get('route', routes[0] || 'Store'))
  const [q, setQ] = useState(''), [only, setOnly] = useState(false), [open, setOpen] = useState<Record<string, boolean>>({})
  useEffect(() => LS.set('route', route), [route])
  const items = sortItems(S.items, S.categories)
  let tot = { out: 0, in: 0, val: 0, bad: 0 }
  const get = (code: string) => moves.get(moveKey({ move_date: date, route, item_code: code })) || emptyMove(date, route, code)
  for (const it of items) { const m = get(it.code); tot.out += N(m.qty_out); tot.in += N(m.qty_in); tot.val += (N(m.qty_out) - N(m.qty_in)) * N(ix.uc[it.code]); tot.bad += N(m.damaged) + N(m.expired) }
  const pending = [...S.outbox.values()].some(m => m.move_date === date && m.route === route)
  let cat = ''
  const numIn = (m: Move, f: keyof Move, cls = '', label = '') =>
    <input className={cls} type="number" inputMode="numeric" min={f === 'adjust' ? undefined : 0} aria-label={label}
      value={N(m[f]) ? String(m[f]) : ''} onChange={e => editMove(m, f, e.target.value === '' ? 0 : N(e.target.value))} />
  return <>
    <h2>Day page</h2>
    <p className="note">Udeta store eken yawana ganan <b className="cr">OUT</b>, handawata wikunune nathuwa ena ganan <b className="cg">IN</b>. Type karapu gaman save wenawa. Signal nathi unath phone eke thiyagena passe sync wenawa.</p>
    <DateBar value={date} onChange={setDate} />
    <div className="row2">
      <select value={route} onChange={e => setRoute(e.target.value)}>{(routes.includes(route) ? routes : [...routes, route]).map(r => <option key={r}>{r}</option>)}</select>
      <input type="search" placeholder="Item hoyanna…" value={q} onChange={e => setQ(e.target.value)} />
    </div>
    <label className="chk"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> Ganan thiyena items witharak <span className="note">· {dayName(date)} · {route}</span></label>
    <div className="colh"><span>Item · stock</span><span>OUT</span><span>IN</span><span></span></div>
    {items.map(it => {
      const m = get(it.code)
      const has = MOVE_NUM.some(f => N(m[f])) || !!m.note
      if (only && !has) return null
      if (q && !(it.short_name + ' ' + it.description + ' ' + it.code).toLowerCase().includes(q.toLowerCase())) return null
      const op = open[it.code] || N(m.damaged) || N(m.expired) || N(m.shop_damaged) || N(m.shop_expired) || N(m.adjust)
      const c = it.category || 'Other'; const head = c !== cat ? (cat = c) : null
      return <div key={it.code}>
        {head && <div className="cat">{head}</div>}
        <div className={'it' + (has ? ' has' : '')}>
          <div><div className="nm">{it.short_name}</div><div className="sub">{it.code} · Bal <b>{f0(stockAt(ix, it.code, date))}</b>{(N(m.qty_out) || N(m.qty_in)) ? <> · Sold <b>{f0(N(m.qty_out) - N(m.qty_in))}</b></> : null}</div></div>
          {numIn(m, 'qty_out', 'o', 'OUT ' + it.short_name)}{numIn(m, 'qty_in', 'i', 'IN ' + it.short_name)}
          <button className="more" onClick={() => setOpen({ ...open, [it.code]: !open[it.code] })} aria-label="More">{op ? '−' : '+'}</button>
          {op ? <div className="extra">
            <label>Damaged (store){numIn(m, 'damaged')}</label><label>Expired (store){numIn(m, 'expired')}</label><label>Adjust (+/−){numIn(m, 'adjust')}</label>
            <label>Shop return – damaged{numIn(m, 'shop_damaged')}</label><label>Shop return – expired{numIn(m, 'shop_expired')}</label>
            <label>Bill / Ref no<input value={m.ref_no || ''} onChange={e => editMove(m, 'ref_no', e.target.value)} /></label>
            <label className="wide">Note<input value={m.note || ''} onChange={e => editMove(m, 'note', e.target.value)} /></label>
          </div> : null}
        </div>
      </div>
    })}
    <p className="note">Store damage/expire = stock eken adu wenawa. Shop return = kadawalin awa narak badu (stock eka wenas wenne na). Adjust = count karama hambuna wenasa.</p>
    <div className="tot"><div className="in"><span>OUT <b>{f0(tot.out)}</b></span><span>IN <b>{f0(tot.in)}</b></span><span>Sold <b>{f0(tot.out - tot.in)}</b></span><span>Rs <b>{f0(tot.val)}</b></span>{tot.bad ? <span>Bad <b>{f0(tot.bad)}</b></span> : null}<span className="st">{pending ? '⏳ Save wenawa…' : '✓ Saved'}</span></div></div>
  </>
}

// =============================================================== STOCK
function StockView() {
  const { S, ix } = useIndex()
  const [f, setF] = useState<'all' | 'low'>('all'), [q, setQ] = useState('')
  const rows = sortItems(S.items, S.categories).map(it => { const s = stockAt(ix, it.code, '9999-12-31'); return { it, s, st: statusOf(it, s), v: s * N(ix.uc[it.code]) } })
  const units = rows.reduce((a, r) => a + r.s, 0), val = rows.reduce((a, r) => a + r.v, 0)
  let cat = ''
  return <>
    <h2>Dan thiyena stock</h2>
    <div className="kpis"><div className="kpi"><span>Units</span><b>{f0(units)}</b></div><div className="kpi"><span>Stock value (cost)</span><b>Rs {f0(val)}</b></div>
      <div className="kpi amb"><span>LOW</span><b>{rows.filter(r => r.st === 'LOW').length}</b></div><div className="kpi red"><span>Out of stock</span><b>{rows.filter(r => r.st === 'OUT OF STOCK').length}</b></div></div>
    <div className="tools"><input type="search" placeholder="Item hoyanna…" value={q} onChange={e => setQ(e.target.value)} />
      <div className="seg"><button className={f === 'all' ? 'on' : ''} onClick={() => setF('all')}>All</button><button className={f === 'low' ? 'on' : ''} onClick={() => setF('low')}>LOW + OUT</button></div></div>
    <div className="scroll"><table className="stack"><thead><tr><th>Item</th><th>Code</th><th className="n">Stock</th><th className="n">Cases</th><th className="n">Min</th><th>Status</th><th className="n">Value Rs</th></tr></thead><tbody>
      {rows.filter(r => (f === 'all' || r.st !== 'OK') && (!q || (r.it.short_name + r.it.code + r.it.description).toLowerCase().includes(q.toLowerCase()))).map(({ it, s, st, v }) => {
        const c = it.category || 'Other'; const head = c !== cat ? (cat = c) : null
        return [head && <tr key={'g' + c} className="grp"><td colSpan={7}>{c}</td></tr>,
          <tr key={it.code}><td data-l="Item"><a className="link" href="#card" onClick={() => LS.set('card', it.code)}>{it.short_name}</a></td><td data-l="Code">{it.code}</td>
            <td data-l="Stock" className="n"><b>{f0(s)}</b></td><td data-l="Cases" className="n">{N(it.case_con) ? (s / it.case_con).toFixed(2) : ''}</td><td data-l="Min" className="n">{f0(it.min_level)}</td><td data-l="Status"><Tag s={st} /></td><td data-l="Value" className="n">{f0(v)}</td></tr>]
      })}
    </tbody></table></div>
  </>
}

// =============================================================== DAILY REPORT
function reportData(S: ReturnType<typeof getState>, ix: Index, moves: Map<string, Move>, d: string) {
  const rows = sortItems(S.items, S.categories, true).map(it => { const o = stockAt(ix, it.code, d, false), m = dayMov(ix, it.code, d); return { it, o, m, cl: o + net(m) } })
  const T = { ...zeroMov(), open: 0, close: 0, val: 0 }
  for (const r of rows) { T.open += r.o; T.close += r.cl; for (const k of Object.keys(zeroMov()) as (keyof typeof r.m)[]) T[k] += r.m[k]; T.val += (r.m.out - r.m.in) * N(ix.uc[r.it.code]) }
  const routes: Record<string, { out: number; in: number; val: number }> = {}
  for (const m of moves.values()) if (m.move_date === d) { const r = (routes[m.route] ??= { out: 0, in: 0, val: 0 }); r.out += N(m.qty_out); r.in += N(m.qty_in); r.val += (N(m.qty_out) - N(m.qty_in)) * N(ix.uc[m.item_code]) }
  const invs = S.invoices.filter(i => i.delivery_date === d)
  return { rows, T, routes, invs }
}
function ReportView() {
  const { S, moves, ix } = useIndex()
  const [d, setD] = useState(today()), [all, setAll] = useState(false)
  const { rows, T, routes, invs } = reportData(S, ix, moves, d)
  const invNet = invs.reduce((a, i) => a + invoiceTotals(i, S.lines.filter(l => l.invoice_no === i.invoice_no), ix.byCode).netv, 0)
  let cat = ''
  return <>
    <h2>Daily stock report</h2><DateBar value={d} onChange={setD} /><p className="note">{d} ({dayName(d)})</p>
    <div className="kpis">
      <div className="kpi"><span>Company eken awa</span><b>{f0(T.rec)}</b>{invs.length ? <span>Rs {f0(invNet)} · {invs.length} invoice</span> : null}</div>
      <div className="kpi red"><span>OUT</span><b>{f0(T.out)}</b></div><div className="kpi"><span>IN</span><b>{f0(T.in)}</b></div>
      <div className="kpi"><span>Sold</span><b>{f0(T.out - T.in)}</b><span>Rs {f0(T.val)} (cost)</span></div>
      <div className="kpi amb"><span>Damaged + expired</span><b>{f0(T.dmg + T.exp)}</b><span>Shop returns {f0(T.sbad)}</span></div>
      <div className="kpi"><span>Closing stock</span><b>{f0(T.close)}</b></div></div>
    {Object.keys(routes).length > 0 && <><h3>Route anuwa</h3><div className="scroll"><table><thead><tr><th>Route</th><th className="n">OUT</th><th className="n">IN</th><th className="n">Sold</th><th className="n">Sold value Rs</th></tr></thead>
      <tbody>{Object.entries(routes).map(([r, v]) => <tr key={r}><td>{r}</td><td className="n">{f0(v.out)}</td><td className="n">{f0(v.in)}</td><td className="n">{f0(v.out - v.in)}</td><td className="n">{f0(v.val)}</td></tr>)}</tbody></table></div></>}
    <h3>Items</h3>
    <div className="tools"><div className="seg"><button className={all ? '' : 'on'} onClick={() => setAll(false)}>Movement thiyena ewa</button><button className={all ? 'on' : ''} onClick={() => setAll(true)}>Okkoma</button></div>
      <button className="ghost" onClick={() => exportReport(d)}>⬇ Excel</button></div>
    <div className="scroll"><table className="stack"><thead><tr><th>Item</th><th className="n">Opening</th><th className="n">Received</th><th className="n">OUT</th><th className="n">IN</th><th className="n">Sold</th><th className="n">Dmg</th><th className="n">Exp</th><th className="n">Shop bad</th><th className="n">Adj</th><th className="n">Closing</th></tr></thead><tbody>
      {rows.filter(r => all || r.m.rec || r.m.out || r.m.in || r.m.dmg || r.m.exp || r.m.sbad || r.m.adj).map(({ it, o, m, cl }) => {
        const c = it.category || 'Other'; const head = c !== cat ? (cat = c) : null
        return [head && <tr key={'g' + c} className="grp"><td colSpan={11}>{c}</td></tr>,
          <tr key={it.code}><td data-l="Item">{it.short_name}</td><td data-l="Opening" className="n">{dash(o)}</td><td data-l="Received" className="n">{dash(m.rec)}</td><td data-l="OUT" className="n">{dash(m.out)}</td><td data-l="IN" className="n">{dash(m.in)}</td>
            <td data-l="Sold" className="n">{dash(m.out - m.in)}</td><td data-l="Damaged" className="n">{dash(m.dmg)}</td><td data-l="Expired" className="n">{dash(m.exp)}</td><td data-l="Shop bad" className="n">{dash(m.sbad)}</td><td data-l="Adjust" className="n">{dash(m.adj)}</td><td data-l="Closing" className="n"><b>{f0(cl)}</b></td></tr>]
      })}
    </tbody></table></div>
  </>
}

// =============================================================== STOCK CARD
function CardView() {
  const { S, ix } = useIndex()
  const items = sortItems(S.items, S.categories, true)
  const [code, setCode] = useState<string>(() => LS.get('card', items[0]?.code))
  const [all, setAll] = useState(false)
  useEffect(() => LS.set('card', code), [code])
  const it = ix.byCode[code] || items[0]; if (!it) return <p className="msg">Items na.</p>
  const mv = ix.mv[it.code] || {}
  let last = today() > END ? END : today() < START ? START : today(); for (const k in mv) if (k > last) last = k
  let bal = N(it.opening_stock); const rows: [string, ReturnType<typeof zeroMov>, number][] = []
  for (let d = START; d <= last; d = addDays(d, 1)) { const m = mv[d] || zeroMov(); bal += net(m); rows.push([d, m, bal]) }
  return <>
    <h2>Stock card</h2>
    <div className="tools"><select value={it.code} onChange={e => setCode(e.target.value)}>{items.map(i => <option key={i.code} value={i.code}>{(i.category || 'Other') + ' · ' + i.short_name}</option>)}</select>
      <div className="seg"><button className={all ? '' : 'on'} onClick={() => setAll(false)}>Movement dawas</button><button className={all ? 'on' : ''} onClick={() => setAll(true)}>Okkoma dawas</button></div></div>
    <div className="kpis"><div className="kpi"><span>{it.code} · {it.pack} · case {it.case_con}</span><b>{f0(stockAt(ix, it.code, '9999-12-31'))}</b><span>dan stock</span></div>
      <div className="kpi"><span>Opening</span><b>{f0(it.opening_stock)}</b></div><div className="kpi"><span>Unit cost</span><b>Rs {f2(ix.uc[it.code] || 0)}</b></div></div>
    <div className="scroll"><table className="stack"><thead><tr><th>Date</th><th className="n">Received</th><th className="n">OUT</th><th className="n">IN</th><th className="n">Sold</th><th className="n">Dmg</th><th className="n">Exp</th><th className="n">Shop bad</th><th className="n">Adj</th><th className="n">Closing</th></tr></thead><tbody>
      {rows.filter(([d, m]) => all || d === today() || m.rec || m.out || m.in || m.dmg || m.exp || m.sbad || m.adj).map(([d, m, b]) =>
        <tr key={d} className={d === today() ? 'today' : ''}><td data-l="Date">{d} <span className="note">{dayName(d)}</span></td><td data-l="Received" className="n">{dash(m.rec)}</td><td data-l="OUT" className="n">{dash(m.out)}</td><td data-l="IN" className="n">{dash(m.in)}</td><td data-l="Sold" className="n">{dash(m.out - m.in)}</td>
          <td data-l="Damaged" className="n">{dash(m.dmg)}</td><td data-l="Expired" className="n">{dash(m.exp)}</td><td data-l="Shop bad" className="n">{dash(m.sbad)}</td><td data-l="Adjust" className="n">{dash(m.adj)}</td><td data-l="Closing" className="n"><b>{f0(b)}</b></td></tr>)}
    </tbody></table></div>
  </>
}

// =============================================================== INVOICES
function InvoicesView() {
  const { S, ix } = useIndex()
  const [ed, setEd] = useState<{ inv: Invoice; lines: Line[]; isNew: boolean } | null>(null)
  const list = [...S.invoices].sort((a, b) => b.delivery_date.localeCompare(a.delivery_date))
  const mo: Record<string, { n: number; sub: number; disc: number; net: number; cases: number; units: number }> = {}
  const tots = Object.fromEntries(list.map(i => [i.invoice_no, invoiceTotals(i, S.lines.filter(l => l.invoice_no === i.invoice_no), ix.byCode)]))
  for (const i of list) { const k = i.delivery_date.slice(0, 7), t = tots[i.invoice_no], m = (mo[k] ??= { n: 0, sub: 0, disc: 0, net: 0, cases: 0, units: 0 }); m.n++; m.sub += N(i.sub_total); m.disc += N(i.cash_discount) + N(i.discount); m.net += t.netv; m.cases += t.cases; m.units += t.units }
  const blank = (): Invoice => ({ invoice_no: '', invoice_date: today(), delivery_date: today(), payment_term: '30 Days', sub_total: 0, cash_discount: 0, discount: 0, cheque_no: '', cheque_value: null, note: '' })
  return <>
    <h2>Company invoices</h2>
    <div className="tools"><button className="pri" onClick={() => setEd({ inv: blank(), lines: [{ invoice_no: '', item_code: '', mfg_date: null, batch_no: '', qty_cases: 0, case_price: 0, expiry_date: null }], isNew: true })}>+ Aluth invoice</button><span className="note">Stock eka Delivery Date eken add wenawa.</span></div>
    <div className="cards">{list.map(i => { const t = tots[i.invoice_no]; return <div className="icard" key={i.invoice_no}><h4>{i.invoice_no}</h4><div className="note">Invoice {i.invoice_date} · Delivery <b>{i.delivery_date}</b></div>
      <dl><dt>Sub total (full cost)</dt><dd>{f2(i.sub_total)}</dd><dt>Discount</dt><dd>{f2(N(i.cash_discount) + N(i.discount))}</dd><dt>Net value</dt><dd><b>{f2(t.netv)}</b></dd>
        <dt>Cases / units</dt><dd>{t.cases.toFixed(2)} / {f0(t.units)}</dd><dt>Lines total</dt><dd className={t.ok ? 'ok' : 'bad'}>{f2(t.amt)} {t.ok ? '✓' : '≠ sub total'}</dd></dl>
      <button className="ghost" onClick={() => setEd({ inv: { ...i }, lines: S.lines.filter(l => l.invoice_no === i.invoice_no).map(l => ({ ...l })), isNew: false })}>Open / edit</button></div> })}</div>
    {!list.length && <p className="note">Invoices na.</p>}
    <h3>Monthly purchases</h3>
    <div className="scroll"><table><thead><tr><th>Month</th><th className="n">Invoices</th><th className="n">Sub total</th><th className="n">Discount</th><th className="n">Net</th><th className="n">Cases</th><th className="n">Units</th></tr></thead>
      <tbody>{Object.keys(mo).sort().map(k => { const m = mo[k]; return <tr key={k}><td>{k}</td><td className="n">{m.n}</td><td className="n">{f2(m.sub)}</td><td className="n">{f2(m.disc)}</td><td className="n">{f2(m.net)}</td><td className="n">{m.cases.toFixed(2)}</td><td className="n">{f0(m.units)}</td></tr> })}</tbody></table></div>
    {ed && <InvoiceEditor {...ed} ix={ix} onClose={() => setEd(null)} />}
  </>
}
function InvoiceEditor({ inv: inv0, lines: lines0, isNew, ix, onClose }: { inv: Invoice; lines: Line[]; isNew: boolean; ix: Index; onClose: () => void }) {
  const S = useStore()
  const [inv, setInv] = useState(inv0), [lines, setLines] = useState(lines0), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [sure, setSure] = useState(false)
  const t = invoiceTotals(inv, lines, ix.byCode)
  const H = (k: keyof Invoice, label: string, type = 'text', extra: any = {}) => <label>{label}<input type={type} step={type === 'number' ? '0.01' : undefined} value={(inv[k] as any) ?? ''} {...extra}
    onChange={e => setInv({ ...inv, [k]: type === 'number' ? (e.target.value === '' ? null : N(e.target.value)) : e.target.value })} /></label>
  const L = (i: number, k: keyof Line, v: any) => setLines(lines.map((l, j) => j === i ? { ...l, [k]: v } : l))
  const items = sortItems(S.items, S.categories, true)
  const save = async () => {
    const no = inv.invoice_no.trim(); if (!no) return setErr('Invoice No danna.'); if (!inv.delivery_date) return setErr('Delivery date danna.')
    if (!navigator.onLine) return setErr('Signal na — invoice save karanna internet one.')
    setBusy(true); setErr('')
    try {
      await saveInvoice({ ...inv, invoice_no: no, sub_total: N(inv.sub_total), cash_discount: N(inv.cash_discount), discount: N(inv.discount), invoice_date: inv.invoice_date || null },
        lines.filter(l => l.item_code && N(l.qty_cases)).map(l => ({ ...l, invoice_no: no, qty_cases: N(l.qty_cases), case_price: N(l.case_price), mfg_date: l.mfg_date || null, expiry_date: l.expiry_date || null, batch_no: l.batch_no || null })), isNew)
      onClose()
    } catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return <div className="ov"><div className="dlg" role="dialog" aria-label="Invoice">
    <h2>{isNew ? 'Aluth invoice' : inv.invoice_no}</h2>
    <div className="form">{H('invoice_no', 'Invoice No', 'text', { readOnly: !isNew, placeholder: '26DEC_PVML_00000', className: 'w2' })}{H('invoice_date', 'Invoice date', 'date')}{H('delivery_date', 'Delivery date (stock awa)', 'date')}
      {H('payment_term', 'Payment term')}{H('sub_total', 'Sub total Rs', 'number')}{H('cash_discount', 'Cash discount Rs', 'number')}{H('discount', 'Discount Rs', 'number')}
      {H('cheque_no', 'Cheque no')}{H('cheque_value', 'Cheque value Rs', 'number')}{H('note', 'Note')}</div>
    <h3>Items (invoice table eka wage)</h3>
    <div className="scroll"><table className="lines"><thead><tr><th>Item code</th><th>Mnf date</th><th>Batch</th><th className="n">Qty in case</th><th className="n">Case price</th><th className="n">Amount</th><th className="n">Units</th><th>Expiry</th><th></th></tr></thead><tbody>
      {lines.map((l, i) => <tr key={i}>
        <td><select value={l.item_code} onChange={e => L(i, 'item_code', e.target.value)}><option value="">— thoranna —</option>{items.map(it => <option key={it.code} value={it.code}>{it.code} · {it.short_name}</option>)}</select></td>
        <td><input type="date" value={l.mfg_date || ''} onChange={e => L(i, 'mfg_date', e.target.value)} /></td>
        <td><input value={l.batch_no || ''} onChange={e => L(i, 'batch_no', e.target.value)} style={{ width: 90 }} /></td>
        <td><input type="number" step="0.01" value={l.qty_cases || ''} onChange={e => L(i, 'qty_cases', e.target.value)} style={{ width: 80 }} /></td>
        <td><input type="number" step="0.01" value={l.case_price || ''} onChange={e => L(i, 'case_price', e.target.value)} style={{ width: 110 }} /></td>
        <td className="n">{f2(N(l.qty_cases) * N(l.case_price))}</td><td className="n">{f0(Math.round(N(l.qty_cases) * N(ix.byCode[l.item_code]?.case_con)))}</td>
        <td><input type="date" value={l.expiry_date || ''} onChange={e => L(i, 'expiry_date', e.target.value)} /></td>
        <td><button className="ghost" onClick={() => setLines(lines.filter((_, j) => j !== i))} aria-label="Remove">✕</button></td></tr>)}
    </tbody></table></div>
    <div className="tools"><button className="ghost" onClick={() => setLines([...lines, { invoice_no: inv.invoice_no, item_code: '', mfg_date: null, batch_no: '', qty_cases: 0, case_price: 0, expiry_date: null }])}>+ Line</button>
      <span className={t.ok ? 'ok' : 'bad'}>Lines {f2(t.amt)} · Sub total {f2(inv.sub_total)} {t.ok ? '✓ gelapenawa' : '≠ wenasa ' + f2(t.amt - N(inv.sub_total))}</span>
      <span className="note">Net {f2(t.netv)} · {t.cases.toFixed(2)} cases · {f0(t.units)} units</span></div>
    {err && <p className="bad">{err}</p>}
    <div className="acts">{!isNew && <button className="ghost danger" onClick={async () => { if (!sure) return setSure(true); try { await deleteInvoice(inv.invoice_no); onClose() } catch (e: any) { setErr(e.message) } }}>{sure ? 'Sure? aye click karanna' : 'Delete'}</button>}
      <button className="ghost" onClick={onClose}>Cancel</button><button className="pri" disabled={busy} onClick={save}>{busy ? 'Save wenawa…' : 'Save invoice'}</button></div>
  </div></div>
}

// =============================================================== ITEMS + SETTINGS
function ItemsView() {
  const { S, ix } = useIndex()
  const [ed, setEd] = useState<{ it: Item; isNew: boolean } | null>(null), [set, setSet] = useState(false)
  let cat = ''
  return <>
    <h2>Items</h2>
    <div className="tools"><button className="pri" onClick={() => setEd({ it: { code: '', description: '', short_name: '', category: '', pack: '', case_con: 0, opening_stock: 0, min_level: 0, active: true, note: '' }, isNew: true })}>+ Aluth item</button>
      <button className="ghost" onClick={() => setSet(true)}>Routes & categories</button><span className="note">Short name eka ona welawaka wenas karanna puluwan — entries code eken thiyenne.</span></div>
    <div className="scroll"><table className="stack"><thead><tr><th>Short name</th><th>Code</th><th>Description</th><th>Pack</th><th className="n">Case con</th><th className="n">Opening</th><th className="n">Min</th><th className="n">Unit cost</th><th></th></tr></thead><tbody>
      {sortItems(S.items, S.categories, true).map(it => { const c = it.category || 'Other'; const head = c !== cat ? (cat = c) : null
        return [head && <tr key={'g' + c} className="grp"><td colSpan={9}>{c}</td></tr>,
          <tr key={it.code} style={{ opacity: it.active ? 1 : .5 }}><td data-l="Short name"><b>{it.short_name}</b>{it.note && <div className="note">{it.note}</div>}</td><td data-l="Code">{it.code}</td><td data-l="Description">{it.description}</td><td data-l="Pack">{it.pack}</td>
            <td data-l="Case con" className="n">{it.case_con}</td><td data-l="Opening" className="n">{f0(it.opening_stock)}</td><td data-l="Min" className="n">{f0(it.min_level)}</td><td data-l="Unit cost" className="n">{f2(ix.uc[it.code] || 0)}</td>
            <td><button className="ghost" onClick={() => setEd({ it: { ...it }, isNew: false })}>Edit</button></td></tr>] })}
    </tbody></table></div>
    {ed && <ItemEditor {...ed} onClose={() => setEd(null)} />}
    {set && <SettingsEditor onClose={() => setSet(false)} />}
  </>
}
function ItemEditor({ it: it0, isNew, onClose }: { it: Item; isNew: boolean; onClose: () => void }) {
  const S = useStore()
  const [it, setIt] = useState(it0), [err, setErr] = useState(''), [busy, setBusy] = useState(false)
  const F = (k: keyof Item, label: string, type = 'text', extra: any = {}) => <label {...(extra.w2 ? { className: 'w2' } : {})}>{label}<input type={type} value={(it[k] as any) ?? ''} readOnly={extra.ro}
    onChange={e => setIt({ ...it, [k]: type === 'number' ? N(e.target.value) : e.target.value })} /></label>
  const save = async () => {
    const code = it.code.trim().toUpperCase()
    if (!code || !it.short_name.trim()) return setErr('Code saha short name danna.')
    if (!(N(it.case_con) > 0)) return setErr('Case con danna (case ekaka units).')
    if (isNew && S.items.some(x => x.code === code)) return setErr('Me code eka dan thiyenawa.')
    if (S.items.some(x => x.code !== code && x.short_name.toLowerCase() === it.short_name.trim().toLowerCase())) return setErr('Me short name eka wena item ekaka thiyenawa.')
    if (!navigator.onLine) return setErr('Signal na — item save karanna internet one.')
    setBusy(true)
    try { await saveItem({ ...it, code, short_name: it.short_name.trim(), category: it.category || autoCategory(it.description, S.categories), pack: it.pack || autoPack(it.description), min_level: N(it.min_level) || N(it.case_con) }); onClose() }
    catch (e: any) { setErr(e.message); setBusy(false) }
  }
  return <div className="ov"><div className="dlg narrow"><h2>{isNew ? 'Aluth item' : it.short_name}</h2><div className="form">
    {F('code', 'Item code', 'text', { ro: !isNew })}{F('description', 'Description (invoice eke)', 'text', { w2: 1 })}{F('short_name', 'Short name (oya liyana nama)', 'text', { w2: 1 })}
    <label>Category<select value={it.category || ''} onChange={e => setIt({ ...it, category: e.target.value })}><option value="">Auto ({autoCategory(it.description, S.categories)})</option>{S.categories.map(c => <option key={c.name}>{c.name}</option>)}</select></label>
    <label>Pack<select value={it.pack || ''} onChange={e => setIt({ ...it, pack: e.target.value })}><option value="">Auto ({autoPack(it.description) || '-'})</option>{PACKS.map(p => <option key={p}>{p}</option>)}</select></label>
    {F('case_con', 'Case con (units / case)', 'number')}{F('opening_stock', 'Opening stock (units)', 'number')}{F('min_level', 'Min level (LOW alert)', 'number')}
    <label>Active<select value={it.active ? '1' : '0'} onChange={e => setIt({ ...it, active: e.target.value === '1' })}><option value="1">Yes</option><option value="0">No (Day page eke hide)</option></select></label>
    {F('note', 'Notes', 'text', { w2: 1 })}</div>
    {err && <p className="bad">{err}</p>}
    <div className="acts"><button className="ghost" onClick={onClose}>Cancel</button><button className="pri" disabled={busy} onClick={save}>{busy ? 'Save wenawa…' : 'Save item'}</button></div></div></div>
}
function SettingsEditor({ onClose }: { onClose: () => void }) {
  const S = useStore()
  const [r, setR] = useState(''), [c, setC] = useState(''), [err, setErr] = useState('')
  const run = async (p: Promise<any>) => { try { setErr(''); await p } catch (e: any) { setErr(e.message) } }
  return <div className="ov"><div className="dlg narrow"><h2>Routes & categories</h2>
    <h3>Routes</h3>{S.routes.map(x => <label key={x.name} className="chk"><input type="checkbox" checked={x.active} onChange={e => run(saveRoute({ ...x, active: e.target.checked }))} /> {x.name}</label>)}
    <div className="tools"><input placeholder="Aluth route nama" value={r} onChange={e => setR(e.target.value)} /><button onClick={() => r.trim() && run(saveRoute({ name: r.trim(), sort_order: S.routes.length + 1, active: true }).then(() => setR('')))}>+ Add</button></div>
    <h3>Categories</h3><p className="note">{S.categories.map(x => x.name).join(' · ')}</p>
    <div className="tools"><input placeholder="Aluth category (brand) nama" value={c} onChange={e => setC(e.target.value)} /><button onClick={() => c.trim() && run(saveCategory({ name: c.trim(), sort_order: S.categories.length + 1, keywords: [c.trim()] }).then(() => setC('')))}>+ Add</button></div>
    {err && <p className="bad">{err}</p>}<div className="acts"><button className="pri" onClick={onClose}>Close</button></div></div></div>
}

// =============================================================== PRINT + EXCEL
function PrintView() {
  const { S, ix } = useIndex()
  const [d, setD] = useState(today()), [kind, setKind] = useState<'count' | 'load'>('count'), [msg, setMsg] = useState('')
  const items = sortItems(S.items, S.categories)
  let cat = '', n = 0
  return <>
    <div className="no-print"><h2>Print & Excel</h2><DateBar value={d} onChange={setD} />
      <div className="tools"><div className="seg"><button className={kind === 'count' ? 'on' : ''} onClick={() => setKind('count')}>Stock count sheet</button><button className={kind === 'load' ? 'on' : ''} onClick={() => setKind('load')}>Route load sheet</button></div>
        <button className="pri" onClick={() => window.print()}>🖨 Print</button>
        <button className="ghost" onClick={() => exportReport(d).catch(e => setMsg(String(e)))}>⬇ Daily report Excel</button>
        <button className="ghost" onClick={() => exportBackup().catch(e => setMsg(String(e)))}>⬇ Full backup Excel</button></div>
      <p className="note">{msg || 'Phone eken print karanna: Print obala "Save as PDF" hari printer eka thoranna. Sathiyakata sarayak Full backup eka ganna.'}</p></div>
    <div className="sheet">
      {kind === 'count' ? <><h1>Stock count sheet</h1><p>Stock as at end of <b>{d}</b> ({dayName(d)}) · Checked by: ........................ Signature: ................</p></>
        : <><h1>Route load sheet</h1><p>Date: <b>{d}</b> ({dayName(d)}) · Route: ............................ Vehicle: ................</p><p>Loaded by: ........................ Checked (evening): ........................</p></>}
      <div className="scroll"><table className="ptable"><thead><tr>{(kind === 'count' ? ['#', 'Item', 'Code', 'Pack', 'System stock', 'Physical count', 'Difference', 'Damaged', 'Expired'] : ['#', 'Item', 'Pack', 'OUT', 'IN', 'Sold', 'Damaged', 'Expired', 'Remarks']).map(h => <th key={h}>{h}</th>)}</tr></thead><tbody>
        {items.map(it => { const c = it.category || 'Other'; const head = c !== cat ? (cat = c) : null; n++
          return [head && <tr key={'g' + c} className="g"><td colSpan={9}>{c}</td></tr>,
            kind === 'count' ? <tr key={it.code}><td>{n}</td><td>{it.short_name}</td><td>{it.code}</td><td>{it.pack}</td><td className="n"><b>{f0(stockAt(ix, it.code, d))}</b></td><td></td><td></td><td></td><td></td></tr>
              : <tr key={it.code}><td>{n}</td><td>{it.short_name}</td><td>{it.pack}</td><td></td><td></td><td></td><td></td><td></td><td></td></tr>] })}
      </tbody></table></div></div>
  </>
}
async function xlsx(name: string, sheets: [string, any[][]][]) {
  const X = await import('xlsx')
  const wb = X.utils.book_new()
  for (const [n, rows] of sheets) { const ws = X.utils.aoa_to_sheet(rows); ws['!cols'] = (rows[2] || rows[0]).map((_: any, i: number) => ({ wch: Math.max(8, ...rows.slice(0, 300).map(r => String(r[i] ?? '').length + 1)) })); X.utils.book_append_sheet(wb, ws, n.slice(0, 31)) }
  X.writeFile(wb, name)
}
function reportSheets(d: string): [string, any[][]][] {
  const S = getState(), moves = allMoves(), ix = buildIndex(S.items, S.invoices, S.lines, moves.values())
  const { rows, T, routes } = reportData(S, ix, moves, d)
  const a: any[][] = [['Daily stock report', d], [], ['Item', 'Code', 'Category', 'Opening', 'Received', 'OUT', 'IN', 'Sold', 'Damaged', 'Expired', 'Shop bad', 'Adjust', 'Closing', 'Status']]
  for (const { it, o, m, cl } of rows) a.push([it.short_name, it.code, it.category, o, m.rec, m.out, m.in, m.out - m.in, m.dmg, m.exp, m.sbad, m.adj, cl, statusOf(it, cl)])
  a.push(['TOTAL', '', '', T.open, T.rec, T.out, T.in, T.out - T.in, T.dmg, T.exp, T.sbad, T.adj, T.close])
  const r: any[][] = [['Route', 'OUT', 'IN', 'Sold', 'Sold value (cost Rs)']]; for (const [k, v] of Object.entries(routes)) r.push([k, v.out, v.in, v.out - v.in, Math.round(v.val * 100) / 100])
  return [['Report ' + d, a], ['Routes', r]]
}
export async function exportReport(d: string) { await xlsx(`Stock report ${d}.xlsx`, reportSheets(d)) }
async function exportBackup() {
  const S = getState(), moves = allMoves(), ix = buildIndex(S.items, S.invoices, S.lines, moves.values())
  const I: any[][] = [['Item Code', 'Description', 'Short Name', 'Category', 'Pack', 'Case Con', 'Opening', 'Min Level', 'Unit Cost', 'Current Stock', 'Status', 'Active', 'Notes']]
  for (const it of sortItems(S.items, S.categories, true)) { const s = stockAt(ix, it.code, '9999-12-31'); I.push([it.code, it.description, it.short_name, it.category, it.pack, it.case_con, it.opening_stock, it.min_level, Math.round(N(ix.uc[it.code]) * 100) / 100, s, statusOf(it, s), it.active ? 'Yes' : 'No', it.note || '']) }
  const H: any[][] = [['Invoice No', 'Invoice Date', 'Delivery Date', 'Payment Term', 'Sub Total', 'Cash Discount', 'Discount', 'Net Value', 'Lines Total', 'Cases', 'Units', 'Cheque No', 'Cheque Value', 'Notes']]
  const L: any[][] = [['Invoice No', 'Delivery Date', 'Item Code', 'Description', 'Mnf Date', 'Batch No', 'Case Con', 'Qty in Case', 'Case Price', 'Amount', 'Units', 'Expiry']]
  for (const iv of [...S.invoices].sort((a, b) => a.delivery_date.localeCompare(b.delivery_date))) {
    const ls = S.lines.filter(l => l.invoice_no === iv.invoice_no), t = invoiceTotals(iv, ls, ix.byCode)
    H.push([iv.invoice_no, iv.invoice_date, iv.delivery_date, iv.payment_term, iv.sub_total, iv.cash_discount, iv.discount, t.netv, t.amt, t.cases, t.units, iv.cheque_no || '', iv.cheque_value ?? '', iv.note || ''])
    for (const l of ls) { const con = N(ix.byCode[l.item_code]?.case_con); L.push([iv.invoice_no, iv.delivery_date, l.item_code, ix.byCode[l.item_code]?.description || '', l.mfg_date || '', l.batch_no || '', con, l.qty_cases, l.case_price, Math.round(N(l.qty_cases) * N(l.case_price) * 100) / 100, Math.round(N(l.qty_cases) * con), l.expiry_date || '']) }
  }
  const E: any[][] = [['Date', 'Route', 'Item Code', 'Item', 'OUT', 'IN', 'Sold', 'Damaged (store)', 'Expired (store)', 'Shop return damaged', 'Shop return expired', 'Adjust', 'Bill/Ref', 'Note']]
  for (const m of [...moves.values()].sort((a, b) => (a.move_date + a.route).localeCompare(b.move_date + b.route))) {
    if (!MOVE_NUM.some(f => N(m[f])) && !m.note) continue
    E.push([m.move_date, m.route, m.item_code, ix.byCode[m.item_code]?.short_name || '', N(m.qty_out), N(m.qty_in), N(m.qty_out) - N(m.qty_in), N(m.damaged), N(m.expired), N(m.shop_damaged), N(m.shop_expired), N(m.adjust), m.ref_no || '', m.note || ''])
  }
  await xlsx(`MDS PVM stock backup ${today()}.xlsx`, [['Items', I], ['Company Invoices', H], ['Invoice Items', L], ['Stock Entry', E], ...reportSheets(today()).slice(0, 1)])
}
