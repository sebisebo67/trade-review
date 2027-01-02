import * as C from './core.js';
import * as S from './store.js';
import { lineChart } from './charts.js';
import { mountReplay, prefetchAll, getKeys, setKeys, fetchBars } from './replay.js';
import { mountFlip } from './flip.js';
import * as Sync from './sync.js';
import { runIntro } from './intro.js';
import * as G from './game.js';
import * as Recap from './recap.js';
import { computeInsights, MIN_TRADES as INSIGHT_MIN } from './insights.js';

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
  const cleaned = C.dropLegacyDefaults(state).length;
  if (flattenPatterns() | cleaned) await S.set('state', state);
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
  await S.set('state', state);
  if (Sync.getUser()) {
    if (!syncReady) dirtyBeforeSync = true;
    else Sync.push(state).catch((e) => console.warn('sync push failed', e));
  }
}

// Data arriving from the cloud (another device, or the first sync on this one).
// `merge` adds to it what changed here and is not in the cloud yet.
async function onRemote(remote, merge) {
  if (!syncReady) {
    // First sync on this device: merge what's here with what's in the cloud.
    syncReady = true;
    // What it changed or deleted before, and the cloud never confirmed, still counts.
    const ours = (part, id) => dirtyBeforeSync || Sync.wasChanged(part, id);
    const list = (part, key, hash, wins) => {
      const all = new Map((remote[part] || []).map((e) => [e[key], e]));
      const mine = new Set(state[part].map((e) => e[key]));
      for (const id of all.keys()) if (!mine.has(id) && Sync.wasDeleted(part, hash(id))) all.delete(id);
      for (const e of state[part]) if (!all.has(e[key]) || wins(hash(e[key]))) all.set(e[key], e);
      return [...all.values()];
    };
    const same = (id) => id;
    state.fills = list('fills', 'key', Sync.h, () => false);
    state.manual = list('manual', 'id', same, (id) => Sync.wasChanged('manual', id));
    state.library = list('library', 'id', same, (id) => ours('library', id));
    state.sims = list('sims', 'id', same, (id) => Sync.wasChanged('sims', id));
    const tags = { ...remote.tags };
    for (const id of Object.keys(tags)) if (!state.tags[id] && Sync.wasDeleted('tags', Sync.h(id))) delete tags[id];
    for (const [id, t] of Object.entries(state.tags)) if (!tags[id] || ours('tags', Sync.h(id))) tags[id] = t;
    state.tags = tags;
    if (remote.settings && !ours('settings')) Object.assign(state.settings, remote.settings);
    const removeMissing = Sync.hasNote();
    dirtyBeforeSync = false;
    if (remote.settings && !remote.settings.legacyDefaultsCleaned) delete state.settings.legacyDefaultsCleaned;
    flattenPatterns();
    C.dropLegacyDefaults(state);
    recompute();
    await S.set('state', state);
    await Sync.push(state, { removeMissing }).catch((e) => console.warn('sync push failed', e));
  } else {
    const m = merge(state);
    for (const k of ['fills', 'manual', 'tags', 'library', 'sims']) state[k] = m[k];
    if (m.settings) { Object.assign(state.settings, m.settings); if (!remote.settings.legacyDefaultsCleaned) delete state.settings.legacyDefaultsCleaned; }
    const fl = flattenPatterns() | C.dropLegacyDefaults(state).length;
    recompute();
    await S.set('state', state);
    if (fl || m.resend) Sync.push(state).catch((e) => console.warn('sync push failed', e));
  }
  // Re-render unless the person is typing in a form.
  const a = document.activeElement;
  // The flip-through also stays as it is: your own changes come back through here and would reset the chart.
  if (location.hash.startsWith('#flip/') && document.querySelector('.flip')) return;
  // So does an import in progress: its result and Undo button would disappear.
  if (location.hash === '#import' && document.getElementById('go')) return;
  if (!a || !['INPUT', 'TEXTAREA', 'SELECT'].includes(a.tagName)) route();
}
function onSyncStatus(st, detail) {
  if (!['on', 'syncing', 'unsent'].includes(st)) syncReady = false;
  const el = document.getElementById('syncdot');
  if (el) {
    el.textContent = { on: '☁︎', syncing: '☁︎…', error: '☁︎!', unsent: '☁︎!', signedout: '', off: '' }[st] || '';
    el.title = st === 'error' ? detail || 'Sync error' : st === 'on' ? 'Synced' : st === 'unsent' ? 'Changes not sent to the cloud' : st;
    el.className = 'syncdot ' + st;
  }
  const box = document.getElementById('syncstate');
  if (box) renderSyncCard();
  // Reaching the cloud normally takes a second or two.
  clearTimeout(slowTimer); syncSlow = false;
  if (st === 'syncing') slowTimer = setTimeout(() => { syncSlow = true; syncHints(); }, 12000);
  syncHints();
}
let slowTimer, syncSlow = false;
let authDone = false; // until then, "signed out" may only mean "not known yet"

// Say why trades may be missing here: a bar above every page, and a line on the page without trades.
function syncHints() {
  const st = Sync.getStatus();
  const out = st === 'signedout' && authDone;
  const page = location.hash.split('?')[0];
  const onEmpty = document.getElementById('emptysync');
  const bar = document.getElementById('syncbar');
  if (st === 'on') localStorage.removeItem('syncbarOff');
  let text = '', btn = '';
  if (/^#(more|settings|flip|sim)\b/.test(page)) text = ''; // the sync card is right there, or the chart needs the room
  else if (out && !onEmpty && !localStorage.getItem('syncbarOff')) { text = 'You’re not signed in, so trades from your other devices don’t show here.'; btn = 'Sign in'; }
  else if (st === 'error') { text = 'Cloud sync has a problem. This device may not be up to date.'; btn = 'See why'; }
  else if (st === 'unsent') { text = 'Your last changes are only on this device. The cloud refused them.'; btn = 'See why'; }
  bar.hidden = !text;
  bar.classList.toggle('bad', !out);
  bar.innerHTML = text && `<span>${text}</span><a class="btn ${out ? 'primary' : 'secondary'}" href="#settings">${btn}</a>${out ? '<button class="x" aria-label="Hide">×</button>' : ''}`;
  if (text && out) bar.querySelector('.x').onclick = () => { localStorage.setItem('syncbarOff', '1'); syncHints(); };
  if (!onEmpty) return;
  onEmpty.innerHTML = out ? `<div class="card"><b>Your trades are on another device?</b><p class="small muted">Sign in with the same account on both devices, and they will show here.</p><a class="btn primary" href="#settings">Sign in</a></div>`
    : st === 'syncing' ? `<p class="small">${syncSlow ? 'Still connecting to the cloud. Check your connection.' : 'Loading your trades from the cloud…'}</p>`
    : st === 'on' ? `<p class="small">You’re signed in as <b>${esc(Sync.getUser()?.email || '')}</b>, and this account has no trades in the cloud. Check that your other device uses the same email.</p>`
    : '';
  document.getElementById('emptyimport').className = 'btn ' + (out ? 'secondary' : 'primary');
}
function recompute() {
  trades = C.buildTrades(state.fills).concat(state.manual.map(C.manualToTrade));
  trades.sort((a, b) => (a.entryTime < b.entryTime ? -1 : 1));
  C.applyCosts(trades, state.tags, state.settings.fees);
}
const isPaper = (t) => t.source === 'tv_paper' || t.account === 'paper';

// First day of the selected period ('' for all time).
function periodStart() {
  const now = new Date();
  if (ui.period === 'ytd') return `${now.getFullYear()}-01-01`;
  if (ui.period === 'month') return isoDate(now).slice(0, 8) + '01';
  if (ui.period === '90' || ui.period === '30') return isoDate(new Date(now - +ui.period * 864e5));
  return '';
}
const inAccount = (t) => ui.account === 'all' || (ui.account === 'paper') === isPaper(t);

function filtered() {
  const from = periodStart();
  return trades.filter((t) => (!from || t.date >= from) && inAccount(t));
}
// Net P&L of the closed trades of the selected account before the period:
// the equity curve of a period starts at account size + this.
function priorPnl() {
  const from = periodStart();
  if (!from) return 0;
  return trades.filter((t) => !t.open && t.date < from && inAccount(t)).reduce((s, t) => s + t.pnl, 0);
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
// Each pattern keeps one color everywhere. Colors are never reused: past the last one, patterns are gray.
const PAT_COLORS = 7;
function assignPatternColors() {
  const map = state.settings.patColors || (state.settings.patColors = {});
  const names = state.settings.patterns.map((g) => g.group);
  for (const k of Object.keys(map)) if (!names.includes(k)) delete map[k];
  for (const n of names) {
    if (map[n] != null) continue;
    const used = Object.values(map);
    const free = [...Array(PAT_COLORS).keys()].find((i) => !used.includes(i));
    if (free == null) break;
    map[n] = free;
  }
}
const patClass = (p) => { const i = (state.settings.patColors || {})[C.patternGroup(p)]; return i == null ? 'pat-x' : 'pat-' + i; };
const patDot = (p) => `<i class="pat-dot ${patClass(p)}" aria-hidden="true"></i>`;
const patternLabel = (p) => (p === C.IMPULSE ? 'Off-plan / impulse' : p ? p.replace(' / ', ' › ') : '');

// ---------- Router ----------

const view = document.getElementById('view');
document.querySelector('.brand').addEventListener('click', (e) => { if (e.target.closest('#syncdot')) return; if (location.hash === '#journal' || location.hash === '') { window.scrollTo({ top: 0, behavior: 'smooth' }); } else location.hash = '#journal'; });
// Block pinch-zoom of the page (iOS Safari ignores user-scalable=no); the charts handle their own pinch.
for (const ev of ['gesturestart', 'gesturechange']) document.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

const titleEl = document.getElementById('title');
const filtersEl = document.getElementById('filters');

let keepScroll = false;
function route() {
  const h = location.hash.slice(1) || 'journal';
  const [path, query] = h.split('?');
  const params = new URLSearchParams(query || '');
  const [name, arg] = path.split('/');
  const tab = { journal: 'journal', progress: 'journal', dash: 'journal', calendar: 'journal', trades: 'trades', trade: 'trades', review: 'trades', import: 'trades', add: 'trades',
    playbook: 'playbook', patterns: 'playbook', pb: 'playbook', flip: 'playbook', library: 'playbook', lib: 'playbook', libadd: 'playbook', replay: 'train', train: 'train', sim: 'train',
    settings: '', more: '' }[name] ?? 'journal';
  document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab));
  const views = { journal, progress: journal, dash: journal, calendar: journal, patterns: playbook, playbook, pb: pbDetail, flip: flipView, replay: replayHub, train: replayHub, sim: simView,
    trades: tradesView, trade: tradeView, review: reviewStart, more, settings: more, import: importView, add: addTrade, library, lib: libDetail, libadd: libAdd };
  const fn = views[name] || journal;
  const oldList = document.querySelector('.split-list'), listScroll = oldList ? oldList.scrollTop : 0;
  if (!['trades', 'trade', 'review'].includes(name)) ui.listQuery = '';
  document.getElementById('fpill').hidden = !([...(wide.matches && !params.get('review') ? ['trade'] : []), 'journal', 'dash', 'calendar', 'trades', 'playbook', 'patterns', 'pb'].includes(name) || !views[name]);
  paintFilterPill();
  assignPatternColors();
  view.innerHTML = '';
  document.body.classList.remove('reviewing');
  view.classList.toggle('enter', !keepScroll && !(oldList && tab === 'trades'));
  if (!keepScroll) { void view.offsetWidth; window.scrollTo(0, 0); }
  keepScroll = false;
  fn(arg && decodeURIComponent(arg), params);
  syncHints();
  const list = document.querySelector('.split-list');
  if (list) {
    if (oldList && oldList.dataset.q === list.dataset.q) list.scrollTop = listScroll;
    const cur = list.querySelector('.cur');
    if (cur) {
      const c = cur.getBoundingClientRect(), l = list.getBoundingClientRect();
      if (c.top < l.top + 40 || c.bottom > l.bottom) list.scrollTop += c.top - l.top - l.height / 3;
    }
  }
}
// Laptop and wide tablet: the Journal shows the list and the selected trade side by side.
const wide = matchMedia('(min-width: 1100px)');
wide.addEventListener('change', () => {
  // Turning a tablet: redraw, unless something is being typed or a chart is in full screen.
  if (!/^#trades?\b/.test(location.hash) || document.querySelector('.chart-fs') || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName)) return;
  route();
});
window.addEventListener('hashchange', route);
for (const id of ['period', 'account']) {
  const el = document.getElementById('f-' + id);
  el.addEventListener('change', () => { ui[id] = el.value; S.set('ui', { period: ui.period, account: ui.account }); route(); });
}

function setTitle(t) { titleEl.textContent = t; document.title = t + ' · Trade Review'; }

// Light / dark: follows the phone until the user picks one.
const themeBtn = document.getElementById('theme-btn');
const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/></svg>';
const isDark = () => (document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark')) === 'dark';
function paintThemeBtn() { if (!themeBtn) { document.querySelector('meta[name=theme-color]').content = isDark() ? '#0F0F0F' : '#FFFFFF'; return; } themeBtn.innerHTML = isDark() ? SUN : MOON; themeBtn.setAttribute('aria-label', isDark() ? 'Switch to light mode' : 'Switch to dark mode'); document.querySelector('meta[name=theme-color]').content = isDark() ? '#0F0F0F' : '#FFFFFF'; }
if (themeBtn) themeBtn.onclick = () => { const t = isDark() ? 'light' : 'dark'; document.documentElement.dataset.theme = t; localStorage.setItem('theme', t); paintThemeBtn(); route(); };
paintThemeBtn();
addEventListener('scroll', () => document.getElementById('top').classList.toggle('scrolled', scrollY > 4), { passive: true });
new ResizeObserver(([e]) => document.documentElement.style.setProperty('--top-h', e.target.offsetHeight + 'px')).observe(document.getElementById('top'));
// Where html() writes: the page, or one column of it (see into()).
let host = view;
function html(s) { host.insertAdjacentHTML('beforeend', s); }
function into(id, fn) { host = document.getElementById(id); try { fn(); } finally { host = view; } }

// ---------- Dashboard ----------

function statTile(k, v, s, c = '') {
  return `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div>${s ? `<div class="s">${s}</div>` : ''}</div>`;
}

function journal(_, params) {
  setTitle('Desk');
  const tab = (params && params.get('v')) || 'overview';
  html(`<div class="seg seg-wide" id="jtabs">${[['overview', 'Overview'], ['insights', 'Insights']].map(([k, l]) => `<a href="#journal?v=${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</div>`);
  if (!trades.length) { nextStep(); return emptyState(); }
  if (tab === 'insights') { insightCard(); detailStats(); return insights(); }
  // One column on a phone; on a tablet, results on the left, week and calendar on the right.
  html('<div class="desk-cols"><div id="d-week"></div><div id="d-main"></div><div id="d-side"></div></div>');
  into('d-week', weekCard);
  into('d-main', () => { dash(); insightCard(3); bestPattern(); });
  into('d-side', () => { nextStep(); calendar(true); });
}

const PERIOD_LABEL = { all: 'All time', ytd: 'This year', 90: 'Last 90 days', 30: 'Last 30 days', month: 'This month' };
// Return of one trade on the capital it used (entry price × shares).
const tradeReturn = (t) => (t.entryPrice > 0 && t.qty > 0 ? t.pnl / (t.entryPrice * t.qty) : null);
const bigMoney = (v) => `<span class="cur">${v < 0 ? '−' : v > 0 ? '+' : ''}$</span><span class="n">${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>`;
const pctSigned = (v, d = 1) => (v == null ? '–' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v * 100).toFixed(d) + '%');

// Overview: the result, the numbers that matter, the best pattern, the calendar.
// The big Desk number counts up the first time it is shown in a session.
function countUp(el) {
  if (!el || ui.counted || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (document.getElementById('intro')) { setTimeout(() => document.body.contains(el) && countUp(el), 250); return; }
  ui.counted = true;
  const txt = el.textContent, target = parseFloat(txt.replace(/,/g, '')), dec = (txt.split('.')[1] || '').length;
  if (!isFinite(target) || !target) return;
  const t0 = performance.now(), D = 900;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3);
    el.textContent = (target * e).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec });
    if (k < 1 && document.body.contains(el)) requestAnimationFrame(step); else el.textContent = txt;
  };
  requestAnimationFrame(step);
}

