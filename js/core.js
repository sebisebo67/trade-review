// Pure logic: CSV parsing, column guessing, fill normalisation, fill-to-trade
// matching and statistics. No DOM access, so it can be tested with Node.

// No preset patterns: every trader builds their own playbook.
export const IMPULSE = '__impulse';

// Very early versions seeded these patterns for every new user. They are removed
// once, unless the trader actually used one (trades, library charts, simulator
// sessions, playbook rules or focus) - in that case it is theirs and stays.
export const LEGACY_DEFAULT_PATTERNS = [
  '1st Green Day Short', 'Gap Up short', 'Pop & Drop short', 'Late Day short',
  'Multi-Day Short', 'Front side short', '1st Red Day short', 'Over-Extended Gap Down short',
  'Bounce Short',
];
const hasContent = (v) => v != null && v !== '' && v !== false && !(Array.isArray(v) && !v.some(hasContent)) && !(typeof v === 'object' && !Array.isArray(v) && !Object.values(v).some(hasContent));

// Returns the names removed. Sets settings.legacyDefaultsCleaned so it runs only once.
export function dropLegacyDefaults(state) {
  const st = state.settings || (state.settings = {});
  if (st.legacyDefaultsCleaned) return [];
  st.legacyDefaultsCleaned = true;
  const legacy = new Set(LEGACY_DEFAULT_PATTERNS.map((n) => n.toLowerCase()));
  const lower = (p) => (p || '').toLowerCase();
  const root = (p) => lower(p).split(' / ')[0];
  const used = new Set();
  const mark = (p) => { if (p) { used.add(lower(p)); used.add(root(p)); } };
  for (const t of Object.values(state.tags || {})) mark(t.pattern);
  for (const e of state.library || []) mark(e.pattern);
  for (const s of state.sims || []) mark(s.pattern);
  for (const [k, v] of Object.entries(st.playbook || {})) if (hasContent(v)) mark(k);
  mark(st.focus);
  const removed = [];
  const keep = [];
  for (const g of st.patterns || []) {
    const n = lower(g.group);
    const items = (g.items || []).map(lower);
    const inUse = used.has(n) || items.some((it) => used.has(it) || used.has(n + ' / ' + it));
    const allLegacy = legacy.has(n) && items.every((it) => legacy.has(it));
    if (allLegacy && !inUse) removed.push(g.group); else keep.push(g);
  }
  if (removed.length) {
    st.patterns = keep;
    const gone = new Set(removed.map(lower));
    for (const k of Object.keys(st.playbook || {})) if (gone.has(root(k))) delete st.playbook[k];
  }
  return removed;
}

export const SOURCES = {
  tv_paper: 'TradingView · Paper account',
  tv_live: 'TradingView · Live account',
  tradezero: 'TradeZero',
  cobra: 'Cobra Trading',
  other: 'Other broker',
  manual: 'Manual entry',
};

export const isPaperSource = (s) => s === 'tv_paper';
// Sources offered in the import picker (TradingView only for now).
export const IMPORT_SOURCES = ['tv_paper', 'tv_live'];

// ---------- CSV ----------

export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/, 1)[0] || '';
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQ = false;
  for (const ch of firstLine) {
    if (ch === '"') inQ = !inQ;
    else if (!inQ && ch in counts) counts[ch]++;
  }
  const delim = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  if (!rows.length) return { headers: [], rows: [] };
  const headers = rows[0].map((h) => h.trim());
  return { headers, rows: rows.slice(1) };
}

// ---------- Column guessing ----------

export const FIELDS = [
  { id: 'symbol', label: 'Symbol', required: true },
  { id: 'side', label: 'Side (buy / sell / short / cover)', required: true },
  { id: 'qty', label: 'Quantity', required: true },
  { id: 'price', label: 'Fill price', required: true },
  { id: 'date', label: 'Date (or date + time)', required: true },
  { id: 'time', label: 'Time (if separate)', required: false },
  { id: 'status', label: 'Status (only "Filled" rows kept)', required: false },
];

