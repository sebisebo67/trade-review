import * as C from './core.js';
import * as S from './store.js';
import { lineChart } from './charts.js';
import { mountReplay, prefetchAll, getKeys, setKeys, fetchDaily, fetchMovers, errorText } from './replay.js';
import * as Sync from './sync.js';
import { runIntro } from './intro.js';
import * as G from './game.js';

// ---------- State ----------

const state = {
  fills: [],
  manual: [],
  tags: {},
  library: [],
  sims: [],
  settings: { patterns: [], mappings: {} },
};
let trades = [];
const ui = { period: 'all', account: 'all', calMonth: null };

async function load() {
  const saved = await S.get('state');
  if (saved) Object.assign(state, saved, { settings: { ...state.settings, ...(saved.settings || {}) } });
  state.library = state.library || [];
  state.sims = state.sims || [];
  const u = await S.get('ui');
  if (u) Object.assign(ui, u, { calMonth: null });
  if (flattenPatterns()) await S.set('state', state);
  recompute();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
// v14: patterns are a flat list (no sub-patterns). A sub-pattern "Group / Variant" becomes its own pattern "Variant".
function flattenPatterns() {
  let changed = false;
  const P = state.settings.patterns || (state.settings.patterns = []);
  const names = new Set(P.map((g) => g.group.toLowerCase()));
  const flat = (p) => (p && p.includes(' / ') ? p.split(' / ').slice(1).join('-') : p);
  const out = [];
  for (const g of P) {
    if (g.items && g.items.length) {
      changed = true;
      if (!out.some((x) => x.group === g.group)) out.push({ group: g.group, items: [] });
      for (const it of g.items) if (!out.some((x) => x.group.toLowerCase() === it.toLowerCase())) out.push({ group: it, items: [] });
    } else if (!out.some((x) => x.group === g.group)) out.push({ group: g.group, items: [] });
  }
  const ensure = (n) => { if (n && n !== C.IMPULSE && !out.some((x) => x.group.toLowerCase() === n.toLowerCase())) out.push({ group: n, items: [] }); };
  for (const t of Object.values(state.tags || {})) if (t.pattern && t.pattern.includes(' / ')) { t.pattern = flat(t.pattern); ensure(t.pattern); changed = true; }
  for (const e of state.library || []) if (e.pattern && e.pattern.includes(' / ')) { e.pattern = flat(e.pattern); ensure(e.pattern); changed = true; }
  const pb = state.settings.playbook || {};
  for (const k of Object.keys(pb)) if (k.includes(' / ')) { const n = flat(k); if (!pb[n]) pb[n] = pb[k]; delete pb[k]; changed = true; }
  for (const s of state.sims || []) if (s.pattern && s.pattern.includes(' / ')) { s.pattern = flat(s.pattern); changed = true; }
  if (changed) state.settings.patterns = out;
  void names;
  return changed;
}

let syncReady = false;
let dirtyBeforeSync = false;
async function save() {
  recompute();
  checkRewards();
  await S.set('state', state);
  if (Sync.getUser()) {
    if (!syncReady) dirtyBeforeSync = true;
    else Sync.push(state).catch((e) => console.warn('sync push failed', e));
  }
}

// Data arriving from the cloud (another device, or the first sync on this one).
async function onRemote(remote) {
  if (!syncReady) {
    // First sync on this device: merge what's here with what's in the cloud.
    syncReady = true;
    const fills = new Map(remote.fills.map((f) => [f.key, f]));
    for (const f of state.fills) if (!fills.has(f.key)) fills.set(f.key, f);
    const manual = new Map(remote.manual.map((m) => [m.id, m]));
    for (const m of state.manual) if (!manual.has(m.id)) manual.set(m.id, m);
    const lib = new Map((remote.library || []).map((e) => [e.id, e]));
    for (const e of state.library) if (!lib.has(e.id) || dirtyBeforeSync) lib.set(e.id, e);
    state.library = [...lib.values()];
    const sims = new Map((remote.sims || []).map((e) => [e.id, e]));
    for (const e of state.sims) if (!sims.has(e.id)) sims.set(e.id, e);
    state.sims = [...sims.values()];
    const tags = { ...remote.tags };
    for (const [id, t] of Object.entries(state.tags)) if (!tags[id] || dirtyBeforeSync) tags[id] = t;
    state.fills = [...fills.values()];
    state.manual = [...manual.values()];
    state.tags = tags;
    if (remote.settings && !dirtyBeforeSync) Object.assign(state.settings, remote.settings);
    dirtyBeforeSync = false;
    flattenPatterns();
    recompute();
    await S.set('state', state);
    await Sync.push(state, { removeMissing: false }).catch((e) => console.warn('sync push failed', e));
  } else {
    state.fills = remote.fills;
    state.manual = remote.manual;
    state.tags = remote.tags;
    state.library = remote.library || [];
    state.sims = remote.sims || [];
    if (remote.settings) Object.assign(state.settings, remote.settings);
    const fl = flattenPatterns();
    recompute();
    await S.set('state', state);
    if (fl) Sync.push(state).catch(() => {});
  }
  // Re-render unless the person is typing in a form.
  const a = document.activeElement;
  if (!a || !['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName)) route();
}
function onSyncStatus(st, detail) {
  if (st !== 'on') syncReady = st === 'syncing' ? syncReady : false;
  const el = document.getElementById('syncdot');
  if (el) {
    el.textContent = { on: '☁︎', syncing: '☁︎…', error: '☁︎!', signedout: '', off: '' }[st] || '';
    el.title = st === 'error' ? detail || 'Sync error' : st === 'on' ? 'Synced' : st;
    el.className = 'syncdot ' + st;
  }
  const box = document.getElementById('syncstate');
  if (box) renderSyncCard();
}
function recompute() {
  trades = C.buildTrades(state.fills).concat(state.manual.map(C.manualToTrade));
  trades.sort((a, b) => (a.entryTime < b.entryTime ? -1 : 1));
  C.applyCosts(trades, state.tags, state.settings.fees);
}
const isPaper = (t) => t.source === 'tv_paper' || t.account === 'paper';

function filtered() {
  const now = new Date();
  const today = isoDate(now);
  let from = '';
  if (ui.period === 'ytd') from = `${now.getFullYear()}-01-01`;
  else if (ui.period === 'month') from = today.slice(0, 8) + '01';
  else if (ui.period === '90' || ui.period === '30') from = isoDate(new Date(now - +ui.period * 864e5));
  return trades.filter((t) => (!from || t.date >= from)
    && (ui.account === 'all' || (ui.account === 'paper') === isPaper(t)));
}

// ---------- Formatting ----------

const isoDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const money = (v, sign = true) => {
  if (v == null || isNaN(v)) return '–';
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '−$' : sign && v > 0 ? '+$' : '$') + s;
};
const moneyShort = (v) => {
  const a = Math.abs(v);
  const s = a >= 10000 ? (a / 1000).toFixed(0) + 'k' : a >= 1000 ? (a / 1000).toFixed(1) + 'k' : a.toFixed(0);
  return (v < 0 ? '−$' : v > 0 ? '+$' : '$') + s;
};
const pct = (v) => (v == null ? '–' : (v * 100).toFixed(0) + '%');
const num = (v, d = 2) => (v == null || isNaN(v) ? '–' : v.toFixed(d));
const cls = (v) => (v > 0 ? 'pos' : v < 0 ? 'neg' : '');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (iso) => new Date(iso.slice(0, 10) + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
const fmtTime = (iso) => iso ? iso.slice(11, 16) : '';
const patternLabel = (p) => (p === C.IMPULSE ? 'Off-plan / impulse' : p ? p.replace(' / ', ' › ') : '');

// ---------- Router ----------

const view = document.getElementById('view');
const titleEl = document.getElementById('title');
const filtersEl = document.getElementById('filters');

let keepScroll = false;
function route() {
  const h = location.hash.slice(1) || 'journal';
  const [path, query] = h.split('?');
  const params = new URLSearchParams(query || '');
  const [name, arg] = path.split('/');
  const tab = { journal: 'journal', progress: 'journal', dash: 'journal', calendar: 'journal', trades: 'trades', trade: 'trades', import: 'trades', add: 'trades',
    playbook: 'playbook', patterns: 'playbook', pb: 'playbook', library: 'playbook', lib: 'playbook', libadd: 'playbook', train: 'playbook', sim: 'playbook', hunt: 'playbook', huntgo: 'playbook',
    settings: 'settings', more: 'settings' }[name] || 'journal';
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  const views = { journal, progress, dash: journal, calendar: journal, patterns: playbook, playbook, pb: pbDetail, train, sim: simView,
    trades: tradeList, trade: tradeDetail, more, settings: more, import: importView, add: addTrade, library, lib: libDetail, libadd: libAdd, hunt, huntgo: huntGo };
  const fn = views[name] || journal;
  filtersEl.style.display = ['journal', 'dash', 'calendar', 'trades', 'playbook', 'patterns', 'pb'].includes(name) || !views[name] ? '' : 'none';
  view.innerHTML = '';
  if (!keepScroll) window.scrollTo(0, 0);
  keepScroll = false;
  fn(arg && decodeURIComponent(arg), params);
}
window.addEventListener('hashchange', route);
for (const id of ['period', 'account']) {
  const el = document.getElementById('f-' + id);
  el.addEventListener('change', () => { ui[id] = el.value; S.set('ui', { period: ui.period, account: ui.account }); route(); });
}

function setTitle(t) { titleEl.textContent = t; document.title = t + ' · Trade Review'; }
function html(s) { view.insertAdjacentHTML('beforeend', s); }

// ---------- Dashboard ----------

function statTile(k, v, s, c = '') {
  return `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
}

function journal() {
  setTitle('Journal');
  profileCard();
  todoCard();
  if (!trades.length) return emptyState();
  dash();
  calendar(true);
  insights();
}

function dash() {
  const list = filtered();
  if (!trades.length) return emptyState();
  const st = C.summarize(list, state.tags);
  const untagged = list.filter((t) => !t.open && !state.tags[t.id]?.pattern).length;
  html(`
    <div class="card">
      <h2>Net P/L · ${st.count} closed trade${st.count === 1 ? '' : 's'}</h2>
      <div class="hero ${cls(st.total)}">${money(st.total)}</div>
      <div class="small muted">${st.wins} wins · ${st.losses} losses${st.breakeven ? ` · ${st.breakeven} flat` : ''}</div>
      <div class="small muted">Gross ${money(st.gross)} · fees ${money(-st.fees)}${st.simulatedFees ? ' <a href="#settings" title="Some fees are estimates">(incl. estimates)</a>' : ''}</div>
    </div>
    <div class="grid">
      ${statTile('Win rate', pct(st.winRate), `${st.wins}W / ${st.losses}L`)}
      ${statTile('Avg P/L per trade', money(st.avgPnl), '', cls(st.avgPnl))}
      ${statTile('Avg planned R:R', st.avgPlannedRR == null ? '–' : '1 : ' + num(st.avgPlannedRR, 2), `${st.rrCount} trades with stop + target`)}
      ${statTile('Avg realized R', st.avgR == null ? '–' : num(st.avgR, 2) + 'R', `${st.rCount} trades with a stop`, cls(st.avgR))}
      ${statTile('Avg win', money(st.avgWin), '', 'pos')}
      ${statTile('Avg loss', money(st.avgLoss), '', 'neg')}
      ${statTile('Win/loss size', st.payoff == null ? '–' : num(st.payoff, 2) + 'x', 'avg win ÷ avg loss')}
      ${statTile('Profit factor', st.profitFactor == null ? '–' : num(st.profitFactor, 2), 'gross win ÷ gross loss')}
    </div>
    <div class="spacer"></div>
    ${untagged ? `<a class="card row between" href="#trades?untagged=1" style="text-decoration:none;color:inherit"><span><span class="badge warn">${untagged}</span> trade${untagged === 1 ? '' : 's'} without a pattern</span><span class="muted">Tag ›</span></a>` : ''}
    <div class="card"><h2>Equity curve (cumulative net P/L)</h2><div id="eq" class="chart"></div></div>
  `);
  const series = C.equitySeries(list);
  if (series.length) {
    lineChart(document.getElementById('eq'), series.map((p, i) => ({ x: i + 1, y: p.value, label: p.time, trade: p.trade })), {
      xLabel: (p) => p.label.slice(5, 10),
      tip: (p) => `<b>${money(p.y)}</b> cumulative<br>${esc(p.trade.symbol)} ${p.trade.side} · <span class="${cls(p.trade.pnl)}">${money(p.trade.pnl)}</span><br><span class="muted">${fmtDate(p.label)} · trade #${p.x}</span>`,
      onTap: (p) => (location.hash = '#trade/' + encodeURIComponent(p.trade.id)),
    });
  } else document.getElementById('eq').innerHTML = '<div class="muted small">No closed trades in this period.</div>';
}

function emptyState() {
  html(`<div class="empty-state">
    <p style="font-size:40px;margin:0">📈</p>
    <h3>No trades yet</h3>
    <p>Import your TradingView order history (CSV), or add a trade by hand.</p>
    <p><a class="btn" href="#import">Import trades</a> <a class="btn secondary" href="#add">Add a trade</a></p>
  </div>`);
}

// ---------- Patterns ----------

function miniStats(st) {
  return `<div class="mini">
    <div><div class="k">Trades</div><div class="v">${st.count}</div></div>
    <div><div class="k">Win rate</div><div class="v">${pct(st.winRate)}</div></div>
    <div><div class="k">Avg P/L</div><div class="v ${cls(st.avgPnl)}">${money(st.avgPnl)}</div></div>
    <div><div class="k">Planned R:R</div><div class="v">${st.avgPlannedRR == null ? '–' : '1:' + num(st.avgPlannedRR, 1)}</div></div>
    <div><div class="k">Realized R</div><div class="v ${cls(st.avgR)}">${st.avgR == null ? '–' : num(st.avgR, 2) + 'R'}</div></div>
    <div><div class="k">Total</div><div class="v ${cls(st.total)}">${money(st.total)}</div></div>
  </div>`;
}