function dash() {
  const list = filtered();
  const closed = list.filter((t) => !t.open);
  const st = C.summarize(list, state.tags);
  const acct = +state.settings.accountSize || 0;
  const rets = (arr) => arr.map(tradeReturn).filter((v) => v != null);
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const winRet = avg(rets(closed.filter((t) => t.pnl > 0)));
  const lossRet = avg(rets(closed.filter((t) => t.pnl < 0)));
  const days = new Set(closed.map((t) => t.date)).size;
  const sign = st.total > 0 ? '+$' : st.total < 0 ? '−$' : '$';
  const n = Math.abs(st.total).toLocaleString('en-US', { minimumFractionDigits: Math.abs(st.total) >= 1000 ? 0 : 2, maximumFractionDigits: Math.abs(st.total) >= 1000 ? 0 : 2 });
  const cell = (k, v, sub, c = '') => `<div class="c"><div class="k">${k}</div><div class="v ${c}">${v}<span class="s">${sub || ''}</span></div></div>`;
  const series = C.equitySeries(list);
  const eqMode = acct && localStorage.getItem('curve') === 'equity';
  // Balance at the start of the period: the curves start there, so the line
  // goes from the start to the result (P&L from 0, equity from that balance).
  const startBal = acct + priorPnl();
  let maxDD = 0, ddUsd = 0;
  if (eqMode) { let peak = startBal; for (const p of series) { const v = startBal + p.value; peak = Math.max(peak, v); if (peak > 0 && (peak - v) / peak > maxDD) { maxDD = (peak - v) / peak; ddUsd = peak - v; } } }
  const bal = startBal + st.total;
  html(`
    <section class="desk-hero">
      <div class="row between"><div class="label">${PERIOD_LABEL[ui.period] || 'All time'} · ${eqMode ? 'account equity' : 'net P&amp;L'}</div>
      ${acct ? `<div class="mini-seg" id="curve" role="tablist"><button class="${eqMode ? '' : 'on'}" data-c="pnl" role="tab" aria-selected="${!eqMode}">P&amp;L</button><button class="${eqMode ? 'on' : ''}" data-c="equity" role="tab" aria-selected="${!!eqMode}">Equity</button></div>` : ''}</div>
      ${eqMode ? `<div class="big" style="color:var(--ink)"><span class="cur">$</span><span class="n">${Math.round(bal).toLocaleString('en-US')}</span></div>`
        : `<div class="big ${cls(st.total)}" style="color:var(--ink)"><span class="cur">${sign}</span><span class="n">${n}</span></div>`}
      <div class="sub-line">
        ${acct ? `<span class="${cls(st.total)}" style="font-weight:500">${st.total >= 0 ? '▲' : '▼'} ${pctSigned(st.total / (startBal > 0 ? startBal : acct))}</span><span class="dot"></span>` : ''}
        <span>${st.count} trade${st.count === 1 ? '' : 's'}</span><span class="dot"></span>
        <span>fees ${money(-st.fees)}${st.simulatedFees ? ' (est.)' : ''}</span>
      </div>
      <div id="eq" class="chart"></div>
      ${eqMode ? `<div class="dd-line"><span><i></i>Max drawdown <b>${pctSigned(-maxDD)}</b></span><span class="muted">${money(-ddUsd)} from the peak</span></div>` : ''}
    </section>
    <div class="card statgrid">
      <div class="r">${cell('Win rate', pct(st.winRate), `${st.wins} W · ${st.losses} L`)}${cell('Avg R:R', st.avgR == null ? '–' : num(st.avgR, 2) + ' R', st.avgPlannedRR == null ? '' : 'planned 1 : ' + num(st.avgPlannedRR, 1))}</div>
      <div class="r">${cell('Avg win', pctSigned(winRet), st.avgWin == null ? '' : money(st.avgWin), 'pos')}${cell('Avg loss', pctSigned(lossRet), st.avgLoss == null ? '' : money(st.avgLoss), 'neg')}</div>
      <div class="r">${cell('Trades', st.count, days ? `${num(st.count / days, 1)} / day` : '')}${cell('Profit factor', st.profitFactor == null ? '–' : num(st.profitFactor, 2), st.avgPnl == null ? '' : 'exp. ' + money(st.avgPnl))}</div>
    </div>
    ${acct ? '' : '<p class="small muted" style="margin:-4px 4px 12px">Add your account size in <a href="#settings">Settings</a> to see your return in % and your equity curve.</p>'}`);
  countUp(document.querySelector('.desk-hero .big .n'));
  const eq = document.getElementById('eq');
  document.getElementById('curve')?.addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    localStorage.setItem('curve', b.dataset.c); keepScroll = true; route();
  });
  if (series.length) {
    const base = eqMode ? startBal : 0;
    const from = periodStart();
    const pts = [{ x: 0, y: base, label: from || series[0].time, start: true }]
      .concat(series.map((p, i) => ({ x: i + 1, y: base + p.value, label: p.time, trade: p.trade })));
    const fmtY = (v) => (eqMode ? '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : money(v));
    lineChart(eq, pts, {
      minimal: true,
      // Straight segments, a dashed line at the start, and a y-axis at least 10% of
      // the starting balance tall: a 1% dip stays a small dip.
      baseline: base, minSpan: startBal > 0 ? startBal * 0.1 : 0,
      ...(eqMode ? { color: 'var(--ink)', zero: false, drawdown: true } : {}),
      xLabel: (p) => p.label.slice(5, 10),
      tip: (p) => (p.start
        ? `<b>${fmtY(p.y)}</b> ${eqMode ? 'starting balance' : 'start'}<br><span class="muted">${from ? 'Start of period · ' + fmtDate(from) : 'Before your first trade'}</span>`
        : `<b>${fmtY(p.y)}</b> ${eqMode ? 'balance' : 'cumulative'}<br>${esc(p.trade.symbol)} ${p.trade.side} · <span class="${cls(p.trade.pnl)}">${money(p.trade.pnl)}</span><br><span class="muted">${fmtDate(p.label)} · trade #${p.x}</span>`),
      onTap: (p) => { if (p.trade) location.hash = '#trade/' + encodeURIComponent(p.trade.id); },
    });
  } else eq.innerHTML = '<div class="muted small" style="padding:8px 16px">No closed trades in this period.</div>';
}

// The pattern that made the most money in the period (at least 3 trades).
function bestPattern() {
  const list = filtered().filter((t) => !t.open);
  const by = {};
  for (const t of list) { const p = state.tags[t.id]?.pattern; if (p && p !== C.IMPULSE) (by[p] ||= []).push(t); }
  const best = Object.entries(by).map(([p, ts]) => ({ p, st: C.summarize(ts, state.tags) })).filter((x) => x.st.count >= 3).sort((a, b) => b.st.total - a.st.total)[0];
  if (!best) return;
  html(`<a class="card best" href="#pb/${encodeURIComponent(best.p)}">
    <svg class="star" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.4 6.7 19.4l1.2-6L3.4 9.3l6-.7z"/></svg>
    <div class="grow"><div class="small muted">Best pattern</div><div class="t">${patDot(best.p)}${esc(patternLabel(best.p))}</div></div>
    <div style="text-align:right"><div class="t ${cls(best.st.total)}">${money(best.st.total)}</div><div class="small muted">${pct(best.st.winRate)} · ${best.st.count} trades</div></div>
    <span class="chev">›</span></a>`);
}

// ---------- Weekly recap (shareable image) ----------

// The week to show first: this week if it has closed trades, otherwise the last one that does.
const recapWeeks = () => Recap.tradedWeeks(trades.filter(inAccount));
const recapOf = (monday) => Recap.weekRecap(trades.filter(inAccount), state.tags, monday, { planStatus, accountSize: state.settings.accountSize });

// The current week day by day (or the last traded one), whatever the period filter. Opens the recap.
function weekCard() {
  const weeks = recapWeeks();
  if (!weeks.length) return;
  const monday = weeks[weeks.length - 1];
  const rc = recapOf(monday);
  const today = isoDate(new Date());
  const thisWeek = monday === Recap.weekStart(today);
  const days = C.dailyPnl(trades.filter(inAccount));
  const week = [0, 1, 2, 3, 4, 5, 6].map((i) => { const iso = Recap.addDays(monday, i); return { iso, i, v: days[iso] }; }).filter((d) => d.i < 5 || d.v);
  const maxAbs = Math.max(1, ...week.map((d) => Math.abs(d.v?.pnl || 0)));
  const cell = ({ iso, v }) => {
    const inner = `<span class="d">${new Date(iso + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short' })} ${+iso.slice(8)}</span><span class="p">${v ? moneyShort(v.pnl) : '–'}</span>`;
    const now = iso === today ? ' today' : '';
    return v ? `<a class="day has${now}" style="${dayFill(v.pnl, maxAbs)}" href="#trades?day=${iso}" aria-label="${iso}: ${money(v.pnl)}, ${v.count} trades">${inner}</a>`
      : `<div class="day${now}">${inner}</div>`;
  };
  html(`<section class="card week">
    <div class="week-h"><div><div class="small muted">${thisWeek ? 'This week' : 'Last traded week'} · ${esc(Recap.weekLabel(rc))}</div>
      <div class="week-t ${cls(rc.stats.total)}">${money(rc.stats.total)}</div>
      <div class="small muted">${rc.trades} trade${rc.trades === 1 ? '' : 's'} · win rate ${pct(rc.stats.winRate)}</div></div>
      <button type="button" class="secondary week-recap" id="recapbtn">Recap ›</button></div>
    <div class="cal" style="grid-template-columns:repeat(${week.length}, 1fr)">${week.map(cell).join('')}</div>
  </section>`);
  document.getElementById('recapbtn').onclick = () => openRecap(monday);
}

function openRecap(monday) {
  const weeks = recapWeeks();
  let i = Math.max(0, weeks.indexOf(monday));
  let format = localStorage.getItem('recapFormat') === 'story' ? 'story' : 'post';
  let hide = localStorage.getItem('recapHide') === '1';
  let file = null;
  const s = sheetOpen(`<div class="row between recap-head"><button type="button" class="icon-btn" id="rprev" aria-label="Previous week">‹</button>
      <h3 class="sheet-h" id="rtitle" style="margin:0;text-align:center"></h3><button type="button" class="icon-btn" id="rnext" aria-label="Next week">›</button></div>
    <div class="recap-preview"><canvas id="rcanvas" aria-label="Weekly recap image"></canvas></div>
    <div class="recap-opts">
      <div class="mini-seg" id="rformat" role="tablist"><button data-f="post" role="tab">Post 4:5</button><button data-f="story" role="tab">Story 9:16</button></div>
      <label class="recap-hide"><input type="checkbox" id="rhide"> Hide $ amounts</label>
    </div>
    <p class="small muted" id="rnote" style="margin:4px 2px 12px"></p>
    <button class="primary" style="width:100%" id="rshare">Share image</button>`);
  s.el.querySelector('.sheet-card').setAttribute('aria-label', 'Weekly recap');
  s.el.querySelector('.sheet-card').classList.add('recap-sheet');
  const cv = s.el.querySelector('#rcanvas');
  const fontsReady = Promise.all([`400 20px 'Inter'`, `600 20px 'Inter'`].map((f) => document.fonts.load(f))).catch(() => {});
  const paint = async () => {
    await fontsReady;
    const rc = recapOf(weeks[i]);
    s.el.querySelector('#rtitle').textContent = `Week ${rc.week.week} · ${Recap.weekLabel(rc).replace(/, \d{4}$/, '')}`;
    s.el.querySelector('#rprev').disabled = i <= 0;
    s.el.querySelector('#rnext').disabled = i >= weeks.length - 1;
    s.el.querySelectorAll('#rformat button').forEach((b) => { b.classList.toggle('on', b.dataset.f === format); b.setAttribute('aria-selected', b.dataset.f === format); });
    s.el.querySelector('#rhide').checked = hide;
    cv.classList.toggle('story', format === 'story');
    Recap.drawRecap(cv, rc, { hideMoney: hide, theme: isDark() ? 'dark' : 'light', format });
    const noR = hide && rc.totalR == null;
    s.el.querySelector('#rnote').textContent = hide
      ? (noR ? 'No dollar amount on the image. Add stops to your trades to show the result in R.' : 'No dollar amount on the image: results are shown in R.')
      : 'The image shows your dollar results. Tick “Hide $ amounts” to share it without them.';
    // Build the file now, so Share runs straight from the tap (iOS needs that).
    file = null;
    const blob = await new Promise((r) => cv.toBlob(r, 'image/png'));
    file = new File([blob], `trade-review-week-${rc.week.year}-W${String(rc.week.week).padStart(2, '0')}.png`, { type: 'image/png' });
  };
  s.el.querySelector('#rprev').onclick = () => { if (i > 0) { i--; paint(); } };
  s.el.querySelector('#rnext').onclick = () => { if (i < weeks.length - 1) { i++; paint(); } };
  s.el.querySelector('#rformat').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; format = b.dataset.f; localStorage.setItem('recapFormat', format); paint(); };
  s.el.querySelector('#rhide').onchange = (e) => { hide = e.target.checked; localStorage.setItem('recapHide', hide ? '1' : '0'); paint(); };
  s.el.querySelector('#rshare').onclick = async () => {
    if (!file) return;
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    toast('Image saved');
  };
  paint();
}

