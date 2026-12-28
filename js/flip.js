// Flip through full-day charts one at a time, to train the eye on a pattern. No replay, no simulation.
import * as I from './indicators.js';
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, createSeriesMarkers, LineStyle, CrosshairMode } from '../vendor/lightweight-charts.mjs';
import { RR_ICON, OPT_KEY, indChips, indicatorPanel, placeRR, flipRR, ratioRR, rrPickHtml, rrSumHtml, positionLayer, freeMove } from './tools.js';
import { fetchBars, errorText, toChartTime, wallToChartTime, chartTimeLabel, css, alpha } from './replay.js';

const TF = 5; // minutes per bar: a whole day (4:00 to 20:00) stays readable on a phone
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6.5L9 12l5.5 5.5"/></svg>';
const FWD = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6.5L15 12l-5.5 5.5"/></svg>';
const FULL = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 5h5v5M19 5l-5.5 5.5M10 19H5v-5M5 19l5.5-5.5"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';

// Merge 1-minute bars into 5-minute ones.
export function toFive(bars) {
  const out = [];
  for (const b of bars) {
    const slot = Math.floor(Date.parse(b.t) / (TF * 60e3)) * TF * 60e3;
    const cur = out[out.length - 1];
    if (cur && cur.slot === slot) { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; cur.v += b.v; }
    else out.push({ slot, t: new Date(slot).toISOString(), o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
  }
  return out;
}

// Offline, charts may only have been saved with 1 or 2-minute bars: use those rather than nothing.
async function loadBars(symbol, date) {
  try { return (await fetchBars(symbol, date, '5')).bars; }
  catch (err) {
    if (err.message !== 'offline') throw err;
    try { return toFive((await fetchBars(symbol, date, '1')).bars); } catch {}
    try { return (await fetchBars(symbol, date, '2')).bars; } catch {}
    throw err;
  }
}

let teardown = null;

// items: charts to flip through. view(item) gives { symbol, head, note, link, canMark, marks: [{ time, tz, text, side }] }.
// opts: { index, closeHref, title, filterHtml, settings, saveSettings, onIndex(item), onFilter(value), onMark(item, 'HH:MM' or '') }
export function mountFlip(host, items, view, opts) {
  teardown?.();
  const { settings } = opts;
  let index = opts.index, placing = false;
  const slides = new Map(); // index -> { el, chart, ... }: the current chart and its two neighbours
  const marksOn = () => settings.flipMarks !== false;
  const quiet = { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false };
  // The position is a sketch: never saved, never in the statistics, gone when the chart changes.
  const rr = { on: false, side: null, entry: null, stop: null, target: null, t0: 0 };

  host.innerHTML = `<div class="flip" role="region" aria-label="Flip through charts">
    <div class="flip-top"><a class="icon-btn" href="${opts.closeHref}" aria-label="Close">${CLOSE}</a><b class="flip-title">${opts.title}</b><span class="flip-n" id="flip-n" aria-live="polite"></span><button class="icon-btn" id="flip-fs" aria-label="Hide the browser" title="Hide the browser">${FULL}</button></div>
    ${opts.filterHtml || ''}
    <div class="flip-stage" id="flip-stage"><div class="flip-track" id="flip-track"></div><div class="ind-panel" id="flip-inds" hidden></div></div>
    <div class="rr-panel" id="flip-rr" hidden></div>
    <div class="flip-hint small" id="flip-hint" hidden><span>Tap the bar where the pattern forms</span><button class="link-btn" id="flip-unmark">Remove mark</button></div>
    <div class="flip-bar">
      <div class="ind-bar" id="flip-tools" role="group" aria-label="Indicators and tools"></div>
      <button class="ctl" id="flip-prev" aria-label="Previous chart">${BACK}</button>
      <div class="flip-mid"><button class="ind" id="flip-marks">Marks</button><button class="ind" id="flip-place"></button><a class="ind" id="flip-open">Replay ›</a></div>
      <button class="ctl" id="flip-next" aria-label="Next chart">${FWD}</button>
    </div>
  </div>`;
  const $ = (id) => host.querySelector('#' + id);
  const stage = $('flip-stage'), track = $('flip-track');

  const drawMarks = (s) => {
    if (!s.markers) return;
    const at = (ct) => { // the bar that holds this time, or the last one before it
      let i = s.day.length - 1;
      while (i > 0 && s.day[i].time > ct) i--;
      return s.day[i].time;
    };
    s.markers.setMarkers(!marksOn() ? [] : view(s.item).marks.map((m) => {
      const above = m.side !== 'buy';
      return { time: at(wallToChartTime(m.time, m.tz)), position: above ? 'aboveBar' : 'belowBar', shape: m.exit ? 'circle' : above ? 'arrowDown' : 'arrowUp',
        color: css(m.exit ? '--ink-2' : '--accent-text'), text: m.text, size: m.exit ? 0.6 : 1.4 };
    }).sort((a, b) => a.time - b.time));
  };

  const fit = (s) => {
    s.zoomed = s.used = false;
    s.width = s.el.clientWidth;
    s.chart.timeScale().setVisibleLogicalRange({ from: -1, to: s.day.length + 0.5 });
    s.free.auto();
    s.el.querySelector('.flip-fit').hidden = true;
  };

  // Indicators, previous close and extended hours: the same choices as on the replay chart. Redrawn after each change.
  const drawTools = (s) => {
    if (!s.candles) return;
    const { chart, all, first, day } = s;
    s.bg.setData(day.map((b) => { const min = (b.time % 86400) / 60; return { time: b.time, value: 1, color: settings.chExt !== false && (min < 570 || min >= 960) ? css('--ext-shade') : 'rgba(0,0,0,0)' }; }));
    if (s.prevLine) { s.candles.removePriceLine(s.prevLine); s.prevLine = null; }
    const prev = all.slice(0, first).filter((b) => b.time % 86400 < 16 * 3600).pop();
    if (prev && settings.chLvl !== false) s.prevLine = s.candles.createPriceLine({ price: prev.close, color: css('--ink-3'), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'prev close' });
    (s.lines || []).forEach((l) => chart.removeSeries(l));
    s.lines = [];
    let pane = 0;
    for (const ind of I.migrate(settings)) {
      if (!ind.on) continue;
      const vals = I.compute(ind, all), at = I.TYPES[ind.type].pane === 'osc' ? ++pane : 0;
      for (const o of I.outputs(ind, alpha)) {
        const hist = o.kind === 'hist';
        const line = hist ? chart.addSeries(HistogramSeries, quiet, at)
          : chart.addSeries(LineSeries, { ...quiet, color: o.color, lineWidth: o.width, lineStyle: o.dashed ? LineStyle.Dashed : LineStyle.Solid }, at);
        line.setData(day.map((b, i) => {
          const v = vals[o.key][first + i];
          return v == null ? { time: b.time } : { time: b.time, value: v, ...(hist && { color: alpha(css(v >= 0 ? '--pos-fill' : '--neg-fill'), 0.5) }) };
        }));
        for (const lv of o.levels || []) line.createPriceLine({ price: lv, color: css('--ink-3'), lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false });
        s.lines.push(line);
      }
    }
    for (let k = chart.panes().length - 1; k > pane; k--) chart.removePane(k);
    sizePanes(s);
  };
  // RSI and MACD take a fifth of the height each, so the candles keep most of the room.
  const sizePanes = (s) => {
    const h = Math.max(44, Math.min(92, Math.round(s.el.querySelector('.flip-chart').clientHeight * 0.2)));
    s.chart.panes().forEach((p, k) => { if (k > 0) p.setHeight(h); });
    const n = s.chart.panes().length - 1;
    s.el.querySelector('.rr-layer').style.bottom = n * (h + 1) + 'px';
  };

  const draw = (s, bars) => {
    const all = bars.map((b) => ({ time: toChartTime(new Date(b.t)), open: b.o, high: b.h, low: b.l, close: b.c, v: b.v }));
    const d0 = wallToChartTime(s.item.date + 'T00:00:00', 'ET'), inDay = (b) => b.time >= d0 && b.time < d0 + 86400;
    const first = all.findIndex(inDay);
    if (first < 0) throw new Error('nobars');
    let day = -1, pv = 0, vv = 0; // session VWAP, restarted each day
    for (const b of all) {
      const d = Math.floor(b.time / 86400);
      if (d !== day) { day = d; pv = 0; vv = 0; }
      pv += ((b.high + b.low + b.close) / 3) * b.v; vv += b.v;
      b.vwap = vv ? pv / vv : null;
    }
    s.day = all.filter(inDay);
    const box = s.el.querySelector('.flip-chart');
    // No price cursor on a touch screen: it would stay on the chart after each tap or swipe.
    const touch = matchMedia('(pointer: coarse)').matches, cursor = { visible: !touch, labelVisible: !touch };
    const chart = s.chart = createChart(box, {
      autoSize: true,
      layout: { background: { color: css('--page') }, textColor: css('--ink-2'), attributionLogo: false, fontFamily: 'Inter, sans-serif', fontSize: 11 },
      grid: { vertLines: { color: css('--grid') }, horzLines: { color: css('--grid') } },
      crosshair: { mode: CrosshairMode.Normal, vertLine: cursor, horzLine: cursor },
      timeScale: { timeVisible: true, secondsVisible: false, minBarSpacing: 0.2, tickMarkFormatter: chartTimeLabel },
      localization: { timeFormatter: chartTimeLabel },
      rightPriceScale: { scaleMargins: { top: 0.1, bottom: 0.22 } },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: true },
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: { time: true, price: true }, axisDoubleClickReset: { time: false, price: true } },
    });
    const bg = chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: 'bg', base: 0 });
    chart.priceScale('bg').applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
    const up = css('--pos-fill'), down = css('--neg-fill');
    const candles = chart.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down, lastValueVisible: false, priceLineVisible: false });
    candles.setData(s.day);
    const vol = chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: 'vol', priceFormat: { type: 'volume' } });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    vol.setData(s.day.map((b) => ({ time: b.time, value: b.v, color: alpha(b.close >= b.open ? up : down, 0.3) })));
    Object.assign(s, { all, first, bg, candles });
    drawTools(s);
    s.free = freeMove(box, () => s, { onMove: () => drawRR() });
    s.markers = createSeriesMarkers(candles, []);
    drawMarks(s);
    fit(s);
    // Moved or zoomed: "Whole day" brings the full day back.
    chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      requestAnimationFrame(drawRR);
      if (!r || s.zoomed || s.el.clientWidth !== s.width) return; // the screen was turned: the resize observer fits the day again
      const off = Math.abs(r.from + 1) > 0.5 || Math.abs(r.to - s.day.length - 0.5) > 0.5;
      if (off && !s.used) { requestAnimationFrame(() => { if (s.chart && !s.used) fit(s); }); return; } // wider prices took some room: fit again
      s.zoomed = off;
      s.el.querySelector('.flip-fit').hidden = !s.zoomed;
    });
    for (const t of ['pointerdown', 'wheel']) box.addEventListener(t, () => { s.used = true; }, { capture: true, passive: true });
    box.addEventListener('dblclick', (e) => { if (e.clientY > box.getBoundingClientRect().bottom - chart.timeScale().height()) fit(s); });
    chart.subscribeClick((p) => {
      if (!placing || s.item !== items[index] || p.time == null) return;
      setMark(chartTimeLabel(p.time));
    });
    s.ro = new ResizeObserver(() => { requestAnimationFrame(() => { if (!s.chart) return; sizePanes(s); if (!s.zoomed) fit(s); drawRR(); }); });
    s.ro.observe(box);
  };

  const add = (i) => {
    const item = items[i], v = view(item);
    const el = document.createElement('section');
    el.className = 'flip-slide';
    el.style.left = i * 100 + '%';
    el.setAttribute('aria-label', `${item.symbol} ${item.date}`);
    el.innerHTML = `<div class="flip-head">${v.head}</div>${v.note ? `<p class="flip-note">${v.note}</p>` : ''}
      <div class="flip-box"><div class="flip-chart"></div><div class="rr-layer"></div><button class="ind flip-fit" hidden>Whole day</button><div class="flip-msg small muted">Loading chart…</div></div>`;
    track.append(el);
    const s = { el, item, chart: null, zoomed: false, dead: false };
    s.layer = positionLayer(el.querySelector('.rr-layer'), rr, () => ({ chart: s.chart, candles: s.candles, box: el.querySelector('.flip-chart') }), { redraw: () => drawRR() });
    slides.set(i, s);
    const msg = el.querySelector('.flip-msg');
    el.querySelector('.flip-fit').onclick = () => fit(s);
    loadBars(item.symbol, item.date).then((bars) => { if (!s.dead) { draw(s, bars); msg.remove(); paintTools(); } }).catch((err) => {
      if (s.dead) return;
      msg.innerHTML = `<div class="note">${err.message === 'nobars' ? 'Alpaca has no bars for this ticker and day.' : errorText(err)}</div>`;
    });
  };
  const drop = (i) => { const s = slides.get(i); s.dead = true; s.ro?.disconnect(); s.free?.destroy(); s.chart?.remove(); s.chart = null; s.el.remove(); slides.delete(i); };

  // ---- Tools: long / short position and indicators
  const cur = () => slides.get(index);
  const panel = indicatorPanel($('flip-inds'), settings, { onChange: () => toolsChanged(), repaint: () => paintTools() });
  const paintTools = () => {
    $('flip-tools').innerHTML = `<button class="ind${rr.on ? ' on rr-on' : ''}" data-i="rr" aria-pressed="${rr.on}"${cur()?.candles ? '' : ' disabled'}>${RR_ICON}Long / Short</button><span class="ind-sep"></span>` + indChips(settings, !$('flip-inds').hidden);
    panel.paint();
  };
  const toolsChanged = () => { opts.saveSettings(); for (const s of slides.values()) drawTools(s); requestAnimationFrame(drawRR); };
  const placePosition = (side) => {
    const s = cur(), m = marksOn() && view(s.item).marks[0];
    // At the mark if it shows, else in the middle of what is on screen.
    let i;
    if (m) { const ct = wallToChartTime(m.time, m.tz); i = s.day.length - 1; while (i > 0 && s.day[i].time > ct) i--; }
    else { const v = s.chart.timeScale().getVisibleLogicalRange(); i = Math.max(0, Math.min(s.day.length - 1, Math.round((v.from + v.to) / 2))); }
    s.free.auto();
    placeRR(rr, side, m?.price || s.day[i].close, s.day.slice(Math.max(0, i - 12), i + 1), s.candles);
    rr.t0 = i;
  };
  // Keep the position in the visible price range, except while a handle is dragged.
  const fitRR = () => {
    const s = cur(); if (!s?.candles) return;
    const p = rr.on && rr.side ? [rr.entry, rr.stop, rr.target] : null;
    s.candles.applyOptions({ autoscaleInfoProvider: (original) => {
      const info = original();
      if (!p || !info?.priceRange) return info;
      return { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, ...p), maxValue: Math.max(info.priceRange.maxValue, ...p) } };
    } });
    requestAnimationFrame(drawRR);
  };
  function drawRR() {
    const s = cur(), box = $('flip-rr');
    box.hidden = !rr.on;
    if (!rr.on || !rr.side || !s?.chart) s?.layer.clear();
    if (!rr.on) return;
    if (!rr.side) { box.innerHTML = rrPickHtml('Then drag the entry, stop and target. Nothing is saved.'); return; }
    box.innerHTML = rrSumHtml(rr, view(s.item).qty || 100);
    if (s.chart) s.layer.draw();
  }
  const closeRR = () => { const had = rr.on; Object.assign(rr, { on: false, side: null }); if (had) { fitRR(); drawRR(); } };
  $('flip-tools').onclick = (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const id = b.dataset.i;
    if (id === 'edit') panel.toggle();
    else if (id === 'rr') { if (rr.on) closeRR(); else { rr.on = true; drawRR(); } }
    else {
      if (id.startsWith('x')) { const ind = panel.find(id.slice(1)); ind.on = !ind.on; }
      else settings[OPT_KEY[id]] = settings[OPT_KEY[id]] === false;
      toolsChanged();
    }
    paintTools();
  };
  $('flip-rr').onclick = (e) => {
    const r = e.target.closest('[data-r]')?.dataset.r; if (!r) return;
    if (r === 'long' || r === 'short') placePosition(r);
    else if (r === 'clear') rr.side = null;
    else if (r === 'flip') flipRR(rr);
    else ratioRR(rr, +r);
    fitRR(); drawRR();
  };

  const paintBar = () => {
    const v = view(items[index]);
    $('flip-n').textContent = `${index + 1} / ${items.length}`;
    $('flip-prev').disabled = index === 0;
    $('flip-next').disabled = index === items.length - 1;
    $('flip-marks').classList.toggle('on', marksOn());
    $('flip-marks').setAttribute('aria-pressed', marksOn());
    const place = $('flip-place');
    place.hidden = !v.canMark;
    place.textContent = placing ? 'Cancel' : v.marks.length ? 'Move mark' : 'Add mark';
    $('flip-open').href = v.link;
    $('flip-hint').hidden = !placing;
    $('flip-unmark').hidden = !v.marks.length;
  };
  const show = (i, animate = true) => {
    i = Math.max(0, Math.min(items.length - 1, i));
    if (i !== index) closeRR();
    index = i;
    placing = false;
    track.classList.toggle('slide', animate);
    track.style.transform = `translateX(${-index * 100}%)`;
    for (const k of [...slides.keys()]) if (Math.abs(k - index) > 1) drop(k);
    for (const k of [index, index + 1, index - 1]) if (items[k] && !slides.has(k)) add(k);
    // Only the chart on screen is reachable by keyboard and screen reader.
    for (const [k, s] of slides) s.el.inert = k !== index;
    paintBar();
    paintTools();
    opts.onIndex(items[index]);
  };
  const setMark = (hm) => {
    opts.onMark(items[index], hm);
    placing = false;
    if (hm && !marksOn()) settings.flipMarks = true;
    opts.saveSettings();
    for (const s of slides.values()) drawMarks(s);
    paintBar();
  };

  $('flip-prev').onclick = () => show(index - 1);
  $('flip-next').onclick = () => show(index + 1);
  $('flip-marks').onclick = () => { settings.flipMarks = !marksOn(); opts.saveSettings(); for (const s of slides.values()) drawMarks(s); paintBar(); };
  $('flip-place').onclick = () => { placing = !placing; paintBar(); };
  $('flip-unmark').onclick = () => setMark('');
  host.querySelectorAll('[data-kind]').forEach((b) => (b.onclick = () => opts.onFilter(b.dataset.kind)));

  // On the chart, a finger moves the chart. A sideways swipe above it (title, ticker, note) goes to the next or previous one.
  let t0 = null;
  const settle = () => { track.classList.add('slide'); track.style.transform = `translateX(${-index * 100}%)`; };
  const swipe = host.querySelector('.flip');
  swipe.addEventListener('touchstart', (e) => {
    if (e.touches.length > 1 || !e.target.closest('.flip-top, .flip-head, .flip-note, .flip-msg')) { if (t0?.on) settle(); t0 = null; return; }
    const t = e.touches[0];
    t0 = { x: t.clientX, y: t.clientY, at: e.timeStamp, dx: 0, on: false };
  }, { capture: true, passive: true });
  swipe.addEventListener('touchmove', (e) => {
    if (!t0) return;
    const t = e.touches[0], dx = t.clientX - t0.x, dy = t.clientY - t0.y;
    if (!t0.on) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (Math.abs(dy) > Math.abs(dx)) { t0 = null; return; }
      t0.on = true;
      track.classList.remove('slide');
    }
    const edge = (dx > 0 && index === 0) || (dx < 0 && index === items.length - 1);
    t0.dx = edge ? dx / 4 : dx;
    track.style.transform = `translateX(calc(${-index * 100}% + ${t0.dx}px))`;
  }, { capture: true, passive: true });
  const end = (e) => {
    const g = t0; t0 = null;
    if (!g?.on) return;
    const fast = Math.abs(g.dx) > 30 && e.timeStamp - g.at < 300;
    if (e.type === 'touchend' && (fast || Math.abs(g.dx) > stage.clientWidth * 0.25)) show(index + (g.dx < 0 ? 1 : -1));
    else settle();
  };
  swipe.addEventListener('touchend', end, { capture: true, passive: true });
  swipe.addEventListener('touchcancel', end, { capture: true, passive: true });

  // Computers can also hide the browser itself (iPhone has no such option for web pages).
  $('flip-fs').hidden = !!navigator.maxTouchPoints || !document.fullscreenEnabled;
  $('flip-fs').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});

  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target.tagName === 'INPUT') return;
    if (e.key === 'ArrowRight') show(index + 1);
    else if (e.key === 'ArrowLeft') show(index - 1);
    else if (e.key === 'Escape') { if (placing) { placing = false; paintBar(); } else if (!$('flip-inds').hidden) { panel.toggle(); paintTools(); } else location.hash = opts.closeHref; }
    else return;
    e.preventDefault();
  };
  document.addEventListener('keydown', onKey);
  teardown = () => {
    teardown = null;
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('hashchange', teardownNow);
    for (const k of [...slides.keys()]) drop(k);
  };
  const teardownNow = () => { teardown?.(); if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); };
  window.addEventListener('hashchange', teardownNow);

  show(index, false);
}
