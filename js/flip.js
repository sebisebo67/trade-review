// Flip through full-day charts one at a time, to train the eye on a pattern. No replay, no simulation.
import * as I from './indicators.js';
import { createChart, CandlestickSeries, HistogramSeries, LineSeries, createSeriesMarkers, LineStyle, CrosshairMode } from '../vendor/lightweight-charts.mjs';
import { fetchBars, errorText, toChartTime, wallToChartTime, chartTimeLabel, css, alpha } from './replay.js';

const TF = 5; // minutes per bar: a whole day (4:00 to 20:00) stays readable on a phone
const BACK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 6.5L9 12l5.5 5.5"/></svg>';
const FWD = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 6.5L15 12l-5.5 5.5"/></svg>';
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

  host.innerHTML = `<div class="flip" role="region" aria-label="Flip through charts">
    <div class="flip-top"><a class="icon-btn" href="${opts.closeHref}" aria-label="Close">${CLOSE}</a><b class="flip-title">${opts.title}</b><span class="flip-n" id="flip-n" aria-live="polite"></span></div>
    ${opts.filterHtml || ''}
    <div class="flip-stage" id="flip-stage"><div class="flip-track" id="flip-track"></div></div>
    <div class="flip-hint small" id="flip-hint" hidden><span>Tap the bar where the pattern forms</span><button class="link-btn" id="flip-unmark">Remove mark</button></div>
    <div class="flip-bar">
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
    s.zoomed = false;
    s.width = s.el.clientWidth;
    s.chart.applyOptions({ handleScroll: false });
    s.chart.timeScale().setVisibleLogicalRange({ from: -1, to: s.day.length + 0.5 });
    s.el.querySelector('.flip-fit').hidden = true;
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
      handleScroll: false,
      handleScale: { mouseWheel: true, pinch: true, axisPressedMouseMove: false, axisDoubleClickReset: false },
    });
    const quiet = { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false };
    if (settings.chExt !== false) {
      const bg = chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: 'bg', base: 0 });
      chart.priceScale('bg').applyOptions({ scaleMargins: { top: 0, bottom: 0 }, visible: false });
      bg.setData(s.day.map((b) => { const min = (b.time % 86400) / 60; return { time: b.time, value: 1, color: min < 570 || min >= 960 ? css('--ext-shade') : 'rgba(0,0,0,0)' }; }));
    }
    const up = css('--pos-fill'), down = css('--neg-fill');
    const candles = chart.addSeries(CandlestickSeries, { upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down, lastValueVisible: false, priceLineVisible: false });
    candles.setData(s.day);
    const vol = chart.addSeries(HistogramSeries, { ...quiet, priceScaleId: 'vol', priceFormat: { type: 'volume' } });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    vol.setData(s.day.map((b) => ({ time: b.time, value: b.v, color: alpha(b.close >= b.open ? up : down, 0.3) })));
    // The indicators picked on the replay chart, without the ones that need a pane of their own.
    for (const ind of I.migrate(settings)) {
      if (!ind.on || I.TYPES[ind.type].pane === 'osc') continue;
      const vals = I.compute(ind, all);
      for (const o of I.outputs(ind, alpha)) {
        chart.addSeries(LineSeries, { ...quiet, color: o.color, lineWidth: o.width, lineStyle: o.dashed ? LineStyle.Dashed : LineStyle.Solid })
          .setData(s.day.map((b, i) => { const v = vals[o.key][first + i]; return v == null ? { time: b.time } : { time: b.time, value: v }; }));
      }
    }
    if (settings.chLvl !== false) {
      const prev = all.slice(0, first).filter((b) => b.time % 86400 < 16 * 3600).pop();
      if (prev) candles.createPriceLine({ price: prev.close, color: css('--ink-3'), lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: 'prev close' });
    }
    s.markers = createSeriesMarkers(candles, []);
    drawMarks(s);
    fit(s);
    // Pinched in: one finger moves inside the chart instead of changing chart.
    chart.timeScale().subscribeVisibleLogicalRangeChange((r) => {
      if (s.el.clientWidth !== s.width && !s.zoomed) return; // the screen was turned: the resize observer fits the day again
      const z = !!r && r.to - r.from < s.day.length * 0.95;
      if (z === s.zoomed) return;
      s.zoomed = z;
      chart.applyOptions({ handleScroll: z ? { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false } : false });
      s.el.querySelector('.flip-fit').hidden = !z;
    });
    chart.subscribeClick((p) => {
      if (!placing || s.item !== items[index] || p.time == null) return;
      setMark(chartTimeLabel(p.time));
    });
    s.ro = new ResizeObserver(() => { if (!s.zoomed) requestAnimationFrame(() => { if (s.chart) fit(s); }); });
    s.ro.observe(box);
  };

  const add = (i) => {
    const item = items[i], v = view(item);
    const el = document.createElement('section');
    el.className = 'flip-slide';
    el.style.left = i * 100 + '%';
    el.setAttribute('aria-label', `${item.symbol} ${item.date}`);
    el.innerHTML = `<div class="flip-head">${v.head}</div>${v.note ? `<p class="flip-note">${v.note}</p>` : ''}
      <div class="flip-box"><div class="flip-chart"></div><button class="ind flip-fit" hidden>Whole day</button><div class="flip-msg small muted">Loading chart…</div></div>`;
    track.append(el);
    const s = { el, item, chart: null, zoomed: false, dead: false };
    slides.set(i, s);
    const msg = el.querySelector('.flip-msg');
    el.querySelector('.flip-fit').onclick = () => fit(s);
    loadBars(item.symbol, item.date).then((bars) => { if (!s.dead) { draw(s, bars); msg.remove(); } }).catch((err) => {
      if (s.dead) return;
      msg.innerHTML = `<div class="note">${err.message === 'nobars' ? 'Alpaca has no bars for this ticker and day.' : errorText(err)}</div>`;
    });
  };
  const drop = (i) => { const s = slides.get(i); s.dead = true; s.ro?.disconnect(); s.chart?.remove(); s.chart = null; s.el.remove(); slides.delete(i); };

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
    index = Math.max(0, Math.min(items.length - 1, i));
    placing = false;
    track.classList.toggle('slide', animate);
    track.style.transform = `translateX(${-index * 100}%)`;
    for (const k of [...slides.keys()]) if (Math.abs(k - index) > 1) drop(k);
    for (const k of [index, index + 1, index - 1]) if (items[k] && !slides.has(k)) add(k);
    // Only the chart on screen is reachable by keyboard and screen reader.
    for (const [k, s] of slides) s.el.inert = k !== index;
    paintBar();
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

  // One finger sideways changes chart. A pinch or a zoomed chart keeps the finger for the chart.
  let t0 = null;
  const settle = () => { track.classList.add('slide'); track.style.transform = `translateX(${-index * 100}%)`; };
  stage.addEventListener('touchstart', (e) => {
    if (e.touches.length > 1) { if (t0?.on) settle(); t0 = null; return; }
    const t = e.touches[0];
    t0 = slides.get(index)?.zoomed ? null : { x: t.clientX, y: t.clientY, at: e.timeStamp, dx: 0, on: false };
  }, { capture: true, passive: true });
  stage.addEventListener('touchmove', (e) => {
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
  stage.addEventListener('touchend', end, { capture: true, passive: true });
  stage.addEventListener('touchcancel', end, { capture: true, passive: true });

  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'ArrowRight') show(index + 1);
    else if (e.key === 'ArrowLeft') show(index - 1);
    else if (e.key === 'Escape') { if (placing) { placing = false; paintBar(); } else location.hash = opts.closeHref; }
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
  const teardownNow = () => teardown?.();
  window.addEventListener('hashchange', teardownNow);

  show(index, false);
}