// Automatic insights (js/insights.js). On the Desk: the 3 most useful, new ones
// first, and the lead rotated daily among the strongest so there is something
// fresh to read each day. Only statistically solid insights are computed.
function insightCard(limit) {
  const list = filtered();
  const month = isoDate(new Date()).slice(0, 8) + '01';
  const all = computeInsights({ trades: list, monthTrades: trades.filter((t) => t.date >= month && inAccount(t)), tags: state.tags, planStatus });
  const today = isoDate(new Date());
  let seen = {};
  try { seen = JSON.parse(localStorage.getItem('insSeen') || '{}'); } catch {}
  for (const x of all) { if (!seen[x.id]) seen[x.id] = today; x.isNew = seen[x.id] === today; }
  try { localStorage.setItem('insSeen', JSON.stringify(seen)); } catch {}
  let shown = all;
  if (limit) {
    const top = all.slice(0, 5), k = top.length ? Math.floor(Date.parse(today) / 864e5) % top.length : 0;
    const rotated = top.slice(k).concat(top.slice(0, k), all.slice(5));
    shown = rotated.filter((x) => x.isNew).concat(rotated.filter((x) => !x.isNew)).slice(0, limit);
  }
  const closed = list.filter((t) => !t.open).length;
  if (!shown.length) {
    if (limit && closed >= INSIGHT_MIN) return; // enough data, nothing solid to say: stay quiet
    html(`<div class="card ins-card"><div class="ins-top"><span class="ins-k">Insights</span></div>
      <p class="small muted" style="margin:6px 0 0">${closed < INSIGHT_MIN
        ? `Patterns in your results show up here once you have ${INSIGHT_MIN} closed trades in this period (${closed} so far).`
        : 'Nothing stands out yet. An insight only appears when the gap is too large to be luck.'}</p>
      ${closed < INSIGHT_MIN ? `<div class="ins-prog"><i style="width:${Math.round((closed / INSIGHT_MIN) * 100)}%"></i></div>` : ''}</div>`);
    return;
  }
  const row = (x) => {
    const inner = `<span class="ins-dot ${x.tone}"></span><div class="grow"><div class="ins-t">${esc(x.title)}${x.isNew ? ' <span class="ins-new">New</span>' : ''}</div><div class="small muted">${esc(x.detail)}</div></div>`;
    return x.pattern ? `<a class="ins-row" href="#pb/${encodeURIComponent(x.pattern)}">${inner}<span class="chev">›</span></a>` : `<div class="ins-row">${inner}</div>`;
  };
  html(`<section class="card ins-card">
    <div class="ins-top"><span class="ins-k">Insights</span>${limit && all.length > shown.length ? `<a class="small" href="#journal?v=insights">All ${all.length} ›</a>` : ''}</div>
    ${shown.map(row).join('')}
    ${limit ? '' : `<p class="small muted ins-foot">Only differences too large to be luck are shown (based on ${closed} closed trades). Each line gives its sample size.</p>`}
  </section>`);
}

function detailStats() {
  const st = C.summarize(filtered(), state.tags);
  html(`<div class="grid">
      ${statTile('Avg win', money(st.avgWin), '', 'pos')}
      ${statTile('Avg loss', money(st.avgLoss), '', 'neg')}
      ${statTile('Win/loss size', st.payoff == null ? '–' : num(st.payoff, 2) + 'x', 'avg win ÷ avg loss')}
      ${statTile('Avg planned R:R', st.avgPlannedRR == null ? '–' : '1 : ' + num(st.avgPlannedRR, 2), `${st.rrCount} trades with stop + target`)}
    </div><div class="spacer"></div>`);
}

function emptyState() {
  html(`<div class="empty-state">
    <div class="empty-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 16l5-5 4 3 7-7"/><path d="M15 7h5v5"/></svg></div>
    <h3>No trades on this device yet</h3>
    <div id="emptysync"></div>
    <p>Import your TradingView order history (CSV), or add a trade by hand.</p>
    <p><a class="btn primary" id="emptyimport" href="#import">Import trades</a> <a class="btn secondary" href="#add">Add a trade</a></p>
  </div>`);
  syncHints();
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

// Background of a day: blue or orange, stronger for a bigger day.
function dayFill(pnl, maxAbs) {
  if (!pnl) return '';
  const a = 22 + Math.round(58 * Math.sqrt(Math.min(1, Math.abs(pnl) / maxAbs)));
  return `background:color-mix(in srgb, var(${pnl > 0 ? '--pos-fill' : '--neg-fill'}) ${a}%, transparent)`;
}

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
  // Weekends are hidden while they are empty, and come back as soon as a trade lands on one.
  const weekend = monthDays.some(([d]) => [0, 6].includes(new Date(d + 'T12:00:00').getDay()));
  const cols = weekend ? [0, 1, 2, 3, 4, 5, 6] : [1, 2, 3, 4, 5];
  const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  let cells = cols.map((c) => `<div class="dow">${DOW[c]}</div>`).join('');
  let started = false;
  for (let d = 1; d <= nDays; d++) {
    const wd = new Date(y, m - 1, d).getDay();
    if (!cols.includes(wd)) continue;
    if (!started) { cells += '<div class="day empty"></div>'.repeat(cols.indexOf(wd)); started = true; }
    const iso = `${ui.calMonth}-${String(d).padStart(2, '0')}`;
    const v = days[iso];
    const style = v ? dayFill(v.pnl, maxAbs) : '';
    const inner = `<span class="d">${d}</span>${v ? `<span class="p">${moneyShort(v.pnl)}</span><span class="n">${v.count} trade${v.count > 1 ? 's' : ''}</span>` : ''}`;
    cells += v
      ? `<a class="day has${iso === today ? ' today' : ''}" style="${style}" href="#trades?day=${iso}" aria-label="${iso}: ${money(v.pnl)}, ${v.count} trades">${inner}</a>`
      : `<div class="day${iso === today ? ' today' : ''}">${inner}</div>`;
  }
  html(`<div class="card"><h2>Calendar</h2>
    <div class="cal-head">
      <button class="secondary" id="prev" aria-label="Previous month">‹</button>
      <div style="text-align:center"><b>${first.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</b><br>
      <span class="${cls(monthTotal)}" style="font-weight:700">${money(monthTotal)}</span> <span class="small muted">· ${monthDays.length} days traded · ${greenDays} green</span></div>
      <button class="secondary" id="next" aria-label="Next month">›</button>
    </div>
    <div class="cal" style="grid-template-columns:repeat(${cols.length}, 1fr)">${cells}</div>
    <div class="spacer"></div>
    <div class="legend"><span><i style="background:var(--pos-fill)"></i>Profit day</span><span><i style="background:var(--neg-fill)"></i>Loss day</span><span>Stronger color = bigger day</span></div>
  </div>`);
  const shift = (k) => { const d = new Date(y, m - 1 + k, 1); ui.calMonth = isoDate(d).slice(0, 7); keepScroll = true; route(); };
  document.getElementById('prev').onclick = () => shift(-1);
  document.getElementById('next').onclick = () => shift(1);
}

// ---------- Trade list ----------

