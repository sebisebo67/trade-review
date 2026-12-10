// In-app chart of the trade day with bar-by-bar replay.
// Data: Alpaca Market Data API (free account), cached on the device for offline use.
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, createSeriesMarkers, LineStyle, CrosshairMode } from '../vendor/lightweight-charts.mjs';
import * as S from './store.js';

const TF = { 1: '1Min', 2: '2Min', 5: '5Min' };
const ET = 'America/New_York';
const etFmt = new Intl.DateTimeFormat('en-US', { timeZone: ET, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

// Chart time = New York wall clock expressed as if it were UTC (so the axis shows market time).
function toChartTime(d) {
  const p = Object.fromEntries(etFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) / 1000;
}
function wallToChartTime(str, tz) {
  const [d, t = '00:00:00'] = str.split('T');
  const [y, mo, da] = d.split('-').map(Number);
  const [h, mi, se] = t.split(':').map(Number);
  if (tz === 'local') return toChartTime(new Date(y, mo - 1, da, h, mi, se || 0));
  return Date.UTC(y, mo - 1, da, h, mi, se || 0) / 1000;
}
const chartTimeLabel = (ct) => new Date(ct * 1000).toISOString().slice(11, 16);
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

export async function getKeys() { return (await S.get('alpaca')) || null; }
export async function setKeys(k) { return k ? S.set('alpaca', k) : S.del('alpaca'); }

export async function fetchBars(symbol, date, tf, { force = false } = {}) {
  const ck = `bars:${symbol}:${date}:${tf}`;
  // Recent days are still filling in: their cache expires after 5 minutes. Older days are cached for good.
  const recent = Date.parse(addDays(date, 2) + 'T00:00:00Z') > Date.now();
  if (!force) { const c = await S.get(ck); if (c && (!recent || Date.now() - Date.parse(c.fetched) < 5 * 60e3)) return c; }
  const keys = await getKeys();
  if (!keys) throw new Error('nokey');
  if (!navigator.onLine) throw new Error('offline');
  const start = addDays(date, -4) + 'T08:00:00Z';
  const end = addDays(date, 1) + 'T01:00:00Z';
  // The free SIP feed stops 15 minutes before now; ask SIP up to then, IEX covers the rest.
  const sipEnd = new Date(Math.min(Date.parse(end), Date.now() - 16 * 60e3)).toISOString();
  const tryFeed = async (feed, endAt = end) => {
    let bars = [];
    let token = '';
    for (let page = 0; page < 10; page++) {
      const url = `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=${TF[tf]}&start=${start}&end=${endAt}&limit=10000&adjustment=raw&feed=${feed}&sort=asc${token ? '&page_token=' + encodeURIComponent(token) : ''}`;
      const r = await fetch(url, { headers: { 'APCA-API-KEY-ID': keys.id, 'APCA-API-SECRET-KEY': keys.secret } });
      if (!r.ok) { const e = new Error('http'); e.status = r.status; e.body = await r.text().catch(() => ''); throw e; }
      const j = await r.json();
      bars = bars.concat(j.bars || []);
      token = j.next_page_token;
      if (!token) break;
    }
    return bars;
  };
  let feed = 'sip';
  let bars;
  try {
    bars = await tryFeed('sip', sipEnd);
    if (recent && Date.parse(sipEnd) < Date.parse(end)) { // top up the last minutes from IEX
      const last = bars.length ? Date.parse(bars[bars.length - 1].t) : 0;
      try { const tail = (await tryFeed('iex')).filter((b) => Date.parse(b.t) > last); if (tail.length) { bars = bars.concat(tail); feed = 'sip+iex'; } } catch {}
    }
  } catch (e) {
    if (e.status === 403 || e.status === 422) { feed = 'iex'; bars = await tryFeed('iex'); }
    else throw e;
  }
  const data = { feed, fetched: new Date().toISOString(), bars: bars.map((b) => ({ t: b.t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v })) };
  await S.set(ck, data);
  return data;
}

function errorText(e) {
  if (e.message === 'nokey') return 'Add your free Alpaca data key in <a href="#more">More › Chart data</a> to see this day’s chart here.';
  if (e.message === 'offline') return 'You’re offline and this chart wasn’t saved yet. Use <a href="#more">More › Save charts for offline</a> before travelling.';
  if (e.status === 401 || e.status === 403) return 'Alpaca refused the key. Check the key ID and secret in <a href="#more">More › Chart data</a>.';
  if (e.status === 429) return 'Too many chart requests for a moment. Try again in a minute.';
  if (e instanceof TypeError) return 'Couldn’t reach Alpaca (network error or the browser blocked the request).';
  return 'Couldn’t load the chart' + (e.status ? ` (error ${e.status})` : '') + '.';
}

const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const IC = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="7" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6.5L9 12l5.5 5.5"/></svg>',
  fwd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6.5L15 12l-5.5 5.5"/></svg>',
  restart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 6v12M17.5 6.5L12 12l5.5 5.5"/></svg>',
  end: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 6v12M6.5 6.5L12 12l-5.5 5.5"/></svg>',
};
export async function mountReplay(slot, trade, tag, settings, saveSettings, opts = {}) {
  let tf = settings.chartTf || '5';
  const tz = settings.tz || 'ET';
  slot.innerHTML = `
    <div class="spacer"></div>
    <div class="row between tf-row" style="flex-wrap:wrap;gap:8px">
      <div class="seg" id="tf">${Object.keys(TF).map((k) => `<button data-tf="${k}" class="${k === tf ? 'on' : ''}">${k}m</button>`).join('')}</div>
      ${trade.noFills ? '<span></span>' : '<label class="small muted row" style="gap:6px"><input type="checkbox" id="blind" style="min-height:auto;width:auto"> Hide my trades</label>'}
    </div>
    <div class="ind-bar" id="inds" role="group" aria-label="Indicators and tools"></div>
    <div class="ind-panel" id="ind-panel" hidden>
      <div class="row" style="gap:6px;flex-wrap:wrap">
        <select id="ma-t" aria-label="Average type"><option value="ema">EMA</option><option value="sma">SMA</option></select>
        <input id="ma-p" inputmode="numeric" value="50" aria-label="Period" style="width:76px">
        <button class="secondary" id="ma-add">Add</button>
      </div>
      <div class="ind-list" id="ma-list"></div>
    </div>
    <div class="spacer"></div>
    <div class="chart-wrap"><div id="lw" style="height:380px;border-radius:14px;overflow:hidden"></div><div id="rr-layer" class="rr-layer"></div></div>
    <div class="rr-panel" id="rr-panel" hidden></div>
    <div class="ctl-bar">
      <div class="ctl-pill">
        <button class="ctl" id="rs" aria-label="Restart replay">${IC.restart}</button>
        <button class="ctl" id="sb" aria-label="Back one bar">${IC.back}</button>
        <button class="ctl play" id="pp" aria-label="Play">${IC.play}</button>
        <button class="ctl" id="sf" aria-label="Forward one bar">${IC.fwd}</button>
        <button class="ctl" id="all" aria-label="Show whole day">${IC.end}</button>
      </div>
      <div class="ctl-opts">
        <select id="from" class="pill-sel" aria-label="Replay start"><option value="pm" ${trade.noFills ? 'selected' : ''}>From 4:00</option><option value="open" ${trade.noFills ? '' : 'selected'}>From the open</option></select>
        <select id="spd" class="pill-sel" aria-label="Replay speed">
          <option value="1">1 bar/s</option><option value="2" selected>2 bars/s</option><option value="4">4 bars/s</option><option value="8">8 bars/s</option><option value="16">16 bars/s</option>
        </select>
      </div>
    </div>
    <div class="small muted" id="rstat" style="margin-top:6px">Loading chart…</div>
    ${opts.sim ? `<div class="sim" id="sim">
      <div class="row between"><b>Simulator</b><span class="small muted" id="sim-pos">Flat</span></div>
      <div class="sim-pnl" id="sim-pnl">$0.00</div>
      <div class="two" style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
        <label class="small muted">Shares<input id="sim-qty" inputmode="numeric" value="${settings.simQty || 100}"></label>
        <label class="small muted">Stop (optional)<input id="sim-stop" inputmode="decimal" placeholder="price"></label>
      </div>
      <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap">
        <button class="sim-buy" id="sim-buy">Buy</button>
        <button class="sim-short" id="sim-sell">Sell</button>
        <button class="sim-short" id="sim-short">Short</button>
        <button class="sim-buy" id="sim-cover">Cover</button>
      </div>
      <div class="row" style="gap:6px;margin-top:6px"><button class="secondary" id="sim-flat">Flatten</button><button class="secondary" id="sim-end">End session</button></div>
      <div class="small muted" style="margin-top:6px">Orders fill instantly at the live price. Each candle is built live from the real 1-minute bars inside it. A stop fills as soon as the price touches it.</div>
      <div id="sim-sum"></div>
    </div>` : ''}`;
  const stat = slot.querySelector('#rstat');
  const box = slot.querySelector('#lw');
  let chart, candles, vol, vwapS, bgS, markersApi, lines = [], lvlLines = [], data = [], idx = 0, timer = null, startIdx = 0;
  let levels = { pmh: null, prevClose: null, open930: 0 };
  // In the simulator each bar is built live from the real 1-minute bars inside it (each minute plays
  // open → high/low → low/high → close), so the candle grows like on a live chart and orders fill at a live price.
  let steps = [], sub = 0;
  const path = (b) => (b.close >= b.open ? [b.open, b.low, b.high, b.close] : [b.open, b.high, b.low, b.close]);
  const last = (i = idx) => (steps[i] ? steps[i].length - 1 : 0);
  const shown = (b, i) => (i === idx && steps[i] && sub < last(i) ? steps[i][sub] : b);
  const curPrice = () => { const b = data[idx]; return b ? shown(b, idx).close : 0; };
  const curTime = () => { const b = data[idx]; return b ? (shown(b, idx).t ?? b.time) : 0; };
  const buildSteps = (mins) => {
    let j = 0;
    steps = data.map((b) => {
      if (!opts.sim) return [b];
      const end = b.time + barSec();
      while (j < mins.length && mins[j].time < b.time) j++;
      const inside = [];
      while (j < mins.length && mins[j].time < end) inside.push(mins[j++]);
      const src = inside.length ? inside : [{ ...b, time: b.time }];
      const out = [];
      let hi = -Infinity, lo = Infinity, v = 0;
      for (const m of src) {
        const p = path(m);
        p.forEach((px, k) => {
          hi = Math.max(hi, px); lo = Math.min(lo, px);
          out.push({ time: b.time, t: m.time, open: src[0].open, high: hi, low: lo, close: px, v: v + m.v * ((k + 1) / 4), vwap: b.vwap });
        });
        v += m.v;
      }
      out[out.length - 1] = { ...b, t: src[src.length - 1].time };
      return out;
    });
  };
  const OPT_KEY = { 'o-vwap': 'chVwap', 'o-ext': 'chExt', 'o-lvl': 'chLvl' };
  const opt = (id) => settings[OPT_KEY[id]] !== false;
  // Moving averages the trader picked (kept in settings, so they follow every chart).
  if (!Array.isArray(settings.chMAs)) settings.chMAs = [{ t: 'ema', p: 9, on: true }, { t: 'ema', p: 20, on: false }, { t: 'sma', p: 200, on: false }];
  const MA_COLORS = ['#B39DFF', '#5ED3C9', '#F28DC7', '#C9CDD6', '#9BE27A', '#7FA8FF'];
  const maKey = (m) => m.t + m.p;
  const maColor = (i) => MA_COLORS[i % MA_COLORS.length];
  let maSeries = [];
  const computeMAs = () => {
    for (const m of settings.chMAs) {
      const k = maKey(m), a = 2 / (m.p + 1);
      let sum = 0, ema = null;
      data.forEach((b, i) => {
        b.ma = b.ma || {};
        if (m.t === 'sma') { sum += b.close; if (i >= m.p) sum -= data[i - m.p].close; b.ma[k] = i >= m.p - 1 ? sum / m.p : null; }
        else { ema = ema == null ? b.close : b.close * a + ema * (1 - a); b.ma[k] = i >= m.p - 1 ? ema : null; }
      });
    }
  };
  const maPoint = (b, m) => (b.ma && b.ma[maKey(m)] != null ? { time: b.time, value: b.ma[maKey(m)] } : { time: b.time });
  const buildMASeries = () => {
    if (!chart) return;
    maSeries.forEach((x) => chart.removeSeries(x.s));
    maSeries = settings.chMAs.map((m, i) => ({ m, s: chart.addSeries(LineSeries, { color: maColor(i), lineWidth: 1.5, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false }) }));
  };
  // R/R tool: tap the entry price, then the stop; the target follows the chosen ratio. Works long and short.
  const rr = { on: false, entry: null, stop: null, t0: null, ratio: settings.rrRatio || 2 };
  // ---- simulator state
  const sim = { pos: 0, avg: 0, realized: 0, fills: [], stop: null, firstRisk: null, ended: false, revealed: !opts.sim };
  const simFill = (side, qty, price = curPrice(), why = '') => {
    const b = data[idx];
    const sgn = side === 'buy' ? 1 : -1;
    let q = qty;
    // closing part
    if (sim.pos && Math.sign(sim.pos) !== sgn) {
      const c = Math.min(q, Math.abs(sim.pos));
      sim.realized += (sim.pos > 0 ? price - sim.avg : sim.avg - price) * c;
      sim.pos += sgn * c; q -= c;
      if (!sim.pos) { sim.avg = 0; sim.stop = null; }
    }
    if (q > 0) { // opening / adding
      sim.avg = (sim.avg * Math.abs(sim.pos) + price * q) / (Math.abs(sim.pos) + q);
      sim.pos += sgn * q;
      const st = parseFloat(slot.querySelector('#sim-stop')?.value.replace(',', '.'));
      if (st > 0) { sim.stop = st; if (sim.firstRisk == null) sim.firstRisk = Math.abs(price - st) * Math.abs(sim.pos); }
    }
    sim.fills.push({ time: curTime() || b.time, side, qty, price: +price.toFixed(4), why });
    simUI();
  };
  const simUnreal = () => { const px = curPrice(); return px && sim.pos ? (sim.pos > 0 ? px - sim.avg : sim.avg - px) * Math.abs(sim.pos) : 0; };
  const simUI = () => {
    if (!opts.sim) return;
    const tot = sim.realized + simUnreal();
    const el = slot.querySelector('#sim-pnl');
    el.textContent = (tot < 0 ? '−$' : tot > 0 ? '+$' : '$') + Math.abs(tot).toFixed(2);
    el.className = 'sim-pnl ' + (tot > 0 ? 'pos' : tot < 0 ? 'neg' : '');
    slot.querySelector('#sim-pos').textContent = (sim.pos ? `${sim.pos > 0 ? 'Long' : 'Short'} ${Math.abs(sim.pos)} @ ${sim.avg.toFixed(2)}${sim.stop ? ` · stop ${sim.stop}` : ''}` : 'Flat') + ` · price ${curPrice().toFixed(2)}`;
    if (!sim.ended) {
      const en = { 'sim-buy': sim.pos >= 0, 'sim-sell': sim.pos > 0, 'sim-short': sim.pos <= 0, 'sim-cover': sim.pos < 0, 'sim-flat': sim.pos !== 0 };
      for (const [id, on] of Object.entries(en)) slot.querySelector('#' + id).disabled = !on;
    }
  };
  // run the stop on each tick (a gap through the stop fills at the gap price)
  const simOnBar = () => {
    if (!opts.sim || sim.ended || !sim.pos || !sim.stop) return;
    const px = curPrice();
    if (sim.pos < 0 && px >= sim.stop) simFill('buy', Math.abs(sim.pos), sub === 0 ? Math.max(sim.stop, px) : sim.stop, 'stop');
    else if (sim.pos > 0 && px <= sim.stop) simFill('sell', sim.pos, sub === 0 ? Math.min(sim.stop, px) : sim.stop, 'stop');
  };
  const advance = () => { if (sub < last()) sub++; else { idx++; sub = 0; } simOnBar(); };
  const atEnd = () => idx >= data.length - 1 && sub >= last();
  const toBar = (i) => { idx = i; sub = last(i); };
  const simEnd = () => {
    if (sim.ended) return;
    stop();
    if (sim.pos) simFill(sim.pos < 0 ? 'buy' : 'sell', Math.abs(sim.pos), curPrice(), 'end');
    sim.ended = true; sim.revealed = true;
    slot.querySelectorAll('#sim button').forEach((b) => (b.disabled = true));
    const sells = sim.fills.filter((f) => f.side === 'sell'), buys = sim.fills.filter((f) => f.side === 'buy');
    const avg = (a) => { const q = a.reduce((s, f) => s + f.qty, 0); return q ? a.reduce((s, f) => s + f.qty * f.price, 0) / q : null; };
    const summary = {
      pnl: +sim.realized.toFixed(2), r: sim.firstRisk ? +(sim.realized / sim.firstRisk).toFixed(2) : null,
      fills: sim.fills.map((f) => ({ ...f, time: new Date(f.time * 1000).toISOString().slice(11, 16) })),
      avgSell: avg(sells), avgBuy: avg(buys), firstTime: sim.fills[0] ? new Date(sim.fills[0].time * 1000).toISOString().slice(11, 16) : null,
    };
    drawMarkers();
    if (opts.onSimEnd) opts.onSimEnd(summary, slot.querySelector('#sim-sum'));
  };
  const extBar = (b) => { const hm = (b.time % 86400) / 60; return hm < 570 || hm >= 960; }; // before 9:30 or from 16:00
  const bgPoint = (b) => ({ time: b.time, value: 1, color: opt('o-ext') && extBar(b) ? css('--ext-shade') || 'rgba(128,128,128,.12)' : 'rgba(0,0,0,0)' });
  const vwapPoint = (b) => (b.vwap != null ? { time: b.time, value: b.vwap } : { time: b.time });

  const cleanup = () => { clearTimeout(timer); timer = null; if (chart) { chart.remove(); chart = null; } };
  window.addEventListener('hashchange', cleanup, { once: true });

  const barSec = () => +tf * 60;
  const fillMarks = () => {
    if (trade.noFills) return [];
    const src = trade.fills.length ? trade.fills : [
      { time: trade.entryTime, side: trade.side === 'short' ? 'sell' : 'buy', qty: trade.qty, price: trade.entryPrice },
      ...(trade.exitTime ? [{ time: trade.exitTime, side: trade.side === 'short' ? 'buy' : 'sell', qty: trade.qty, price: trade.exitPrice }] : []),
    ];
    return src.map((f) => {
      const ct = wallToChartTime(f.time, tz);
      return { ct, bt: ct - (ct % barSec()), side: f.side, qty: f.qty, price: f.price };
    });
  };

  const colors = () => ({ up: css('--pos-fill') || '#0aac23', down: css('--neg-fill') || '#dc3c3d', text: css('--ink-2'), grid: css('--grid'), bg: css(opts.bleed ? '--page' : '--surface') });

  const drawMarkers = () => {
    if (!candles) return;
    const blind = !!slot.querySelector('#blind')?.checked;
    const nowT = data[idx]?.time ?? 0;
    const marks = blind ? [] : fillMarks().filter((m) => m.bt <= nowT).map((m) => ({
      time: m.bt,
      position: m.side === 'sell' ? 'aboveBar' : 'belowBar',
      shape: m.side === 'sell' ? 'arrowDown' : 'arrowUp',
      color: m.side === 'sell' ? css('--neg-fill') : css('--pos-fill'),
      text: `${m.side === 'sell' ? 'S' : 'B'} ${+m.qty.toFixed(2)} @ ${m.price}`,
    })).sort((a, b) => a.time - b.time);
    if (opts.sim) {
      for (const f of sim.fills) if (f.time - (f.time % barSec()) <= nowT) marks.push({ time: f.time - (f.time % barSec()), position: f.side === 'sell' ? 'aboveBar' : 'belowBar', shape: 'circle', color: '#B39DFF', text: `SIM ${f.side === 'sell' ? 'S' : 'B'} ${f.qty}${f.why === 'stop' ? ' stop' : ''}` });
      if (sim.revealed) for (const rt of opts.realTrades || []) for (const f of rt.fills.length ? rt.fills : []) {
        const ct = wallToChartTime(f.time, tz); const bt = ct - (ct % barSec());
        if (bt <= nowT) marks.push({ time: bt, position: f.side === 'sell' ? 'aboveBar' : 'belowBar', shape: f.side === 'sell' ? 'arrowDown' : 'arrowUp', color: f.side === 'sell' ? css('--neg-fill') : css('--pos-fill'), text: `REAL ${f.side === 'sell' ? 'S' : 'B'} ${+f.qty.toFixed(2)}` });
      }
      marks.sort((a, b) => a.time - b.time);
    }
    markersApi.setMarkers(marks);
    lines.forEach((l) => candles.removePriceLine(l));
    lines = [];
    const entered = fillMarks()[0]?.bt <= nowT;
    if (!blind && entered) {
      const add = (price, color, title, style = LineStyle.Dashed) => { if (price > 0) lines.push(candles.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title })); };
      add(trade.entryPrice, css('--ink-3') || '#888', 'entry', LineStyle.Dotted);
      add(+tag?.stop, css('--neg-fill'), 'stop');
      add(+tag?.target, css('--pos-fill'), 'target');
    }
    lvlLines.forEach((l) => candles.removePriceLine(l));
    lvlLines = [];
    if (opt('o-lvl')) {
      if (levels.prevClose) lvlLines.push(candles.createPriceLine({ price: levels.prevClose, color: css('--ink-3') || '#888', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'prev close' }));
      if (levels.pmh && nowT >= levels.open930) lvlLines.push(candles.createPriceLine({ price: levels.pmh, color: '#B39DFF', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'PM high' }));
    }
  };

  const status = () => {
    const b = data[idx];
    if (!b) return;
    const d = new Date(b.time * 1000).toISOString();
    const ct = curTime() || b.time;
    stat.textContent = trade.hideInfo ? `${chartTimeLabel(ct)} New York time · bar ${idx + 1}/${data.length}` : `${d.slice(0, 10)} · ${chartTimeLabel(ct)} New York time · bar ${idx + 1}/${data.length}`;
  };

  const alpha = (hex, a) => { const h = (hex || '#888888').replace('#', ''); const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
  let volUp, volDn;
  const volColor = (b) => (b.close >= b.open ? volUp : volDn);
  const render = (full) => {
    volUp = alpha(css('--pos-fill'), .22); volDn = alpha(css('--neg-fill'), .22);
    if (full) {
      candles.setData(data.slice(0, idx).concat(data[idx] ? [shown(data[idx], idx)] : []));
      bgS.setData(data.slice(0, idx + 1).map(bgPoint));
      vwapS.setData(opt('o-vwap') ? data.slice(0, idx + 1).map(vwapPoint) : []);
      maSeries.forEach(({ m, s: se }) => se.setData(m.on ? data.slice(0, idx + 1).map((b) => maPoint(b, m)) : []));
      vol.setData(data.slice(0, idx + 1).map((b) => ({ time: b.time, value: b.v, color: volColor(b) })));
    } else {
      const b = shown(data[idx], idx);
      candles.update(b);
      bgS.update(bgPoint(b));
      if (opt('o-vwap') && sub >= last()) vwapS.update(vwapPoint(b));
      if (sub >= last()) maSeries.forEach(({ m, s: se }) => m.on && se.update(maPoint(data[idx], m)));
      vol.update({ time: b.time, value: b.v, color: volColor(b) });
    }
    followView();
    drawMarkers();
    drawRR();
    status();
    setPP(!!timer);
    simUI();
  };

  // Zoom: the chart keeps the width (number of bars) and right margin you set by pinching or dragging,
  // and follows the newest bar with it, like TradingView. A new timeframe or ticker resets it.
  let viewW = null, viewGap = 8, ownMove = false;
  const resetView = () => { viewW = Math.round(390 / +tf / 2) + 18; viewGap = 8; };
  const followView = () => {
    if (viewW == null) resetView();
    ownMove = true;
    chart.timeScale().setVisibleLogicalRange({ from: idx + viewGap - viewW, to: idx + viewGap });
    requestAnimationFrame(() => (ownMove = false));
  };
  const onUserRange = (r) => {
    if (ownMove || !r) return;
    viewW = Math.max(5, r.to - r.from);
    viewGap = Math.max(-viewW + 3, Math.min(viewW, r.to - idx));
  };
  function setPP(on) { const b = slot.querySelector('#pp'); b.innerHTML = on ? IC.pause : IC.play; b.setAttribute('aria-label', on ? 'Pause' : 'Play'); }
  const stop = () => { clearTimeout(timer); timer = null; setPP(false); };
  const play = () => {
    if (atEnd()) return;
    const spd = +slot.querySelector('#spd').value;
    clearTimeout(timer);
    clearTimeout(timer);
    const tick = () => {
      if (atEnd()) { stop(); if (opts.sim) simEnd(); return; }
      advance();
      render(false);
      timer = setTimeout(tick, 1000 / (spd * (last() + 1)));
    };
    timer = setTimeout(tick, 1000 / (spd * (last() + 1)));
    setPP(true);
  };

  const load = async () => {
    stop();
    stat.textContent = 'Loading chart…';
    if (!chart) box.classList.add('skel');
    let res;
    try { res = await fetchBars(trade.symbol, trade.date, tf); }
    catch (e) { stat.innerHTML = `<div class="note">${errorText(e)}</div>`; slot.querySelectorAll('button,select,#blind').forEach((x) => (x.disabled = true)); if (chart) { chart.remove(); chart = null; } box.style.display = 'none'; return; }
    box.style.display = '';
    data = res.bars.map((b) => ({ time: toChartTime(new Date(b.t)), open: b.o, high: b.h, low: b.l, close: b.c, v: b.v }));
    if (!data.length) { stat.textContent = 'Alpaca has no bars for this ticker and day.'; box.style.display = 'none'; return; }
    // Session VWAP from 4:00 each day (typical price × volume).
    let curDay = '', pv = 0, vv = 0;
    for (const b of data) {
      const d = Math.floor(b.time / 86400);
      if (d !== curDay) { curDay = d; pv = 0; vv = 0; }
      pv += ((b.high + b.low + b.close) / 3) * b.v; vv += b.v;
      b.vwap = vv ? pv / vv : null;
    }
    computeMAs();
    {
      const ds = wallToChartTime(trade.date + 'T00:00:00', 'ET');
      levels.open930 = ds + 9.5 * 3600;
      const pm = data.filter((b) => b.time >= ds && b.time < levels.open930);
      levels.pmh = pm.length ? Math.max(...pm.map((b) => b.high)) : null;
      const prev = data.filter((b) => b.time < ds && (b.time % 86400) < 16 * 3600);
      levels.prevClose = prev.length ? prev[prev.length - 1].close : null;
    }
    // Replay starts at 9:30 on the trade day, or 30 minutes before your first fill if that's earlier.
    const dayStart = wallToChartTime(trade.date + 'T00:00:00', 'ET');
    const open930 = dayStart + 9.5 * 3600;
    const firstFill = trade.noFills ? Infinity : Math.min(...fillMarks().map((m) => m.ct));
    const startT = slot.querySelector('#from').value === 'pm' ? dayStart + 4 * 3600 : Math.min(open930, firstFill - 1800);
    startIdx = data.findIndex((b) => b.time >= startT);
    if (startIdx < 0) startIdx = data.length - 1;
    let mins = [];
    if (opts.sim) {
      if (tf === '1') mins = data;
      else {
        stat.textContent = 'Loading 1-minute data to build each candle live…';
        try { mins = (await fetchBars(trade.symbol, trade.date, '1')).bars.map((b) => ({ time: toChartTime(new Date(b.t)), open: b.o, high: b.h, low: b.l, close: b.c, v: b.v })); } catch { mins = []; }
      }
    }
    buildSteps(tf === '1' ? data.map((b) => ({ ...b })) : mins);
    toBar(startIdx);
    viewW = null;
    if (!chart) {
      const c = colors();
      chart = createChart(box, {
        autoSize: true,
        layout: { background: { color: c.bg }, textColor: c.text, attributionLogo: false, fontFamily: 'Inter, sans-serif', fontSize: 11 },
        grid: { vertLines: { color: c.grid }, horzLines: { color: c.grid } },
        crosshair: { mode: CrosshairMode.Normal },
        timeScale: { timeVisible: true, secondsVisible: false, rightOffset: 8, ...(trade.hideInfo ? { tickMarkFormatter: (t) => new Date(t * 1000).toISOString().slice(11, 16) } : {}) },
        localization: trade.hideInfo ? { timeFormatter: (t) => new Date(t * 1000).toISOString().slice(11, 16) } : undefined,
        rightPriceScale: { scaleMargins: { top: 0.08, bottom: 0.25 } },
        // A vertical swipe on the chart scrolls the page; horizontal drag and pinch stay on the chart.
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: true },
      });
      bgS = chart.addSeries(HistogramSeries, { priceScaleId: 'bg', lastValueVisible: false, priceLineVisible: false, base: 0 });
      chart.priceScale('bg').applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
      candles = chart.addSeries(CandlestickSeries, { upColor: c.up, downColor: c.down, borderVisible: false, wickUpColor: c.up, wickDownColor: c.down });
      vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
      chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      vwapS = chart.addSeries(LineSeries, { color: '#FFB547', lineWidth: 1.5, lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, title: 'VWAP' });
      markersApi = createSeriesMarkers(candles, []);
      buildMASeries();
      chart.timeScale().subscribeVisibleLogicalRangeChange(() => requestAnimationFrame(drawRR));
      chart.subscribeClick(onChartTap); chart.subscribeDblClick(onChartTap);
      new ResizeObserver(() => drawRR()).observe(box);
      chart.timeScale().subscribeVisibleLogicalRangeChange(onUserRange);
      box.__range = () => chart.timeScale().getVisibleLogicalRange();
    }
    render(true);
    box.classList.remove('skel');
    if (res.feed === 'iex') stat.textContent += ' · IEX-only volume (partial)';
  };

  slot.querySelector('#tf').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    tf = b.dataset.tf;
    slot.querySelectorAll('#tf button').forEach((x) => x.classList.toggle('on', x === b));
    settings.chartTf = tf; saveSettings();
    load();
  };
  slot.querySelector('#pp').onclick = () => (timer ? stop() : play());
  slot.querySelector('#sf').onclick = () => {
    stop();
    if (atEnd()) return;
    const target = sub >= last() ? idx + 1 : idx;
    while (!atEnd() && !(idx === target && sub >= last())) { advance(); render(false); }
  };
  slot.querySelector('#sb').onclick = () => { stop(); if (idx > 0) { toBar(idx - 1); render(true); } };
  slot.querySelector('#rs').onclick = () => { stop(); toBar(startIdx); render(true); };
  slot.querySelector('#all').onclick = () => {
    stop(); toBar(data.length - 1); render(true);
    const dayStart = wallToChartTime(trade.date + 'T04:00:00', 'ET');
    const from = Math.max(0, data.findIndex((b) => b.time >= dayStart));
    chart.timeScale().setVisibleLogicalRange({ from, to: data.length + 4 });
  };
  slot.querySelector('#spd').onchange = () => { if (timer) play(); };
  if (opts.sim) {
    // No going back in time during a simulation.
    ['sb', 'rs', 'all'].forEach((id) => (slot.querySelector('#' + id).style.display = 'none'));
    slot.querySelector('#spd').insertAdjacentHTML('afterbegin', '<option value="0.2">Slow · 1 bar / 5 s</option>');
    const qty = () => Math.max(1, parseInt(slot.querySelector('#sim-qty').value, 10) || 100);
    slot.querySelector('#sim-qty').onchange = () => { settings.simQty = qty(); saveSettings(); };
    const go = (side, q) => { if (data[idx] && q > 0) simFill(side, q); drawMarkers(); };
    slot.querySelector('#sim-buy').onclick = () => go('buy', qty());
    slot.querySelector('#sim-sell').onclick = () => go('sell', Math.min(qty(), Math.max(0, sim.pos)));
    slot.querySelector('#sim-short').onclick = () => go('sell', qty());
    slot.querySelector('#sim-cover').onclick = () => go('buy', Math.min(qty(), Math.max(0, -sim.pos)));
    slot.querySelector('#sim-flat').onclick = () => { if (sim.pos) go(sim.pos < 0 ? 'buy' : 'sell', Math.abs(sim.pos)); };
    slot.querySelector('#sim-stop').onchange = (e) => { const v = parseFloat(e.target.value.replace(',', '.')); if (sim.pos) sim.stop = v > 0 ? v : null; simUI(); };
    slot.querySelector('#sim-end').onclick = simEnd;
  }
  slot.querySelector('#from').onchange = () => { stop(); load(); };
  const paintInds = () => {
    const chip = (id, label, on, color, extra = '') => `<button class="ind${on ? ' on' : ''}" data-i="${id}" aria-pressed="${on}"${extra}>${color ? `<i style="background:${color}"></i>` : ''}${label}</button>`;
    slot.querySelector('#inds').innerHTML =
      chip('rr', 'R/R', rr.on, '', rr.on ? ' style="box-shadow:inset 0 0 0 1px var(--accent);color:var(--accent-text)"' : '') + '<span class="ind-sep"></span>' +
      chip('o-vwap', 'VWAP', opt('o-vwap'), '#FFB547') +
      settings.chMAs.map((m, i) => chip('ma' + i, `${m.t.toUpperCase()} ${m.p}`, m.on, maColor(i))).join('') +
      chip('o-lvl', 'Levels', opt('o-lvl'), '#B39DFF') +
      chip('o-ext', 'Ext. hours', opt('o-ext'), '') + '<span class="ind-sep"></span>' +
      `<button class="ind add" data-i="add" aria-expanded="${!slot.querySelector('#ind-panel').hidden}">+ Indicator</button>`;
    slot.querySelector('#ma-list').innerHTML = settings.chMAs.map((m, i) => `<span class="ind on"><i style="background:${maColor(i)}"></i>${m.t.toUpperCase()} ${m.p}<button class="x" data-rm="${i}" aria-label="Remove ${m.t.toUpperCase()} ${m.p}">×</button></span>`).join('');
  };
  const redraw = () => { if (chart && data.length) { computeMAs(); render(true); } };
  slot.querySelector('#inds').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const id = b.dataset.i;
    if (id === 'add') { const p = slot.querySelector('#ind-panel'); p.hidden = !p.hidden; }
    else if (id === 'rr') { rr.on = !rr.on; if (!rr.on) { rr.entry = rr.stop = null; } drawRR(); }
    else if (id.startsWith('ma')) { const m = settings.chMAs[+id.slice(2)]; m.on = !m.on; saveSettings(); redraw(); }
    else { settings[OPT_KEY[id]] = !opt(id); saveSettings(); redraw(); }
    paintInds();
  };
  slot.querySelector('#ma-add').onclick = () => {
    const t = slot.querySelector('#ma-t').value, p = Math.min(500, Math.max(2, parseInt(slot.querySelector('#ma-p').value, 10) || 0));
    if (!settings.chMAs.some((m) => m.t === t && m.p === p)) settings.chMAs.push({ t, p, on: true });
    else settings.chMAs.find((m) => m.t === t && m.p === p).on = true;
    saveSettings(); buildMASeries(); redraw(); paintInds();
  };
  slot.querySelector('#ma-list').onclick = (e) => {
    const b = e.target.closest('[data-rm]'); if (!b) return;
    settings.chMAs.splice(+b.dataset.rm, 1); saveSettings(); buildMASeries(); redraw(); paintInds();
  };
  // ---- R/R tool drawing (an overlay on top of the chart, kept in step with zoom and scroll)
  function onChartTap(param) {
    if (!rr.on || !param.point || !candles) return;
    const price = candles.coordinateToPrice(param.point.y);
    const logical = chart.timeScale().coordinateToLogical(param.point.x);
    if (price == null || logical == null) return;
    if (rr.entry == null || rr.stop != null) { rr.entry = price; rr.stop = null; rr.t0 = logical; }
    else if (Math.abs(price - rr.entry) > 1e-6) rr.stop = price;
    drawRR();
  }
  function drawRR() {
    const layer = slot.querySelector('#rr-layer'), panel = slot.querySelector('#rr-panel');
    if (!layer) return;
    layer.innerHTML = '';
    const fmt = (v) => v.toFixed(v < 1 ? 4 : 2);
    if (!rr.on) { panel.hidden = true; return; }
    panel.hidden = false;
    const ratios = [1, 1.5, 2, 3].map((r) => `<button class="ind${rr.ratio === r ? ' on' : ''}" data-r="${r}">1:${r}</button>`).join('');
    if (rr.entry == null) { panel.innerHTML = `<span class="small muted">Tap the chart at your entry price.</span>`; return; }
    if (rr.stop == null) { panel.innerHTML = `<span class="small muted">Entry ${fmt(rr.entry)}. Now tap your stop.</span>`; }
    else {
      const risk = Math.abs(rr.entry - rr.stop), long = rr.stop < rr.entry, target = rr.entry + (long ? 1 : -1) * risk * rr.ratio;
      const qty = opts.sim ? Math.max(1, parseInt(slot.querySelector('#sim-qty')?.value, 10) || 100) : (trade.qty || 100);
      panel.innerHTML = `<div class="row between" style="gap:8px;flex-wrap:wrap"><span class="small"><b>${long ? 'Long' : 'Short'}</b> · entry ${fmt(rr.entry)} · stop ${fmt(rr.stop)} · target ${fmt(target)}</span><span class="small muted">risk ${(risk / rr.entry * 100).toFixed(1)}% · $${(risk * qty).toFixed(2)} on ${qty} sh</span></div>
        <div class="row" style="gap:6px;margin-top:8px;flex-wrap:wrap">${ratios}<button class="ind add" data-r="clear">Clear</button>${opts.sim ? '<button class="ind add" data-r="use">Use as sim stop</button>' : ''}</div>`;
      if (chart) {
        const x0 = chart.timeScale().logicalToCoordinate(rr.t0) ?? 0;
        const w = Math.max(60, box.clientWidth - 64 - x0);
        const y = (p) => candles.priceToCoordinate(p);
        const zone = (a, b, cls, label) => {
          const ya = y(a), yb = y(b); if (ya == null || yb == null) return;
          const top = Math.min(ya, yb), h = Math.abs(ya - yb);
          layer.insertAdjacentHTML('beforeend', `<div class="rr-zone ${cls}" style="left:${x0}px;top:${top}px;width:${w}px;height:${h}px"><span>${label}</span></div>`);
        };
        zone(rr.entry, target, 'p', `${rr.ratio}R · ${fmt(target)}`);
        zone(rr.entry, rr.stop, 'n', `1R · ${fmt(rr.stop)}`);
        const ye = y(rr.entry); if (ye != null) layer.insertAdjacentHTML('beforeend', `<div class="rr-entry" style="left:${x0}px;top:${ye}px;width:${w}px"></div>`);
      }
    }
    if (rr.stop == null && chart) {
      const x0 = chart.timeScale().logicalToCoordinate(rr.t0) ?? 0, ye = candles.priceToCoordinate(rr.entry);
      if (ye != null) layer.insertAdjacentHTML('beforeend', `<div class="rr-entry" style="left:${x0}px;top:${ye}px;width:${Math.max(60, box.clientWidth - 64 - x0)}px"></div>`);
    }
  }
  slot.querySelector('#rr-panel').onclick = (e) => {
    const b = e.target.closest('[data-r]'); if (!b) return;
    const r = b.dataset.r;
    if (r === 'clear') { rr.entry = rr.stop = null; }
    else if (r === 'use') { const st = slot.querySelector('#sim-stop'); if (st && rr.stop != null) { st.value = rr.stop.toFixed(rr.stop < 1 ? 4 : 2); st.dispatchEvent(new Event('change')); } }
    else { rr.ratio = +r; settings.rrRatio = rr.ratio; saveSettings(); }
    drawRR();
  };
  paintInds();
  if (slot.querySelector('#blind')) slot.querySelector('#blind').onchange = drawMarkers;
  load();
}