const GUESS = {
  symbol: [/^symbol$/, /^ticker$/, /symbol/, /ticker/, /^instrument$/],
  side: [/^side$/, /^b\/s$/, /buy\/sell/, /^action$/, /side/, /^type$/],
  qty: [/^filled qty$/, /^qty$/, /^quantity$/, /^shares$/, /filled.*q/, /qty/, /quantity/, /shares/],
  price: [/^fill price$/, /^avg.*price/, /exec.*price/, /^price$/, /fill.*price/, /^avg fill/, /price/],
  date: [/^closing time$/, /^fill time$/, /^exec(ution)? ?time$/, /^date\/time$/, /^datetime$/, /^t\/d$/, /^trade date$/, /^date$/, /^time$/, /date/, /time/],
  time: [/^exec(ution)? ?time$/, /^time$/, /^fill time$/],
  status: [/^status$/],
};
const FEE = /comm|fee|^sec$|taf|ecn|nscc|nasdaq|clearing|routing|^reg/;

export function guessMapping(headers, sample) {
  const low = headers.map((h) => h.toLowerCase().trim());
  const m = {};
  const used = new Set();
  for (const f of ['symbol', 'side', 'price', 'qty', 'status', 'date']) {
    for (const re of GUESS[f]) {
      const i = low.findIndex((h, idx) => re.test(h) && !used.has(idx) && !(f === 'price' && /limit|stop/.test(h)));
      if (i >= 0) { m[f] = i; used.add(i); break; }
    }
  }
  // If the picked "date" column holds only a time (e.g. TradeZero "Exec Time"),
  // use it as the time column and find the real date column.
  if (m.date != null && sample && sample[m.date] != null && !parseDateTime(sample[m.date]) && /^\d{1,2}:\d{2}/.test(String(sample[m.date]).trim())) {
    const i = low.findIndex((h, idx) => /^(t\/d|trade date|date)$/.test(h) && !used.has(idx));
    if (i >= 0) { m.time = m.date; m.date = i; used.add(i); }
  }
  // A separate time column only makes sense when the date column holds no time.
  if (m.time == null && m.date != null && /^(t\/d|trade date|date)$/.test(low[m.date])) {
    for (const re of GUESS.time) {
      const i = low.findIndex((h, idx) => re.test(h) && !used.has(idx));
      if (i >= 0) { m.time = i; used.add(i); break; }
    }
  }
  m.fees = low.map((h, i) => (FEE.test(h) && !/proceeds|gross|net/.test(h) && !used.has(i) ? i : -1)).filter((i) => i >= 0);
  return m;
}

export function guessSource(headers) {
  const low = headers.map((h) => h.toLowerCase());
  if (low.includes('placing time') || low.includes('closing time') || low.includes('level id')) return 'tv_paper';
  if (low.includes('trade number') && low.includes('signal')) return 'tv_paper';
  if (low.includes('t/d') && low.includes('exec time')) return 'tradezero';
  return 'other';
}

// ---------- Value normalisation ----------

export function normalizeSide(v) {
  const s = String(v || '').toLowerCase().trim();
  if (!s) return null;
  // TradingView strategy-style lists: "Entry long" / "Exit long" / "Entry short" / "Exit short".
  const m = s.match(/^(entry|exit)\s+(long|short)$/);
  if (m) return (m[1] === 'entry') === (m[2] === 'long') ? 'buy' : 'sell';
  if (/cover|^bc$|^btc$|^b$|buy|^long$/.test(s)) return 'buy';
  if (/short|^ss$|^s$|^sh$|sell|^stc$|^sto$/.test(s)) return 'sell';
  return null;
}

export function parseNumber(v) {
  if (v == null) return NaN;
  let s = String(v).trim();
  if (!s) return NaN;
  const neg = /^\(.*\)$/.test(s) || /^-/.test(s);
  s = s.replace(/[()$\s,]/g, '').replace(/^-/, '');
  const n = parseFloat(s);
  return isNaN(n) ? NaN : neg ? -n : n;
}