function patternOptions(selected, { includeEmpty = true } = {}) {
  const none = !state.settings.patterns.length;
  let o = includeEmpty ? `<option value="">${none ? '— No patterns yet —' : '— Choose pattern —'}</option>` : '';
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
// Shown under a pattern picker while the trader has not created any pattern yet.
const noPatternsHint = () => (state.settings.patterns.length ? '' : '<div class="note">No patterns yet: you build your own. <a href="#playbook">Create your first pattern in the Playbook</a>.</div>');

// A trade counts as reviewed once its plan status is known, or once it went through review mode.
const needsReview = (t) => !t.open && !state.tags[t.id]?.reviewed && planStatus(t) == null;
const heldMin = (t) => (t.exitTime ? Math.max(0, Math.round((new Date(t.exitTime) - new Date(t.entryTime)) / 60000)) : null);
const fmtHeld = (m) => (m == null ? '' : m < 60 ? m + ' min' : m < 1440 ? (m / 60).toFixed(1).replace('.0', '') + ' h' : Math.round(m / 1440) + ' d');
const fmtDay = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

function tradesView(_, params) {
  ui.listQuery = params.toString();
  if (!wide.matches || !trades.length) return tradeList(_, params);
  journalSplit(null, params);
}
function tradeView(id, params) {
  if (!wide.matches || params.get('review')) return tradeDetail(id, params);
  journalSplit(id, new URLSearchParams(ui.listQuery || ''), params);
}
// With no trade chosen, the first one of the list opens.
function journalSplit(id, listParams, params) {
  html(`<div class="split"><div class="split-list" id="s-list" data-q="${esc(listParams.toString())}"></div><div id="s-main"></div></div>`);
  into('s-list', () => tradeList(null, listParams));
  const box = document.getElementById('s-list');
  const first = box.querySelector('a.trow');
  const tid = id || (first && decodeURIComponent(first.getAttribute('href').split('/')[1]));
  box.querySelector(`a.trow[href="#trade/${CSS.escape(encodeURIComponent(tid || ''))}"]`)?.classList.add('cur');
  into('s-main', () => (tid ? tradeDetail(tid, params) : html('<div class="empty-state">No trades match these filters.</div>')));
  setTitle('Journal');
}

function tradeList(_, params) {
  setTitle('Journal');
  if (!trades.length) return emptyState();
  const all = filtered();
  let list = all;
  let heading = '';
  const day = params.get('day');
  const pattern = params.get('pattern');
  const group = params.get('group');
  const f = params.get('f') || (params.get('unreviewed') ? 'todo' : params.get('untagged') ? 'none' : '');
  if (day) { list = list.filter((t) => (t.exitTime || t.entryTime).slice(0, 10) === day || t.date === day); heading = fmtDate(day); }
  if (group) { list = list.filter((t) => C.patternGroup(state.tags[t.id]?.pattern) === group); heading = group; }
  if (pattern) list = list.filter((t) => state.tags[t.id]?.pattern === pattern);
  if (f === 'win') list = list.filter((t) => !t.open && t.pnl > 0);
  if (f === 'loss') list = list.filter((t) => !t.open && t.pnl < 0);
  if (f === 'todo') list = list.filter(needsReview);
  if (f === 'none') list = list.filter((t) => !state.tags[t.id]?.pattern);
  const q = (params.get('q') || '').trim();
  if (q) {
    const ql = q.toLowerCase();
    list = list.filter((t) => { const tg = state.tags[t.id] || {}; return t.symbol.toLowerCase().includes(ql) || (tg.pattern && patternLabel(tg.pattern).toLowerCase().includes(ql)) || (tg.notes || '').toLowerCase().includes(ql); });
  }
  list = list.slice().reverse();
  const st = C.summarize(list, state.tags);
  const todo = all.filter(needsReview);
  const usedPats = [...new Set(all.map((t) => state.tags[t.id]?.pattern).filter(Boolean))];
  const link = (k, v) => { const p = new URLSearchParams(params); p.delete('unreviewed'); p.delete('untagged'); if (v) p.set(k, v); else p.delete(k); const s = p.toString(); return '#trades' + (s ? '?' + s : ''); };
  const chip = (k, v, label, on) => `<a class="chip${on ? ' on' : ''}" href="${link(k, on ? '' : v)}">${label}</a>`;
  // Group by trading day, newest first.
  const days = [];
  for (const t of list) { const d = t.date; if (!days.length || days[days.length - 1].d !== d) days.push({ d, ts: [] }); days[days.length - 1].ts.push(t); }
  html(`${todo.length ? `<a class="review-cta" href="#review"><div><b>${reviewLabel(reviewDay())}</b><div class="small muted">${todo.length} waiting in total · pattern, plan and mistakes, one after another</div></div><span class="review-go">Start</span></a>` : ''}
    <input id="q" class="search" placeholder="Search ticker, pattern, notes" value="${esc(q)}" style="width:100%" type="search" autocapitalize="off">
    <div class="qchips">${chip('f', '', 'All', !f && !pattern)}${chip('f', 'win', 'Winners', f === 'win')}${chip('f', 'loss', 'Losers', f === 'loss')}${chip('f', 'todo', `To review${todo.length ? ` <span class="n">${todo.length}</span>` : ''}`, f === 'todo')}${chip('f', 'none', 'No pattern', f === 'none')}${usedPats.length ? '<span class="ind-sep"></span>' : ''}${usedPats.map((pt) => chip('pattern', pt, patDot(pt) + esc(patternLabel(pt)), pattern === pt)).join('')}</div>
    ${heading ? `<div class="row between" style="margin:4px 0 8px"><b>${esc(heading)}</b><a href="#trades" class="small">Show all</a></div>` : ''}
    <div class="small muted" style="margin:2px 0 4px">${list.length} trades · <span class="${cls(st.total)}">${money(st.total)}</span> · win rate ${pct(st.winRate)}</div>
    ${days.map(({ d, ts }) => { const tot = ts.reduce((a, t) => a + (t.open ? 0 : t.pnl), 0); return `<section class="day"><div class="day-h"><span>${fmtDay(d)}</span><span class="small muted">${ts.length} trade${ts.length > 1 ? 's' : ''} · <b class="${cls(tot)}">${money(tot)}</b></span></div><div class="list">${ts.map(tradeRow).join('')}</div></section>`; }).join('') || '<div class="list"><div class="item muted">No trades match.</div></div>'}`);
  const qi = document.getElementById('q');
  qi.addEventListener('change', () => { const p = new URLSearchParams(params); if (qi.value.trim()) p.set('q', qi.value.trim()); else p.delete('q'); location.hash = '#trades?' + p.toString(); });
}

// Most trades go the same way: only the less usual side gets a tag.
const usualSide = () => (trades.filter((t) => t.side === 'short').length * 2 >= trades.length ? 'short' : 'long');

function tradeRow(t) {
  const tag = state.tags[t.id] || {};
  const ret = tradeReturn(t);
  const r = C.tradeMetrics(t, tag).realizedR;
  const held = fmtHeld(heldMin(t));
  return `<a class="item trow" href="#trade/${encodeURIComponent(t.id)}">
    <div>
      <div class="trow-h"><span class="sym">${esc(t.symbol)}</span>${t.side === usualSide() ? '' : `<span class="side-tag ${t.side}">${t.side}</span>`}${t.open ? '<span class="badge warn">open</span>' : needsReview(t) ? '<span class="todo-dot" title="To review" aria-label="To review"></span>' : ''}</div>
      <div class="meta line">${tag.pattern ? `${patDot(tag.pattern)}<span class="pn">${esc(patternLabel(tag.pattern))}</span> · ` : ''}${fmtTime(t.entryTime)}${held ? ' · ' + held : ''} · ${t.qty} sh</div>
    </div>
    <div class="amt-col"><div class="amt ${cls(t.pnl)}">${t.open ? '–' : money(t.pnl)}</div>${t.open ? '' : r != null ? `<div class="meta r-mult ${cls(r)}">${r > 0 ? '+' : ''}${num(r, 1)}R</div>` : ret == null ? '' : `<div class="meta">${pctSigned(ret)}</div>`}</div>
  </a>`;
}

// Review mode: the trades waiting for a review, one after another.
// One trading day at a time, the latest first, in the order the trades were taken.
function reviewDay() {
  const todo = filtered().filter(needsReview);
  const day = todo.reduce((d, t) => (t.date > d ? t.date : d), '');
  return { day, list: todo.filter((t) => t.date === day), waiting: todo.length };
}
const reviewLabel = ({ day, list }) => `Review ${fmtDay(day)} · ${list.length} trade${list.length > 1 ? 's' : ''}`;
function reviewStart() {
  const q = reviewDay().list.map((t) => t.id);
  if (!q.length) { location.replace('#trades'); return; }
  sessionStorage.setItem('rq', JSON.stringify({ ids: q, done: 0 }));
  location.replace('#trade/' + encodeURIComponent(q[0]) + '?review=1');
}

// ---------- Trade detail ----------

const rrCells = (m) => [
  m.plannedRR == null ? '–' : '1:' + num(m.plannedRR, 2),
  `<span class="${cls(m.realizedR)}">${m.realizedR == null ? '–' : num(m.realizedR, 2) + 'R'}</span>${m.risk == null ? '' : `<span class="s">${money(m.risk, false)}</span>`}`,
];

function tradeDetail(id, params) {
  const t = trades.find((x) => x.id === id);
  if (!t) { setTitle('Trade'); html('<div class="empty-state">Trade not found.</div>'); return; }
  setTitle(`${t.symbol} · ${t.side}`);
  const tag = state.tags[t.id] || {};
  const m = C.tradeMetrics(t, tag);
  const dur = t.exitTime ? Math.round((new Date(t.exitTime) - new Date(t.entryTime)) / 60000) : null;
  const ret = tradeReturn(t);
  const held = dur == null ? '–' : dur < 60 ? dur + ' min' : (dur / 60).toFixed(1) + ' h';
  html(`
    <div class="t-head">
      <div class="label">${fmtDate(t.date)} · ${esc(C.SOURCES[t.source] || t.source)}</div>
      <div class="t-pnl ${cls(t.pnl)}">${t.open ? 'Open' : bigMoney(t.pnl)}</div>
      <div class="sub-line"><span class="side-tag ${t.side}">${t.side}</span><span>${t.qty} sh</span><span class="dot"></span><span>${ret == null || t.open ? '' : `<b class="${cls(t.pnl)}">${pctSigned(ret)}</b> · `}held ${held}</span><span class="dot"></span><span>fees ${money(-t.totalFees)}</span></div>
    </div>
    <div class="card statgrid">
      <div class="r"><div class="c"><div class="k">Entry · ${fmtTime(t.entryTime)}</div><div class="v">${num(t.entryPrice, 4)}</div></div><div class="c"><div class="k">Exit · ${fmtTime(t.exitTime)}</div><div class="v">${t.exitPrice == null ? '–' : num(t.exitPrice, 4)}</div></div></div>
      <div class="r"><div class="c"><div class="k">Planned R:R</div><div class="v" id="t-rr">${rrCells(m)[0]}</div></div><div class="c"><div class="k">Realized R · risk</div><div class="v" id="t-r">${rrCells(m)[1]}</div></div></div>
    </div>
    <div class="bleed" id="chart-card"><div id="replay-slot"></div></div>
    <h4 class="label sec">Review</h4>
    <div class="card form">
      <label>Pattern<select id="pattern">${patternOptions(tag.pattern)}</select></label>
      ${noPatternsHint()}
      <div id="checks"></div>
      <div><div class="small muted" style="margin-bottom:6px">Plan respected?</div><div class="chips" id="plan">
        <button type="button" class="chip" data-v="yes">✓ Yes</button><button type="button" class="chip" data-v="no">✗ No</button>
        <span class="small muted" id="planauto" style="align-self:center"></span></div></div>
      <div><div class="small muted" style="margin-bottom:6px">Mistakes</div><div class="chips" id="mistakes">${mistakesList().map((x) => `<button type="button" class="chip ${(tag.mistakes || []).includes(x) ? 'on bad' : ''}" data-v="${esc(x)}">${esc(x)}</button>`).join('')}</div></div>
      <div class="row between stop-row"><span class="small muted" id="stopline"></span><button type="button" class="link-btn" id="onchart">Place it on the chart ↑</button></div>
      <details class="fold more" id="more"><summary>Details <span class="muted small" id="more-sum"></span></summary>
      <div class="form">
      <div class="two">
        <label>Stop price<input id="stop" inputmode="decimal" value="${esc(tag.stop ?? '')}" placeholder="e.g. ${num(t.side === 'short' ? t.entryPrice * 1.05 : t.entryPrice * 0.95, 2)}"></label>
        <label>Target price<input id="target" inputmode="decimal" value="${esc(tag.target ?? '')}" placeholder="e.g. ${num(t.side === 'short' ? t.entryPrice * 0.9 : t.entryPrice * 1.1, 2)}"></label>
      </div>
      ${t.side === 'short' ? `<div class="two">
        <label>Locate cost from your broker ($ total)<input id="locate" inputmode="decimal" value="${esc(tag.locate ?? '')}" placeholder="${t.costs.locateShared ? 'counted once per day' : `estimate ${num(t.costs.locate, 2)}`}"></label>
        <label>Borrow fee ($ total)<input id="borrow" inputmode="decimal" value="${esc(tag.borrow ?? '')}" placeholder="${t.costs.nights ? 'estimate by rate' : 'day trade: 0'}"></label>
      </div>
      <div class="small muted" style="margin-top:-4px">Enter what your broker charged to replace the estimate (0 if no locate was needed). One locate covers all your shorts on ${esc(t.symbol)} that day, so enter it on one trade only.</div>` : ''}
      <div><div class="small muted" style="margin-bottom:6px">Grade</div><div class="chips" id="grade">${['A', 'B', 'C'].map((g) => `<button type="button" class="chip ${tag.grade === g ? 'on' : ''}" data-v="${g}">${g}</button>`).join('')}</div></div>
      <label>Notes<textarea id="notes" placeholder="What went well, what to fix…">${esc(tag.notes ?? '')}</textarea></label>
      </div></details>
      <div class="small muted" id="saved"></div>
    </div>
    <div class="t-actions">
      <a class="btn primary" href="#sim?symbol=${encodeURIComponent(t.symbol)}&date=${t.date}">Re-trade this day in the simulator</a>
      <div class="row" style="gap:8px;flex-wrap:wrap">
        <a class="btn secondary" href="#libadd?symbol=${encodeURIComponent(t.symbol)}&date=${t.date}&pattern=${encodeURIComponent(tag.pattern || '')}&exchange=${encodeURIComponent(t.exchange || '')}" aria-label="Add this chart to the library">Add to library</a>
        <a class="btn secondary" href="${C.tradingViewUrl(t)}" target="_blank" rel="noopener">TradingView ↗</a>
      </div>
    </div>
    <details class="card fold"><summary>Fees <span class="muted small" id="costs-sum"></span></summary><div id="costs"></div></details>
    ${t.fills.length ? `<details class="card fold"><summary>Fills <span class="muted small">${t.fills.length}</span></summary><div class="table-wrap"><table>
      <tr><th>Time</th><th>Side</th><th>Qty</th><th>Price</th><th>Fees</th></tr>
      ${t.fills.map((f) => `<tr><td>${fmtTime(f.time)}</td><td>${f.side}</td><td>${+f.qty.toFixed(4)}</td><td>${num(f.price, 4)}</td><td>${num(f.fees, 2)}</td></tr>`).join('')}
    </table></div></details>` : ''}
    ${t.manual ? '<button class="danger" id="del">Delete this trade</button>' : ''}
  `);
  const savedEl = document.getElementById('saved');
  const slot = document.getElementById('replay-slot');
  // What the closed parts hold, so nothing has to be opened to check it.
  const renderSummary = () => {
    const tg = state.tags[t.id] || {}, r = C.tradeMetrics(trades.find((x) => x.id === t.id) || t, tg).realizedR;
    document.getElementById('stopline').textContent = tg.stop ? `Stop ${tg.stop}${r == null ? '' : ` · ${r > 0 ? '+' : ''}${num(r, 2)}R`}` : 'No stop yet, so no R for this trade';
    document.getElementById('more-sum').textContent = [tg.target && `target ${tg.target}`, tg.grade && `grade ${tg.grade}`, tg.notes && 'notes'].filter(Boolean).join(' · ') || 'prices, grade, notes';
  };
  const persist = async () => {
    const v = (id) => document.getElementById(id).value.trim();
    const opt = (id) => (document.getElementById(id) ? v(id).replace(',', '.') : '');
    const checks = {};
    document.querySelectorAll('#checks input[data-c]').forEach((c) => { if (c.checked) checks[c.dataset.c] = true; });
    const wasReviewed = planStatus(t) != null;
    const n = { pattern: v('pattern'), stop: v('stop').replace(',', '.'), target: v('target').replace(',', '.'), locate: opt('locate'), borrow: opt('borrow'), notes: document.getElementById('notes').value,
      checks, mistakes: [...document.querySelectorAll('#mistakes .chip.on')].map((c) => c.dataset.v), grade: document.querySelector('#grade .chip.on')?.dataset.v || '',
      plan: document.querySelector('#plan .chip.on')?.dataset.v || '' };
    if (state.tags[t.id]?.reviewed) n.reviewed = true;
    state.tags[t.id] = n;
    if (!wasReviewed && planStatus(t) != null) G.logActivity(state.settings, 'review');
    await save();
    const mm = C.tradeMetrics(trades.find((x) => x.id === t.id) || t, n);
    if (!document.body.contains(savedEl)) return; // page changed meanwhile
    renderCosts(trades.find((x) => x.id === t.id) || t);
    renderPlan();
    [document.getElementById('t-rr').innerHTML, document.getElementById('t-r').innerHTML] = rrCells(mm);
    renderSummary();
    const row = document.querySelector('.split-list .trow.cur');
    if (row) { row.insertAdjacentHTML('afterend', tradeRow(trades.find((x) => x.id === t.id) || t)); row.nextElementSibling.classList.add('cur'); row.remove(); }
    slot.refreshPlan?.();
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
  renderSummary();
  const del = document.getElementById('del');
  if (del) del.onclick = async () => {
    if (!confirm('Delete this trade?')) return;
    state.manual = state.manual.filter((x) => x.id !== t.id);
    delete state.tags[t.id];
    await save();
    location.hash = '#trades';
  };
  // Stop and target placed on the chart go through the form, like typed ones.
  const onPlan = async (stop, target) => {
    document.getElementById('stop').value = stop;
    document.getElementById('target').value = target;
    await persist();
    toast('Saved on this trade');
  };
  document.getElementById('onchart').onclick = () => {
    if (slot.openPlan?.()) document.getElementById('chart-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    else { document.getElementById('more').open = true; document.getElementById('stop').focus(); } // no chart for this day: type the price
  };
  mountReplay(slot, t, new Proxy({}, { get: (_, k) => state.tags[t.id]?.[k] }), state.settings, save, { bleed: true, onPlan });
  if (params?.get('review')) reviewBar(t);
}

function reviewBar(t) {
  let rq; try { rq = JSON.parse(sessionStorage.getItem('rq')); } catch { rq = null; }
  if (!rq || !rq.ids.includes(t.id)) return;
  const i = rq.ids.indexOf(t.id), n = rq.ids.length, last = i === n - 1;
  view.insertAdjacentHTML('beforeend', `<div class="review-bar" role="region" aria-label="Review mode">
    <div class="rb-prog"><b>Review ${i + 1} of ${n}</b><div class="rb-dots">${rq.ids.map((_, k) => `<i class="${k < i ? 'd' : k === i ? 'c' : ''}"></i>`).join('')}</div></div>
    <button class="btn secondary" id="rb-skip" type="button">Skip</button>
    <button class="btn primary" id="rb-next" type="button">${last ? 'Finish' : 'Done · next'}</button></div>`);
  document.body.classList.add('reviewing');
  const go = async (done) => {
    if (done) { state.tags[t.id] = { ...(state.tags[t.id] || {}), reviewed: true }; rq.done++; await save(); }
    sessionStorage.setItem('rq', JSON.stringify(rq));
    if (last) { sessionStorage.removeItem('rq'); location.hash = '#trades'; toast(rq.done ? `${rq.done} trade${rq.done > 1 ? 's' : ''} reviewed. Nice work.` : 'Review closed'); }
    else location.hash = '#trade/' + encodeURIComponent(rq.ids[i + 1]) + '?review=1';
  };
  document.getElementById('rb-skip').onclick = () => go(false);
  document.getElementById('rb-next').onclick = () => go(true);
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast'; el.setAttribute('role', 'status'); el.textContent = msg;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('in'));
  setTimeout(() => { el.classList.remove('in'); setTimeout(() => el.remove(), 300); }, 2600);
}

// ---------- More ----------

function more() {
  setTitle('Settings');
  const standalone = window.navigator.standalone || matchMedia('(display-mode: standalone)').matches;
  html(`
    <h4 class="label sec">Account</h4>
    <div class="card form" id="syncstate"></div>
    <div class="card form"><h2>Account size</h2><p class="small muted">Used to show your return in % on the Desk.</p>
      <label>Account size ($)<input id="acct" inputmode="decimal" value="${esc(state.settings.accountSize || '')}" placeholder="e.g. 25000"></label></div>
    <h4 class="label sec">Appearance</h4>
    <div class="card row between"><b>Theme</b><div class="mini-seg" id="themeseg">${['system', 'dark', 'light'].map((m) => `<button data-t="${m}" class="${(localStorage.getItem('theme') || 'system') === m ? 'on' : ''}">${m[0].toUpperCase() + m.slice(1)}</button>`).join('')}</div></div>
    <h4 class="label sec">Trades</h4>
    <div class="list">
      <a class="item" href="#import"><div><b>Import trades (CSV)</b><div class="meta">TradingView · paper or live account</div></div><span>›</span></a>
      <a class="item" href="#add"><div><b>Add a trade by hand</b></div><span>›</span></a>
    </div>
    <div class="card form" id="feecard"></div>
    <div class="card form"><h2>Mistake tags</h2><p class="small muted">One per line. You tick them on a trade, and the Journal shows what each costs you.</p>
      <textarea id="mist" rows="6">${esc(mistakesList().join('\n'))}</textarea><div class="small muted" id="mistmsg"></div></div>
    <a class="card row between" href="#playbook" style="text-decoration:none;color:inherit;flex-wrap:nowrap;gap:12px"><span><b>Patterns</b><br><span class="small muted">Create, rename and delete your setups in the Playbook</span></span><span class="muted">›</span></a>
    <h4 class="label sec">Charts</h4>
    <div class="card form" id="chartdata">
      <h2>Chart data (for the in-app replay chart)</h2>
      <p class="small muted">The chart of each trade day uses free 1–5 minute bars from Alpaca. Create a free account at <a href="https://alpaca.markets" target="_blank" rel="noopener">alpaca.markets</a>, open the Paper Trading dashboard, generate an API key, and paste the key ID and secret here. They stay on this device and are not included in backups.</p>
      <label>API key ID<input id="akid" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label>API secret<input id="aksec" type="password" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
      <label>Times in my imported files are in<select id="tz"><option value="ET">New York time (ET)</option><option value="local">This device's time zone</option></select></label>
      <div class="row" style="flex-wrap:wrap"><button id="savekeys" class="secondary">Save</button><button id="prefetch" class="secondary">Save charts for offline</button></div>
      <div class="small muted" id="kmsg"></div>
    </div>
    <h4 class="label sec">Your data</h4>
    <div class="card">
      <h2>Backup</h2>
      <p class="small muted">Your trades are stored on this device${Sync.getUser() ? ' and in your cloud sync' : ''}. Save a backup file to iCloud Drive or Files now and then, and use it to move your journal to another device.</p>
      <div class="row" style="flex-wrap:wrap"><button id="backup">Save backup</button><label class="btn secondary">Restore backup<input type="file" id="restore" accept=".json,application/json" hidden></label></div>
      <div class="small muted" id="bmsg"></div>
    </div>
    ${standalone ? '' : `<div class="card"><h2>Install on iPhone / iPad</h2><p class="small">In Safari, tap the Share button, then <b>Add to Home Screen</b>. The app then opens full screen and works without internet.</p></div>`}
    <div class="card">
      <h2>Data</h2>
      <p class="small muted">${Sync.getUser() ? 'Cloud sync is on, so this also deletes the data on your other devices. ' : ''}${state.fills.length} imported fills · ${state.manual.length} manual trades · ${trades.length} trades in total · ${state.library.length} library charts.</p>
      <div class="row" style="flex-wrap:wrap;gap:8px"><button class="danger" id="wipetr">Delete my trades only</button><button class="danger" id="wipe">Delete all data</button></div>
      <p class="small muted" style="margin-top:8px">“Delete my trades only” keeps your playbook, library charts, fees and settings, so you can re-import a fresh CSV.</p>
    </div>
    <p class="small muted" style="text-align:center">Trade Review · version 25 · works offline<br>Charts by <a href="https://www.tradingview.com/" target="_blank" rel="noopener">TradingView Lightweight Charts™</a></p>
  `);
  document.getElementById('themeseg').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.t === 'system') { localStorage.removeItem('theme'); delete document.documentElement.dataset.theme; }
    else { localStorage.setItem('theme', b.dataset.t); document.documentElement.dataset.theme = b.dataset.t; }
    paintThemeBtn(); keepScroll = true; route();
  };
  document.getElementById('acct').onchange = async (e) => { state.settings.accountSize = +String(e.target.value).replace(/[^0-9.]/g, '') || 0; await save(); };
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
  document.getElementById('wipetr').onclick = async () => {
    if (!confirm(`Delete your ${trades.length} trades (imported and manual) with their tags and notes? Your playbook, library and settings stay.${Sync.getUser() ? ' Cloud sync is on: your other devices lose them too.' : ''}`)) return;
    state.fills = []; state.manual = []; state.tags = {};
    await save();
    location.hash = '#import';
  };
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
    <h4 class="label sec" style="margin-top:4px"><span class="step-n">1</span>Export from your platform</h4>
    <div class="card">
      <details open><summary><b>TradingView (paper or live account)</b></summary><p class="small">On a computer, open the trading panel under the chart (Paper Trading or your connected broker), go to <b>Order History</b>, open the column settings and turn on all columns, then use the download icon (top-right of the table) and pick Order history.</p></details>
      <p class="small muted">After you choose the file, you can replace the trades already in the app or only add the new ones.</p>
    </div>
    <h4 class="label sec"><span class="step-n">2</span>Choose the file</h4>
    <div class="card form">
      <label class="drop"><input type="file" id="file" accept=".csv,.txt,text/csv"><span class="drop-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5"/><path d="M5 14v4.5A1.5 1.5 0 006.5 20h11a1.5 1.5 0 001.5-1.5V14"/></svg></span><b id="drop-t">Choose a CSV file</b><span>Order history from TradingView</span></label>
      <div id="mapping"></div>
    </div>`);
  document.getElementById('file').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    document.getElementById('drop-t').textContent = f.name;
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
    <p class="small muted">Paper: the app adds the fees you set in Settings › Fees (none by default). Live: the app uses only the fees in your file, plus any locate or borrow cost you enter on a trade.</p>
    ${C.FIELDS.map((f) => `<label>${f.label}<select data-f="${f.id}">${colOpts(mapping[f.id] ?? -1)}</select></label>`).join('')}
    <label>Fee columns (added together)<div class="small" id="feecols">${parsed.headers.map((h, i) => `<label style="display:inline-flex;gap:4px;margin-right:10px;align-items:center"><input type="checkbox" value="${i}" ${mapping.fees?.includes(i) ? 'checked' : ''} style="min-height:auto;width:auto">${esc(h)}</label>`).join('')}</div></label>
    <div id="preview"></div>
    <fieldset class="import-mode" id="mode" hidden><legend></legend>
      <label><input type="radio" name="mode" value="replace"><span><b>Replace all</b><span>For a full export, such as TradingView’s history since the start.</span></span></label>
      <label><input type="radio" name="mode" value="add"><span><b>Add new trades</b><span>For part of your history, such as a broker’s monthly CSV.</span></span></label>
      <p class="small" id="modeinfo" aria-live="polite"></p>
    </fieldset>
    <button id="go" class="primary">Import</button>
    <div id="result"></div>`;
  const go = box.querySelector('#go');
  box.querySelector(`#mode input[value="${remembered?.mode === 'replace' ? 'replace' : 'add'}"]`).checked = true;
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const isReplace = () => !box.querySelector('#mode').hidden && box.querySelector('#mode input:checked').value === 'replace';
  const newFills = (fills) => { const have = new Set(state.fills.map((f) => f.key)); return fills.filter((f) => !have.has(f.key)); };
  const lossText = (p) => `${count(p.removed, 'trade')} not in this file will be deleted${p.lostReviews ? `, including ${p.lostReviews} you reviewed` : ''}.`;
  // The choice only shows when the account already has trades.
  const showMode = (fills) => {
    const p = C.planReplace(state, fills, source);
    const el = box.querySelector('#mode');
    el.hidden = !p.before || !fills.length;
    el.querySelector('legend').textContent = p.elsewhere === p.before
      ? 'These trades are already in your other account'
      : `You already have ${count(p.before - p.elsewhere, 'trade')} in “${C.SOURCES[source]}”`;
    const fresh = newFills(fills).length;
    const info = el.querySelector('#modeinfo');
    info.innerHTML = isReplace()
      ? `${p.removed ? `<b class="neg">${lossText(p)}</b>` : 'Every trade you have is in this file, so none will be lost.'}${p.doubles > p.elsewhere ? ` ${count(p.doubles - p.elsewhere, 'duplicate')} will be cleaned up.` : ''}${p.elsewhere ? ` The ${count(p.elsewhere, 'trade')} also saved in your other account will be removed there.` : ''} Patterns, stops and notes stay on the trades that are in the file. Trades added by hand${p.elsewhere ? '' : ' and other accounts'} are not touched.`
      : `${count(fresh, 'new fill')} to add, ${fills.length - fresh} already in the app. Nothing is deleted.`;
    go.textContent = el.hidden ? 'Import' : isReplace() ? 'Replace my trades' : 'Add new trades';
  };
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
    go.disabled = !fills.length;
    showMode(fills);
    return fills;
  };
  box.addEventListener('change', preview);
  preview();
  go.onclick = async () => {
    const fills = preview();
    const result = box.querySelector('#result');
    const replace = isReplace();
    const next = `<p><a class="btn" href="#trades?untagged=1">Tag patterns and stops</a></p>`;
    // Until the first sync is done, this device merges with the cloud, which would bring the replaced trades back.
    if (replace && Sync.getUser() && !syncReady) {
      result.innerHTML = `<p class="neg">${Sync.getStatus() === 'error' ? 'Cloud sync has a problem, so the old trades would come back. Fix it in Settings › Cloud sync or sign out, then try again.' : 'Cloud sync is still loading. Try again in a few seconds.'} Nothing was changed.</p>`;
      return;
    }
    const plan = replace && C.planReplace(state, fills, source);
    if (plan && plan.removed && !confirm(`Replace your ${count(plan.before, 'trade')} with the ${plan.after} in this file? ${lossText(plan)}${Sync.getUser() ? ' Your other devices change too.' : ''}`)) return;
    const before = { fills: state.fills, tags: state.tags };
    const fresh = newFills(fills);
    if (plan) { state.fills = plan.fills; state.tags = plan.tags; }
    else state.fills = state.fills.concat(fresh);
    state.settings.mappings[sig] = { mapping: { ...mapping }, source, mode: box.querySelector('#mode').hidden ? remembered?.mode || 'add' : replace ? 'replace' : 'add' };
    await save();
    preview();
    if (!plan) {
      result.innerHTML = `<p class="pos"><b>Imported ${count(fresh.length, 'new fill')}</b>${fills.length - fresh.length ? ` (${fills.length - fresh.length} already in the app)` : ''}.</p>${next}`;
      return;
    }
    result.innerHTML = `<p class="pos"><b>Replaced: you now have ${count(plan.after, 'trade')} in this account</b>${plan.keptReviews ? ` (${count(plan.keptReviews, 'review')} kept)` : ''}.</p>${next}<p><button class="secondary" id="undo">Undo</button></p>`;
    result.querySelector('#undo').onclick = async () => {
      Object.assign(state, before);
      await save();
      preview();
      result.innerHTML = '<p><b>Undone.</b> Your previous trades are back.</p>';
    };
  };
}

