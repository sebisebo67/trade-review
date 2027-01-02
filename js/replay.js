// In-app chart of the trade day with bar-by-bar replay.
// Data: Alpaca Market Data API (free account), cached on the device for offline use.
import * as I from './indicators.js';
import { RR_ICON, OPT_KEY, indChips, indicatorPanel, fmtP, placeRR, flipRR, ratioRR, rrPickHtml, rrSumHtml, positionLayer, freeMove, sessionZones } from './tools.js';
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

const alpha = (hex, a) => { const h = (hex || '#888888').replace('#', ''); const n = parseInt(h.length === 3 ? h.replace(/./g, '$&$&') : h, 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; };
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();

const IC = {
  play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><rect x="7" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/><rect x="13.6" y="5.5" width="3.4" height="13" rx="1" fill="currentColor"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6.5L9 12l5.5 5.5"/></svg>',
  fwd: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6.5L15 12l-5.5 5.5"/></svg>',
  restart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 6v12M17.5 6.5L12 12l5.5 5.5"/></svg>',
  end: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M17 6v12M6.5 6.5L12 12l-5.5 5.5"/></svg>',
  full: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 5h5v5M19 5l-5.5 5.5M10 19H5v-5M5 19l5.5-5.5"/></svg>',
  shrink: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18.5 10.5h-5v-5M13.5 10.5L19 5M5.5 13.5h5v5M10.5 13.5L5 19"/></svg>',
  tools: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h9M19 8h1M4 16h1M11 16h9"/><circle cx="16" cy="8" r="2.6"/><circle cx="8" cy="16" r="2.6"/></svg>',
};
// iPhone has no full-screen API for web pages. iPad has one, but there a finger dragging the chart down leaves full screen,
// so both keep the page's own layer: added to the home screen, the app has no browser bars anyway.
export const canHideBrowser = () => !!document.fullscreenEnabled && !('standalone' in navigator && navigator.maxTouchPoints > 0);
export async function mountReplay(slot, trade, tag, settings, saveSettings, opts = {}) {
  let tf = settings.chartTf || '5';
  const tz = settings.tz || 'ET';
  slot.innerHTML = `
    <div class="spacer"></div>
    <div class="row between tf-row" style="flex-wrap:wrap;gap:8px">
      <div class="seg" id="tf">${Object.keys(TF).map((k) => `<button data-tf="${k}" class="${k === tf ? 'on' : ''}">${k}m</button>`).join('')}</div>
      ${trade.noFills ? '<span class="tf-blind"></span>' : '<label class="small muted row tf-blind" style="gap:6px"><input type="checkbox" id="blind" style="min-height:auto;width:auto"> Hide my trades</label>'}
      <button class="fs-btn" id="fs" aria-label="Full screen" title="Full screen">${IC.full}</button>
    </div>
    <div class="ind-bar" id="inds" role="group" aria-label="Indicators and tools"></div>
    <div class="ind-panel" id="ind-panel" hidden></div>
    <div class="spacer"></div>
    <div class="chart-wrap"><div id="lw" style="height:calc(380px + var(--osc, 0px));border-radius:14px;overflow:hidden"></div><div id="rr-layer" class="rr-layer"></div></div>
    <div class="rr-panel" id="rr-panel" hidden></div>
    <div class="ctl-bar">
      <div class="ctl-pill">
        <button class="ctl fs-only" id="fs-tools">${IC.tools}</button>
        <button class="ctl" id="rs" aria-label="Restart replay">${IC.restart}</button>
        <button class="ctl" id="sb" aria-label="Back one bar" title="Back one bar (←)">${IC.back}</button>
        <button class="ctl play" id="pp" aria-label="Play" title="Play or pause (Space)">${IC.play}</button>
        <button class="ctl" id="sf" aria-label="Forward one bar" title="Forward one bar (→)">${IC.fwd}</button>
        <button class="ctl" id="all" aria-label="Show whole day">${IC.end}</button>
        <button class="ctl fs-only" id="fs-exit" aria-label="Exit full screen" title="Exit full screen (Esc)">${IC.shrink}</button>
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
  let chart, candles, vol, vwapS, zones, markersApi, lines = [], lvlLines = [], data = [], idx = 0, timer = null, startIdx = 0;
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
  const opt = (id) => settings[OPT_KEY[id]] !== false;
  // Indicators the trader picked (kept in settings, so they follow every chart).
  const inds = () => I.migrate(settings);
  inds();
  let indVals = new Map(), indSeries = [], oscPanes = 0;
  const computeInds = () => { indVals = new Map(inds().map((ind) => [ind.id, I.compute(ind, data)])); };
  const indPoint = (o, vals, i) => {
    const v = vals?.[o.key]?.[i], t = data[i].time;
    if (v == null) return { time: t };
    return o.kind === 'hist' ? { time: t, value: v, color: v >= 0 ? alpha(css('--pos-fill'), .5) : alpha(css('--neg-fill'), .5) } : { time: t, value: v };
  };
  const buildIndSeries = () => {
    if (!chart) return;
    indSeries.forEach((x) => chart.removeSeries(x.s));
    indSeries = [];
    let pane = 0;
    for (const ind of inds()) {
      if (!ind.on) continue;
      const osc = I.TYPES[ind.type].pane === 'osc';
      const at = osc ? ++pane : 0;
      for (const o of I.outputs(ind, alpha)) {
        const common = { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false };
        const se = o.kind === 'hist'
          ? chart.addSeries(HistogramSeries, { ...common }, at)
          : chart.addSeries(LineSeries, { ...common, color: o.color, lineWidth: o.width, lineStyle: o.dashed ? LineStyle.Dashed : LineStyle.Solid }, at);
        for (const lv of o.levels || []) se.createPriceLine({ price: lv, color: css('--axis') || '#888', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false });
        indSeries.push({ ind, o, s: se });
      }
    }
    const panes = chart.panes();
    for (let k = panes.length - 1; k > pane; k--) chart.removePane(k);
    oscPanes = pane;
    sizePanes();
  };
  // Oscillator panes are 92 px tall; in full screen on a short screen they shrink so the candles keep most of the room.
  const sizePanes = () => {
    if (!chart) return;
    const h = fs ? Math.max(44, Math.min(92, Math.round(box.clientHeight * 0.2))) : 92;
    chart.panes().forEach((pn, k) => { if (k > 0) pn.setHeight(h); });
    box.parentElement.style.setProperty('--osc', oscPanes * (h + 4) + 'px');
  };
  const paintIndData = (full) => {
    for (const x of indSeries) {
      const vals = indVals.get(x.ind.id);
      if (full) x.s.setData(data.slice(0, idx + 1).map((_, i) => indPoint(x.o, vals, i)));
      else if (sub >= last()) x.s.update(indPoint(x.o, vals, idx));
    }
  };
  // Long / short position tool: entry, stop and target lines you drag with a finger, like TradingView.
  // plan: the tool edits the stop and target of the trade under review (opts.onPlan saves them). The entry is the real one.
  const rr = { on: false, side: null, entry: null, stop: null, target: null, t0: null, plan: false };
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
    const wasFs = fs;
    setFs(false);
    if (opts.onSimEnd) opts.onSimEnd(summary, slot.querySelector('#sim-sum'));
    if (wasFs) requestAnimationFrame(() => slot.querySelector('#sim').scrollIntoView({ block: 'start' }));
  };
  const vwapPoint = (b) => (b.vwap != null ? { time: b.time, value: b.vwap } : { time: b.time });

  // ---- full screen: a fixed layer over the window, with the chart alone and one floating bar of controls.
  // The tools button brings back the other controls around the chart. Where it can, the browser itself hides too (canHideBrowser).
  let fs = false, pageY = 0, free = null, idleT = null;
  const setBare = (bare) => {
    slot.classList.toggle('fs-bare', bare);
    const b = slot.querySelector('#fs-tools');
    b.classList.toggle('on', !bare);
    b.title = bare ? 'Show the tools' : 'Chart only';
    b.setAttribute('aria-label', b.title);
    wake();
  };
  // The floating bar fades when nothing moves, and comes back with the mouse or a touch.
  const wake = () => {
    clearTimeout(idleT);
    slot.classList.remove('fs-idle');
    if (fs) idleT = setTimeout(() => slot.classList.add('fs-idle'), 2500);
  };
  const setFs = (on) => {
    if (on === fs) return;
    fs = on;
    if (on) pageY = window.scrollY;
    if (on) slot.closest('.enter')?.classList.remove('enter'); // its finished animation would trap the layer under the tab bar
    slot.classList.toggle('chart-fs', on);
    setBare(on && !opts.sim); // the simulator needs its order buttons
    for (const t of ['pointermove', 'pointerdown']) slot[on ? 'addEventListener' : 'removeEventListener'](t, wake, { capture: true });
    const b = slot.querySelector('#fs');
    if (!on) window.scrollTo(0, pageY); // the page got shorter while the chart was out of it
    b.innerHTML = on ? IC.shrink : IC.full;
    b.setAttribute('aria-label', on ? 'Exit full screen' : 'Full screen');
    b.title = on ? 'Exit full screen (Esc)' : 'Full screen';
    // Nothing to scroll behind the chart in full screen, so a finger can drag it in every direction.
    if (chart) chart.applyOptions({ handleScroll: { vertTouchDrag: on } });
    if (on) {
      document.addEventListener('keydown', onFsKey);
      document.addEventListener('fullscreenchange', onFsChange);
      if (canHideBrowser()) document.documentElement.requestFullscreen().catch(() => {});
    } else {
      document.removeEventListener('keydown', onFsKey);
      document.removeEventListener('fullscreenchange', onFsChange);
      if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    }
  };
  const onFsChange = () => { if (!document.fullscreenElement) setFs(false); };
  const onFsKey = (e) => {
    if (e.key === 'Escape') { setFs(false); return; }
    if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    playKey(e);
  };
  const playKey = (e) => {
    const id = { ' ': 'pp', ArrowRight: 'sf', ArrowLeft: opts.sim ? null : 'sb' }[e.key]; // no going back in the simulator
    const b = id && slot.querySelector('#' + id);
    if (!b) return;
    e.preventDefault();
    document.activeElement?.blur();
    b.click();
  };
  // Same keys on the page itself. A focused button or link outside the chart keeps its own Space.
  const onPageKey = (e) => {
    if (!slot.isConnected) { document.removeEventListener('keydown', onPageKey); return; }
    if (fs || !chart || e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || document.querySelector('.sheet, #intro:not(.done)')) return;
    if (e.key === ' ' && e.target !== document.body && !slot.contains(e.target)) return;
    playKey(e);
  };
  document.addEventListener('keydown', onPageKey);

  const cleanup = () => { setFs(false); document.removeEventListener('keydown', onPageKey); clearTimeout(timer); timer = null; free?.destroy(); if (chart) { chart.remove(); chart = null; } };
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
      if (!rr.plan) { // while they are being placed, the handles show them
        add(+tag?.stop, css('--neg-fill'), 'stop');
        add(+tag?.target, css('--pos-fill'), 'target');
      }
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

  let volUp, volDn;
  const volColor = (b) => (b.close >= b.open ? volUp : volDn);
  const render = (full) => {
    volUp = alpha(css('--pos-fill'), .22); volDn = alpha(css('--neg-fill'), .22);
    if (full) {
      candles.setData(data.slice(0, idx).concat(data[idx] ? [shown(data[idx], idx)] : []));
      paintIndData(true);
      vol.setData(data.slice(0, idx + 1).map((b) => ({ time: b.time, value: b.v, color: volColor(b) })));
    } else {
      const b = shown(data[idx], idx);
      candles.update(b);
      paintIndData(false);
      vol.update({ time: b.time, value: b.v, color: volColor(b) });
    }
    zones.set(data, idx + 1, opt('o-ext'));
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
    catch (e) { setFs(false); stat.innerHTML = `<div class="note">${errorText(e)}</div>`; slot.querySelectorAll('button,select,#blind').forEach((x) => (x.disabled = true)); if (chart) { chart.remove(); chart = null; } box.style.display = 'none'; return; }
    box.style.display = '';
    data = res.bars.map((b) => ({ time: toChartTime(new Date(b.t)), open: b.o, high: b.h, low: b.l, close: b.c, v: b.v }));
    if (!data.length) { setFs(false); stat.textContent = 'Alpaca has no bars for this ticker and day.'; box.style.display = 'none'; return; }
    // Session VWAP from 4:00 each day (typical price × volume).
    let curDay = '', pv = 0, vv = 0;
    for (const b of data) {
      const d = Math.floor(b.time / 86400);
      if (d !== curDay) { curDay = d; pv = 0; vv = 0; }
      pv += ((b.high + b.low + b.close) / 3) * b.v; vv += b.v;
      b.vwap = vv ? pv / vv : null;
    }
    computeInds();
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
    free?.auto();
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
        handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: fs },
        handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: true },
      });
      candles = chart.addSeries(CandlestickSeries, { upColor: c.up, downColor: c.down, borderVisible: false, wickUpColor: c.up, wickDownColor: c.down });
      zones = sessionZones(chart, candles);
      vol = chart.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
      chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.8, bottom: 0 } });
      markersApi = createSeriesMarkers(candles, []);
      buildIndSeries();
      chart.timeScale().subscribeVisibleLogicalRangeChange(() => requestAnimationFrame(drawRR));
      new ResizeObserver(() => { sizePanes(); requestAnimationFrame(drawRR); }).observe(box);
      chart.timeScale().subscribeVisibleLogicalRangeChange(onUserRange);
      // On the page itself a finger's up or down swipe scrolls the page, so there it takes a mouse; in full screen anything goes.
      free ||= freeMove(box, () => ({ chart, candles }), { canDrag: (e) => fs || e.pointerType === 'mouse', onMove: () => drawRR() });
      box.__range = () => chart.timeScale().getVisibleLogicalRange();
      // The price axis: a vertical drag there rescales prices (like TradingView) instead of scrolling the page.
      const onAxis = (x) => x > box.getBoundingClientRect().right - (chart.priceScale('right').width() || 56) - 4;
      let axisTouch = false;
      box.addEventListener('touchstart', (e) => {
        axisTouch = e.touches.length === 1 && onAxis(e.touches[0].clientX);
        chart.applyOptions({ handleScroll: { vertTouchDrag: axisTouch || fs } });
      }, { capture: true, passive: true });
      const axisEnd = () => { if (axisTouch) { axisTouch = false; chart.applyOptions({ handleScroll: { vertTouchDrag: fs } }); requestAnimationFrame(drawRR); } };
      box.addEventListener('touchend', axisEnd, { capture: true, passive: true });
      box.addEventListener('touchcancel', axisEnd, { capture: true, passive: true });
      box.addEventListener('touchmove', (e) => { if (axisTouch) { if (e.cancelable) e.preventDefault(); requestAnimationFrame(drawRR); } }, { capture: true, passive: false });
      box.addEventListener('pointermove', (e) => { if (e.buttons && onAxis(e.clientX)) requestAnimationFrame(drawRR); });
    }
    if (rr.plan) showEntry(); // new timeframe: the entry sits on another bar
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
  slot.querySelector('#fs').onclick = () => setFs(!fs);
  slot.querySelector('#fs-exit').onclick = () => setFs(false);
  slot.querySelector('#fs-tools').onclick = () => setBare(!slot.classList.contains('fs-bare'));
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
  const rebuild = () => { if (chart && data.length) { computeInds(); buildIndSeries(); render(true); } };
  const indPanel = indicatorPanel(slot.querySelector('#ind-panel'), settings, { onChange: () => { saveSettings(); rebuild(); }, repaint: () => paintInds() });
  const paintInds = () => {
    slot.querySelector('#inds').innerHTML =
      (opts.onPlan ? `<button class="ind${rr.plan ? ' on rr-on' : ''}" data-i="plan" aria-pressed="${rr.plan}">${RR_ICON}My stop</button>` : '') +
      `<button class="ind${rr.on && !rr.plan ? ' on rr-on' : ''}" data-i="rr" aria-pressed="${rr.on && !rr.plan}">${RR_ICON}Long / Short</button><span class="ind-sep"></span>` +
      indChips(settings, !slot.querySelector('#ind-panel').hidden);
    indPanel.paint();
  };
  slot.querySelector('#inds').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const id = b.dataset.i;
    if (id === 'edit') indPanel.toggle();
    else if (id === 'plan') { if (rr.plan) closePlan(); else openPlan(); }
    else if (id === 'rr') { if (rr.plan) closePlan(); rr.on = !rr.on; if (!rr.on) rr.side = null; fitRR(); drawRR(); }
    else if (id.startsWith('x')) { const ind = indPanel.find(id.slice(1)); ind.on = !ind.on; saveSettings(); rebuild(); }
    else { settings[OPT_KEY[id]] = !opt(id); saveSettings(); if (chart && data.length) render(true); }
    paintInds();
  };
  // ---- Long / short position tool
  const place = (side) => {
    const px = curPrice() || data[idx]?.close; if (!px) return;
    free?.auto();
    placeRR(rr, side, px, data.slice(Math.max(0, idx - 12), idx + 1), candles);
    rr.t0 = Math.max(0, idx - 2);
    fitRR();
    drawRR();
  };
  // ---- Stop and target of the trade under review
  // Go to the entry bar, so the stop is placed on what the chart showed at that moment.
  const showEntry = () => {
    const bt = fillMarks()[0].bt;
    let i = data.length - 1;
    while (i > 0 && data[i].time > bt) i--;
    rr.t0 = i;
    toBar(i);
  };
  // Keep the entry, stop and target in the visible price range.
  const fitRR = () => {
    if (!candles) return;
    if (rr.on && rr.side) { // not while dragging: the scale would run away from the finger
      const p = [rr.entry, rr.stop, rr.target].filter((v) => v != null);
      rr.fit = { lo: Math.min(...p), hi: Math.max(...p) };
    }
    candles.applyOptions({ autoscaleInfoProvider: (original) => {
      const info = original();
      if (!rr.on || !rr.side || !info?.priceRange) return info;
      const { minValue, maxValue } = info.priceRange;
      return { ...info, priceRange: { minValue: Math.min(minValue, rr.fit.lo), maxValue: Math.max(maxValue, rr.fit.hi) } };
    } });
    requestAnimationFrame(drawRR);
  };
  const openPlan = () => {
    if (!chart || !data.length) return false;
    stop();
    const dir = trade.side === 'long' ? 1 : -1, entry = trade.entryPrice;
    Object.assign(rr, { on: true, plan: true, side: trade.side, entry });
    free?.auto();
    showEntry();
    const saved = (v, sign) => (+v > 0 && (+v - entry) * sign > 0 ? +v : null);
    const near = data.slice(Math.max(0, idx - 12), idx + 1);
    const level = dir > 0 ? Math.min(...near.map((b) => b.low)) : Math.max(...near.map((b) => b.high));
    rr.stop = saved(tag?.stop, -dir) ?? entry - dir * Math.max((entry - level) * dir, entry * 0.01);
    rr.target = saved(tag?.target, dir);
    fitRR();
    render(true);
    paintInds();
    return true;
  };
  const closePlan = () => {
    Object.assign(rr, { on: false, plan: false, side: null, target: null });
    fitRR();
    drawRR(); drawMarkers(); paintInds();
  };
  if (opts.onPlan) {
    slot.openPlan = openPlan;
    slot.refreshPlan = () => { if (chart && data.length) drawMarkers(); };
  }
  const rrLayer = positionLayer(slot.querySelector('#rr-layer'), rr, () => ({ chart, candles, box }), { redraw: () => drawRR(), onDrop: () => fitRR() });
  function drawRR() {
    const layer = slot.querySelector('#rr-layer'), panel = slot.querySelector('#rr-panel');
    if (!layer) return;
    if (!rr.on) { panel.hidden = true; rrLayer.clear(); return; }
    panel.hidden = false;
    if (!rr.side) {
      rrLayer.clear();
      panel.innerHTML = rrPickHtml('Placed at the current price. Then drag the entry, stop and target handles.');
      return;
    }
    const hasT = rr.target != null;
    if (rr.plan) { rr.stop = +fmtP(rr.stop); if (hasT) rr.target = +fmtP(rr.target); } // show exactly what will be saved
    const risk = Math.abs(rr.entry - rr.stop), reward = hasT ? Math.abs(rr.target - rr.entry) : 0, ratio = risk ? reward / risk : 0;
    const qty = opts.sim ? Math.max(1, parseInt(slot.querySelector('#sim-qty')?.value, 10) || 100) : (trade.qty || 100);
    if (rr.plan) {
      const res = !trade.open && risk ? trade.pnl / (risk * qty) : null;
      panel.innerHTML = `<div class="rr-sum"><div><div class="k">Risk · ${qty} sh</div><div class="v neg">−$${(risk * qty).toFixed(2)}</div></div>
          <div><div class="k">Result</div><div class="v ${res > 0 ? 'pos' : res < 0 ? 'neg' : ''}">${res == null ? '–' : (res < 0 ? '−' : res > 0 ? '+' : '') + Math.abs(res).toFixed(2) + 'R'}</div></div>
          <div><div class="k">Planned R:R</div><div class="v">${hasT ? '1 : ' + ratio.toFixed(2) : '–'}</div></div></div>
        <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap"><span class="small muted">Target</span>${[1, 2, 3].map((r) => `<button class="ind" data-r="${r}">1:${r}</button>`).join('')}<button class="ind${hasT ? '' : ' on'}" data-r="notarget" aria-pressed="${!hasT}">None</button></div>
        <div class="row" style="gap:8px;margin-top:12px"><button class="primary" style="flex:1" data-r="save">Save on this trade</button><button class="secondary" data-r="cancel">Cancel</button></div>`;
    } else panel.innerHTML = rrSumHtml(rr, qty, opts.sim ? '<button class="ind add" data-r="use">Use stop in sim</button>' : '');
    if (!chart) return;
    rrLayer.draw();
  }
  slot.querySelector('#rr-panel').onclick = (e) => {
    const b = e.target.closest('[data-r]'); if (!b) return;
    const r = b.dataset.r;
    if (r === 'long' || r === 'short') place(r);
    else if (r === 'clear') { rr.side = null; }
    else if (r === 'cancel') closePlan();
    else if (r === 'save') { const v = [fmtP(rr.stop), rr.target == null ? '' : fmtP(rr.target)]; closePlan(); opts.onPlan(...v); }
    else if (r === 'notarget') { rr.target = null; }
    else if (r === 'flip') flipRR(rr);
    else if (r === 'use') { const st = slot.querySelector('#sim-stop'); if (st) { st.value = fmtP(rr.stop); st.dispatchEvent(new Event('change')); } }
    else ratioRR(rr, +r);
    fitRR();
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
export { errorText, toChartTime, wallToChartTime, chartTimeLabel, css, alpha };