// Download and cache bars for many trades (for offline use while travelling).
export async function prefetchAll(trades, tf, onProgress) {
  const days = [...new Map(trades.map((t) => [`${t.symbol}|${t.date}`, t])).values()];
  let done = 0, failed = 0, cached = 0;
  for (const t of days) {
    const have = await S.get(`bars:${t.symbol}:${t.date}:${tf}`);
    if (have) cached++;
    else {
      try { await fetchBars(t.symbol, t.date, tf); } catch (e) { failed++; if (e.message === 'nokey' || e.status === 401 || e.status === 403) { onProgress({ done, total: days.length, failed, cached, error: errorText(e) }); return; } }
      await new Promise((r) => setTimeout(r, 350));
    }
    done++;
    onProgress({ done, total: days.length, failed, cached });
  }
}

// Daily bars for a ticker (used by the pattern hunt to find big-move days).
export async function fetchDaily(symbol, fromDate) {
  const keys = await getKeys();
  if (!keys) throw new Error('nokey');
  if (!navigator.onLine) throw new Error('offline');
  const get = async (feed) => {
    const url = `https://data.alpaca.markets/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=1Day&start=${fromDate}T00:00:00Z&limit=10000&adjustment=split&feed=${feed}&sort=asc`;
    const r = await fetch(url, { headers: { 'APCA-API-KEY-ID': keys.id, 'APCA-API-SECRET-KEY': keys.secret } });
    if (!r.ok) { const e = new Error('http'); e.status = r.status; throw e; }
    return ((await r.json()).bars || []).map((b) => ({ d: b.t.slice(0, 10), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v }));
  };
  try { return await get('sip'); } catch (e) { if (e.status === 403 || e.status === 422) return get('iex'); throw e; }
}
// Today's top gainers and losers (Alpaca screener).
export async function fetchMovers(top = 30) {
  const keys = await getKeys();
  if (!keys) throw new Error('nokey');
  const r = await fetch(`https://data.alpaca.markets/v1beta1/screener/stocks/movers?top=${top}`, { headers: { 'APCA-API-KEY-ID': keys.id, 'APCA-API-SECRET-KEY': keys.secret } });
  if (!r.ok) { const e = new Error('http'); e.status = r.status; throw e; }
  const j = await r.json();
  return { asOf: new Date(j.last_updated || Date.now()).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), gainers: j.gainers || [], losers: j.losers || [] };
}
export { errorText };