// ---------- Manual trade ----------

function addTrade() {
  setTitle('Add a trade');
  const now = new Date();
  const local = `${isoDate(now)}T09:30`;
  html(`<h4 class="label sec" style="margin-top:4px">Trade</h4><div class="card form">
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
  </div>
  <h4 class="label sec">Plan</h4><div class="card form">
    <label>Pattern<select id="pattern">${patternOptions('')}</select></label>
    ${noPatternsHint()}
    <div class="two">
      <label>Stop price<input id="stop" inputmode="decimal"></label>
      <label>Target price<input id="target" inputmode="decimal"></label>
    </div>
    <label>Notes<textarea id="notes"></textarea></label>
    <button id="save" class="primary">Save trade</button>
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
  Sync.authKnown().then(() => { authDone = true; syncHints(); });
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
      <div class="row" style="flex-wrap:wrap"><button id="si" class="primary">Sign in</button><button id="su" class="secondary">Create account</button><button id="rp" class="secondary">Forgot password</button></div>
      ${Sync.builtInConfig() ? '' : '<button id="clrcfg" class="danger">Remove Firebase config</button>'}`;
  } else {
    body += `<p><b>${st === 'on' ? 'Synced' : st === 'syncing' ? 'Syncing…' : st === 'error' ? 'Sync problem' : st === 'unsent' ? 'Not sent to the cloud' : st}</b> · signed in as ${esc(u.email)}</p>
      <p class="small">${trades.length} trade${trades.length === 1 ? '' : 's'} on this device</p>
      <p class="small muted">Imports, tags and notes made on any signed-in device show up on the others. Offline changes are sent when you’re back online.</p>
      ${st === 'unsent' ? '<p class="small neg">The cloud refused your last changes. They are safe on this device, but your other devices don’t have them yet.</p>' : ''}
      <div class="row" style="flex-wrap:wrap">${st === 'unsent' ? '<button id="resend" class="primary">Try again</button>' : ''}<button id="so" class="secondary">Sign out</button></div>`;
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
  on('resend', () => Sync.push(state));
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
window.appStarted = true; // every file loaded and fits the others: index.html has nothing to repair
sessionStorage.removeItem('repair');
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
  // A new version was downloaded: show it now if nothing was touched since the app opened, else the next time it opens.
  let used = false;
  for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { used = true; }, { once: true, capture: true });
  if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => { if (!used) location.reload(); }, { once: true });
}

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
  const col = state.settings.patColors || {};
  if (isGroup && col[from] != null) { col[to] = col[from]; if (to !== from) delete col[from]; }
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
// Examples of a pattern: potential trades and charts from the library, plus every real trade tagged with it.
// A real trade not in the library has no id. Potential = no real trade on that ticker that day.
function examples(match) {
  const out = state.library.filter((e) => match(e.pattern)).map((e) => ({ ...e }));
  const seen = new Set(out.map((e) => e.symbol + '|' + e.date));
  for (const t of trades) {
    const p = state.tags[t.id]?.pattern, k = t.symbol + '|' + t.date;
    if (!p || p === C.IMPULSE || !match(p) || seen.has(k)) continue;
    seen.add(k);
    out.push({ id: '', tradeId: t.id, symbol: t.symbol, date: t.date, exchange: t.exchange || '', pattern: p });
  }
  for (const e of out) {
    const tr = tradesOn(e.symbol, e.date);
    e.traded = tr.length > 0;
    e.pnl = tr.reduce((a, t) => a + (t.open ? 0 : t.pnl), 0);
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.symbol < b.symbol ? -1 : 1));
}
const exampleLink = (e) => (e.id ? '#lib/' + encodeURIComponent(e.id) : '#trade/' + encodeURIComponent(e.tradeId));
const libId = () => 'l' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const tradesOn = (symbol, date) => trades.filter((t) => t.symbol === symbol && t.date === date);