const pad = (n) => String(n).padStart(2, '0');

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// Returns a local wall-clock string "YYYY-MM-DDTHH:MM:SS" or null.
export function parseDateTime(dateStr, timeStr) {
  let d = String(dateStr || '').trim();
  if (timeStr) d += ' ' + String(timeStr).trim();
  let m = d.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(am|pm)?)?/i);
  let y, mo, da, h = 0, mi = 0, se = 0, ap;
  // Month names: "Dec 9, 2026, 15:16" or "9 Dec 2026 15:16" (TradingView trade history).
  const mn = d.match(/^([a-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?/i)
    || d.match(/^(\d{1,2})\s+([a-z]{3,})\.?,?\s+(\d{4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?/i);
  if (!m && mn) {
    const [name, day] = /^\d/.test(mn[1]) ? [mn[2], mn[1]] : [mn[1], mn[2]];
    const k = MONTHS.indexOf(name.slice(0, 3).toLowerCase());
    if (k < 0) return null;
    [y, mo, da, h = 0, mi = 0, se = 0, ap] = [mn[3], k + 1, day, mn[4], mn[5], mn[6], mn[7]];
  } else if (m) { [, y, mo, da, h = 0, mi = 0, se = 0, ap] = m; }
  else {
    m = d.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(am|pm)?)?/i);
    if (!m) return null;
    [, mo, da, y, h = 0, mi = 0, se = 0, ap] = m;
    if (y.length === 2) y = '20' + y;
  }
  h = +h || 0;
  if (ap) { ap = ap.toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0; }
  if (+mo < 1 || +mo > 12 || +da < 1 || +da > 31) return null;
  return `${y}-${pad(mo)}-${pad(da)}T${pad(h)}:${pad(+mi || 0)}:${pad(+se || 0)}`;
}

export function splitSymbol(raw) {
  const s = String(raw || '').trim().toUpperCase();
  const i = s.indexOf(':');
  return i > 0 ? { exchange: s.slice(0, i), symbol: s.slice(i + 1) } : { exchange: '', symbol: s };
}

// Turn CSV rows into fills using a column mapping. Returns {fills, skipped}.
// ---------- Potential trades (never taken: playbook and practice only, never in the P&L) ----------

const POT_COLS = {
  symbol: /^(ticker|symbole?|stock|action)$/,
  date: /^(date|day|jour|trade date)$/,
  pattern: /^(pattern|setup|strategy|strat[ée]gie|figure)$/,
  notes: /^(notes?|comments?|commentaires?|remarques?)$/,
};
const WATCHLIST = /^[A-Z0-9_]+:[A-Z0-9.\-/]+$/i;

// Reads a pasted list or a CSV: ticker, date, pattern, notes. Any other column is kept in the notes.
// Also accepts a TradingView watchlist (EXCHANGE:TICKER,…), which has no dates: `date` is then the default.
// dayFirst: true (31/12/2026), false (12/31/2026) or null to work it out from the list.
export function parsePotential(text, { date = '', pattern = '', dayFirst = null, today = '' } = {}) {
  const out = { entries: [], skipped: [], orders: false, dayFirst, ambiguous: false };
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return out;
  const cells = lines.flatMap((l) => l.split(',')).map((x) => x.trim()).filter(Boolean);
  let rows, head = null;
  if (cells.some((x) => WATCHLIST.test(x)) && cells.every((x) => WATCHLIST.test(x) || x.startsWith('###'))) {
    rows = cells.filter((x) => !x.startsWith('###')).map((x) => [x]);
  } else if (/^\s*[^\s,;]+[ ]+\d/.test(lines[0]) || !lines.some((l) => /[,;\t]/.test(l))) {
    // "ABCD 2026-11-03 Gap up short"
    rows = lines.map((l) => { const m = l.trim().match(/^([^\s,;]+)[\s,;]*(\d[^\s,;]*)?[\s,;]*(.*)$/) || ['', l, '', '']; return [m[1], m[2] || '', m[3] || '']; });
    if (POT_COLS.symbol.test(rows[0][0].toLowerCase())) rows.shift();
  } else {
    const csv = parseCSV(lines.join('\n'));
    const low = csv.headers.map((h) => h.trim().toLowerCase());
    if (low.some((h) => /^(fill price|placing time|closing time|order id)$/.test(h))) { out.orders = true; return out; }
    if (low.some((h) => POT_COLS.symbol.test(h))) { head = csv.headers; rows = csv.rows; } else rows = [csv.headers, ...csv.rows];
  }
  const col = {};
  if (head) for (const k of Object.keys(POT_COLS)) col[k] = head.findIndex((h) => POT_COLS[k].test(h.trim().toLowerCase()));
  const read = (r) => {
    const c = r.map((x) => String(x ?? '').trim());
    if (head) {
      const used = Object.values(col);
      const extra = c.map((v, i) => (v && !used.includes(i) ? `${head[i].trim() || 'Column ' + (i + 1)}: ${v}` : '')).filter(Boolean).join(' · ');
      return { raw: c[col.symbol] || '', d: c[col.date] || '', pattern: c[col.pattern] || '', notes: [c[col.notes], extra].filter(Boolean).join('\n') };
    }
    const di = c.findIndex((v, i) => i && /\d/.test(v) && parseDateTime(v.replace(/^(\d{1,2})([/.-])(\d{1,2})(?=[/.-]\d)/, '1$21')));
    const rest = c.filter((v, i) => i && i !== di);
    return { raw: c[0], d: di > 0 ? c[di] : '', pattern: rest[0] || '', notes: rest.slice(1).filter(Boolean).join(' · ') };
  };
  const items = rows.map(read);
  const numeric = items.map((x) => x.d.match(/^(\d{1,2})[/.-](\d{1,2})[/.-]\d{2,4}/)).filter(Boolean);
  if (numeric.length && dayFirst == null) {
    const dmy = numeric.some((m) => +m[1] > 12), mdy = numeric.some((m) => +m[2] > 12);
    out.ambiguous = dmy === mdy;
    out.dayFirst = dmy && !mdy;
  }
  items.forEach((x, i) => {
    const { symbol, exchange } = splitSymbol(x.raw);
    const skip = (reason) => out.skipped.push({ row: i + 1, text: x.raw || '(empty)', reason });
    if (!/^[A-Z][A-Z0-9.\-/]{0,9}$/.test(symbol)) return skip('no ticker');
    const iso = x.d ? parseDateTime(out.dayFirst ? x.d.replace(/^(\d{1,2})([/.-])(\d{1,2})(?=[/.-]\d)/, '$3$2$1') : x.d)?.slice(0, 10) : date;
    if (!iso) return skip(x.d ? `date not understood: ${x.d}` : 'no date');
    const day = new Date(iso + 'T12:00:00Z');
    if (isNaN(day) || day.toISOString().slice(0, 10) !== iso) return skip(`date not understood: ${x.d}`);
    if (today && iso > today) return skip('date in the future');
    if (day.getUTCDay() % 6 === 0) return skip(`${iso} is a weekend`);
    out.entries.push({ symbol, exchange: exchange || '', date: iso, pattern: (x.pattern || pattern).replace(/\s*\/\s*/g, '-'), notes: x.notes });
  });
  return out;
}

export function rowsToFills(rows, mapping, source) {
  const fills = [];
  const skipped = [];
  const seen = new Map();
  rows.forEach((r, idx) => {
    const get = (f) => (mapping[f] != null && mapping[f] >= 0 ? r[mapping[f]] : '');
    if (mapping.status != null && mapping.status >= 0) {
      const st = String(get('status')).toLowerCase().trim();
      if (st && !/fill|exec|complete/.test(st)) { skipped.push({ row: idx + 2, reason: `status "${get('status')}"` }); return; }
    }
    const { symbol, exchange } = splitSymbol(get('symbol'));
    const side = normalizeSide(get('side'));
    const qty = Math.abs(parseNumber(get('qty')));
    const price = parseNumber(get('price'));
    const time = parseDateTime(get('date'), mapping.time >= 0 ? get('time') : '');
    const fees = (mapping.fees || []).reduce((s, i) => { const n = parseNumber(r[i]); return s + (isNaN(n) ? 0 : Math.abs(n)); }, 0);
    const why = !symbol ? 'no symbol' : !side ? `side "${get('side')}"` : !(qty > 0) ? 'no quantity' : !(price > 0) ? 'no price' : !time ? `date "${get('date')}"` : null;
    if (why) { skipped.push({ row: idx + 2, reason: why }); return; }
    const base = [source, symbol, side, qty, price, time].join('|');
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    fills.push({ key: base + '|' + n, symbol, exchange, side, qty, price, time, fees, source });
  });
  return { fills, skipped };
}

// ---------- Fill-to-trade matching ----------

const EPS = 1e-9;

export function buildTrades(fills) {
  const bySym = new Map();
  for (const f of fills) {
    const k = f.source + '|' + f.symbol;
    if (!bySym.has(k)) bySym.set(k, []);
    bySym.get(k).push(f);
  }
  const trades = [];
  for (const list of bySym.values()) {
    list.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    let t = null;
    let pos = 0;
    const open = (f) => {
      t = {
        id: 't_' + f.key, symbol: f.symbol, exchange: f.exchange, source: f.source,
        side: f.side === 'buy' ? 'long' : 'short',
        entryTime: f.time, exitTime: null,
        _eq: 0, _ev: 0, _xq: 0, _xv: 0, fees: 0, maxPos: 0, fills: [],
      };
    };
    const close = () => {
      finalize(t, false);
      trades.push(t);
      t = null;
    };
    for (const f of list) {
      let qty = f.qty;
      const sign = f.side === 'buy' ? 1 : -1;
      while (qty > EPS) {
        if (!t) { open(f); pos = 0; }
        const isEntry = (t.side === 'long') === (sign > 0);
        const q = isEntry ? qty : Math.min(qty, Math.abs(pos));
        const feePart = f.fees * (q / f.qty);
        if (isEntry) { t._eq += q; t._ev += q * f.price; }
        else { t._xq += q; t._xv += q * f.price; t.exitTime = f.time; }
        t.fees += feePart;
        t.fills.push({ time: f.time, side: f.side, qty: q, price: f.price, fees: feePart });
        pos += sign * q;
        t.maxPos = Math.max(t.maxPos, Math.abs(pos));
        if (!t.exchange && f.exchange) t.exchange = f.exchange;
        qty -= q;
        if (Math.abs(pos) < EPS) close();
      }
    }
    if (t) { finalize(t, true); trades.push(t); }
  }
  trades.sort((a, b) => (a.entryTime < b.entryTime ? -1 : 1));
  return trades;
}

function finalize(t, isOpen) {
  t.open = isOpen;
  t.qty = t._eq;
  t.entryPrice = t._eq ? t._ev / t._eq : 0;
  t.exitPrice = t._xq ? t._xv / t._xq : null;
  const gross = t.side === 'long' ? t._xv - t._xq * t.entryPrice : t._xq * t.entryPrice - t._xv;
  t.gross = gross;
  t.pnl = gross - t.fees;
  t.date = t.entryTime.slice(0, 10);
  delete t._eq; delete t._ev; delete t._xq; delete t._xv;
}

export function manualToTrade(m) {
  const qty = +m.qty;
  const gross = m.side === 'long' ? (m.exitPrice - m.entryPrice) * qty : (m.entryPrice - m.exitPrice) * qty;
  const fees = +m.fees || 0;
  return {
    id: m.id, symbol: m.symbol, exchange: m.exchange || '', source: m.source || 'manual', side: m.side,
    entryTime: m.entryTime, exitTime: m.exitTime || m.entryTime, qty, maxPos: qty,
    entryPrice: +m.entryPrice, exitPrice: +m.exitPrice, fees, gross, pnl: gross - fees,
    date: m.entryTime.slice(0, 10), open: false, manual: true, account: m.account || 'live',
    fills: [],
  };
}

// ---------- Stats ----------

export function patternGroup(pattern) {
  return pattern ? pattern.split(' / ')[0] : '';
}

export function tradeMetrics(t, tag) {
  const stop = tag && tag.stop !== '' && tag.stop != null ? +tag.stop : NaN;
  const target = tag && tag.target !== '' && tag.target != null ? +tag.target : NaN;
  const riskPS = Math.abs(t.entryPrice - stop);
  const plannedRR = riskPS > 0 && !isNaN(target) ? Math.abs(target - t.entryPrice) / riskPS : null;
  const risk = riskPS > 0 ? riskPS * t.qty : null;
  const realizedR = risk && !t.open ? t.pnl / risk : null;
  return { plannedRR, realizedR, risk };
}

export function summarize(trades, tags) {
  const closed = trades.filter((t) => !t.open);
  const wins = closed.filter((t) => t.pnl > 0);
  const losses = closed.filter((t) => t.pnl < 0);
  const sum = (a) => a.reduce((s, t) => s + t.pnl, 0);
  const grossWin = sum(wins);
  const grossLoss = -sum(losses);
  const rr = [];
  const rs = [];
  for (const t of closed) {
    const m = tradeMetrics(t, tags[t.id]);
    if (m.plannedRR != null) rr.push(m.plannedRR);
    if (m.realizedR != null) rs.push(m.realizedR);
  }
  const avg = (a) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
  const decided = wins.length + losses.length;
  return {
    count: closed.length,
    open: trades.length - closed.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: closed.length - decided,
    winRate: decided ? wins.length / decided : null,
    total: sum(closed),
    avgPnl: closed.length ? sum(closed) / closed.length : null,
    avgWin: wins.length ? grossWin / wins.length : null,
    avgLoss: losses.length ? -grossLoss / losses.length : null,
    payoff: wins.length && losses.length ? grossWin / wins.length / (grossLoss / losses.length) : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    avgPlannedRR: avg(rr),
    avgR: avg(rs),
    rrCount: rr.length,
    rCount: rs.length,
    fees: closed.reduce((s, t) => s + (t.totalFees ?? t.fees), 0),
    gross: closed.reduce((s, t) => s + t.gross, 0),
    simulatedFees: closed.some((t) => t.costs?.simulated),
  };
}

export function byPattern(trades, tags, patterns) {
  const out = [];
  for (const g of patterns) {
    const inGroup = trades.filter((t) => patternGroup(tags[t.id]?.pattern) === g.group);
    const subs = g.items.map((it) => {
      const name = g.group + ' / ' + it;
      return { name: it, key: name, stats: summarize(trades.filter((t) => tags[t.id]?.pattern === name), tags) };
    });
    out.push({ group: g.group, stats: summarize(inGroup, tags), subs });
  }
  const known = new Set(patterns.map((g) => g.group));
  const untagged = trades.filter((t) => !known.has(patternGroup(tags[t.id]?.pattern)));
  return { groups: out, untagged: summarize(untagged, tags) };
}

export function dailyPnl(trades) {
  const days = {};
  for (const t of trades) {
    if (t.open) continue;
    const d = (t.exitTime || t.entryTime).slice(0, 10);
    days[d] = days[d] || { pnl: 0, count: 0 };
    days[d].pnl += t.pnl;
    days[d].count++;
  }
  return days;
}

export function equitySeries(trades) {
  const closed = trades.filter((t) => !t.open).slice().sort((a, b) => ((a.exitTime || a.entryTime) < (b.exitTime || b.entryTime) ? -1 : 1));
  let cum = 0;
  return closed.map((t) => { cum += t.pnl; return { time: t.exitTime || t.entryTime, value: cum, trade: t }; });
}

export function tradingViewUrl(t, interval = '1') {
  const sym = t.exchange ? `${t.exchange}:${t.symbol}` : t.symbol;
  return `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(sym)}&interval=${interval}`;
}

// ---------- Fees ----------
// Rates as of 2026: SEC Section 31 $20.60 per $1M of sales (from 2026-04-04),
// FINRA TAF $0.000195/share sold, max $9.79 per trade.
// Paper-trade fee simulation. Broker-neutral: nothing is simulated until the
// user enters their own broker's rates in Settings › Fees. Live accounts never
// get simulated fees: their imported statement already holds what was charged.
export const DEFAULT_FEES = {
  perShare: 0, minOrder: 0,   // commission $/share and minimum $/order
  secPerMillion: 0,           // SEC Section 31, $ per $1M sold (US 2026: 20.60)
  tafPerShare: 0, tafMax: 0,  // FINRA TAF on shares sold (US 2026: 0.000195, max 9.79)
  locatePerShare: 0,          // locate estimate, $/share (shorts, once per ticker per day)
  borrowRate: 0,              // % per year, for shorts held overnight
};
// Reference rates shown as hints only; never applied unless the user types them.
export const FEE_HINTS = { secPerMillion: 20.6, tafPerShare: 0.000195, tafMax: 9.79 };

const nightsBetween = (a, b) => {
  if (!a || !b) return 0;
  const d = (Date.parse(b.slice(0, 10) + 'T12:00:00Z') - Date.parse(a.slice(0, 10) + 'T12:00:00Z')) / 864e5;
  return Math.max(0, Math.round(d));
};
const num0 = (v) => (v === '' || v == null || isNaN(+v) ? null : +v);

// Returns a cost breakdown for a trade. Paper trades get simulated commissions
// and regulatory fees; live trades keep the broker fees from the import.
// locateEst (optional): the locate estimate for this trade, when it is shared
// with other shorts on the same ticker and day (see applyCosts).
export function tradeCosts(t, tag, cfg, locateEst) {
  const f = { ...DEFAULT_FEES, ...(cfg || {}) };
  const paper = isPaperSource(t.source) || t.account === 'paper';
  const fills = t.fills.length ? t.fills : [
    { side: t.side === 'short' ? 'sell' : 'buy', qty: t.qty, price: t.entryPrice, time: t.entryTime },
    ...(t.exitPrice != null ? [{ side: t.side === 'short' ? 'buy' : 'sell', qty: t.qty, price: t.exitPrice, time: t.exitTime }] : []),
  ];
  const out = { broker: t.fees || 0, commission: 0, regulatory: 0, locate: 0, borrow: 0, simulated: false, nights: 0 };
  if (paper) {
    for (const x of fills) {
      if (f.perShare || f.minOrder) out.commission += Math.max(f.minOrder, x.qty * f.perShare);
      if (x.side === 'sell') {
        const secRate = (x.time || '') >= '2026-04-04' ? f.secPerMillion : 0;
        out.regulatory += (x.qty * x.price * secRate) / 1e6 + Math.min(x.qty * f.tafPerShare, f.tafMax);
      }
    }
  }
  if (t.side === 'short' && paper) {
    const loc = num0(tag?.locate);
    out.locate = loc != null ? loc : locateEst != null ? locateEst : t.qty * f.locatePerShare;
    out.locateManual = loc != null;
    out.nights = nightsBetween(t.entryTime, t.exitTime || null);
    const bor = num0(tag?.borrow);
    out.borrow = bor != null ? bor : (t.entryPrice * t.qty * (f.borrowRate / 100) / 360) * out.nights;
    out.borrowManual = bor != null;

  } else if (t.side === 'short') {
    // live trade, estimates off: only manual values
    out.locate = num0(tag?.locate) || 0;
    out.borrow = num0(tag?.borrow) || 0;
  }
  out.simulated = paper && (out.commission > 0 || out.regulatory > 0 || (!out.locateManual && out.locate > 0) || (!out.borrowManual && out.borrow > 0));
  out.total = out.broker + out.commission + out.regulatory + out.locate + out.borrow;
  return out;
}

// Apply costs: sets t.costs, t.totalFees and t.pnl (net). t.gross stays as is.
// Locates are bought to find shares to short, so a paper locate estimate is
// counted once per ticker per day: on that day's first short, sized for the
// largest position of the day. Later shorts on the same ticker that day get 0.
// A locate entered by hand on any of those trades replaces the estimate.
export function applyCosts(trades, tags, cfg) {
  const f = { ...DEFAULT_FEES, ...(cfg || {}) };
  const est = new Map();
  const groups = new Map();
  for (const t of trades) {
    if (t.side !== 'short' || !(isPaperSource(t.source) || t.account === 'paper')) continue;
    const k = t.symbol + '|' + t.entryTime.slice(0, 10);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => (a.entryTime < b.entryTime ? -1 : a.entryTime > b.entryTime ? 1 : 0));
    const manual = list.some((t) => num0(tags[t.id]?.locate) != null);
    const shares = Math.max(...list.map((t) => t.maxPos || t.qty));
    list.forEach((t, i) => est.set(t.id, { value: !manual && i === 0 ? shares * f.locatePerShare : 0, shared: manual || i > 0 }));
  }
  for (const t of trades) {
    const e = est.get(t.id);
    const c = tradeCosts(t, tags[t.id], cfg, e?.value);
    if (e && !c.locateManual && e.shared) c.locateShared = true;
    t.costs = c;
    t.totalFees = c.total;
    t.pnl = t.open ? 0 : t.gross - c.total;
  }
  return trades;
}