function patterns() {
  setTitle('Patterns');
  if (!trades.length) return emptyState();
  const list = filtered();
  if (!state.settings.patterns.length) html(`<div class="note">You have no patterns yet. Create yours in the <a href="#playbook">Playbook</a>.</div><div class="spacer"></div>`);
  const { groups, untagged } = C.byPattern(list, state.tags, state.settings.patterns);
  for (const g of groups) {
    html(`<div class="card">
      <a href="#trades?group=${encodeURIComponent(g.group)}" style="color:inherit;text-decoration:none"><h3>${esc(g.group)} ›</h3></a>
      ${miniStats(g.stats)}
      ${g.subs.map((s) => `<div class="sub"><a href="#trades?pattern=${encodeURIComponent(s.key)}" style="color:inherit;text-decoration:none"><h4>${esc(s.name)} <span class="muted">›</span></h4></a>${miniStats(s.stats)}</div>`).join('')}
    </div>`);
  }
  if (untagged.count) html(`<div class="card"><a href="#trades?untagged=1" style="color:inherit;text-decoration:none"><h3>No pattern yet ›</h3></a>${miniStats(untagged)}</div>`);
  html(`<p class="small muted">Planned R:R = distance to target ÷ distance to stop. Realized R = net P/L ÷ (shares × distance to stop). Both need the stop (and target) entered on the trade.</p>`);
}

// ---------- Calendar ----------

function calendar(embedded) {
  if (!embedded) setTitle('Calendar');
  const list = filtered();
  const days = C.dailyPnl(list);
  if (!ui.calMonth) {
    const last = Object.keys(days).sort().pop();
    ui.calMonth = (last || isoDate(new Date())).slice(0, 7);
  }
  const [y, m] = ui.calMonth.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const nDays = new Date(y, m, 0).getDate();
  const monthDays = Object.entries(days).filter(([d]) => d.startsWith(ui.calMonth));
  const monthTotal = monthDays.reduce((s, [, v]) => s + v.pnl, 0);
  const greenDays = monthDays.filter(([, v]) => v.pnl > 0).length;
  const maxAbs = Math.max(1, ...monthDays.map(([, v]) => Math.abs(v.pnl)));
  const today = isoDate(new Date());
  let cells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="dow">${d}</div>`).join('');
  for (let i = 0; i < first.getDay(); i++) cells += '<div class="day empty"></div>';
  for (let d = 1; d <= nDays; d++) {
    const iso = `${ui.calMonth}-${String(d).padStart(2, '0')}`;
    const v = days[iso];
    let style = '';
    if (v && v.pnl !== 0) {
      const a = 12 + Math.round(38 * Math.min(1, Math.abs(v.pnl) / maxAbs));
      style = `background:color-mix(in srgb, var(${v.pnl > 0 ? '--pos-fill' : '--neg-fill'}) ${a}%, var(--surface-2))`;
    }
    const inner = `<span class="d">${d}</span>${v ? `<span class="p ${cls(v.pnl)}">${moneyShort(v.pnl)}</span><span class="n">${v.count} trade${v.count > 1 ? 's' : ''}</span>` : ''}`;
    cells += v
      ? `<a class="day${iso === today ? ' today' : ''}" style="${style}" href="#trades?day=${iso}" aria-label="${iso}: ${money(v.pnl)}, ${v.count} trades">${inner}</a>`
      : `<div class="day${iso === today ? ' today' : ''}">${inner}</div>`;
  }
  html(`<div class="card"><h2>Calendar</h2>
    <div class="cal-head">
      <button class="secondary" id="prev" aria-label="Previous month">‹</button>
      <div style="text-align:center"><b>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b><br>
      <span class="${cls(monthTotal)}" style="font-weight:700">${money(monthTotal)}</span> <span class="small muted">· ${monthDays.length} days traded · ${greenDays} green</span></div>
      <button class="secondary" id="next" aria-label="Next month">›</button>
    </div>
    <div class="cal">${cells}</div>
    <div class="spacer"></div>
    <div class="legend"><span><i style="background:var(--pos-fill)"></i>Profit day</span><span><i style="background:var(--neg-fill)"></i>Loss day</span><span>Stronger color = bigger day</span></div>
  </div>`);
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); ui.calMonth = isoDate(d).slice(0, 7); keepScroll = true; route(); };
  document.getElementById('prev').onclick = () => shift(-1);
  document.getElementById('next').onclick = () => shift(1);
}

// ---------- Trade list ----------

function patternOptions(selected, { includeEmpty = true } = {}) {
  let o = includeEmpty ? `<option value="">— Choose pattern —</option>` : '';
  for (const g of state.settings.patterns) {
    if (!g.items.length) o += `<option value="${esc(g.group)}" ${selected === g.group ? 'selected' : ''}>${esc(g.group)}</option>`;
    else {
      o += `<optgroup label="${esc(g.group)}"><option value="${esc(g.group)}" ${selected === g.group ? 'selected' : ''}>${esc(g.group)} (general)</option>`;
      for (const it of g.items) { const v = g.group + ' / ' + it; o += `<option value="${esc(v)}" ${selected === v ? 'selected' : ''}>${esc(it)}</option>`; }
      o += `</optgroup>`;
    }
  }
  o += `<option value="${C.IMPULSE}" ${selected === C.IMPULSE ? 'selected' : ''}>⚡ Off-plan / impulse (no setup)</option>`;
  return o;
}

function tradeList(_, params) {
  setTitle('Trades');
  if (!trades.length) return emptyState();
  let list = filtered();
  let heading = '';
  const day = params.get('day');
  const pattern = params.get('pattern');
  const group = params.get('group');
  if (day) { list = list.filter((t) => (t.exitTime || t.entryTime).slice(0, 10) === day || t.date === day); heading = fmtDate(day); }
  if (pattern) { list = list.filter((t) => state.tags[t.id]?.pattern === pattern); heading = patternLabel(pattern); }
  if (group) { list = list.filter((t) => C.patternGroup(state.tags[t.id]?.pattern) === group); heading = group; }
  if (params.get('untagged')) { list = list.filter((t) => !state.tags[t.id]?.pattern); heading = 'Trades without a pattern'; }
  if (params.get('unreviewed')) { list = list.filter((t) => !t.open && planStatus(t) == null); heading = 'Trades to review'; }
  const q = params.get('q') || '';
  if (q) list = list.filter((t) => t.symbol.includes(q.toUpperCase()));
  list = list.slice().reverse();
  const st = C.summarize(list, state.tags);
  html(`<div class="row" style="margin-bottom:10px">
      <input id="q" placeholder="Search ticker" value="${esc(q)}" style="flex:1" autocapitalize="characters">
      <a class="btn secondary" href="#add">＋</a>
    </div>
    ${heading ? `<div class="row between" style="margin-bottom:8px"><b>${esc(heading)}</b><a href="#trades" class="small">Show all</a></div>` : ''}
    <div class="small muted" style="margin-bottom:8px">${list.length} trades · <span class="${cls(st.total)}">${money(st.total)}</span> · win rate ${pct(st.winRate)}</div>
    <div class="list">${list.map(tradeRow).join('') || '<div class="item muted">No trades match.</div>'}</div>`);
  const qi = document.getElementById('q');
  qi.addEventListener('change', () => { params.set('q', qi.value.trim()); location.hash = '#trades?' + params.toString(); });
}

function tradeRow(t) {
  const tag = state.tags[t.id] || {};
  return `<a class="item" href="#trade/${encodeURIComponent(t.id)}">
    <div>
      <div><span class="sym">${esc(t.symbol)}</span> <span class="badge">${t.side}</span> ${t.open ? '<span class="badge warn">open</span>' : ''}</div>
      <div class="meta">${fmtDate(t.date)} · ${fmtTime(t.entryTime)} · ${t.qty} sh</div>
      <div class="meta">${tag.pattern ? esc(patternLabel(tag.pattern)) : '<span class="badge warn">no pattern</span>'}</div>
    </div>
    <div class="amt ${cls(t.pnl)}">${t.open ? '–' : money(t.pnl)}</div>
  </a>`;
}

// ---------- Trade detail ----------

function tradeDetail(id) {
  const t = trades.find((x) => x.id === id);
  if (!t) { setTitle('Trade'); html('<div class="empty-state">Trade not found.</div>'); return; }
  setTitle(`${t.symbol} · ${t.side}`);
  const tag = state.tags[t.id] || {};
  const m = C.tradeMetrics(t, tag);
  const dur = t.exitTime ? Math.round((new Date(t.exitTime) - new Date(t.entryTime)) / 60000) : null;
  html(`
    <div class="card">
      <div class="row between"><div><div class="small muted">${fmtDate(t.date)} · ${C.SOURCES[t.source] || t.source}</div>
      <div class="hero ${cls(t.pnl)}">${t.open ? 'Open' : money(t.pnl)}</div></div>
      <div style="text-align:right" class="small muted">${t.qty} shares<br>gross ${money(t.gross)}<br>fees ${money(-t.totalFees)}</div></div>
      <div class="spacer"></div>
      <div class="mini">
        <div><div class="k">Entry</div><div class="v">${num(t.entryPrice, 4)}</div><div class="small muted">${fmtTime(t.entryTime)}</div></div>
        <div><div class="k">Exit</div><div class="v">${t.exitPrice == null ? '–' : num(t.exitPrice, 4)}</div><div class="small muted">${fmtTime(t.exitTime)}</div></div>
        <div><div class="k">Held</div><div class="v">${dur == null ? '–' : dur < 60 ? dur + ' min' : (dur / 60).toFixed(1) + ' h'}</div></div>
        <div><div class="k">Planned R:R</div><div class="v">${m.plannedRR == null ? '–' : '1:' + num(m.plannedRR, 2)}</div></div>
        <div><div class="k">Realized R</div><div class="v ${cls(m.realizedR)}">${m.realizedR == null ? '–' : num(m.realizedR, 2) + 'R'}</div></div>
        <div><div class="k">Risk</div><div class="v">${m.risk == null ? '–' : money(m.risk, false)}</div></div>
      </div>
    </div>
    <div class="card" id="chart-card">
      <h2>Chart of the day · replay</h2>
      <div id="replay-slot"></div>
      <div class="spacer"></div>
      <a class="btn secondary" href="${C.tradingViewUrl(t)}" target="_blank" rel="noopener">Open ${esc(t.symbol)} in TradingView</a>
      <p class="small muted">To replay this day in TradingView instead: tap the Replay button (⏪), choose “Select date”, pick <b>${fmtDate(t.date)}</b>, then press play.</p>
    </div>
    <div class="card form">
      <h2>Your plan</h2>
      <label>Pattern<select id="pattern">${patternOptions(tag.pattern)}</select></label>
      <div id="checks"></div>
      <div class="two">
        <label>Stop price<input id="stop" inputmode="decimal" value="${esc(tag.stop ?? '')}" placeholder="e.g. ${num(t.side === 'short' ? t.entryPrice * 1.05 : t.entryPrice * 0.95, 2)}"></label>
        <label>Target price<input id="target" inputmode="decimal" value="${esc(tag.target ?? '')}" placeholder="e.g. ${num(t.side === 'short' ? t.entryPrice * 0.9 : t.entryPrice * 1.1, 2)}"></label>
      </div>
      ${t.side === 'short' ? `<div class="two">
        <label>Locate cost ($ total)<input id="locate" inputmode="decimal" value="${esc(tag.locate ?? '')}" placeholder="estimate ${num(t.qty * { ...C.DEFAULT_FEES, ...(state.settings.fees || {}) }.locatePerShare, 2)}"></label>
        <label>Borrow fee ($ total)<input id="borrow" inputmode="decimal" value="${esc(tag.borrow ?? '')}" placeholder="${t.costs.nights ? 'estimate by rate' : 'day trade: 0'}"></label>
      </div>` : ''}
      <div><div class="small muted" style="margin-bottom:6px">Plan respected?</div><div class="chips" id="plan">
        <button type="button" class="chip" data-v="yes">✓ Yes</button><button type="button" class="chip" data-v="no">✗ No</button>
        <span class="small muted" id="planauto" style="align-self:center"></span></div></div>
      <div><div class="small muted" style="margin-bottom:6px">Grade</div><div class="chips" id="grade">${['A', 'B', 'C'].map((g) => `<button type="button" class="chip ${tag.grade === g ? 'on' : ''}" data-v="${g}">${g}</button>`).join('')}</div></div>
      <div><div class="small muted" style="margin-bottom:6px">Mistakes</div><div class="chips" id="mistakes">${mistakesList().map((x) => `<button type="button" class="chip ${(tag.mistakes || []).includes(x) ? 'on bad' : ''}" data-v="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>
      <label>Notes<textarea id="notes" placeholder="What went well, what to fix…">${esc(tag.notes ?? '')}</textarea></label>
      <div class="small muted" id="saved"></div>
    </div>
    <div class="card" id="costs"></div>
    ${t.fills.length ? `<div class="card"><h2>Fills</h2><div class="table-wrap"><table>
      <tr><th>Time</th><th>Side</th><th>Qty</th><th>Price</th><th>Fees</th></tr>
      ${t.fills.map((f) => `<tr><td>${fmtTime(f.time)}</td><td>${f.side}</td><td>${+f.qty.toFixed(4)}</td><td>${num(f.price, 4)}</td><td>${num(f.fees, 2)}</td></tr>`).join('')}
    </table></div></div>` : ''}
    <a class="btn" href="#sim?symbol=${encodeURIComponent(t.symbol)}&date=${t.date}">▶ Re-trade this day in the simulator</a>
    <div class="spacer"></div>
    <a class="btn secondary" href="#libadd?symbol=${encodeURIComponent(t.symbol)}&date=${t.date}&pattern=${encodeURIComponent(tag.pattern || '')}&exchange=${encodeURIComponent(t.exchange || '')}">＋ Add this chart to the library</a>
    <div class="spacer"></div>
    ${t.manual ? '<button class="danger" id="del">Delete this trade</button>' : ''}
  `);
  const savedEl = document.getElementById('saved');
  const persist = async () => {
    const v = (id) => document.getElementById(id).value.trim();
    const opt = (id) => (document.getElementById(id) ? v(id).replace(',', '.') : '');
    const checks = {};
    document.querySelectorAll('#checks input[data-c]').forEach((c) => { if (c.checked) checks[c.dataset.c] = true; });
    const wasReviewed = planStatus(t) != null;
    const n = { pattern: v('pattern'), stop: v('stop').replace(',', '.'), target: v('target').replace(',', '.'), locate: opt('locate'), borrow: opt('borrow'), notes: document.getElementById('notes').value,
      checks, mistakes: [...document.querySelectorAll('#mistakes .chip.on')].map((c) => c.dataset.v), grade: document.querySelector('#grade .chip.on')?.dataset.v || '',
      plan: document.querySelector('#plan .chip.on')?.dataset.v || '' };
    state.tags[t.id] = n;
    if (!wasReviewed && planStatus(t) != null) G.logActivity(state.settings, 'review');
    await save();
    const mm = C.tradeMetrics(t, n);
    if (!document.body.contains(savedEl)) return; // page changed meanwhile
    renderCosts(trades.find((x) => x.id === t.id) || t);
    renderPlan();
    savedEl.textContent = 'Saved' + (mm.plannedRR != null ? ` · planned R:R 1:${num(mm.plannedRR, 2)}` : '') + (mm.realizedR != null ? ` · realized ${num(mm.realizedR, 2)}R` : '');
  };
  for (const id of ['pattern', 'stop', 'target', 'notes', 'locate', 'borrow']) document.getElementById(id)?.addEventListener('change', persist);
  const renderChecks = () => {
    const crit = criteriaFor(document.getElementById('pattern').value);
    const cur = state.tags[t.id]?.checks || {};
    const box = document.getElementById('checks');
    box.innerHTML = crit.length ? `<div class="small muted" style="margin-bottom:6px">Playbook checklist: did this trade meet your criteria?</div>
      ${crit.map((c) => `<label class="check"><input type="checkbox" data-c="${esc(c)}" ${cur[c] ? 'checked' : ''}><span>${esc(c)}</span></label>`).join('')}`
      : (document.getElementById('pattern').value ? `<div class="small muted">No checklist for this pattern yet. <a href="#pb/${encodeURIComponent(document.getElementById('pattern').value)}">Write your rules in the Playbook ›</a></div>` : '');
    box.querySelectorAll('input').forEach((i) => i.addEventListener('change', persist));
  };
  const renderPlan = () => {
    const tg = state.tags[t.id] || {};
    const manual = tg.plan;
    const st = planStatus(t);
    document.querySelectorAll('#plan .chip').forEach((c) => {
      c.classList.toggle('on', manual ? c.dataset.v === manual : false);
      c.classList.toggle('bad', c.dataset.v === 'no' && manual === 'no');
    });
    document.getElementById('planauto').textContent = manual ? '' : st === 'followed' ? 'Auto: yes (checklist complete, no mistakes)' : st === 'broken' ? (tg.pattern === C.IMPULSE ? 'Off-plan trade: counts as not respected' : 'Auto: no (checklist incomplete or mistakes)') : 'Not reviewed yet';
  };
  document.getElementById('plan').onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    const was = b.classList.contains('on');
    document.querySelectorAll('#plan .chip').forEach((x) => x.classList.remove('on'));
    if (!was) b.classList.add('on');
    persist();
  };
  document.getElementById('pattern').addEventListener('change', renderChecks);
  renderChecks();
  renderPlan();
  document.getElementById('grade').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; const was = b.classList.contains('on'); document.querySelectorAll('#grade .chip').forEach((x) => x.classList.remove('on')); if (!was) b.classList.add('on'); persist(); };
  document.getElementById('mistakes').onclick = (e) => { const b = e.target.closest('.chip'); if (!b) return; b.classList.toggle('on'); b.classList.toggle('bad', b.classList.contains('on')); persist(); };
  renderCosts(t);
  const del = document.getElementById('del');
  if (del) del.onclick = async () => {
    if (!confirm('Delete this trade?')) return;
    state.manual = state.manual.filter((x) => x.id !== t.id);
    delete state.tags[t.id];
    await save();
    location.hash = '#trades';
  };
  mountReplay(document.getElementById('replay-slot'), t, new Proxy({}, { get: (_, k) => state.tags[t.id]?.[k] }), state.settings, save);
}