function library(_, params) {
  setTitle('Library');
  const pat = params.get('pattern') || '';
  const q = (params.get('q') || '').toUpperCase();
  const tradedF = params.get('traded') || '';
  const all = examples(() => true);
  let list = all;
  if (pat === '__none') list = list.filter((e) => !e.pattern);
  else if (pat) list = list.filter((e) => e.pattern === pat || C.patternGroup(e.pattern) === pat);
  if (q) list = list.filter((e) => e.symbol.includes(q));
  if (tradedF) list = list.filter((e) => e.traded === (tradedF === 'yes'));
  // pattern filter options with counts
  const count = (p, grp) => all.filter((e) => (grp ? C.patternGroup(e.pattern) === p : e.pattern === p)).length;
  let opts = `<option value="">All patterns (${all.length})</option>`;
  for (const g of state.settings.patterns) {
    opts += `<option value="${esc(g.group)}" ${pat === g.group ? 'selected' : ''}>${esc(g.group)} (${count(g.group, true)})</option>`;
    for (const it of g.items) { const v = g.group + ' / ' + it; opts += `<option value="${esc(v)}" ${pat === v ? 'selected' : ''}>  › ${esc(it)} (${count(v)})</option>`; }
  }
  opts += `<option value="__none" ${pat === '__none' ? 'selected' : ''}>No pattern (${all.filter((e) => !e.pattern).length})</option>`;
  html(`<input id="lq" class="search" type="search" placeholder="Search ticker" value="${esc(q)}" autocapitalize="characters" style="width:100%;margin-bottom:10px">
    <div class="row" style="margin-bottom:12px;gap:6px">
      <select id="lp" class="pill-sel" style="flex:1;min-width:0">${opts}</select>
      <select id="lt" class="pill-sel"><option value="">Past and potential</option><option value="yes" ${tradedF === 'yes' ? 'selected' : ''}>Past trades</option><option value="no" ${tradedF === 'no' ? 'selected' : ''}>Potential trades</option></select>
    </div>
    <div class="row between" style="margin-bottom:8px"><span class="small muted">${all.length ? `${list.length} chart${list.length === 1 ? '' : 's'}` : ''}</span><a class="small" href="#libadd">+ Add a potential trade</a></div>
    <div class="list">${list.map((e) => {
      return `<a class="item trow" href="${exampleLink(e)}">
        <div><div class="trow-h"><span class="sym">${esc(e.symbol)}</span><span class="side-tag${e.traded ? '' : ' pot'}">${e.traded ? 'traded' : 'potential'}</span></div>
        <div class="meta">${fmtDate(e.date)}</div>
        <div class="meta pat ${e.pattern ? patClass(e.pattern) : 'none'}">${e.pattern ? esc(patternLabel(e.pattern)) : 'No pattern yet'}</div></div>
        <div class="amt-col"><div class="amt ${e.traded ? cls(e.pnl) : ''}">${e.traded ? money(e.pnl) : '<span class="muted">›</span>'}</div></div></a>`;
    }).join('') || `<div class="empty-state">${all.length ? 'No charts match these filters.' : '<h3>Your library is empty</h3><p>Add any ticker on any date, even one you never traded, to build your playbook.</p><a class="btn primary" href="#libadd">Add a potential trade</a>'}</div>`}</div>`);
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
  setTitle(params.get('symbol') ? 'Add to library' : 'Potential trade');
  const today = isoDate(new Date());
  html(`<p class="small muted" style="margin:0 4px 12px">For your playbook and practice only: nothing here counts in your P&amp;L or statistics.</p>
  <h4 class="label sec" style="margin-top:4px">Chart</h4><div class="card form">
    <label>Ticker<div class="ac"><input id="ls" autocapitalize="characters" autocomplete="off" autocorrect="off" spellcheck="false" placeholder="Type a ticker or company name" value="${esc(params.get('symbol') || '')}"><div class="ac-list" id="aclist" hidden></div></div></label>
    <div class="small muted" id="lsinfo"></div>
    <label>Date<input id="ld" type="date" max="${today}" value="${esc(params.get('date') || '')}"></label>
  </div>
  <div id="prevcard" hidden><h4 class="label sec" id="prevtitle">Chart of the day</h4><div class="bleed"><div id="replay-slot"></div></div></div>
  <h4 class="label sec">Pattern</h4>
  <div class="card form">
    <label>Pattern<select id="lpat">${patternOptions(params.get('pattern') || focusPattern())}</select></label>
    ${noPatternsHint()}
    <label>Notes<textarea id="ln" placeholder="What makes this a textbook example? Key levels, volume, catalyst…"></textarea></label>
    <button id="lsave" class="primary">Save</button>
    <button id="lnext" class="secondary">Save and add another</button>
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
    mountReplay(slot, libAsTrade({ id: 'preview', symbol, date, exchange }), {}, state.settings, save, { bleed: true });
  };
  di.addEventListener('change', preview);
  si.addEventListener('change', () => setTimeout(preview, 150));
  preview();
  const store = async (another) => {
    const symbol = si.value.trim().toUpperCase().replace(/^.*:/, '');
    const date = di.value;
    const err = document.getElementById('lerr');
    if (!symbol) { err.textContent = 'Enter a ticker.'; return; }
    if (!date) { err.textContent = 'Pick the date of the chart.'; return; }
    const dup = state.library.find((e) => e.symbol === symbol && e.date === date);
    if (dup && !confirm(`${symbol} on ${date} is already in the library. Add it again?`)) return;
    const e = {
      id: libId(),
      symbol, date, exchange,
      pattern: document.getElementById('lpat').value,
      notes: document.getElementById('ln').value,
      created: new Date().toISOString(),
    };
    state.library.push(e);
    G.logActivity(state.settings, 'lib'); if (e.pattern) G.logActivity(state.settings, 'lib:' + e.pattern);
    await save();
    if (!another) { location.hash = '#lib/' + encodeURIComponent(e.id); return; }
    // Next one: same date and pattern, ready to type the ticker.
    toast(`${symbol} added`);
    err.textContent = ''; si.value = ''; info.textContent = ''; exchange = ''; shown = '';
    document.getElementById('ln').value = '';
    document.getElementById('prevcard').hidden = true;
    document.getElementById('replay-slot').innerHTML = '';
    window.scrollTo(0, 0);
    si.focus();
  };
  document.getElementById('lsave').onclick = () => store(false);
  document.getElementById('lnext').onclick = () => store(true);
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
  setTitle('Library');
  const tr = tradesOn(e.symbol, e.date);
  const fake = libAsTrade(e);
  html(`
    <div class="t-head">
      <div class="label">${fmtDate(e.date)} · Library</div>
      <div class="pb-name" style="margin:8px 0 6px">${esc(e.symbol)}</div>
      <div class="pb-meta">${e.pattern ? `<a class="pat-link ${patClass(e.pattern)}" href="#pb/${encodeURIComponent(e.pattern)}">${esc(patternLabel(e.pattern))}</a>` : '<span>No pattern yet</span>'}<span>${tr.length ? `Traded · <b class="${cls(tr.reduce((s2, t) => s2 + (t.open ? 0 : t.pnl), 0))}">${money(tr.reduce((s2, t) => s2 + (t.open ? 0 : t.pnl), 0))}</b>` : 'Potential trade · not in your P&amp;L'}</span></div>
    </div>
    <div class="bleed" id="chart-card"><div id="replay-slot"></div></div>
    <div class="t-actions">
      <a class="btn primary" href="#sim/${encodeURIComponent(e.id)}">Simulate this day</a>
      <a class="btn secondary" href="${C.tradingViewUrl(fake)}" target="_blank" rel="noopener">TradingView ↗</a>
    </div>
    ${simHistory((x) => x.libId === e.id) ? `<div class="card">${simHistory((x) => x.libId === e.id)}</div>` : ''}
    ${tr.length ? `<h4 class="label sec">Your trades that day</h4><div class="list">${tr.map(tradeRow).join('')}</div>` : ''}
    <h4 class="label sec">Classification</h4>
    <div class="card form">
      <label>Pattern<select id="lpat">${patternOptions(e.pattern)}</select></label>
      <label>Date<input id="ld" type="date" value="${esc(e.date)}"></label>
      <label>Notes<textarea id="ln" placeholder="What makes this a textbook example?">${esc(e.notes || '')}</textarea></label>
      <div class="small muted" id="lsaved"></div>
    </div>
    <div class="pb-manage"><button class="link-btn neg" id="ldel">Remove from library</button></div>`);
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
  mountReplay(document.getElementById('replay-slot'), tr.length === 1 ? tr[0] : fake, tr.length === 1 ? new Proxy({}, { get: (_, k) => state.tags[tr[0].id]?.[k] }) : {}, state.settings, save, { bleed: true });
}

// ---------- Fees ----------

function renderCosts(t) {
  const box = document.getElementById('costs');
  if (!box) return;
  const c = t.costs;
  const row = (k, v, note = '') => (v ? `<tr><td>${k}${note ? ` <span class="muted small">${note}</span>` : ''}</td><td style="text-align:right">${money(-v)}</td></tr>` : '');
  document.getElementById('costs-sum').textContent = money(-c.total) + (c.simulated ? ' · includes estimates' : '');
  box.innerHTML = `<div class="table-wrap"><table>
      ${row('Broker fees (from import)', c.broker)}
      ${row('Commission', c.commission, 'simulated')}
      ${row('SEC + FINRA TAF', c.regulatory, 'simulated')}
      ${row('Locate', c.locate, c.locateManual ? 'entered' : 'estimate, once per ticker per day')}
      ${c.locateShared ? `<tr><td>Locate <span class="muted small">already counted on another short of ${esc(t.symbol)} that day</span></td><td style="text-align:right">${money(0)}</td></tr>` : ''}
      ${row('Borrow', c.borrow, c.borrowManual ? 'entered' : `estimate, ${c.nights} night${c.nights === 1 ? '' : 's'}`)}
      <tr><td><b>Total</b></td><td style="text-align:right"><b>${money(-c.total)}</b></td></tr>
      <tr><td>Gross P/L</td><td style="text-align:right">${money(t.gross)}</td></tr>
      <tr><td><b>Net P/L</b></td><td style="text-align:right" class="${cls(t.pnl)}"><b>${t.open ? '–' : money(t.pnl)}</b></td></tr>
    </table></div>
    <p class="small muted">Change the estimates in <a href="#settings">Settings › Fees</a>.</p>`;
}

function feeEditor(box) {
  const f = { ...C.DEFAULT_FEES, ...(state.settings.fees || {}) };
  const inp = (id, label) => `<label>${label}<input id="fe-${id}" inputmode="decimal" value="${f[id]}" data-k="${id}"${C.FEE_HINTS[id] ? ` placeholder="${C.FEE_HINTS[id]}"` : ''}></label>`;
  box.innerHTML = `<h2>Fees</h2>
    <p class="small muted"><b>Paper account:</b> paper platforms charge no fees, so you can simulate your own broker's. Enter its rates below; everything starts at 0, so nothing is simulated until you do. Locate estimates are counted once per ticker per day, and a locate or borrow amount you enter on a trade replaces the estimate.<br><b>Live account:</b> nothing is simulated. The fees in your broker statement are used as they are, plus any locate or borrow cost you enter on a trade.</p>
    <div class="two">${inp('perShare', 'Commission $/share')}${inp('minOrder', 'Minimum $/order')}</div>
    <div class="two">${inp('locatePerShare', 'Locate estimate $/share')}${inp('borrowRate', 'Borrow rate %/year')}</div>
    <div class="two">${inp('secPerMillion', 'SEC fee $ per $1M sold')}${inp('tafPerShare', 'FINRA TAF $/share sold')}</div>
    <p class="small muted">US stocks in 2026: SEC fee 20.60 per $1M sold, FINRA TAF 0.000195/share sold (max 9.79 per trade). Use your broker's price list for the rest.</p>
    <div class="small muted" id="fe-msg"></div>`;
  box.querySelectorAll('input[data-k]').forEach((i) => i.addEventListener('change', async () => {
    const raw = i.value.trim().replace(',', '.');
    const v = raw === '' ? 0 : parseFloat(raw);
    if (isNaN(v) || v < 0) { i.value = f[i.dataset.k]; return; }
    f[i.dataset.k] = v;
    if (i.dataset.k === 'tafPerShare' && v > 0 && !f.tafMax) f.tafMax = C.FEE_HINTS.tafMax;
    state.settings.fees = { ...f };
    await save();
    box.querySelector('#fe-msg').textContent = 'Saved. Stats now use these fees.';
  }));
}

// ---------- Playbook ----------

const DEFAULT_MISTAKES = ['Entered too early', 'Chased the entry', 'Moved my stop', 'No stop', 'Oversized', 'Exited too early', 'Held too long', 'Revenge trade', 'Not in my playbook'];
const focusPattern = () => { const f = state.settings.focus; return f && state.settings.patterns.some((g) => g.group === f) ? f : ''; };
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

function spark(trs) {
  const pts = [0]; let c = 0;
  trs.filter((t) => !t.open).sort((a, b) => (a.exitTime || a.entryTime || '').localeCompare(b.exitTime || b.entryTime || '')).forEach((t) => pts.push((c += t.pnl)));
  if (pts.length < 2) return '';
  const W = 96, H = 30, lo = Math.min(0, ...pts), hi = Math.max(0, ...pts), r = hi - lo || 1;
  const d = pts.map((v, i) => `${i ? 'L' : 'M'}${((i / (pts.length - 1)) * W).toFixed(1)},${(H - 2 - ((v - lo) / r) * (H - 4)).toFixed(1)}`).join('');
  const col = c >= 0 ? 'var(--pos)' : 'var(--neg)';
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" aria-hidden="true"><line x1="0" x2="${W}" y1="${(H - 2 - ((0 - lo) / r) * (H - 4)).toFixed(1)}" y2="${(H - 2 - ((0 - lo) / r) * (H - 4)).toFixed(1)}" stroke="var(--axis)" stroke-dasharray="2 3"/><path d="${d}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

function newPatternSheet() {
  const P = state.settings.patterns;
  const sh = sheetOpen(`<h3 style="margin:0 0 6px">New pattern</h3><p class="small muted" style="margin:0 0 12px">Name the setup. Then collect charts of it and practise on them.</p>
    <div class="row"><input id="np" placeholder="Name your setup" style="flex:1" autocomplete="off"><button class="primary" id="npadd">Create</button></div><div class="small neg" id="npmsg"></div>`);
  const inp = sh.el.querySelector('#np');
  setTimeout(() => inp.focus(), 280);
  const go = async () => {
    const v = inp.value.trim().replace(/\s*\/\s*/g, '-');
    if (!v) return;
    if (P.some((x) => x.group.toLowerCase() === v.toLowerCase())) { sh.el.querySelector('#npmsg').textContent = 'That pattern already exists.'; return; }
    P.push({ group: v, items: [] });
    await save();
    sh.close();
    location.hash = '#pb/' + encodeURIComponent(v);
  };
  sh.el.querySelector('#npadd').onclick = go;
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
}

function playbook() {
  setTitle('Playbook');
  const list = filtered();
  const P = state.settings.patterns;
  const newBtn = '<button class="btn-new" id="npbtn" type="button"><span>+</span> New pattern</button>';
  if (!P.length) {
    html(`<div class="card empty-state" style="padding:24px"><div class="empty-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4h9l3 3v13H6z"/><path d="M9 11h6M9 15h4"/></svg></div><h3>Build your playbook</h3><p>One page per setup: your rules, a library of charts where it played out, and practice on them. No trade needed.</p><button class="primary" id="npbtn" type="button">Create a pattern</button></div>`);
    document.getElementById('npbtn').onclick = newPatternSheet;
    return;
  }
  const fp = focusPattern();
  const ordered = fp ? [...P.filter((g) => g.group === fp), ...P.filter((g) => g.group !== fp)] : P;
  const card = (g) => {
    const key = g.group;
    const trs = list.filter((t) => matchesPattern(state.tags[t.id]?.pattern, key, true));
    const st = C.summarize(trs, state.tags);
    const pot = examples((p) => matchesPattern(p, key, true)).filter((e) => !e.traded).length;
    const sims = state.sims.filter((x) => matchesPattern(x.pattern, key, true));
    const simTot = sims.reduce((a, x) => a + x.pnl, 0);
    const hasRules = (pbRules(key).criteria || []).length;
    const edge = G.edgeLabel(st);
    const subs = g.items.map((it) => {
      const k = key + ' / ' + it;
      const n = state.library.filter((e) => matchesPattern(e.pattern, k, false)).length;
      return `<a class="psub" href="#pb/${encodeURIComponent(k)}"><span>${esc(it)}</span><span class="muted">${n} chart${n === 1 ? '' : 's'}</span><span class="chev">›</span></a>`;
    }).join('');
    return `<div class="swipe" data-key="${esc(key)}"><button class="swipe-del" aria-label="Delete ${esc(key)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 7h15M9.5 7V4.8h5V7M6.5 7l.9 12.2h9.2L17.5 7M10.3 10.5v5.5M13.7 10.5v5.5"/></svg></button><div class="card pcard${key === fp ? ' focus' : ''}">
      <a class="pc-top" href="#pb/${encodeURIComponent(key)}">
        <div class="pc-txt"><div class="pc-name">${patDot(key)}<span>${esc(key)}</span>${key === fp ? '<span class="focus-tag">Focus</span>' : ''}</div>
        <div class="pc-meta">${hasRules ? `<span>${hasRules} rule${hasRules > 1 ? 's' : ''}</span>` : '<span class="warn-t">No rules yet</span>'}${st.count ? `<span class="edge ${edge.cls}">${edge.text}</span>` : ''}${pot ? `<span>${pot} potential</span>` : ''}${sims.length ? `<span>${sims.length} practice <b class="${cls(simTot)}">${moneyShort(simTot)}</b></span>` : ''}</div></div>
        ${spark(trs)}
      </a>
      ${st.count ? `<div class="pc-stats">
        <div><div class="k">Trades</div><div class="v">${st.count}</div></div>
        <div><div class="k">Win rate</div><div class="v">${pct(st.winRate)}</div></div>
        <div><div class="k">Avg / trade</div><div class="v ${cls(st.avgPnl)}">${st.avgPnl == null ? '–' : moneyShort(st.avgPnl)}</div></div>
        <div><div class="k">Total</div><div class="v ${cls(st.total)}">${moneyShort(st.total)}</div></div>
      </div>` : '<div class="pc-none">No trades with this pattern in this period</div>'}
      ${subs ? `<div class="pc-subs">${subs}</div>` : ''}
    </div></div>`;
  };
  const nEx = examples(() => true).length;
  const imp = C.summarize(list.filter((t) => state.tags[t.id]?.pattern === C.IMPULSE), state.tags);
  html(`<div class="pb-top"><a class="lib-mini" href="#library"><b>${nEx}</b> chart${nEx === 1 ? '' : 's'} in your library ›</a>${newBtn}</div>
    ${fp ? '' : '<p class="small muted" style="margin:4px 4px 12px">Tip: open a pattern and tap “Make it my focus” to master one setup at a time.</p>'}
    <div class="pcards">${ordered.map(card).join('')}</div>
    ${imp.count ? `<a class="card lib-link" href="#pb/${C.IMPULSE}"><div><div class="k">Off-plan / impulse</div><b class="${cls(imp.total)}">${money(imp.total)}</b> <span class="muted small">· ${imp.count} trades · win ${pct(imp.winRate)}</span></div><span class="chev">›</span></a>` : ''}`);
  document.getElementById('npbtn').onclick = newPatternSheet;
  bindSwipeDelete();
}

// Swipe a pattern card to the left to reveal a delete button.
function bindSwipeDelete() {
  const W = 96;
  let open = null;
  const shut = (sw) => { if (sw) sw.querySelector('.card').style.transform = ''; if (open === sw) open = null; };
  document.querySelectorAll('.swipe').forEach((sw) => {
    const card = sw.querySelector('.card');
    let x0 = 0, y0 = 0, dx = 0, mode = '';
    card.addEventListener('touchstart', (e) => { const t = e.touches[0]; x0 = t.clientX; y0 = t.clientY; dx = 0; mode = ''; if (open && open !== sw) shut(open); }, { passive: true });
    card.addEventListener('touchmove', (e) => {
      const t = e.touches[0], mx = t.clientX - x0, my = t.clientY - y0;
      if (!mode) { if (Math.abs(mx) > 8 && Math.abs(mx) > Math.abs(my)) mode = 'h'; else if (Math.abs(my) > 8) mode = 'v'; }
      if (mode !== 'h') return;
      e.preventDefault();
      sw.classList.add('dragging');
      const base = open === sw ? -W : 0;
      dx = Math.max(-W * 1.3, Math.min(0, base + mx));
      card.style.transform = `translateX(${dx}px)`;
    }, { passive: false });
    card.addEventListener('touchend', () => {
      sw.classList.remove('dragging');
      if (mode !== 'h') return;
      if (dx < -W / 2) { card.style.transform = `translateX(${-W}px)`; open = sw; } else shut(sw);
    });
    card.addEventListener('click', (e) => { if (open === sw || mode === 'h') { e.preventDefault(); e.stopPropagation(); if (mode !== 'h') shut(sw); mode = ''; } }, true);
    sw.querySelector('.swipe-del').onclick = async () => {
      const key = sw.dataset.key;
      const u = patternUsage(key, true);
      if (!confirm(`Delete “${key}”?${u.trades || u.lib ? ` ${u.trades} trades and ${u.lib} library charts will lose this tag.` : ''}`)) { shut(sw); return; }
      const g = state.settings.patterns.find((x) => x.group === key);
      clearPattern(key, true);
      const pb = state.settings.playbook || {};
      for (const k of Object.keys(pb)) if (k === key || k.startsWith(key + ' / ')) delete pb[k];
      if (g) state.settings.patterns.splice(state.settings.patterns.indexOf(g), 1);
      if (state.settings.focus === key) state.settings.focus = '';
      await save(); keepScroll = true; route();
    };
  });
}

function pbDetail(key, params) {
  const g = state.settings.patterns.find((x) => x.group === key || key.startsWith(x.group + ' / '));
  const isGroup = !!g && g.group === key;
  setTitle('Pattern');
  const list = filtered().filter((t) => matchesPattern(state.tags[t.id]?.pattern, key, isGroup));
  const st = C.summarize(list, state.tags);
  const rules = pbRules(key);
  const inherited = !isGroup ? pbRules(C.patternGroup(key)).criteria || [] : [];
  const hasRules = (rules.criteria || []).length || rules.entry || rules.stop || rules.target || rules.notes;
  const editing = !hasRules || params?.get('edit');
  const followed = list.filter((t) => planStatus(t) === 'followed');
  const broken = list.filter((t) => planStatus(t) === 'broken');
  const sf = C.summarize(followed, state.tags), sb = C.summarize(broken, state.tags);
  const ex = examples((p) => matchesPattern(p, key, isGroup));
  const nPot = ex.filter((e) => !e.traded).length;
  const sims = state.sims.filter((x) => matchesPattern(x.pattern, key, isGroup)).sort((a, b) => (a.created < b.created ? 1 : -1));
  const simTot = sims.reduce((a, x) => a + x.pnl, 0), simWins = sims.filter((x) => x.pnl > 0).length;
  const simRs = sims.filter((x) => x.r != null);
  const impulse = key === C.IMPULSE;
  const isFocus = key === focusPattern();
  const simsOf = (e) => state.sims.filter((x) => (e.id && x.libId ? x.libId === e.id : x.symbol === e.symbol && x.date === e.date));
  const exCard = (e) => { const n = simsOf(e).length; return `<a class="ex-tile" href="${exampleLink(e)}">
    <div class="ex-info"><div><b>${esc(e.symbol)}</b></div><div class="ex-date">${fmtDate(e.date)}</div>${e.pattern !== key ? `<div class="ex-sub">${esc(patternLabel(e.pattern))}</div>` : ''}<div class="ex-kind">${e.traded ? `Traded · <b class="${cls(e.pnl)}">${money(e.pnl)}</b>` : '<span class="pot">Potential</span>'}</div></div>
    ${n ? `<span class="ex-badge">${n} sim${n > 1 ? 's' : ''}</span>` : ''}</a>`; };
  // Real results: by hour of entry, and the mistakes that come back most.
  const hours = {}; for (const t of list) { if (t.open || !t.entryTime) continue; const h = +t.entryTime.slice(11, 13); (hours[h] ||= []).push(t); }
  const hourRows = Object.keys(hours).map(Number).sort((a, b) => a - b).map((h) => { const s2 = C.summarize(hours[h], state.tags); return { h, n: s2.count, wr: s2.winRate, tot: s2.total }; });
  const mist = {}; for (const t of list) for (const m of state.tags[t.id]?.mistakes || []) mist[m] = (mist[m] || 0) + 1;
  const topMist = Object.entries(mist).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const cellP = (k, v, sub, c = '') => `<div class="c"><div class="k">${k}</div><div class="v ${c}">${v}<span class="s">${sub || ''}</span></div></div>`;
  const journalLink = isGroup ? `#trades?group=${encodeURIComponent(key)}` : `#trades?pattern=${encodeURIComponent(key)}`;
  const crit = rules.criteria || [];
  const ruleRead = `<div class="card rules-read">
      ${inherited.length ? `<div class="small muted" style="margin-bottom:8px">From ${esc(C.patternGroup(key))}: ${inherited.map(esc).join(' · ')}</div>` : ''}
      ${crit.length ? `<div class="ru-k">Checklist</div><ul class="rule-list">${crit.map((c) => `<li><span class="tick"></span>${esc(c)}</li>`).join('')}</ul>` : ''}
      ${rules.entry ? `<div class="ru-row"><span class="ru-k">Entry</span><span>${esc(rules.entry)}</span></div>` : ''}
      ${rules.stop ? `<div class="ru-row"><span class="ru-k">Stop</span><span>${esc(rules.stop)}</span></div>` : ''}
      ${rules.target ? `<div class="ru-row"><span class="ru-k">Target</span><span>${esc(rules.target)}</span></div>` : ''}
      ${rules.notes ? `<div class="ru-notes">${esc(rules.notes)}</div>` : ''}
    </div>`;
  const ruleForm = `<div class="card form">
      ${inherited.length ? `<div class="small muted">From ${esc(C.patternGroup(key))}: ${inherited.map(esc).join(' · ')}</div>` : ''}
      <label>Entry criteria<span class="hint">One per line. Becomes the checklist on your trades.</span><textarea id="r-crit" rows="5" placeholder="Catalyst / news&#10;Relative volume above average&#10;Price below VWAP">${esc(crit.join('\n'))}</textarea></label>
      <label>Entry trigger<input id="r-entry" value="${esc(rules.entry || '')}" placeholder="What exactly makes you enter"></label>
      <div class="two"><label>Stop<input id="r-stop" value="${esc(rules.stop || '')}" placeholder="Where you're wrong"></label><label>Target<input id="r-target" value="${esc(rules.target || '')}" placeholder="Where you take profit"></label></div>
      <label>Notes<textarea id="r-notes" placeholder="Context, things to avoid, best time of day…">${esc(rules.notes || '')}</textarea></label>
      <div class="row between"><span class="small muted" id="r-saved"></span>${hasRules ? `<a class="btn primary" style="width:auto" href="#pb/${encodeURIComponent(key)}">Done</a>` : ''}</div>
    </div>`;
  html(`
    <div class="pb-head">
      ${!isGroup && !impulse ? `<a class="label" href="#pb/${encodeURIComponent(C.patternGroup(key))}">‹ ${esc(C.patternGroup(key))}</a>` : `<a class="label" href="#playbook">‹ Playbook</a>`}
      <h2 class="pb-name">${impulse ? 'Off-plan / impulse' : patDot(key) + esc(patternLabel(key).split(' › ').pop())}</h2>
      <div class="pb-meta">${impulse ? '<span>Trades that match none of your setups. They always count as “plan not respected”.</span>' : `<span>${ex.length} chart${ex.length === 1 ? '' : 's'}</span><span>${sims.length} practice session${sims.length === 1 ? '' : 's'}</span>`}
      ${g ? `<button class="focus-btn${isFocus ? ' on' : ''}" id="pfocus" aria-pressed="${isFocus}">${isFocus ? '★ Focus' : '☆ Make it my focus'}</button>` : ''}</div>
      ${impulse ? '' : ex.length ? `<div class="pb-cta"><a class="btn primary practice-btn" href="#sim?pattern=${encodeURIComponent(key)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>Practise on a mystery chart</a>
      <a class="btn secondary flip-btn" href="#flip/${encodeURIComponent(key)}"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="5" width="10" height="14" rx="2"/><path d="M3.5 8v8M20.5 8v8"/></svg>Flip through the charts</a></div>` : ''}
    </div>
    <div class="${impulse ? '' : 'pb-cols'}">
    ${impulse ? '' : `<div class="pb-rules">
    <div class="sec-h"><h4 class="label">Rules</h4>${hasRules && !editing ? `<a class="small" href="#pb/${encodeURIComponent(key)}?edit=1">Edit</a>` : ''}</div>
    ${editing ? ruleForm : ruleRead}
    </div><div class="pb-lib">
    <div class="sec-h"><h4 class="label">Chart library · ${ex.length}</h4>${ex.length ? '<span class="small muted">Tap a chart to replay or simulate it</span>' : ''}</div>
    <div class="ex-grid">
      <a class="ex-tile add" href="#libadd?pattern=${encodeURIComponent(key)}"><span class="plus">+</span><b>Add a potential trade</b><span>Any ticker, any date. Never counts in your P&amp;L.</span></a>
    </div>
    ${nPot && nPot < ex.length ? `<div class="seg seg-wide" id="exseg" style="margin-top:12px">${[['', 'All', ex.length], ['traded', 'Past', ex.length - nPot], ['pot', 'Potential', nPot]].map(([v, l, n], i) => `<button type="button" data-v="${v}" class="${i ? '' : 'on'}">${l} · ${n}</button>`).join('')}</div>` : ''}
    <div class="ex-grid" id="exgrid" style="margin-top:10px"></div>
    ${ex.length ? '' : '<p class="small muted" style="margin:8px 4px 0">Build the pattern before you trade it: collect the days where it played out, then practise on them in the simulator.</p>'}
    <h4 class="label sec">Practice</h4>
    ${sims.length ? `<div class="card statgrid">
      <div class="r">${cellP('Sessions', sims.length, `${simWins} won · ${sims.length - simWins} lost`)}${cellP('Practice P&amp;L', money(simTot), 'before fees', cls(simTot))}</div>
      <div class="r">${cellP('Win rate', pct(simWins / sims.length))}${cellP('Avg R', simRs.length ? num(simRs.reduce((a, x) => a + x.r, 0) / simRs.length, 2) + ' R' : '–')}</div>
    </div>
    <div class="list" style="margin-top:10px">${sims.slice(0, 5).map((x) => `<a class="item" href="${x.libId ? '#lib/' + encodeURIComponent(x.libId) : `#sim?symbol=${encodeURIComponent(x.symbol)}&date=${x.date}`}"><div><span class="sym">${esc(x.symbol)}</span> <span class="meta">${fmtDate(x.date)}</span><div class="meta">${x.fills.length} order${x.fills.length === 1 ? '' : 's'}${x.r != null ? ' · ' + num(x.r, 2) + 'R' : ''} · ${new Date(x.created).toLocaleDateString()}</div></div><div class="amt ${cls(x.pnl)}">${money(x.pnl)}</div></a>`).join('')}</div>`
    : `<div class="card small muted">${ex.length ? 'No practice yet. Tap “Practise on a mystery chart”: the ticker and date stay hidden until the end.' : 'Add charts to the library first, then practise on them here.'}</div>`}</div>`}
    <div class="pb-real"><div class="sec-h"><h4 class="label">In your real trading</h4>${st.count ? `<a class="small" href="${journalLink}">Open in Journal ›</a>` : ''}</div>
    ${st.count ? `<div class="card statgrid real-box">
      <div class="r">${cellP('Trades', st.count, `win ${pct(st.winRate)}`)}${cellP('Avg / trade', money(st.avgPnl), `net ${money(st.total)}`, cls(st.avgPnl))}</div>
      ${followed.length || broken.length ? `<div class="r">${cellP(`Rules followed · ${followed.length}`, followed.length ? money(sf.avgPnl) : '–', followed.length ? 'per trade · win ' + pct(sf.winRate) : '', cls(sf.avgPnl))}${cellP(`Rules broken · ${broken.length}`, broken.length ? money(sb.avgPnl) : '–', broken.length ? 'per trade · win ' + pct(sb.winRate) : '', cls(sb.avgPnl))}</div>` : `<div class="r"><div class="c small muted">Review your trades to compare rules followed and rules broken.</div></div>`}
      ${hourRows.length > 1 ? `<div class="hours"><div class="k">Win rate by hour of entry</div>${hourRows.map((r) => `<div class="hr"><span>${String(r.h).padStart(2, '0')}h</span><div class="bar"><i style="width:${Math.round(r.wr * 100)}%" class="${r.tot >= 0 ? 'p' : 'n'}"></i></div><span class="muted">${pct(r.wr)} · ${r.n}</span></div>`).join('')}</div>` : ''}
      ${topMist.length ? `<div class="mist"><div class="k">Mistakes that come back</div>${topMist.map(([m, n]) => `<span class="chip on bad">${esc(m)} · ${n}</span>`).join('')}</div>` : ''}
    </div>` : '<div class="card small muted">No real trade with this pattern in this period. That is fine: the playbook is for charts and practice. Your trade stats appear here once you trade it.</div>'}</div>
    </div>
    ${g ? `<div class="pb-manage"><button class="link-btn" id="pren">Rename</button><span class="dot"></span><button class="link-btn neg" id="pdel">Delete pattern</button></div><div class="small neg" id="pmsg" style="text-align:center"></div>` : ''}`);
  const drawExamples = (kind) => {
    const box = document.getElementById('exgrid'); if (!box) return;
    const l = ex.filter((e) => !kind || e.traded === (kind === 'traded'));
    box.innerHTML = l.slice(0, 40).map(exCard).join('') + (l.length > 40 ? `<a class="small" style="grid-column:1/-1;padding:6px 4px" href="#library?pattern=${encodeURIComponent(key)}${kind ? '&traded=' + (kind === 'traded' ? 'yes' : 'no') : ''}">See all ${l.length} ›</a>` : '');
  };
  drawExamples('');
  document.querySelectorAll('#exseg button').forEach((b) => b.onclick = () => {
    document.querySelectorAll('#exseg button').forEach((x) => x.classList.toggle('on', x === b));
    drawExamples(b.dataset.v);
  });
  const persist = async () => {
    if (!document.getElementById('r-crit')) return;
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
  ['r-crit', 'r-entry', 'r-stop', 'r-target', 'r-notes'].forEach((id) => document.getElementById(id)?.addEventListener('change', persist));
  if (!g) return;
  const msg = (t) => (document.getElementById('pmsg').textContent = t);
  document.getElementById('pfocus').onclick = async () => { state.settings.focus = key === focusPattern() ? '' : key; await save(); view.innerHTML = ''; pbDetail(key); };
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

// Flip through a pattern's charts, one full day at a time, to train the eye.
function flipView(key, params) {
  const g = state.settings.patterns.find((x) => x.group === key);
  const all = key ? examples((p) => matchesPattern(p, key, !!g)) : [];
  if (!all.length) { setTitle('Pattern'); html('<div class="empty-state">No charts for this pattern yet.</div>'); return; }
  setTitle(patternLabel(key));
  view.classList.remove('enter'); // its finished animation would trap the full-screen layer under the tab bar
  const kindOf = (e) => (e.traded ? 'traded' : 'pot');
  const nPot = all.filter((e) => !e.traded).length, both = nPot && nPot < all.length;
  const kind = both ? params.get('kind') || '' : '';
  const list = all.filter((e) => !kind || kindOf(e) === kind);
  const at = (e) => `${e.symbol}|${e.date}`;
  const here = (e, k = kind) => '#flip/' + encodeURIComponent(key) + '?' + new URLSearchParams({ ...(k && { kind: k }), at: at(e) });
  let current = null;
  // Past trades are marked where you entered and got out; potential trades where you tapped.
  const marks = (e) => {
    if (!e.traded) return e.mark ? [{ time: `${e.date}T${e.mark}`, tz: 'ET', text: `Setup ${e.mark}`, side: 'sell' }] : [];
    const tz = state.settings.tz || 'ET';
    return tradesOn(e.symbol, e.date).flatMap((t) => [
      { time: t.entryTime, tz, text: 'Entry', price: t.entryPrice, side: t.side === 'short' ? 'sell' : 'buy' },
      ...(t.exitTime && t.exitTime.slice(0, 10) === e.date ? [{ time: t.exitTime, tz, text: 'Exit', side: t.side === 'short' ? 'buy' : 'sell', exit: true }] : []),
    ]);
  };
  html('<div id="flip-host"></div>');
  mountFlip(document.getElementById('flip-host'), list, (e) => ({
    head: `<b class="flip-sym">${esc(e.symbol)}</b><span class="small muted">${fmtDate(e.date)}</span><span class="ex-kind">${e.traded ? `Traded · <b class="${cls(e.pnl)}">${money(e.pnl)}</b>` : '<span class="pot">Potential</span>'}</span>`,
    note: esc(e.notes || ''), link: exampleLink(e), canMark: !e.traded, marks: marks(e), qty: tradesOn(e.symbol, e.date)[0]?.qty,
  }), {
    index: Math.max(0, list.findIndex((e) => at(e) === params.get('at'))),
    closeHref: '#pb/' + encodeURIComponent(key), title: esc(patternLabel(key)), settings: state.settings, saveSettings: save,
    filterHtml: both ? `<div class="seg seg-wide flip-seg">${[['', 'All', all.length], ['traded', 'Past', all.length - nPot], ['pot', 'Potential', nPot]].map(([v, l, n]) => `<button type="button" data-kind="${v}" class="${v === kind ? 'on' : ''}">${l} · ${n}</button>`).join('')}</div>` : '',
    onIndex: (e) => { current = e; history.replaceState(null, '', here(e)); }, // coming back from a chart returns to the same place
    onFilter: (k) => { history.replaceState(null, '', here(current, k)); route(); },
    onMark: (e, hm) => { const src = state.library.find((x) => x.id === e.id); e.mark = src.mark = hm; },
  });
}

// ---------- Training ----------

function leafPatterns() {
  const out = [];
  for (const g of state.settings.patterns) { if (!g.items.length) out.push(g.group); else for (const it of g.items) out.push(g.group + ' / ' + it); }
  return out;
}

function replayHub() {
  setTitle('Replay');
  const recent = filtered().slice().sort((a, b) => (b.entryTime || '').localeCompare(a.entryTime || '')).slice(0, 5);
  html(`<div class="grid" style="grid-template-columns:1fr 1fr">
      <a class="stat tile-link" href="#sim"><div class="k">Simulator</div><div class="v" style="font-size:18px">Trade it blind</div><div class="s">${state.sims.length ? `${state.sims.length} sessions · ${money(state.sims.reduce((a, x) => a + x.pnl, 0))}` : 'A random day from your library'}</div></a>
      <a class="stat tile-link" href="#library"><div class="k">Library</div><div class="v" style="font-size:18px">${state.library.length} chart${state.library.length === 1 ? '' : 's'}</div><div class="s">Examples to replay and simulate</div></a>
    </div>
    <h4 class="label" style="margin:22px 4px 10px">Replay a recent trade</h4>
    ${recent.length ? `<div class="list">${recent.map(tradeRow).join('')}</div><p class="small muted" style="margin:10px 4px">Open a trade to replay its day bar by bar, add indicators and draw your R/R, or re-trade it in the simulator.</p>` : '<div class="card small muted">Import trades to replay them here.</div>'}`);
}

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
  const pats = [...new Set(list.map((t) => state.tags[t.id]?.pattern).filter((p) => p && p !== C.IMPULSE))]
    .map((p) => ({ label: patDot(p) + esc(patternLabel(p)), st: sumOf((t) => state.tags[t.id]?.pattern === p) })).sort((a, b) => b.st.total - a.st.total);
  const mistCost = mist.reduce((s, g) => s + Math.min(0, g.st.total), 0);
  html(`<div class="card"><h2>Insights · net P/L, trades · win rate</h2>
    ${pats.length ? `<h4 class="ins-h">Patterns</h4><div class="bars-pat">${bucketRows(pats)}</div>` : ''}
    <h4 class="ins-h">Discipline</h4>${bucketRows(plan)}${bucketRows(grades)}
    ${mist.length ? `<h4 class="ins-h">Mistakes${mistCost < 0 ? ` <span class="small neg">(${money(mistCost)} on losing mistake types)</span>` : ''}</h4>${bucketRows(mist)}` : ''}
    <h4 class="ins-h">Time of entry (New York)</h4>${bucketRows(tod)}
    <h4 class="ins-h">Holding time</h4>${bucketRows(hold)}
  </div>`);
}

// ---------- Quick add (+) ----------

function sheetOpen(inner) {
  const sheet = document.createElement('div');
  sheet.className = 'sheet';
  sheet.innerHTML = `<div class="sheet-bg"></div><div class="sheet-card" role="dialog" aria-modal="true"><div class="grab"></div>${inner}</div>`;
  document.body.append(sheet);
  requestAnimationFrame(() => sheet.classList.add('open'));
  const close = () => { sheet.classList.remove('open'); setTimeout(() => sheet.remove(), 260); };
  sheet.querySelector('.sheet-bg').onclick = close;
  sheet.querySelectorAll('a').forEach((a) => a.addEventListener('click', close));
  window.addEventListener('hashchange', close, { once: true });
  return { el: sheet, close };
}
document.getElementById('add-btn').onclick = () => {
  const s = sheetOpen(`<h3 class="sheet-h">Add</h3>
    <a class="item" href="#import"><div><b>Import trades</b><div class="meta">TradingView order history (CSV)</div></div><span class="chev">›</span></a>
    <a class="item" href="#add"><div><b>Add a trade by hand</b><div class="meta">Ticker, prices and size</div></div><span class="chev">›</span></a>
    <a class="item" href="#libadd"><div><b>Add a potential trade</b><div class="meta">Not taken: for your playbook, never in your P&amp;L</div></div><span class="chev">›</span></a>
`);
  s.el.querySelector('.sheet-card').setAttribute('aria-label', 'Add');
};
const PERIODS = [['all', 'All time'], ['ytd', 'This year'], ['90', 'Last 90 days'], ['30', 'Last 30 days'], ['month', 'This month']];
const ACCOUNTS = [['all', 'All accounts'], ['paper', 'Paper'], ['live', 'Live']];
function paintFilterPill() {
  const p = (PERIODS.find(([v]) => v === ui.period) || PERIODS[0])[1];
  const a = ui.account && ui.account !== 'all' ? ' · ' + (ACCOUNTS.find(([v]) => v === ui.account) || ['', ''])[1] : '';
  document.getElementById('fpill-t').textContent = p + a;
  document.getElementById('fpill').classList.toggle('on', ui.period !== 'all' || (ui.account && ui.account !== 'all'));
}
document.getElementById('fpill').onclick = () => {
  const chips = (key, opts) => `<div class="chips" data-k="${key}">${opts.map(([v, l]) => `<button type="button" class="chip ${(ui[key] || 'all') === v ? 'on' : ''}" data-v="${v}">${l}</button>`).join('')}</div>`;
  const s = sheetOpen(`<h3 class="sheet-h">Show</h3><div class="label" style="margin:4px 2px 8px">Period</div>${chips('period', PERIODS)}<div class="label" style="margin:18px 2px 8px">Account</div>${chips('account', ACCOUNTS)}
    <button class="primary" style="width:100%;margin-top:22px" id="fdone">Done</button>`);
  s.el.querySelectorAll('.chips').forEach((box) => box.onclick = (e) => {
    const b = e.target.closest('.chip'); if (!b) return;
    box.querySelectorAll('.chip').forEach((c) => c.classList.toggle('on', c === b));
    const sel = document.getElementById('f-' + box.dataset.k);
    sel.value = b.dataset.v; sel.dispatchEvent(new Event('change'));
  });
  s.el.querySelector('#fdone').onclick = s.close;
};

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
    let scope = params.get('pattern') || '';
    if (!scope && focusPattern() && examples((p) => p === focusPattern()).length) scope = focusPattern();
    const pool = examples((p) => !scope || matchesPattern(p, scope, !scope.includes(' / ')));
    if (!pool.length) { html(`<div class="card empty-state" style="padding:24px"><h3>Add charts first</h3><p>The simulator replays charts from your library.</p><a class="btn primary" href="#libadd">Add a chart</a></div>`); return; }
    e = pool[Math.floor(Math.random() * pool.length)];
    blind = true;
  }
  const real = tradesOn(e.symbol, e.date);
  html(`<div class="small muted" style="margin:0 4px 10px">${blind ? 'Mystery chart: the ticker and date are revealed when you end the session.' : `${esc(e.symbol)} · ${fmtDate(e.date)}${e.pattern ? ' · ' + esc(patternLabel(e.pattern)) : ''}`}${real.length ? ' · you traded this day: your real trade is shown at the end' : ''}</div>
    <div class="bleed"><div id="replay-slot"></div></div>`);
  const fake = { ...libAsTrade(e), hideInfo: blind };
  mountReplay(document.getElementById('replay-slot'), fake, {}, state.settings, save, { bleed: true,
    sim: true, realTrades: real,
    onSimEnd: async (sum, box) => {
      const rec = { id: 's' + Date.now().toString(36), libId: e.id || '', symbol: e.symbol, date: e.date, pattern: e.pattern || (real[0] && state.tags[real[0].id]?.pattern) || '', pnl: sum.pnl, r: sum.r, fills: sum.fills, created: new Date().toISOString() };
      if (sum.fills.length) { state.sims.push(rec); G.logActivity(state.settings, 'sim'); if (blind) G.logActivity(state.settings, 'mystery'); await save(); }
      const rp = real.reduce((a, t) => a + (t.open ? 0 : t.pnl), 0);
      const rg = real.reduce((a, t) => a + (t.open ? 0 : t.gross), 0);
      const avg = (fills, side) => { const f = fills.filter((x) => x.side === side); const q = f.reduce((a, x) => a + x.qty, 0); return q ? f.reduce((a, x) => a + x.qty * x.price, 0) / q : null; };
      const realFills = real.flatMap((t) => t.fills);
      const row = (k, a1, b1, c1 = '', c2 = '') => `<div class="cmp-r"><span class="k">${k}</span><span class="${c1}">${a1}</span>${real.length ? `<span class="${c2}">${b1}</span>` : ''}</div>`;
      box.innerHTML = `<div class="sim-end">
        <div class="label">${blind ? 'Mystery chart revealed' : 'Session result'}</div>
        ${blind ? `<div class="pb-name" style="font-size:24px;margin:8px 0 2px">${esc(e.symbol)}</div><div class="small muted">${fmtDate(e.date)}${e.pattern ? ' · ' + esc(patternLabel(e.pattern)) : ''}</div>` : ''}
        <div class="t-pnl ${cls(sum.pnl)}" style="margin-top:12px">${bigMoney(sum.pnl)}</div>
        <div class="small muted" style="margin-top:6px">${sum.fills.length ? `before fees${sum.r != null ? ` · ${num(sum.r, 2)}R` : ''} · ${sum.fills.length} order${sum.fills.length === 1 ? '' : 's'}` : 'No orders placed.'}</div>
        ${real.length ? `<div class="cmp">
          <div class="cmp-r head"><span></span><span>Simulation</span><span>Real trade</span></div>
          ${row('First order', sum.firstTime || '–', realFills[0] ? fmtTime(realFills[0].time) : '–')}
          ${row('Avg sell', sum.avgSell ? num(sum.avgSell, 2) : '–', avg(realFills, 'sell') ? num(avg(realFills, 'sell'), 2) : '–')}
          ${row('Avg buy', sum.avgBuy ? num(sum.avgBuy, 2) : '–', avg(realFills, 'buy') ? num(avg(realFills, 'buy'), 2) : '–')}
          ${row('Orders', sum.fills.length, realFills.length)}
          ${row('P&amp;L before fees', money(sum.pnl), money(rg), cls(sum.pnl), cls(rg))}
        </div><p class="small muted" style="margin:10px 0 0">Real net P&amp;L after fees: ${money(rp)}. Your real executions now show on the chart as REAL arrows, the simulation as SIM dots.</p>` : ''}
        <div class="t-actions" style="margin-bottom:0"><button class="primary" id="again">${blind ? 'Next mystery chart' : 'Try again'}</button>${e.id ? `<a class="btn secondary" href="#lib/${encodeURIComponent(e.id)}">Open chart</a>` : ''}</div>
      </div>`;
      box.scrollIntoView({ behavior: 'smooth', block: 'start' });
      box.querySelector('#again').onclick = () => route();
    },
  });
}