// ---------- More ----------

function more() {
  setTitle('Settings');
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  html(`
    <div class="card form" id="syncstate"></div>
    <div class="list">
      <a class="item" href="#import"><div><b>Import trades (CSV)</b><div class="meta">TradingView · paper or live account</div></div><span>›</span></a>
      <a class="item" href="#add"><div><b>Add a trade by hand</b></div><span>›</span></a>
    </div>
    <div class="spacer"></div>
    <div class="card">
      <h2>Backup</h2>
      <p class="small muted">Your trades are stored on this device${Sync.getUser() ? ' and in your cloud sync' : ''}. Save a backup file to iCloud Drive or Files now and then, and use it to move your journal to another device.</p>
      <div class="row" style="flex-wrap:wrap"><button id="backup">Save backup</button><label class="btn secondary">Restore backup<input type="file" id="restore" accept=".json,application/json" hidden></label></div>
      <div class="small muted" id="bmsg"></div>
    </div>
    <div class="card form" id="chartdata">
      <h2>Chart data (for the in-app replay chart)</h2>
      <p class="small muted">The chart of each trade day uses free 1–5 minute bars from Alpaca. Create a free account at <a href="https://alpaca.markets" target="_blank" rel="noopener">alpaca.markets</a>, open the Paper Trading dashboard, generate an API key, and paste the key ID and secret here. They stay on this device and are not included in backups.</p>
      <label>API key ID<input id="akid" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label>API secret<input id="aksec" type="password" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label>Times in my imported files are in<select id="tz"><option value="ET">New York time (ET)</option><option value="local">This device's time zone</option></select></label>
      <div class="row" style="flex-wrap:wrap"><button id="savekeys" class="secondary">Save</button><button id="prefetch" class="secondary">Save charts for offline</button></div>
      <div class="small muted" id="kmsg"></div>
    </div>
    <div class="card form" id="feecard"></div>
    <a class="card row between" href="#playbook" style="text-decoration:none;color:inherit"><span><b>Patterns</b><br><span class="small muted">Create, rename and delete your setups in the Playbook</span></span><span class="muted">›</span></a>
    <div class="card form"><h2>Mistake tags</h2><p class="small muted">One per line. You tick them on a trade, and the Journal shows what each costs you.</p>
      <textarea id="mist" rows="6">${esc(mistakesList().join('\n'))}</textarea><div class="small muted" id="mistmsg"></div></div>
    ${standalone ? '' : `<div class="card"><h2>Install on iPhone / iPad</h2><p class="small">In Safari, tap the Share button, then <b>Add to Home Screen</b>. The app then opens full screen and works without internet.</p></div>`}
    <div class="card">
      <h2>Data</h2>
      <p class="small muted">${Sync.getUser() ? 'Cloud sync is on, so this also deletes the data on your other devices. ' : ''}${state.fills.length} imported fills · ${state.manual.length} manual trades · ${trades.length} trades in total · ${state.library.length} library charts.</p>
      <button class="danger" id="wipe">Delete all data on this device</button>
    </div>
    <p class="small muted" style="text-align:center">Trade Review · version 14 · works offline</p>
  `);
  document.getElementById('backup').onclick = async () => {
    const data = { app: 'trade-review', version: 1, exported: new Date().toISOString(), state };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const name = `trade-review-backup-${isoDate(new Date())}.json`;
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  document.getElementById('restore').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'trade-review' || !data.state) throw new Error('Not a Trade Review backup');
      if (!confirm(`Replace the data on this device with the backup from ${data.exported?.slice(0, 10)}?`)) return;
      Object.assign(state, data.state);
      await save();
      document.getElementById('bmsg').textContent = 'Backup restored.';
    } catch (err) { document.getElementById('bmsg').textContent = 'Could not restore: ' + err.message; }
  };
  renderSyncCard();
  getKeys().then((k) => { if (k) { document.getElementById('akid').value = k.id; document.getElementById('aksec').value = k.secret; } });
  document.getElementById('tz').value = state.settings.tz || 'ET';
  const kmsg = document.getElementById('kmsg');
  document.getElementById('savekeys').onclick = async () => {
    const id = document.getElementById('akid').value.trim();
    const secret = document.getElementById('aksec').value.trim();
    await setKeys(id && secret ? { id, secret } : null);
    state.settings.tz = document.getElementById('tz').value;
    await save();
    kmsg.textContent = id && secret ? 'Saved. Open any trade to see its chart.' : 'Key removed.';
  };
  document.getElementById('prefetch').onclick = async (e) => {
    e.target.disabled = true;
    const tf = state.settings.chartTf || '5';
    kmsg.textContent = 'Starting…';
    await prefetchAll(trades.concat(state.library.map(libAsTrade)), tf, (p) => {
      kmsg.innerHTML = p.error ? p.error : `Saved ${p.done} of ${p.total} trade days (${tf}-min bars)${p.failed ? `, ${p.failed} failed` : ''}.`;
    });
    e.target.disabled = false;
  };
  feeEditor(document.getElementById('feecard'));
  document.getElementById('mist').addEventListener('change', async (e) => {
    state.settings.mistakes = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean);
    await save();
    document.getElementById('mistmsg').textContent = 'Saved';
  });
  document.getElementById('wipe').onclick = async () => {
    if (!confirm('Delete every trade, tag and setting on this device? Save a backup first if unsure.')) return;
    state.fills = []; state.manual = []; state.tags = {}; state.library = [];
    state.settings = { patterns: [], mappings: {} };
    await save();
    route();
  };
}

// ---------- Import ----------

function importView() {
  setTitle('Import');
  html(`
    <div class="card">
      <h2>1. Export from your platform</h2>
      <details open><summary><b>TradingView (paper or live account)</b></summary><p class="small">On a computer, open the trading panel under the chart (Paper Trading or your connected broker), go to <b>Order History</b>, open the column settings and turn on all columns, then use the download icon (top-right of the table) and pick Order history.</p></details>
      <p class="small muted">Re-importing the same file is safe: fills already in the app are skipped.</p>
    </div>
    <div class="card form">
      <h2>2. Choose the file</h2>
      <input type="file" id="file" accept=".csv,.txt,text/csv">
      <div id="mapping"></div>
    </div>`);
  document.getElementById('file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    const buf = new Uint8Array(await f.slice(0, 4).arrayBuffer());
    const box = document.getElementById('mapping');
    if (buf[0] === 0x50 && buf[1] === 0x4b) { box.innerHTML = `<p class="neg">This is an Excel (.xlsx) file. Open it in Numbers or Excel and export it as CSV, then choose the CSV here.</p>`; return; }
    const parsed = C.parseCSV(await f.text());
    if (!parsed.headers.length) { box.innerHTML = '<p class="neg">The file looks empty.</p>'; return; }
    showMapping(box, parsed, f.name);
  };
}

function showMapping(box, parsed, fileName) {
  const sig = 'm' + Sync.h(parsed.headers.join('|').toLowerCase());
  const remembered = state.settings.mappings[sig];
  const mapping = remembered ? { ...remembered.mapping } : C.guessMapping(parsed.headers, parsed.rows[0]);
  let source = remembered ? remembered.source : C.guessSource(parsed.headers);
  if (!C.IMPORT_SOURCES.includes(source)) source = 'tv_paper';
  const colOpts = (sel) => `<option value="-1">—</option>` + parsed.headers.map((h, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(h || `Column ${i + 1}`)}</option>`).join('');
  box.innerHTML = `
    <h2>3. Check the columns</h2>
    <p class="small muted">${esc(fileName)} · ${parsed.rows.length} rows. I matched the columns automatically; fix any that look wrong.</p>
    <label>Account<select id="src">${C.IMPORT_SOURCES.map((k) => `<option value="${k}" ${k === source ? 'selected' : ''}>${C.SOURCES[k]}</option>`).join('')}</select></label>
    <p class="small muted">Paper: the app simulates fees. Live: the app uses only the fees in your file, plus any locate or borrow cost you enter on a trade.</p>
    ${C.FIELDS.map((f) => `<label>${f.label}<select data-f="${f.id}">${colOpts(mapping[f.id] ?? -1)}</select></label>`).join('')}
    <label>Fee columns (added together)<div class="small" id="feecols">${parsed.headers.map((h, i) => `<label style="display:inline-flex;gap:4px;margin-right:10px;align-items:center"><input type="checkbox" value="${i}" ${mapping.fees?.includes(i) ? 'checked' : ''} style="min-height:auto;width:auto">${esc(h)}</label>`).join('')}</div></label>
    <div id="preview"></div>
    <button id="go">Import</button>
    <div id="result"></div>`;
  const read = () => {
    box.querySelectorAll('select[data-f]').forEach((s) => (mapping[s.dataset.f] = +s.value));
    mapping.fees = [...box.querySelectorAll('#feecols input:checked')].map((c) => +c.value);
    source = box.querySelector('#src').value;
  };
  const preview = () => {
    read();
    const { fills, skipped } = C.rowsToFills(parsed.rows, mapping, source);
    const tr = C.buildTrades(fills);
    box.querySelector('#preview').innerHTML = `<div class="note">${fills.length} fills → ${tr.length} trades${skipped.length ? `, ${skipped.length} rows skipped (${esc(skipped.slice(0, 3).map((s) => `row ${s.row}: ${s.reason}`).join('; '))}${skipped.length > 3 ? '…' : ''})` : ''}.</div>
      ${fills.length ? `<div class="table-wrap"><table><tr><th>Time</th><th>Symbol</th><th>Side</th><th>Qty</th><th>Price</th><th>Fees</th></tr>${fills.slice(0, 5).map((f) => `<tr><td>${f.time.replace('T', ' ')}</td><td>${esc(f.symbol)}</td><td>${f.side}</td><td>${f.qty}</td><td>${f.price}</td><td>${f.fees.toFixed(2)}</td></tr>`).join('')}</table></div>` : ''}`;
    box.querySelector('#go').disabled = !fills.length;
    return fills;
  };
  box.addEventListener('change', preview);
  preview();
  box.querySelector('#go').onclick = async () => {
    const fills = preview();
    const have = new Set(state.fills.map((f) => f.key));
    const fresh = fills.filter((f) => !have.has(f.key));
    state.fills.push(...fresh);
    state.settings.mappings[sig] = { mapping: { ...mapping }, source };
    await save();
    box.querySelector('#result').innerHTML = `<p class="pos"><b>Imported ${fresh.length} new fills</b>${fills.length - fresh.length ? ` (${fills.length - fresh.length} already in the app)` : ''}.</p><p><a class="btn" href="#trades?untagged=1">Tag patterns and stops</a></p>`;
  };
}

// ---------- Manual trade ----------

function addTrade() {
  setTitle('Add a trade');
  const now = new Date();
  const local = `${isoDate(now)}T09:30`;
  html(`<div class="card form">
    <div class="two">
      <label>Ticker<input id="sym" autocapitalize="characters" placeholder="ABCD"></label>
      <label>Direction<select id="side"><option value="short">Short</option><option value="long">Long</option></select></label>
    </div>
    <div class="two">
      <label>Entry time<input id="et" type="datetime-local" value="${local}"></label>
      <label>Exit time<input id="xt" type="datetime-local" value="${local}"></label>
    </div>
    <div class="two">
      <label>Avg entry price<input id="ep" inputmode="decimal"></label>
      <label>Avg exit price<input id="xp" inputmode="decimal"></label>
    </div>
    <div class="two">
      <label>Shares<input id="qty" inputmode="numeric"></label>
      <label>Fees ($)<input id="fees" inputmode="decimal" value="0"></label>
    </div>
    <label>Account<select id="acct"><option value="paper">Paper</option><option value="live">Live</option></select></label>
    <label>Pattern<select id="pattern">${patternOptions('')}</select></label>
    <div class="two">
      <label>Stop price<input id="stop" inputmode="decimal"></label>
      <label>Target price<input id="target" inputmode="decimal"></label>
    </div>
    <label>Notes<textarea id="notes"></textarea></label>
    <button id="save">Save trade</button>
    <div id="err" class="neg small"></div>
  </div>`);
  document.getElementById('save').onclick = async () => {
    const v = (id) => document.getElementById(id).value.trim().replace(',', '.');
    const m = {
      id: 'm_' + Date.now().toString(36), symbol: v('sym').toUpperCase(), side: v('side'), account: v('acct'),
      entryTime: v('et').length === 16 ? v('et') + ':00' : v('et'), exitTime: v('xt').length === 16 ? v('xt') + ':00' : v('xt'),
      entryPrice: +v('ep'), exitPrice: +v('xp'), qty: +v('qty'), fees: +v('fees') || 0,
    };
    if (!m.symbol || !(m.entryPrice > 0) || !(m.exitPrice > 0) || !(m.qty > 0) || !m.entryTime) {
      document.getElementById('err').textContent = 'Please fill ticker, entry time, prices and shares.'; return;
    }
    state.manual.push(m);
    state.tags[m.id] = { pattern: v('pattern'), stop: v('stop'), target: v('target'), notes: document.getElementById('notes').value };
    await save();
    location.hash = '#trade/' + encodeURIComponent(m.id);
  };
}

// ---------- Boot ----------

load().then(() => {
  document.getElementById('f-period').value = ui.period;
  document.getElementById('f-account').value = ui.account;
  route();
  Sync.init({ remote: onRemote, statusCb: onSyncStatus });
  runIntro({
    needLogin: async () => {
      if (localStorage.getItem('skipLogin') || !navigator.onLine || !(await Sync.getConfig())) return false;
      await Sync.authKnown();
      return !Sync.getUser() && Sync.getStatus() !== 'error';
    },
    signIn: Sync.signIn, resetPassword: Sync.resetPassword, friendly,
  });
});

// ---------- Cloud sync card (More) ----------

function parseConfig(text) {
  const body = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  const cfg = {};
  for (const m of body.matchAll(/["']?(\w+)["']?\s*:\s*["']([^"']*)["']/g)) cfg[m[1]] = m[2];
  if (!cfg.apiKey || !cfg.projectId || !cfg.appId) throw new Error('That doesn’t look like a Firebase config (apiKey, projectId and appId are needed).');
  return cfg;
}

async function renderSyncCard() {
  const box = document.getElementById('syncstate');
  if (!box) return;
  const st = Sync.getStatus();
  const u = Sync.getUser();
  const cfg = await Sync.getConfig();
  let body = '<h2>Cloud sync</h2>';
  if (!cfg) {
    body += `<p class="small muted">Sync your trades between your computer, iPhone and iPad through your own free Firebase project. Follow the setup steps, then paste the web app config here.</p>
      <label>Firebase config<textarea id="cfg" placeholder="const firebaseConfig = { apiKey: ... }"></textarea></label>
      <button id="savecfg" class="secondary">Save config</button>`;
  } else if (!u) {
    body += `<p class="small muted">Sign in with the same email and password on every device. The first time, tap “Create account”.</p>
      <label>Email<input id="em" type="email" autocomplete="username" autocapitalize="off"></label>
      <label>Password<input id="pw" type="password" autocomplete="current-password"></label>
      <div class="row" style="flex-wrap:wrap"><button id="si">Sign in</button><button id="su" class="secondary">Create account</button><button id="rp" class="secondary">Forgot password</button></div>
      ${Sync.builtInConfig() ? '' : '<button id="clrcfg" class="danger">Remove Firebase config</button>'}`;
  } else {
    body += `<p><b>${st === 'on' ? 'Synced' : st === 'syncing' ? 'Syncing…' : st === 'error' ? 'Sync problem' : st}</b> · signed in as ${esc(u.email)}</p>
      <p class="small muted">Imports, tags and notes made on any signed-in device show up on the others. Offline changes are sent when you’re back online.</p>
      <button id="so" class="secondary">Sign out</button>`;
  }
  body += '<div class="small" id="smsg"></div>';
  box.innerHTML = body;
  const msg = (t, bad) => { const e = box.querySelector('#smsg'); e.className = 'small ' + (bad ? 'neg' : 'muted'); e.textContent = t; };
  if (st === 'error') msg(document.getElementById('syncdot')?.title || 'Sync error', true);
  const on = (id, fn) => { const e = box.querySelector('#' + id); if (e) e.onclick = async () => { try { await fn(); } catch (err) { msg(friendly(err), true); } }; };
  on('savecfg', async () => { await Sync.setConfig(parseConfig(box.querySelector('#cfg').value)); location.reload(); });
  on('clrcfg', async () => { await Sync.setConfig(null); location.reload(); });
  const creds = () => [box.querySelector('#em').value.trim(), box.querySelector('#pw').value];
  on('si', async () => { msg('Signing in…'); await Sync.signIn(...creds(), false); });
  on('su', async () => { msg('Creating account…'); await Sync.signIn(...creds(), true); });
  on('rp', async () => { await Sync.resetPassword(creds()[0]); msg('Password reset email sent.'); });
  on('so', async () => { await Sync.signOutNow(); });
}
function friendly(e) {
  const c = e.code || '';
  if (c.includes('invalid-credential') || c.includes('wrong-password') || c.includes('user-not-found')) return 'Email or password is wrong.';
  if (c.includes('email-already-in-use')) return 'That email already has an account. Tap Sign in instead.';
  if (c.includes('weak-password')) return 'Use a password of at least 6 characters.';
  if (c.includes('operation-not-allowed')) return 'Email/password sign-in isn’t enabled in Firebase yet (see setup step 3).';
  if (c.includes('network')) return 'No connection. Try again when you’re online.';
  return e.message || String(e);
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- Pattern editor (More) ----------

function patternUsage(name, isGroup) {
  const hit = (p) => p && (p === name || (isGroup && p.startsWith(name + ' / ')));
  return {
    trades: Object.values(state.tags).filter((t) => hit(t.pattern)).length,
    lib: state.library.filter((e) => hit(e.pattern)).length,
  };
}
function renamePattern(from, to, isGroup) {
  const map = (p) => {
    if (!p) return p;
    if (p === from) return to;
    if (isGroup && p.startsWith(from + ' / ')) return to + p.slice(from.length);
    return p;
  };
  for (const t of Object.values(state.tags)) t.pattern = map(t.pattern);
  for (const e of state.library) e.pattern = map(e.pattern);
}
function clearPattern(name, isGroup) {
  const hit = (p) => p && (p === name || (isGroup && p.startsWith(name + ' / ')));
  for (const t of Object.values(state.tags)) if (hit(t.pattern)) t.pattern = '';
  for (const e of state.library) if (hit(e.pattern)) e.pattern = '';
}


// ---------- Library ----------

const libAsTrade = (e) => ({
  id: 'lib_' + e.id, symbol: e.symbol, exchange: e.exchange || '', date: e.date,
  entryTime: e.date + 'T09:30:00', exitTime: null, fills: [], noFills: true, side: 'short', qty: 0, entryPrice: 0,
});
const tradesOn = (symbol, date) => trades.filter((t) => t.symbol === symbol && t.date === date);

function library(_, params) {
  setTitle('Library');
  const pat = params.get('pattern') || '';
  const q = (params.get('q') || '').toUpperCase();
  const tradedF = params.get('traded') || '';
  let list = state.library.slice();
  if (pat === '__none') list = list.filter((e) => !e.pattern);
  else if (pat) list = list.filter((e) => e.pattern === pat || C.patternGroup(e.pattern) === pat);
  if (q) list = list.filter((e) => e.symbol.includes(q));
  if (tradedF) list = list.filter((e) => (tradesOn(e.symbol, e.date).length > 0) === (tradedF === 'yes'));
  list.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.symbol < b.symbol ? -1 : 1));
  // pattern filter options with counts
  const count = (p, grp) => state.library.filter((e) => (grp ? C.patternGroup(e.pattern) === p : e.pattern === p)).length;
  let opts = `<option value="">All patterns (${state.library.length})</option>`;
  for (const g of state.settings.patterns) {
    opts += `<option value="${esc(g.group)}" ${pat === g.group ? 'selected' : ''}>${esc(g.group)} (${count(g.group, true)})</option>`;
    for (const it of g.items) { const v = g.group + ' / ' + it; opts += `<option value="${esc(v)}" ${pat === v ? 'selected' : ''}>  › ${esc(it)} (${count(v)})</option>`; }
  }
  opts += `<option value="__none" ${pat === '__none' ? 'selected' : ''}>No pattern (${state.library.filter((e) => !e.pattern).length})</option>`;
  html(`<div class="row" style="margin-bottom:8px;gap:6px">
      <select id="lp" style="flex:1;min-width:0">${opts}</select>
      <a class="btn" href="#libadd">＋ Add</a>
    </div>
    <div class="row" style="margin-bottom:10px;gap:6px">
      <input id="lq" placeholder="Search ticker" value="${esc(q)}" autocapitalize="characters" style="flex:1;min-width:0">
      <select id="lt"><option value="">Traded or not</option><option value="yes" ${tradedF === 'yes' ? 'selected' : ''}>I traded it</option><option value="no" ${tradedF === 'no' ? 'selected' : ''}>Not traded</option></select>
    </div>
    ${state.library.length ? `<div class="small muted" style="margin-bottom:8px">${list.length} chart${list.length === 1 ? '' : 's'}</div>` : ''}
    <div class="list">${list.map((e) => {
      const tr = tradesOn(e.symbol, e.date);
      const pnl = tr.reduce((s, t) => s + (t.open ? 0 : t.pnl), 0);
      return `<a class="item" href="#lib/${encodeURIComponent(e.id)}">
        <div><div><span class="sym">${esc(e.symbol)}</span> ${tr.length ? '<span class="badge">traded</span>' : ''}</div>
        <div class="meta">${fmtDate(e.date)}</div>
        <div class="meta">${e.pattern ? esc(patternLabel(e.pattern)) : '<span class="badge warn">no pattern</span>'}</div></div>
        <div class="amt ${cls(pnl)}">${tr.length ? money(pnl) : '<span class="muted">›</span>'}</div></a>`;
    }).join('') || `<div class="empty-state">${state.library.length ? 'No charts match these filters.' : 'Your library is empty.<br>Add a ticker, a date and a pattern to start building your workbook.'}</div>`}</div>`);
  const go = () => {
    const p = new URLSearchParams();
    const v = (id) => document.getElementById(id).value.trim();
    if (v('lp')) p.set('pattern', v('lp'));
    if (v('lq')) p.set('q', v('lq'));
    if (v('lt')) p.set('traded', v('lt'));
    location.hash = '#library' + (p.toString() ? '?' + p : '');
  };
  ['lp', 'lt', 'lq'].forEach((id) => document.getElementById(id).addEventListener('change', go));
}

function symbolSuggestions() {
  return [...new Set(trades.map((t) => t.symbol).concat(state.library.map((e) => e.symbol)))].sort();
}

function libAdd(_, params) {
  setTitle('Add to library');
  const today = isoDate(new Date());
  html(`<div class="card form">
    <label>Ticker<div class="ac"><input id="ls" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Type a ticker or company name" value="${esc(params.get('symbol') || '')}"><div class="ac-list" id="aclist" hidden></div></div></label>
    <div class="small muted" id="lsinfo"></div>
    <label>Date<input id="ld" type="date" max="${today}" value="${esc(params.get('date') || '')}"></label>
  </div>
  <div class="card" id="prevcard" hidden><h2 id="prevtitle">Chart of the day</h2><div id="replay-slot"></div></div>
  <div class="card form">
    <label>Pattern<select id="lpat">${patternOptions(params.get('pattern') || '')}</select></label>
    ${state.settings.patterns.length ? '' : '<div class="note">Create your patterns first in the <a href="#playbook">Playbook</a>.</div>'}
    <label>Notes<textarea id="ln" placeholder="What makes this a textbook example? Key levels, volume, catalyst…"></textarea></label>
    <button id="lsave">Save to library</button>
    <div class="neg small" id="lerr"></div>
  </div>`);
  const si = document.getElementById('ls');
  const di = document.getElementById('ld');
  const info = document.getElementById('lsinfo');
  let exchange = params.get('exchange') || '';
  tickerAutocomplete(si, document.getElementById('aclist'), (a) => { exchange = a.x || exchange; info.textContent = a.n ? `${a.n} · ${a.x}` : ''; preview(); });
  let shown = '';
  const preview = () => {
    const symbol = si.value.trim().toUpperCase();
    const date = di.value;
    if (!symbol || !date || `${symbol}|${date}` === shown) return;
    shown = `${symbol}|${date}`;
    const card = document.getElementById('prevcard');
    card.hidden = false;
    document.getElementById('prevtitle').textContent = `${symbol} · ${fmtDate(date)}`;
    const slot = document.getElementById('replay-slot');
    slot.innerHTML = '';
    mountReplay(slot, libAsTrade({ id: 'preview', symbol, date, exchange }), {}, state.settings, save);
  };
  di.addEventListener('change', preview);
  si.addEventListener('change', () => setTimeout(preview, 150));
  preview();
  document.getElementById('lsave').onclick = async () => {
    const symbol = si.value.trim().toUpperCase().replace(/^.*:/, '');
    const date = di.value;
    const err = document.getElementById('lerr');
    if (!symbol) { err.textContent = 'Enter a ticker.'; return; }
    if (!date) { err.textContent = 'Pick the date of the chart.'; return; }
    const dup = state.library.find((e) => e.symbol === symbol && e.date === date);
    if (dup && !confirm(`${symbol} on ${date} is already in the library. Add it again?`)) return;
    const e = {
      id: 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      symbol, date, exchange,
      pattern: document.getElementById('lpat').value,
      notes: document.getElementById('ln').value,
      created: new Date().toISOString(),
    };
    state.library.push(e);
    G.logActivity(state.settings, 'lib');
    await save();
    location.hash = '#lib/' + encodeURIComponent(e.id);
  };
}

// Ticker search: your own tickers first, then Alpaca's list of US stocks (ticker + company name).
function tickerAutocomplete(input, list, onPick) {
  let assets = [];
  const mine = symbolSuggestions();
  loadAssets().then((a) => { if (a) assets = a; render(); });
  let items = [];
  let active = -1;
  const render = () => {
    const q = input.value.trim().toUpperCase();
    if (!q || document.activeElement !== input) { list.hidden = true; return; }
    const seen = new Set();
    const out = [];
    const push = (a) => { if (!seen.has(a.s) && out.length < 8) { seen.add(a.s); out.push(a); } };
    const byS = new Map(assets.map((a) => [a.s, a]));
    for (const s of mine) if (s.startsWith(q)) push(byS.get(s) || { s, n: 'In your journal', x: '' });
    for (const a of assets) if (a.s === q) push(a);
    for (const a of assets) if (a.s.startsWith(q)) push(a);
    if (q.length >= 2) for (const a of assets) if (a.n.toUpperCase().includes(q)) push(a);
    items = out;
    active = -1;
    list.innerHTML = out.map((a, i) => `<div class="ac-item" data-i="${i}"><b>${esc(a.s)}</b><span>${esc(a.n)}</span><em>${esc(a.x)}</em></div>`).join('')
      || `<div class="ac-empty">${assets.length ? 'No match' : 'Add your Alpaca key in Settings › Chart data to search all US stocks'}</div>`;
    list.hidden = false;
  };
  const pick = (a) => { input.value = a.s; list.hidden = true; onPick(a); input.blur(); };
  input.addEventListener('input', render);
  input.addEventListener('focus', render);
  input.addEventListener('blur', () => setTimeout(() => (list.hidden = true), 200));
  input.addEventListener('keydown', (e) => {
    if (list.hidden || !items.length) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      list.querySelectorAll('.ac-item').forEach((el, i) => el.classList.toggle('on', i === active));
    } else if (e.key === 'Enter') { e.preventDefault(); pick(items[Math.max(0, active)]); }
  });
  list.addEventListener('pointerdown', (e) => { const el = e.target.closest('.ac-item'); if (el) { e.preventDefault(); pick(items[+el.dataset.i]); } });
  // Show the company name for a prefilled ticker.
  loadAssets().then((a) => { const m = a && a.find((x) => x.s === input.value.trim().toUpperCase()); if (m) onPick(m); });
}

let assetsP = null;
function loadAssets() {
  if (!assetsP) assetsP = (async () => {
    const cached = await S.get('assets');
    if (cached && Date.now() - cached.at < 7 * 864e5) return cached.list;
    const keys = await getKeys();
    if (!keys || !navigator.onLine) return cached ? cached.list : null;
    try {
      const r = await fetch('https://paper-api.alpaca.markets/v2/assets?status=active&asset_class=us_equity', { headers: { 'APCA-API-KEY-ID': keys.id, 'APCA-API-SECRET-KEY': keys.secret } });
      if (!r.ok) return cached ? cached.list : null;
      const list = (await r.json()).filter((a) => a.tradable).map((a) => ({ s: a.symbol, n: a.name, x: a.exchange }));
      await S.set('assets', { at: Date.now(), list });
      return list;
    } catch { return cached ? cached.list : null; }
  })();
  return assetsP;
}

function libDetail(id) {
  const e = state.library.find((x) => x.id === id);
  if (!e) { setTitle('Library'); html('<div class="empty-state">Chart not found.</div>'); return; }
  setTitle(e.symbol);
  const tr = tradesOn(e.symbol, e.date);
  const fake = libAsTrade(e);
  html(`
    <div class="card">
      <div class="small muted">${fmtDate(e.date)}</div>
      <h3 style="margin:2px 0 0">${esc(e.symbol)} ${e.pattern ? `<span class="badge">${esc(patternLabel(e.pattern))}</span>` : ''}</h3>
      ${tr.length ? `<div class="spacer"></div><div class="small">You traded it that day:</div><div class="list" style="margin-top:6px">${tr.map(tradeRow).join('')}</div>` : '<div class="small muted">Not traded.</div>'}
    </div>
    <div class="card" id="chart-card">
      <h2>Chart of the day · replay</h2>
      <div id="replay-slot"></div>
      <div class="spacer"></div>
      <div class="row" style="flex-wrap:wrap"><a class="btn" href="#sim/${encodeURIComponent(e.id)}">▶ Simulate this day</a><a class="btn secondary" href="${C.tradingViewUrl(fake)}" target="_blank" rel="noopener">Open in TradingView</a></div>
      ${simHistory((x) => x.libId === e.id)}
    </div>
    <div class="card form">
      <h2>Classification</h2>
      <label>Pattern<select id="lpat">${patternOptions(e.pattern)}</select></label>
      <label>Date<input id="ld" type="date" value="${esc(e.date)}"></label>
      <label>Notes<textarea id="ln">${esc(e.notes || '')}</textarea></label>
      <div class="small muted" id="lsaved"></div>
    </div>
    <button class="danger" id="ldel">Remove from library</button>`);
  const persist = async () => {
    const newDate = document.getElementById('ld').value || e.date;
    const reload = newDate !== e.date;
    Object.assign(e, { pattern: document.getElementById('lpat').value, date: newDate, notes: document.getElementById('ln').value });
    await save();
    if (reload) route(); else document.getElementById('lsaved').textContent = 'Saved';
  };
  ['lpat', 'ld', 'ln'].forEach((x) => document.getElementById(x).addEventListener('change', persist));
  document.getElementById('ldel').onclick = async () => {
    if (!confirm(`Remove ${e.symbol} (${e.date}) from the library?`)) return;
    state.library = state.library.filter((x) => x.id !== e.id);
    await save();
    location.hash = '#playbook';
  };
  mountReplay(document.getElementById('replay-slot'), tr.length === 1 ? tr[0] : fake, tr.length === 1 ? new Proxy({}, { get: (_, k) => state.tags[tr[0].id]?.[k] }) : {}, state.settings, save);
}

// ---------- Fees ----------

function renderCosts(t) {
  const box = document.getElementById('costs');
  if (!box) return;
  const c = t.costs;
  const row = (k, v, note = '') => (v ? `<tr><td>${k}${note ? ` <span class="muted small">${note}</span>` : ''}</td><td style="text-align:right">${money(-v)}</td></tr>` : '');
  box.innerHTML = `<h2>Fees${c.simulated ? ' <span class="badge warn">includes estimates</span>' : ''}</h2>
    <div class="table-wrap"><table>
      ${row('Broker fees (from import)', c.broker)}
      ${row('Commission', c.commission, 'simulated')}
      ${row('SEC + FINRA TAF', c.regulatory, 'simulated')}
      ${row('Locate', c.locate, c.locateManual ? 'entered' : 'estimate')}
      ${row('Borrow', c.borrow, c.borrowManual ? 'entered' : `estimate, ${c.nights} night${c.nights === 1 ? '' : 's'}`)}
      <tr><td><b>Total</b></td><td style="text-align:right"><b>${money(-c.total)}</b></td></tr>
      <tr><td>Gross P/L</td><td style="text-align:right">${money(t.gross)}</td></tr>
      <tr><td><b>Net P/L</b></td><td style="text-align:right" class="${cls(t.pnl)}"><b>${t.open ? '–' : money(t.pnl)}</b></td></tr>
    </table></div>
    <p class="small muted">Change the estimates in <a href="#settings">Settings › Fees</a>.</p>`;
}

function feeEditor(box) {
  const f = { ...C.DEFAULT_FEES, ...(state.settings.fees || {}) };
  const inp = (id, label, step, suffix = '') => `<label>${label}<input id="fe-${id}" inputmode="decimal" value="${f[id]}" data-k="${id}">${suffix}</label>`;
  box.innerHTML = `<h2>Fees</h2>
    <p class="small muted"><b>Paper account:</b> TradingView charges no fees, so the app simulates them: the commission below, SEC and FINRA fees on sells, and locate and borrow estimates on shorts (replaced by the real amount if you enter one on a trade).<br><b>Live account:</b> only the fees from your imported file are used, plus any locate or borrow cost you enter on a trade. Nothing is simulated.</p>
    <div class="two">${inp('perShare', 'Commission $/share')}${inp('minOrder', 'Minimum $/order')}</div>
    <div class="two">${inp('locatePerShare', 'Locate estimate $/share')}${inp('borrowRate', 'Borrow rate %/year')}</div>
    <div class="two">${inp('secPerMillion', 'SEC fee $ per $1M sold')}${inp('tafPerShare', 'FINRA TAF $/share sold')}</div>
    <p class="small muted">Set the commission to what your future broker charges. SEC and TAF are the official 2026 rates.</p>
    <div class="small muted" id="fe-msg"></div>`;
  const saveFees = async () => {
    const n = { ...f };
    box.querySelectorAll('input[data-k]').forEach((i) => { const v = parseFloat(i.value.replace(',', '.')); if (!isNaN(v)) n[i.dataset.k] = v; });
    state.settings.fees = n;
    await save();
    box.querySelector('#fe-msg').textContent = 'Saved. Stats now use these fees.';
  };
  box.querySelectorAll('input').forEach((i) => i.addEventListener('change', () => {
    saveFees();
  }));
}

// ---------- Playbook ----------

const DEFAULT_MISTAKES = ['Entered too early', 'Chased the entry', 'Moved my stop', 'No stop', 'Oversized', 'Exited too early', 'Held too long', 'Revenge trade', 'Not in my playbook'];
const mistakesList = () => state.settings.mistakes || DEFAULT_MISTAKES;
const pbRules = (key) => (state.settings.playbook || {})[key] || {};
// A sub-pattern inherits its group's criteria.
function criteriaFor(pattern) {
  if (!pattern) return [];
  const g = C.patternGroup(pattern);
  const out = [...(pbRules(g).criteria || [])];
  if (pattern !== g) for (const c of pbRules(pattern).criteria || []) if (!out.includes(c)) out.push(c);
  return out;
}
const matchesPattern = (p, key, isGroup) => p && (p === key || (isGroup && C.patternGroup(p) === key));
// Plan compliance: a trade "followed the plan" when every criterion is ticked and no mistake is tagged.
function planStatus(t) {
  const tag = state.tags[t.id] || {};
  if (tag.pattern === C.IMPULSE) return 'broken';
  if (tag.plan === 'yes') return 'followed';
  if (tag.plan === 'no') return 'broken';
  const crit = criteriaFor(tag.pattern);
  const reviewed = crit.length && (Object.keys(tag.checks || {}).length || (tag.mistakes || []).length || tag.grade);
  if (!reviewed && !(tag.mistakes || []).length) return null;
  const allChecked = crit.every((c) => tag.checks?.[c]);
  return allChecked && !(tag.mistakes || []).length ? 'followed' : 'broken';
}

function playbook() {
  setTitle('Playbook');
  const list = filtered();
  const P = state.settings.patterns;
  const libCount = (key, grp) => state.library.filter((e) => matchesPattern(e.pattern, key, grp)).length;
  const tr = state.settings.train || {};
  html(`<div class="grid" style="grid-template-columns:1fr 1fr">
      <a class="stat tile-link" href="#train"><div class="k">Train your eye</div><div class="v" style="font-size:18px">▶ Start a quiz</div><div class="s">${tr.n ? `${Math.round((tr.ok / tr.n) * 100)}% right over ${tr.n} charts` : 'Guess the pattern on your library charts'}</div></a>
      <a class="stat tile-link" href="#sim"><div class="k">Simulator</div><div class="v" style="font-size:18px">▶ Trade a chart</div><div class="s">${state.sims.length ? `${state.sims.length} sessions · ${money(state.sims.reduce((a, x) => a + x.pnl, 0))}` : 'Random library chart, blind'}</div></a>
      <a class="stat tile-link" href="#library"><div class="k">Library</div><div class="v" style="font-size:18px">${state.library.length} chart${state.library.length === 1 ? '' : 's'}</div><div class="s">All your examples ›</div></a>
      <a class="stat tile-link hunt-tile" href="#hunt"><div class="k">Pattern hunt</div><div class="v" style="font-size:18px">🎯 ${huntQueue().length} to classify</div><div class="s">Real big-move days found for you</div></a>
    </div><div class="spacer"></div>`);
  const newForm = `<div class="card form"><h2>New pattern</h2><div class="row"><input id="np" placeholder="Name your setup" style="flex:1"><button id="npadd">Create</button></div><div class="small neg" id="npmsg"></div></div>`;
  const bindNew = () => {
    const btn = document.getElementById('npadd');
    btn.onclick = async () => {
      const v = document.getElementById('np').value.trim().replace(/\s*\/\s*/g, '-');
      if (!v) return;
      if (P.some((x) => x.group.toLowerCase() === v.toLowerCase())) { document.getElementById('npmsg').textContent = 'That pattern already exists.'; return; }
      P.push({ group: v, items: [] });
      await save();
      location.hash = '#pb/' + encodeURIComponent(v);
    };
  };
  if (!P.length) {
    html(`<div class="card empty-state" style="padding:24px"><h3>Build your playbook</h3><p>Create the setups you trade, write your rules for each one, collect chart examples, then train on them.</p></div>${newForm}`);
    bindNew();
    return;
  }
  const row = (key, name, grp, sub) => {
    const st = C.summarize(list.filter((t) => matchesPattern(state.tags[t.id]?.pattern, key, grp)), state.tags);
    const ex = libCount(key, grp);
    const hasRules = (pbRules(key).criteria || []).length;
    return `<a class="item" href="#pb/${encodeURIComponent(key)}" style="${sub ? 'padding-left:28px' : ''}">
      <div><div class="${sub ? '' : 'sym'}">${sub ? '› ' : ''}${esc(name)}</div>
      <div class="meta">${st.count} trades · win ${pct(st.winRate)} · ${st.avgR == null ? '' : num(st.avgR, 2) + 'R · '}${ex} example${ex === 1 ? '' : 's'}${hasRules ? '' : ' · <span class="badge warn">no rules yet</span>'}</div>
      <div style="margin-top:4px"><span class="edge ${G.edgeLabel(st).cls}">${G.edgeLabel(st).text}</span></div></div>
      <div class="amt ${cls(st.total)}">${st.count ? money(st.total) : '<span class="muted">›</span>'}</div></a>`;
  };
  const imp = C.summarize(list.filter((t) => state.tags[t.id]?.pattern === C.IMPULSE), state.tags);
  html(`<div class="list">${P.map((g) => row(g.group, g.group, true, false) + g.items.map((it) => row(g.group + ' / ' + it, it, false, true)).join('')).join('')}
      ${imp.count ? `<a class="item" href="#pb/${C.IMPULSE}"><div><div class="sym">⚡ Off-plan / impulse</div><div class="meta">${imp.count} trades · win ${pct(imp.winRate)} · not a setup: what impulse costs you</div></div><div class="amt ${cls(imp.total)}">${money(imp.total)}</div></a>` : ''}
    </div>
    <p class="small muted">Tap a pattern to write its rules, rename it, see its stats, examples and trades.</p>${newForm}`);
  bindNew();
}

function pbDetail(key) {
  const g = state.settings.patterns.find((x) => x.group === key || key.startsWith(x.group + ' / '));
  const isGroup = !!g && g.group === key;
  setTitle(patternLabel(key).split(' › ').pop());
  const list = filtered().filter((t) => matchesPattern(state.tags[t.id]?.pattern, key, isGroup));
  const st = C.summarize(list, state.tags);
  const rules = pbRules(key);
  const inherited = !isGroup ? pbRules(C.patternGroup(key)).criteria || [] : [];
  const followed = list.filter((t) => planStatus(t) === 'followed');
  const broken = list.filter((t) => planStatus(t) === 'broken');
  const sf = C.summarize(followed, state.tags), sb = C.summarize(broken, state.tags);
  const ex = state.library.filter((e) => matchesPattern(e.pattern, key, isGroup)).sort((a, b) => (a.date < b.date ? 1 : -1));
  const impulse = key === C.IMPULSE;
  html(`
    ${!isGroup && !impulse ? `<div class="small muted" style="margin-bottom:8px"><a href="#pb/${encodeURIComponent(C.patternGroup(key))}">‹ ${esc(C.patternGroup(key))}</a></div>` : ''}
    ${impulse ? '<div class="note">Trades that match none of your setups. They always count as “plan not respected”. The goal is to bring this number to zero.</div><div class="spacer"></div>' : ''}
    <div class="card"><div class="row between"><h2 style="margin:0">Your results</h2>${impulse ? '' : `<span class="edge ${G.edgeLabel(st).cls}">${G.edgeLabel(st).text}</span>`}</div><div class="spacer"></div>${miniStats(st)}
      ${followed.length || broken.length ? `<div class="sub"><div class="mini" style="grid-template-columns:1fr 1fr">
        <div><div class="k">Plan followed (${followed.length})</div><div class="v ${cls(sf.avgPnl)}">${money(sf.avgPnl)} <span class="small muted">avg · win ${pct(sf.winRate)}</span></div></div>
        <div><div class="k">Plan broken (${broken.length})</div><div class="v ${cls(sb.avgPnl)}">${money(sb.avgPnl)} <span class="small muted">avg · win ${pct(sb.winRate)}</span></div></div>
      </div></div>` : ''}
    </div>
    ${impulse ? '<div style="display:none">' : ''}<div class="card form">
      <h2>Rules</h2>
      ${inherited.length ? `<div class="small muted">From ${esc(C.patternGroup(key))}: ${inherited.map(esc).join(' · ')}</div>` : ''}
      <label>Entry criteria (one per line, becomes the checklist on your trades)<textarea id="r-crit" rows="5" placeholder="One criterion per line, e.g.\nCatalyst / news\nRelative volume above average\nPrice below VWAP">${esc((rules.criteria || []).join('\n'))}</textarea></label>
      <label>Entry trigger<input id="r-entry" value="${esc(rules.entry || '')}" placeholder="What exactly makes you enter"></label>
      <div class="two"><label>Stop<input id="r-stop" value="${esc(rules.stop || '')}" placeholder="Where you're wrong"></label><label>Target<input id="r-target" value="${esc(rules.target || '')}" placeholder="Where you take profit"></label></div>
      <label>Notes<textarea id="r-notes" placeholder="Context, things to avoid, best time of day…">${esc(rules.notes || '')}</textarea></label>
      <div class="small muted" id="r-saved"></div>
    </div>
    ${g ? `<div class="card form"><h2>Manage</h2>
      <div class="row"><button class="secondary" id="pren">Rename</button><button class="danger" id="pdel">Delete</button></div>
      <div class="small neg" id="pmsg"></div></div>` : ''}
    ${impulse ? '</div>' : ''}
    <div class="card"><div class="row between"><h2 style="margin:0">Examples (${ex.length})</h2><a class="btn secondary" href="#libadd?pattern=${encodeURIComponent(key)}">＋ Add</a></div>
      <div class="spacer"></div>
      <div class="list">${ex.slice(0, 30).map((e) => `<a class="item" href="#lib/${encodeURIComponent(e.id)}"><div><span class="sym">${esc(e.symbol)}</span><div class="meta">${fmtDate(e.date)}${e.pattern !== key ? ' · ' + esc(patternLabel(e.pattern)) : ''}</div></div><span class="muted">›</span></a>`).join('') || '<div class="item muted">No examples yet.</div>'}</div>
      ${ex.length ? `<div class="spacer"></div><div class="row" style="flex-wrap:wrap"><a class="btn" href="#sim?pattern=${encodeURIComponent(key)}">▶ Simulate a random example</a><a class="btn secondary" href="#train?pattern=${encodeURIComponent(key)}">Quiz on this pattern</a></div>` : ''}
      ${simHistory((x) => matchesPattern(x.pattern, key, isGroup))}
    </div>
    <div class="card"><h2>Trades (${list.length})</h2><div class="list">${list.slice().reverse().slice(0, 50).map(tradeRow).join('') || '<div class="item muted">No trades with this pattern in this period.</div>'}</div></div>`);
  const persist = async () => {
    const pb = (state.settings.playbook ||= {});
    pb[key] = {
      criteria: document.getElementById('r-crit').value.split('\n').map((x) => x.trim()).filter(Boolean),
      entry: document.getElementById('r-entry').value.trim(), stop: document.getElementById('r-stop').value.trim(),
      target: document.getElementById('r-target').value.trim(), notes: document.getElementById('r-notes').value,
    };
    G.logActivity(state.settings, 'rules');
    await save();
    const rs = document.getElementById('r-saved'); if (rs) rs.textContent = 'Saved';
  };
  ['r-crit', 'r-entry', 'r-stop', 'r-target', 'r-notes'].forEach((id) => document.getElementById(id).addEventListener('change', persist));
  if (!g) return;
  const msg = (t) => (document.getElementById('pmsg').textContent = t);
  const subName = isGroup ? null : key.slice(g.group.length + 3);
  const moveRules = (from, to) => { const pb = state.settings.playbook || {}; for (const k of Object.keys(pb)) { if (k === from || k.startsWith(from + ' / ')) { pb[to + k.slice(from.length)] = pb[k]; delete pb[k]; } } };
  const addsub = document.getElementById('addsub');
  if (addsub) addsub.onclick = async () => {
    const v = document.getElementById('newsub').value.trim().replace(/\s*\/\s*/g, '-');
    if (!v) return;
    if (g.items.some((x) => x.toLowerCase() === v.toLowerCase())) return msg('That sub-pattern already exists.');
    g.items.push(v); await save(); route();
  };
  document.getElementById('pren').onclick = async () => {
    const old = isGroup ? g.group : subName;
    const v = (prompt('New name', old) || '').trim().replace(/\s*\/\s*/g, '-');
    if (!v || v === old) return;
    if (isGroup) {
      if (state.settings.patterns.some((x) => x !== g && x.group.toLowerCase() === v.toLowerCase())) return msg('That name is already used.');
      renamePattern(g.group, v, true); moveRules(g.group, v); g.group = v;
      await save(); location.hash = '#pb/' + encodeURIComponent(v);
    } else {
      if (g.items.some((x) => x !== subName && x.toLowerCase() === v.toLowerCase())) return msg('That name is already used.');
      const nk = g.group + ' / ' + v;
      renamePattern(key, nk, false); moveRules(key, nk); g.items[g.items.indexOf(subName)] = v;
      await save(); location.hash = '#pb/' + encodeURIComponent(nk);
    }
  };
  document.getElementById('pdel').onclick = async () => {
    const u = patternUsage(key, isGroup);
    if (!confirm(`Delete “${patternLabel(key)}”?${u.trades || u.lib ? ` ${u.trades} trades and ${u.lib} library charts will lose this tag.` : ''}`)) return;
    clearPattern(key, isGroup);
    const pb = state.settings.playbook || {};
    for (const k of Object.keys(pb)) if (k === key || (isGroup && k.startsWith(key + ' / '))) delete pb[k];
    if (isGroup) state.settings.patterns.splice(state.settings.patterns.indexOf(g), 1); else g.items.splice(g.items.indexOf(subName), 1);
    await save(); location.hash = isGroup ? '#playbook' : '#pb/' + encodeURIComponent(g.group);
  };
}

// ---------- Training ----------

function leafPatterns() {
  const out = [];
  for (const g of state.settings.patterns) { if (!g.items.length) out.push(g.group); else for (const it of g.items) out.push(g.group + ' / ' + it); }
  return out;
}

function train(_, params) {
  setTitle('Train your eye');
  const scope = params.get('pattern') || '';
  const pool = state.library.filter((e) => e.pattern && (!scope || matchesPattern(e.pattern, scope, !scope.includes(' / '))));
  const tr = (state.settings.train ||= { n: 0, ok: 0, by: {} });
  if (pool.length < 1) {
    html(`<div class="card empty-state" style="padding:24px"><h3>Add examples first</h3><p>The quiz picks charts from your library. Add a few tagged charts and come back.</p><a class="btn" href="#libadd">＋ Add a chart</a></div>`);
    return;
  }
  // Avoid repeating the last few charts.
  ui.recent = ui.recent || [];
  const fresh = pool.filter((e) => !ui.recent.includes(e.id));
  // Spaced repetition: charts you missed come back more often.
  const cand = fresh.length ? fresh : pool;
  const w = cand.map((x) => 1 + 2 * ((tr.miss || {})[x.id] || 0));
  let r = Math.random() * w.reduce((a, b) => a + b, 0), k = 0;
  while (k < cand.length - 1 && (r -= w[k]) > 0) k++;
  const e = cand[k];
  ui.recent = [e.id, ...ui.recent].slice(0, Math.min(5, pool.length - 1));
  // Answer choices: the leaf patterns in play (the group itself if the example is tagged at group level).
  let choices = leafPatterns();
  if (scope) choices = choices.filter((c) => matchesPattern(c, scope, !scope.includes(' / ')));
  if (!choices.includes(e.pattern)) choices.push(e.pattern);
  html(`<div class="row between small muted" style="margin-bottom:8px"><span>${scope ? esc(patternLabel(scope)) + ' · ' : ''}${pool.length} charts in the pool</span><span>Score ${tr.ok}/${tr.n}</span></div>
    <div class="card"><h2>Mystery chart · replay it, then name the pattern</h2><div id="replay-slot"></div></div>
    <div class="card"><h2>Which pattern is it?</h2><div class="chips big" id="ans">${choices.map((c) => `<button type="button" class="chip" data-v="${esc(c)}">${esc(patternLabel(c))}</button>`).join('')}</div><div id="reveal"></div></div>`);
  mountReplay(document.getElementById('replay-slot'), { ...libAsTrade(e), hideInfo: true }, {}, state.settings, save);
  document.getElementById('ans').onclick = async (ev) => {
    const b = ev.target.closest('.chip'); if (!b || document.getElementById('ans').dataset.done) return;
    document.getElementById('ans').dataset.done = '1';
    const ok = b.dataset.v === e.pattern;
    tr.n++; if (ok) tr.ok++;
    const by = (tr.by[e.pattern] ||= { n: 0, ok: 0 }); by.n++; if (ok) by.ok++;
    const miss = (tr.miss ||= {}); miss[e.id] = Math.max(0, (miss[e.id] || 0) + (ok ? -1 : 2));
    G.logActivity(state.settings, 'quiz'); if (ok) G.logActivity(state.settings, 'quizOk');
    await save();
    document.querySelectorAll('#ans .chip').forEach((c) => { if (c.dataset.v === e.pattern) c.classList.add('on'); else if (c === b) c.classList.add('bad', 'on'); });
    document.getElementById('reveal').innerHTML = `<div class="spacer"></div>
      <div class="note"><b class="${ok ? 'pos' : 'neg'}">${ok ? 'Correct' : 'Not quite'}</b> · ${esc(e.symbol)} · ${fmtDate(e.date)}<br>${esc(patternLabel(e.pattern))}${e.notes ? `<br><span class="small">${esc(e.notes)}</span>` : ''}</div>
      <div class="spacer"></div>
      <div class="row"><button id="next">Next chart</button><a class="btn secondary" href="#lib/${encodeURIComponent(e.id)}">Open this chart</a></div>
      <p class="small muted">Accuracy by pattern: ${Object.entries(tr.by).map(([p, v]) => `${esc(patternLabel(p))} ${Math.round((v.ok / v.n) * 100)}% (${v.n})`).join(' · ')}</p>`;
    document.getElementById('next').onclick = () => route();
  };
}

// ---------- Insights (Journal) ----------

function insights() {
  const list = filtered().filter((t) => !t.open);
  if (list.length < 3) return;
  const bucketRows = (groups) => {
    const max = Math.max(1, ...groups.map((g) => Math.abs(g.st.total)));
    return groups.filter((g) => g.st.count).map((g) => `<div class="bar-row">
      <div class="bar-k">${g.label}</div>
      <div class="bar-track"><div class="bar ${g.st.total >= 0 ? 'p' : 'n'}" style="width:${Math.max(2, (Math.abs(g.st.total) / max) * 100)}%"></div></div>
      <div class="bar-v ${cls(g.st.total)}">${moneyShort(g.st.total)}</div>
      <div class="bar-m">${g.st.count} · ${pct(g.st.winRate)}</div></div>`).join('');
  };
  const sumOf = (f) => C.summarize(list.filter(f), state.tags);
  const hour = (t) => +t.entryTime.slice(11, 13) + +t.entryTime.slice(14, 16) / 60;
  const tod = [['Pre-market', 0, 9.5], ['9:30–10:00', 9.5, 10], ['10:00–11:00', 10, 11], ['11:00–12:00', 11, 12], ['12:00–14:00', 12, 14], ['14:00–16:00', 14, 16], ['After 16:00', 16, 24]]
    .map(([label, a, b]) => ({ label, st: sumOf((t) => hour(t) >= a && hour(t) < b) }));
  const mins = (t) => (t.exitTime ? (Date.parse(t.exitTime) - Date.parse(t.entryTime)) / 60000 : 0);
  const hold = [['< 5 min', 0, 5], ['5–15 min', 5, 15], ['15–60 min', 15, 60], ['1–4 h', 60, 240], ['Same day, 4 h+', 240, 1440], ['Overnight', 1440, 1e9]]
    .map(([label, a, b]) => ({ label, st: sumOf((t) => mins(t) >= a && mins(t) < b) }));
  const plan = [['Plan followed', (t) => planStatus(t) === 'followed'], ['Plan broken', (t) => planStatus(t) === 'broken'], ['Not reviewed', (t) => planStatus(t) == null]]
    .map(([label, f]) => ({ label, st: sumOf(f) }));
  const grades = ['A', 'B', 'C'].map((g) => ({ label: 'Grade ' + g, st: sumOf((t) => state.tags[t.id]?.grade === g) }));
  const mist = mistakesList().map((m) => ({ label: m, st: sumOf((t) => (state.tags[t.id]?.mistakes || []).includes(m)) })).filter((g) => g.st.count).sort((a, b) => a.st.total - b.st.total);
  const mistCost = mist.reduce((s, g) => s + Math.min(0, g.st.total), 0);
  html(`<div class="card"><h2>Insights · net P/L, trades · win rate</h2>
    <h4 class="ins-h">Discipline</h4>${bucketRows(plan)}${bucketRows(grades)}
    ${mist.length ? `<h4 class="ins-h">Mistakes${mistCost < 0 ? ` <span class="small neg">(${money(mistCost)} on losing mistake types)</span>` : ''}</h4>${bucketRows(mist)}` : ''}
    <h4 class="ins-h">Time of entry (New York)</h4>${bucketRows(tod)}
    <h4 class="ins-h">Holding time</h4>${bucketRows(hold)}
  </div>`);
}

// ---------- Pattern hunt ----------
// Finds real big-move days (gaps, huge ranges) on your tickers and today's top movers, and queues them
// for you to classify. Fills the library fast without searching for examples by hand.
const huntState = () => (state.settings.hunt ||= { tickers: [], queue: [], seen: {}, scanned: {} });
const huntKey = (c) => c.symbol + '|' + c.date;
function huntQueue() {
  const h = state.settings.hunt;
  if (!h) return [];
  const inLib = new Set(state.library.map(huntKey));
  return (h.queue || []).filter((c) => !h.seen?.[huntKey(c)] && !inLib.has(huntKey(c)));
}
function huntTickers() {
  const h = huntState();
  return [...new Set([...trades.map((t) => t.symbol), ...state.library.map((e) => e.symbol), ...(h.tickers || [])])].filter(Boolean).sort();
}
const pctTxt = (x) => (x > 0 ? '+' : '') + Math.round(x * 100) + '%';
function bigDays(sym, bars) {
  const out = [];
  for (let i = 1; i < bars.length; i++) {
    const p = bars[i - 1].c, b = bars[i];
    if (!(p > 0)) continue;
    const gap = b.o / p - 1, chg = b.c / p - 1, range = (b.h - b.l) / p;
    if (Math.abs(gap) >= 0.2 || Math.abs(chg) >= 0.25 || range >= 0.35)
      out.push({ symbol: sym, date: b.d, gap: +gap.toFixed(3), chg: +chg.toFixed(3), range: +range.toFixed(3), src: 'scan' });
  }
  return out;
}
function addToQueue(cands) {
  const h = huntState();
  const have = new Set((h.queue || []).map(huntKey));
  let n = 0;
  for (const c of cands) if (!have.has(huntKey(c)) && !h.seen[huntKey(c)]) { h.queue.push(c); have.add(huntKey(c)); n++; }
  // keep the queue a sensible size: newest days first
  h.queue.sort((a, b) => (a.date < b.date ? 1 : -1));
  const keep = new Set(huntQueue().slice(0, 300).map(huntKey));
  h.queue = h.queue.filter((c) => keep.has(huntKey(c)));
  return n;
}
function hunt() {
  setTitle('Pattern hunt');
  const h = huntState();
  const q = huntQueue();
  const tick = huntTickers();
  const done = Object.keys(h.seen || {}).length;
  html(`<div class="card hunt-hero">
      <h2>🎯 Pattern hunt</h2>
      <p class="small">The app scans your tickers for real big-move days (gap of 20%+, move of 25%+, or a 35%+ range) and pulls in today's top movers. You classify each chart in a few seconds: it goes to your library and earns XP.</p>
      <div class="mini" style="grid-template-columns:1fr 1fr 1fr"><div><div class="k">To classify</div><div class="v">${q.length}</div></div><div><div class="k">Done</div><div class="v">${done}</div></div><div><div class="k">Tickers</div><div class="v">${tick.length}</div></div></div>
      <div class="spacer"></div>
      ${q.length ? `<a class="btn" href="#huntgo" style="width:100%">▶ Classify the next chart</a>` : ''}
    </div>
    <div class="card form"><h2>Find more charts</h2>
      <button id="h-movers" class="secondary">Add today's top movers</button>
      <button id="h-scan" class="secondary">Scan my tickers (last 2 years)</button>
      <label>Add tickers to scan<div class="row"><input id="h-add" placeholder="e.g. HOLO, NVOS" autocapitalize="characters" style="flex:1"><button id="h-addb">Add</button></div></label>
      <div class="small muted">${tick.length ? 'Scanned: ' + tick.map(esc).join(' · ') : 'Import trades or add a ticker to start.'}</div>
      <div class="small" id="h-msg"></div>
    </div>
    ${q.length ? `<div class="card"><h2>Next up</h2><div class="list" style="border:0;box-shadow:none">${q.slice(0, 12).map((c) => `<a class="item" href="#huntgo?k=${encodeURIComponent(huntKey(c))}"><div><span class="sym">${esc(c.symbol)}</span> <span class="meta">${fmtDate(c.date)}</span><div class="meta">${c.src === 'movers' ? 'Top mover' : 'Big move'}${c.gap != null ? ' · gap ' + pctTxt(c.gap) : ''}${c.chg != null ? ' · day ' + pctTxt(c.chg) : ''}</div></div><span>›</span></a>`).join('')}</div></div>` : ''}`);
  const msg = (t, bad) => { const e = document.getElementById('h-msg'); if (e) { e.className = 'small ' + (bad ? 'neg' : 'muted'); e.textContent = t; } };
  document.getElementById('h-addb').onclick = async () => {
    const add = document.getElementById('h-add').value.toUpperCase().split(/[\s,;]+/).map((x) => x.replace(/^.*:/, '').trim()).filter((x) => /^[A-Z.]{1,6}$/.test(x));
    if (!add.length) return msg('Type one or more tickers.', true);
    h.tickers = [...new Set([...(h.tickers || []), ...add])];
    await save(); view.innerHTML = ''; hunt();
    document.getElementById('h-scan').click();
  };
  document.getElementById('h-movers').onclick = async () => {
    msg('Loading today\u2019s movers…');
    try {
      const m = await fetchMovers(30);
      const ok = (x) => /^[A-Z]{1,5}$/.test(x.symbol) && x.price >= 0.5;
      const c = [...m.gainers, ...m.losers].filter(ok).map((x) => ({ symbol: x.symbol, date: m.asOf, chg: +(x.percent_change / 100).toFixed(3), src: 'movers' }));
      const n = addToQueue(c);
      await save(); view.innerHTML = ''; hunt(); msg(`${n} new chart${n === 1 ? '' : 's'} from ${fmtDate(m.asOf)}.`);
    } catch (e) { msg(e.message === 'nokey' ? 'Add your Alpaca keys in Settings first.' : errorText(e).replace(/<[^>]+>/g, ''), true); }
  };
  document.getElementById('h-scan').onclick = async () => {
    const list = huntTickers();
    if (!list.length) return msg('Add a ticker first.', true);
    const from = isoDate(new Date(Date.now() - 730 * 864e5));
    let n = 0, i = 0, fail = 0;
    for (const sym of list) {
      i++; msg(`Scanning ${sym} (${i}/${list.length})…`);
      try { n += addToQueue(bigDays(sym, await fetchDaily(sym, from))); h.scanned[sym] = isoDate(new Date()); }
      catch (e) { fail++; if (e.message === 'nokey') return msg('Add your Alpaca keys in Settings first.', true); }
    }
    await save(); view.innerHTML = ''; hunt(); msg(`${n} new big-move day${n === 1 ? '' : 's'} found${fail ? ` · ${fail} ticker${fail > 1 ? 's' : ''} failed` : ''}.`);
  };
}
function huntGo(_, params) {
  setTitle('Pattern hunt');
  const q = huntQueue();
  const k = params.get('k');
  const c = (k && q.find((x) => huntKey(x) === k)) || q[0];
  if (!c) { location.hash = '#hunt'; return; }
  const P = state.settings.patterns;
  html(`<div class="card row between"><div><span class="sym" style="font-size:20px">${esc(c.symbol)}</span> <span class="muted">${fmtDate(c.date)}</span>
      <div class="small muted">${c.src === 'movers' ? 'Top mover' : 'Big move'}${c.gap != null ? ' · gap ' + pctTxt(c.gap) : ''}${c.chg != null ? ' · day ' + pctTxt(c.chg) : ''} · ${q.length} left</div></div>
      <a class="btn secondary" href="#hunt">Done</a></div>
    <div class="card"><h2>Which pattern is it?</h2>
      <div class="chips" id="h-pats">${P.map((g) => `<button class="chip" data-p="${esc(g.group)}">${esc(g.group)}</button>`).join('')}</div>
      <div class="row" style="margin-top:8px"><input id="h-new" placeholder="New pattern name" style="flex:1"><button class="secondary" id="h-newb">＋ Create</button></div>
      <div class="row" style="margin-top:8px"><button class="secondary" id="h-skip" style="flex:1">No pattern · skip</button><a class="btn secondary" style="flex:1" href="#sim?symbol=${encodeURIComponent(c.symbol)}&date=${c.date}">Trade it in the simulator</a></div>
    </div>
    <div class="card"><div id="replay-slot"></div></div>`);
  mountReplay(document.getElementById('replay-slot'), libAsTrade({ id: 'hunt', symbol: c.symbol, date: c.date }), {}, state.settings, save);
  const h = huntState();
  const next = async () => { G.logActivity(state.settings, 'hunt'); await save(); keepScroll = false; location.hash = '#huntgo?t=' + Date.now(); };
  const classify = async (pattern) => {
    state.library.push({ id: 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), symbol: c.symbol, date: c.date, exchange: '', pattern, notes: '', created: new Date().toISOString(), source: 'hunt' });
    h.seen[huntKey(c)] = 'lib';
    G.logActivity(state.settings, 'lib');
    toast(`+5 XP · ${c.symbol} filed under ${pattern}`);
    await next();
  };
  document.getElementById('h-pats').onclick = (e) => { const b = e.target.closest('[data-p]'); if (b) classify(b.dataset.p); };
  document.getElementById('h-skip').onclick = async () => { h.seen[huntKey(c)] = 'skip'; await next(); };
  document.getElementById('h-newb').onclick = async () => {
    const v = document.getElementById('h-new').value.trim().replace(/\s*\/\s*/g, '-');
    if (!v) return;
    if (!P.some((g) => g.group.toLowerCase() === v.toLowerCase())) P.push({ group: v, items: [] });
    await classify(P.find((g) => g.group.toLowerCase() === v.toLowerCase()).group);
  };
}

// ---------- Quick add (+) ----------

(function quickAdd() {
  const fab = document.createElement('button');
  fab.className = 'fab'; fab.setAttribute('aria-label', 'Add'); fab.textContent = '+';
  const sheet = document.createElement('div');
  sheet.className = 'sheet'; sheet.hidden = true;
  sheet.innerHTML = `<div class="sheet-bg"></div><div class="sheet-card">
    <a class="item" href="#import"><div><b>Import trades</b><div class="meta">TradingView order history (CSV)</div></div><span>›</span></a>
    <a class="item" href="#libadd"><div><b>Add a chart to the library</b><div class="meta">Ticker, date and pattern</div></div><span>›</span></a>
    <a class="item" href="#add"><div><b>Add a trade by hand</b></div><span>›</span></a>
    <button class="secondary" style="width:100%;margin-top:8px" id="sheet-x">Cancel</button></div>`;
  document.body.append(fab, sheet);
  const close = () => (sheet.hidden = true);
  fab.onclick = () => (sheet.hidden = false);
  sheet.querySelector('.sheet-bg').onclick = close;
  sheet.querySelector('#sheet-x').onclick = close;
  sheet.querySelectorAll('a').forEach((a) => a.addEventListener('click', close));
})();

// ---------- Simulator ----------

function simHistory(filter) {
  const list = state.sims.filter(filter).sort((a, b) => (a.created < b.created ? 1 : -1));
  if (!list.length) return '';
  const tot = list.reduce((a, x) => a + x.pnl, 0);
  return `<div class="spacer"></div><div class="small muted">Simulations: ${list.length} · total <span class="${cls(tot)}">${money(tot)}</span></div>
    <div class="list" style="margin-top:6px">${list.slice(0, 8).map((x) => `<div class="item"><div><span class="sym">${esc(x.symbol)}</span> <span class="meta">${fmtDate(x.date)}</span><div class="meta">${x.fills.length} orders${x.r != null ? ' · ' + num(x.r, 2) + 'R' : ''} · ${new Date(x.created).toLocaleDateString()}</div></div><div class="amt ${cls(x.pnl)}">${money(x.pnl)}</div></div>`).join('')}</div>`;
}

function simView(id, params) {
  setTitle('Simulator');
  let e = id ? state.library.find((x) => x.id === id) : null;
  let blind = false;
  if (!e && params.get('symbol') && params.get('date')) e = { id: '', symbol: params.get('symbol').toUpperCase(), date: params.get('date'), pattern: '' };
  if (!e) {
    // random chart from the library (optionally one pattern), shown blind
    const scope = params.get('pattern') || '';
    let pool = state.library.filter((x) => !scope || matchesPattern(x.pattern, scope, !scope.includes(' / ')));
    if (!scope) pool = pool.concat(huntQueue().map((c) => ({ id: '', symbol: c.symbol, date: c.date, pattern: '' })));
    if (!pool.length) { html(`<div class="card empty-state" style="padding:24px"><h3>Add charts first</h3><p>The simulator replays charts from your library or from the pattern hunt.</p><a class="btn" href="#hunt">🎯 Start a pattern hunt</a> <a class="btn secondary" href="#libadd">＋ Add a chart</a></div>`); return; }
    e = pool[Math.floor(Math.random() * pool.length)];
    blind = true;
  }
  const real = tradesOn(e.symbol, e.date);
  html(`<div class="small muted" style="margin-bottom:8px">${blind ? 'Mystery chart: the ticker and date are revealed when you end the session.' : `${esc(e.symbol)} · ${fmtDate(e.date)}${e.pattern ? ' · ' + esc(patternLabel(e.pattern)) : ''}`}${real.length ? ' · you traded this day: your real trade is shown at the end' : ''}</div>
    <div class="card"><div id="replay-slot"></div></div>`);
  const fake = { ...libAsTrade(e), hideInfo: blind };
  mountReplay(document.getElementById('replay-slot'), fake, {}, state.settings, save, {
    sim: true, realTrades: real,
    onSimEnd: async (sum, box) => {
      const rec = { id: 's' + Date.now().toString(36), libId: e.id || '', symbol: e.symbol, date: e.date, pattern: e.pattern || (real[0] && state.tags[real[0].id]?.pattern) || '', pnl: sum.pnl, r: sum.r, fills: sum.fills, created: new Date().toISOString() };
      if (sum.fills.length) { state.sims.push(rec); G.logActivity(state.settings, 'sim'); if (blind) G.logActivity(state.settings, 'mystery'); await save(); }
      const rp = real.reduce((a, t) => a + (t.open ? 0 : t.pnl), 0);
      const rg = real.reduce((a, t) => a + (t.open ? 0 : t.gross), 0);
      const avg = (fills, side) => { const f = fills.filter((x) => x.side === side); const q = f.reduce((a, x) => a + x.qty, 0); return q ? f.reduce((a, x) => a + x.qty * x.price, 0) / q : null; };
      const realFills = real.flatMap((t) => t.fills);
      box.innerHTML = `<div class="spacer"></div><div class="note">
        <b>${blind ? `${esc(e.symbol)} · ${fmtDate(e.date)}${e.pattern ? ' · ' + esc(patternLabel(e.pattern)) : ''}<br>` : ''}Session result: <span class="${cls(sum.pnl)}">${money(sum.pnl)}</span>${sum.r != null ? ` · ${num(sum.r, 2)}R` : ''}</b>
        <span class="small"> (before fees)</span>
        ${sum.fills.length ? '' : '<br>No orders placed.'}
      </div>
      ${real.length ? `<div class="spacer"></div><div class="table-wrap"><table>
        <tr><th></th><th>Simulation</th><th>Real trade</th></tr>
        <tr><td>First order</td><td>${sum.firstTime || '–'}</td><td>${realFills[0] ? fmtTime(realFills[0].time) : '–'}</td></tr>
        <tr><td>Avg sell</td><td>${sum.avgSell ? num(sum.avgSell, 2) : '–'}</td><td>${avg(realFills, 'sell') ? num(avg(realFills, 'sell'), 2) : '–'}</td></tr>
        <tr><td>Avg buy</td><td>${sum.avgBuy ? num(sum.avgBuy, 2) : '–'}</td><td>${avg(realFills, 'buy') ? num(avg(realFills, 'buy'), 2) : '–'}</td></tr>
        <tr><td>Orders</td><td>${sum.fills.length}</td><td>${realFills.length}</td></tr>
        <tr><td>P/L before fees</td><td class="${cls(sum.pnl)}">${money(sum.pnl)}</td><td class="${cls(rg)}">${money(rg)}</td></tr>
      </table></div><p class="small muted">Real net P/L after fees: ${money(rp)}. Real executions are now shown on the chart as REAL arrows, your simulation as SIM dots.</p>` : ''}
      <div class="row" style="flex-wrap:wrap;margin-top:8px"><button id="again">${blind ? 'Next mystery chart' : 'Try again'}</button>${e.id ? `<a class="btn secondary" href="#lib/${encodeURIComponent(e.id)}">Open chart</a>` : ''}</div>`;
      box.querySelector('#again').onclick = () => route();
    },
  });
}

// ---------- Gamification UI ----------

function toast(text, big) {
  const t = document.createElement('div');
  t.className = 'toast' + (big ? ' big' : '');
  t.textContent = text;
  document.body.append(t);
  setTimeout(() => t.remove(), big ? 3200 : 2200);
}
function confetti() {
  const c = document.createElement('div');
  c.className = 'confetti';
  const cols = ['#ff3d8b', '#ff8a3d', '#ffd23d', '#2ee6ff', '#8b5cf6', '#41f0a8'];
  for (let i = 0; i < 70; i++) {
    const p = document.createElement('i');
    p.style.left = Math.random() * 100 + 'vw';
    p.style.background = cols[i % cols.length];
    p.style.animationDelay = Math.random() * 0.5 + 's';
    p.style.animationDuration = 1.2 + Math.random() * 1.2 + 's';
    c.append(p);
  }
  document.body.append(c);
  setTimeout(() => c.remove(), 3000);
}

// Called on every save: weekly challenges, level-ups and new badges.
function checkRewards() {
  const st = state.settings;
  const ch = G.challenges(state, trades, planStatus);
  const newCh = G.recordChallenges(st, ch);
  const xp = G.xpBreakdown(state, trades, planStatus);
  const ctx = G.badgeContext(state, trades, planStatus);
  const unlocked = G.BADGES.filter((b) => b.test(ctx)).map((b) => b.id);
  const first = st.lastLevel == null;
  const seen = new Set(st.badgesSeen || []);
  const fresh = unlocked.filter((id) => !seen.has(id));
  st.badgesSeen = unlocked.concat([...seen].filter((id) => !unlocked.includes(id)));
  if (first) { st.lastLevel = xp.level; return; }
  if (xp.level > st.lastLevel) { setTimeout(() => { toast(`Level ${xp.level} · ${xp.rank}!`, true); confetti(); }, 150); }
  st.lastLevel = Math.max(st.lastLevel, xp.level);
  if (newCh) setTimeout(() => toast(`Weekly challenge complete · +50 XP`), 600);
  fresh.forEach((id, i) => { const b = G.BADGES.find((x) => x.id === id); setTimeout(() => { toast(`Badge unlocked · ${b.name}`); confetti(); }, 900 + i * 1200); });
}

function levelRing(x) {
  const r = 32, c = 2 * Math.PI * r, f = Math.min(1, x.into / x.need);
  return `<div class="lvl"><svg viewBox="0 0 74 74"><defs><linearGradient id="lg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff3d8b"/><stop offset=".6" stop-color="#ff8a3d"/><stop offset="1" stop-color="#ffd23d"/></linearGradient></defs>
    <circle cx="37" cy="37" r="${r}" fill="none" stroke="rgba(255,255,255,.08)" stroke-width="7"/>
    <circle cx="37" cy="37" r="${r}" fill="none" stroke="url(#lg)" stroke-width="7" stroke-linecap="round" stroke-dasharray="${c * f} ${c}"/></svg><b>${x.level}</b></div>`;
}

function profileCard() {
  const x = G.xpBreakdown(state, trades, planStatus);
  const s = x.streak;
  html(`<a class="card profile" href="#progress">
    ${levelRing(x)}
    <div><div class="rank">${x.rank}</div>
      <div class="xpbar"><i style="width:${Math.round((x.into / x.need) * 100)}%"></i></div>
      <div class="small muted">${x.into} / ${x.need} XP to level ${x.level + 1}</div>
      <div class="small" style="margin-top:4px"><span class="streak">🔥 ${s.current}-day streak</span>${s.doneToday ? '' : ' <span class="muted">· study today to keep it</span>'}</div>
    </div></a>`);
}

function todoCard() {
  const unrev = trades.filter((t) => !t.open && planStatus(t) == null).length;
  const noRules = state.settings.patterns.flatMap((g) => [g.group]).filter((k) => !(pbRules(k).criteria || []).length).length;
  const ch = G.challenges(state, trades, planStatus).list.filter((c) => !c.done && !c.failed).sort((a, b) => b.have / b.need - a.have / a.need)[0];
  const items = [];
  if (!state.settings.patterns.length) items.push(['#playbook', '🧭', 'Create your first pattern', 'Your playbook starts here']);
  if (unrev) items.push(['#trades?unreviewed=1', '📝', `Review ${unrev} trade${unrev > 1 ? 's' : ''}`, 'Pattern + plan respected · +10 XP each']);
  if (noRules) items.push(['#playbook', '📐', `Write rules for ${noRules} pattern${noRules > 1 ? 's' : ''}`, '+20 XP each']);
  const hq = huntQueue().length;
  if (state.settings.patterns.length && (hq || state.library.length < 30)) items.push(['#hunt', '🔎', hq ? `Pattern hunt: ${hq} charts waiting` : 'Start a pattern hunt', 'Classify real big-move days · +5 XP each']);
  const chLink = { hunt10: '#hunt', lib5: '#hunt', sim3: '#sim', mystery5: '#sim', quiz10: '#train', quiz8ok: '#train', rules: '#playbook', review: '#trades?unreviewed=1' };
  if (ch) items.push([chLink[ch.id] || '#progress', '🎯', ch.title, `${Math.min(ch.have, ch.need)}/${ch.need} · +50 XP`]);
  if (state.library.length || hq) items.push(['#sim', '🎮', 'Play a mystery chart', 'Simulator · +10 XP']);
  if (!items.length) return;
  html(`<div class="card todo"><h2>Today</h2><div class="list" style="background:transparent;border:0;box-shadow:none">${items.slice(0, 4).map(([h, ic, t, m]) => `<a class="item" href="${h}"><div class="row" style="gap:12px"><span style="font-size:22px">${ic}</span><div><b>${esc(t)}</b><div class="meta">${esc(m)}</div></div></div><span class="muted">›</span></a>`).join('')}</div></div>`);
}

function progress() {
  setTitle('Progress');
  const x = G.xpBreakdown(state, trades, planStatus);
  const ch = G.challenges(state, trades, planStatus);
  const ctx = G.badgeContext(state, trades, planStatus);
  profileCard();
  html(`<div class="card"><h2>Weekly challenges</h2>
      ${ch.list.map((c) => `<div class="challenge ${c.done ? 'done' : ''}"><div class="row between"><b>${c.done ? '✅ ' : c.failed ? '❌ ' : ''}${esc(c.title)}</b><span class="small muted">+50 XP</span></div>
        <div class="xpbar"><i style="width:${Math.min(100, Math.round((c.have / c.need) * 100))}%"></i></div><div class="small muted">${Math.min(c.have, c.need)}/${c.need} · ${esc(c.note)}</div></div>`).join('')}
      <p class="small muted">New challenges every Monday.</p></div>
    <div class="card"><h2>Badges · ${G.BADGES.filter((b) => b.test(ctx)).length}/${G.BADGES.length}</h2>
      <div class="badges">${G.BADGES.map((b, i) => `<div class="bdg ${b.test(ctx) ? '' : 'locked'}">${G.badgeSvg(b, i)}<b>${esc(b.name)}</b>${esc(b.desc)}</div>`).join('')}</div></div>
    <div class="card"><h2>How you earn XP</h2><div class="table-wrap"><table>
      ${x.parts.map(([k, n, w]) => `<tr><td>${k}</td><td style="text-align:right">${n} × ${w}</td><td style="text-align:right"><b>${n * w}</b></td></tr>`).join('')}
      <tr><td><b>Total</b></td><td></td><td style="text-align:right"><b>${x.xp} XP</b></td></tr></table></div>
      <p class="small muted">XP rewards the process (reviewing, studying, respecting your plan), never profit. Best streak: ${x.streak.best} days.</p></div>`);
}