// ---------- Gamification UI ----------

// The single most useful next action, not a list.
function nextStep() {
  const rd = reviewDay();
  const focus = focusPattern();
  const ex = focus ? state.library.filter((e) => e.pattern === focus).length : 0;
  let n = null;
  if (!state.settings.patterns.length) n = ['#playbook', 'Create your first pattern', 'Your playbook starts here'];
  else if (rd.waiting) n = ['#review', reviewLabel(rd), 'Pattern and plan respected, while it is fresh'];
  else if (!focus) n = ['#playbook', 'Choose your focus pattern', 'Master one setup before adding another'];
  else if (!(pbRules(focus).criteria || []).length) n = ['#pb/' + encodeURIComponent(focus), `Write the rules of ${focus}`, 'They become the checklist on your trades'];
  else if (ex < 10) n = ['#libadd?pattern=' + encodeURIComponent(focus), `Add an example of ${focus}`, `${ex}/10 examples studied`];
  else n = ['#sim?pattern=' + encodeURIComponent(focus), `Trade a ${focus} chart blind`, 'Simulator · execution practice'];
  html(`<a class="card next" href="${n[0]}"><div><div class="k">Next step</div><b>${esc(n[1])}</b><div class="small muted">${esc(n[2])}</div></div><span class="muted">›</span></a>`);
}

