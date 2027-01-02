// Chart tools shared by the replay chart and the flip-through: long / short position and the indicators panel.
import * as I from './indicators.js';

export const RR_ICON = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><rect x="4" y="4" width="16" height="7" rx="1.5"/><rect x="4" y="13" width="16" height="7" rx="1.5"/></svg>';
export const GEAR = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>';

// ---- Chips: indicators, levels, extended hours, and the button that opens the panel
export const chip = (id, label, on, color = '') => `<button class="ind${on ? ' on' : ''}" data-i="${id}" aria-pressed="${on}">${color ? `<i style="background:${color}"></i>` : ''}${label}</button>`;
export const OPT_KEY = { 'o-vwap': 'chVwap', 'o-ext': 'chExt', 'o-lvl': 'chLvl' };
export const indChips = (settings, panelOpen) => I.migrate(settings).map((ind) => chip('x' + ind.id, I.label(ind), ind.on, ind.color)).join('') +
  chip('o-lvl', 'Levels', settings.chLvl !== false, '#B39DFF') +
  chip('o-ext', 'Ext. hours', settings.chExt !== false) + '<span class="ind-sep"></span>' +
  `<button class="ind add" data-i="edit" aria-expanded="${panelOpen}">${GEAR}Indicators</button>`;

// ---- Extended hours: amber behind the pre-market, blue behind the after-hours (TradingView's colours), each with its
// name and a dashed line at the open and the close. Drawn under the grid and the candles.
// set(bars, n, on): bars are the chart's own, from its first one; only the first n are on screen (replay).
export function sessionZones(chart, series) {
  const KINDS = { pre: ['Pre-market', 'Pre'], post: ['After-hours', 'After'] };
  let src = null, count = 0, on = false, zones = [], colors = {}, update = () => {};
  const kindOf = (b) => { const min = (b.time % 86400) / 60; return min < 570 ? 'pre' : min >= 960 ? 'post' : ''; };
  const split = (bars) => {
    const out = [];
    let key = '';
    bars.forEach((b, i) => {
      const kind = kindOf(b), k = Math.floor(b.time / 86400) + kind;
      if (k !== key) { key = k; out.push({ kind, from: i, to: i }); }
      out[out.length - 1].to = i;
    });
    return out;
  };
  const draw = (target) => target.useMediaCoordinateSpace(({ context: c, mediaSize: { width, height } }) => {
    if (!on) return;
    const ts = chart.timeScale(), half = ts.options().barSpacing / 2;
    c.font = '600 11px Inter, sans-serif';
    c.textBaseline = 'top';
    zones.forEach((z, i) => {
      if (!z.kind || z.from >= count) return;
      const x0 = ts.logicalToCoordinate(z.from) - half, x1 = ts.logicalToCoordinate(Math.min(z.to, count - 1)) + half;
      const a = Math.max(0, x0), b = Math.min(width, x1);
      if (b <= a) return;
      const { bg, ink } = colors[z.kind];
      c.fillStyle = bg;
      c.fillRect(a, 0, b - a, height);
      // The open ends the pre-market, the close starts the after-hours.
      const edge = z.kind === 'pre' ? (zones[i + 1]?.from < count && !zones[i + 1].kind ? x1 : null) : (i && !zones[i - 1].kind ? x0 : null);
      if (edge != null) {
        c.save();
        c.globalAlpha = 0.6; c.strokeStyle = ink; c.setLineDash([4, 4]);
        c.beginPath(); c.moveTo(Math.round(edge) + 0.5, 0); c.lineTo(Math.round(edge) + 0.5, height); c.stroke();
        c.restore();
      }
      const text = KINDS[z.kind].find((t) => c.measureText(t).width + 12 <= b - a);
      if (text) { c.fillStyle = ink; c.fillText(text, a + 6, 7); }
    });
  });
  const views = [{ zOrder: () => 'bottom', renderer: () => ({ draw }) }];
  series.attachPrimitive({ attached: (p) => { update = p.requestUpdate; }, paneViews: () => views });
  return { set(bars, n, show) {
    if (bars !== src) { src = bars; zones = split(bars); }
    count = n; on = show;
    const st = getComputedStyle(document.documentElement);
    for (const k of Object.keys(KINDS)) colors[k] = { bg: st.getPropertyValue(`--${k}-bg`).trim(), ink: st.getPropertyValue(`--${k}-ink`).trim() };
    update();
  } };
}

// ---- Indicators panel: lengths, colours, add and remove. onChange runs after each saved change, repaint after any click.
export function indicatorPanel(panel, settings, { onChange, repaint }) {
  const inds = () => I.migrate(settings);
  const findInd = (id) => inds().find((x) => x.id === id);
  let colorOpen = null;
  const paint = () => {
    if (panel.hidden) return;
    const field = (ind, [k, lab, min, max]) => `<label class="ip-f"><span>${lab}</span><input data-id="${ind.id}" data-k="${k}" inputmode="decimal" value="${ind[k]}" data-min="${min}" data-max="${max}"></label>`;
    panel.innerHTML = `<div class="ip-head"><b>Indicators</b><button class="link-btn" data-act="close">Done</button></div>
      ${inds().map((ind) => `<div class="ip-row${ind.on ? '' : ' off'}">
        <button class="ip-sw" data-act="color" data-id="${ind.id}" style="background:${ind.color}" aria-label="Colour of ${I.label(ind)}"></button>
        <div class="ip-name">${I.TYPES[ind.type].name}</div>
        <div class="ip-fields">${I.TYPES[ind.type].params.map((pr) => field(ind, pr)).join('')}</div>
        <button class="ip-tog${ind.on ? ' on' : ''}" data-act="toggle" data-id="${ind.id}" role="switch" aria-checked="${ind.on}" aria-label="Show ${I.label(ind)}"><span></span></button>
        <button class="ip-x" data-act="remove" data-id="${ind.id}" aria-label="Remove ${I.label(ind)}">×</button>
      </div>${colorOpen === ind.id ? `<div class="ip-colors">${I.PALETTE.map((c) => `<button data-act="pick" data-id="${ind.id}" data-c="${c}" style="background:${c}" class="${c === ind.color ? 'on' : ''}" aria-label="Colour ${c}"></button>`).join('')}</div>` : ''}`).join('')}
      <div class="ip-add"><span class="small muted">Add</span>${Object.keys(I.TYPES).map((t) => `<button class="ind" data-act="add" data-t="${t}">+ ${I.TYPES[t].name}</button>`).join('')}</div>`;
  };
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, ind = findInd(b.dataset.id);
    if (act === 'close') { panel.hidden = true; repaint(); return; }
    if (act === 'color') { colorOpen = colorOpen === ind.id ? null : ind.id; paint(); return; }
    if (act === 'pick') { ind.color = b.dataset.c; colorOpen = null; }
    if (act === 'toggle') ind.on = !ind.on;
    if (act === 'remove') settings.chInds = inds().filter((x) => x !== ind);
    if (act === 'add') { const used = new Set(inds().map((x) => x.color)); inds().push(I.make(b.dataset.t, I.PALETTE.find((c) => !used.has(c)) || I.PALETTE[inds().length % I.PALETTE.length])); }
    onChange(); repaint();
  });
  panel.addEventListener('change', (e) => {
    const inp = e.target.closest('input[data-k]'); if (!inp) return;
    const ind = findInd(inp.dataset.id), v = parseFloat(inp.value.replace(',', '.'));
    if (!(v >= +inp.dataset.min)) { inp.value = ind[inp.dataset.k]; return; }
    ind[inp.dataset.k] = inp.dataset.k === 'k' ? Math.min(+inp.dataset.max, v) : Math.min(+inp.dataset.max, Math.round(v));
    onChange(); repaint();
  });
  return { paint, toggle() { panel.hidden = !panel.hidden; colorOpen = null; }, find: findInd };
}

// ---- Long / short position: entry, stop and target you drag with a finger, like TradingView.
export const fmtP = (v) => v.toFixed(v < 1 ? 4 : 2);

// Stop beyond the last bars, target at 2R, at least ~44 px apart on screen so the handles never overlap.
export function placeRR(rr, side, px, near, candles) {
  const lo = Math.min(...near.map((b) => b.low)), hi = Math.max(...near.map((b) => b.high));
  const ye = candles?.priceToCoordinate(px), p44 = ye != null ? candles.coordinateToPrice(ye + 44) : null;
  const risk = Math.max(px * 0.004, p44 != null ? Math.abs(px - p44) : 0, side === 'long' ? px - lo : hi - px) || px * 0.01;
  const d = side === 'long' ? 1 : -1;
  Object.assign(rr, { side, entry: px, stop: px - d * risk, target: px + 2 * d * risk });
}
export function flipRR(rr) {
  const d1 = rr.entry - rr.stop, d2 = rr.target - rr.entry;
  rr.side = rr.side === 'long' ? 'short' : 'long'; rr.stop = rr.entry + d1; rr.target = rr.entry - d2;
}
export function ratioRR(rr, r) { const risk = Math.abs(rr.entry - rr.stop); rr.target = rr.side === 'long' ? rr.entry + risk * r : rr.entry - risk * r; }

export const rrPickHtml = (hint) => `<div class="rr-pick"><button class="rr-long" data-r="long">Long position</button><button class="rr-short" data-r="short">Short position</button></div><div class="small muted" style="margin-top:8px">${hint}</div>`;
export function rrSumHtml(rr, qty, extra = '') {
  const risk = Math.abs(rr.entry - rr.stop), reward = Math.abs(rr.target - rr.entry);
  return `<div class="rr-sum"><div><div class="k">${rr.side === 'long' ? 'Long' : 'Short'} · R:R</div><div class="v">1 : ${(risk ? reward / risk : 0).toFixed(2)}</div></div>
        <div><div class="k">Risk · ${qty} sh</div><div class="v neg">−$${(risk * qty).toFixed(2)}</div></div><div><div class="k">Reward</div><div class="v pos">+$${(reward * qty).toFixed(2)}</div></div></div>
      <div class="row" style="gap:6px;margin-top:10px;flex-wrap:wrap">${[1, 2, 3].map((r) => `<button class="ind" data-r="${r}">1:${r}</button>`).join('')}<button class="ind add" data-r="flip">${rr.side === 'long' ? 'Make short' : 'Make long'}</button>${extra}<button class="ind add" data-r="clear">Remove</button></div>`;
}

// The zones, labels and handles over the chart. ctx() gives { chart, candles, box }; redraw runs while dragging, onDrop after.
export function positionLayer(layer, rr, ctx, { redraw, onDrop }) {
  let els = null;
  const build = () => {
    layer.innerHTML = `<div class="rr-zone p"></div><div class="rr-zone n"></div><div class="rr-line e"></div>
      <div class="rr-tag p"></div><div class="rr-tag n"></div><div class="rr-tag e"></div>
      <div class="rr-h" data-h="target" aria-label="Drag target"></div><div class="rr-h" data-h="stop" aria-label="Drag stop"></div><div class="rr-h e" data-h="entry" aria-label="Drag entry"></div>`;
    els = Object.fromEntries(['.rr-zone.p', '.rr-zone.n', '.rr-line.e', '.rr-tag.p', '.rr-tag.n', '.rr-tag.e', '[data-h=target]', '[data-h=stop]', '[data-h=entry]'].map((q, i) => [['zp', 'zn', 'le', 'tp', 'tn', 'te', 'ht', 'hs', 'he'][i], layer.querySelector(q)]));
    layer.querySelectorAll('.rr-h').forEach((h) => {
      h.addEventListener('pointerdown', (e) => {
        const { chart, candles, box } = ctx();
        e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId); h.classList.add('drag');
        const rect = box.getBoundingClientRect(), which = h.dataset.h;
        const x0 = e.clientX, startLogical = rr.t0;
        const move = (ev) => {
          const price = candles.coordinateToPrice(ev.clientY - rect.top); if (price == null) return;
          // Each level moves alone, so the R:R changes with it. It stops just before the next level: stop, entry, target stay in order.
          const d = rr.side === 'long' ? 1 : -1, tick = rr.entry < 1 ? 0.0001 : 0.01;
          const beyond = (p, level) => d * Math.max(d * p, d * level + tick), before = (p, level) => d * Math.min(d * p, d * level - tick);
          if (which === 'entry') {
            rr.entry = beyond(rr.target == null ? price : before(price, rr.target), rr.stop);
            const l = chart.timeScale().coordinateToLogical((chart.timeScale().logicalToCoordinate(startLogical) ?? 0) + ev.clientX - x0);
            if (l != null) rr.t0 = Math.round(l);
          } else if (which === 'stop') rr.stop = before(price, rr.entry);
          else rr.target = beyond(price, rr.entry);
          redraw();
        };
        const up = () => { h.classList.remove('drag'); onDrop?.(); h.removeEventListener('pointermove', move); h.removeEventListener('pointerup', up); h.removeEventListener('pointercancel', up); };
        h.addEventListener('pointermove', move); h.addEventListener('pointerup', up); h.addEventListener('pointercancel', up);
      });
    });
  };
  const clear = () => { layer.innerHTML = ''; els = null; };
  const draw = () => {
    const { chart, candles, box } = ctx();
    if (!els || !layer.contains(els.zp)) build();
    const hasT = rr.target != null;
    const risk = Math.abs(rr.entry - rr.stop), reward = hasT ? Math.abs(rr.target - rr.entry) : 0, ratio = risk ? reward / risk : 0;
    const pct = (a) => (a / rr.entry * 100).toFixed(2) + '%';
    const y = (p) => candles.priceToCoordinate(p);
    const ye = y(rr.entry), ys = y(rr.stop), yt = hasT ? y(rr.target) : ye;
    const plotW = chart.timeScale().width() || box.clientWidth - 64, w = Math.min(plotW - 8, Math.max(150, plotW * 0.46));
    const x0 = Math.max(0, Math.min(plotW - w, chart.timeScale().logicalToCoordinate(rr.t0) ?? 0));
    const show = ye != null && ys != null && yt != null;
    layer.style.display = show ? '' : 'none';
    if (!show) return;
    const put = (el, top, h) => { el.style.left = x0 + 'px'; el.style.width = w + 'px'; el.style.top = top + 'px'; if (h != null) el.style.height = h + 'px'; };
    put(els.zp, Math.min(ye, yt), Math.abs(ye - yt)); put(els.zn, Math.min(ye, ys), Math.abs(ye - ys)); put(els.le, ye);
    const tag = (el, yy, text, above) => { el.textContent = text; el.style.left = (x0 + w - 6) + 'px'; el.style.top = yy + 'px'; el.style.transform = `translate(-100%, ${above ? 'calc(-100% - 4px)' : '4px'})`; };
    if (hasT) tag(els.tp, yt, `Target ${fmtP(rr.target)} · ${pct(reward)} · ${ratio.toFixed(2)}R`, yt < ye);
    tag(els.tn, ys, `Stop ${fmtP(rr.stop)} · ${pct(risk)}`, ys < ye);
    els.te.textContent = `Entry ${fmtP(rr.entry)}`; els.te.style.left = (x0 + 6) + 'px'; els.te.style.top = ye + 'px'; els.te.style.transform = `translateY(${(hasT ? yt < ye : ys > ye) ? '4px' : 'calc(-100% - 4px)'})`;
    const hx = x0 + 26;
    for (const el of [els.zp, els.tp, els.ht]) el.style.display = hasT ? '' : 'none';
    els.he.style.display = rr.plan ? 'none' : ''; // the real entry does not move
    [[els.ht, yt], [els.hs, ys], [els.he, ye]].forEach(([el, yy]) => { el.style.left = (el === els.he ? x0 + w - 26 : hx) + 'px'; el.style.top = yy + 'px'; });
  };
  return { draw, clear };
}

// ---- Free movement, like TradingView: drag the chart in every direction. The chart library only moves prices once their
// scale is manual, so an up or down drag switches it to manual here. "Auto" in the corner (or a double click on the
// price axis) fits the prices again.
// ctx() gives { chart, candles }; canDrag(e): is this drag for the chart; onMove runs while anything moves.
export function freeMove(box, ctx, { canDrag = () => true, onMove = () => {} } = {}) {
  const btn = document.createElement('button');
  btn.className = 'auto-btn'; btn.type = 'button'; btn.hidden = true;
  btn.textContent = 'Auto'; btn.title = 'Fit the prices again';
  box.after(btn);
  const scale = () => ctx().chart?.priceScale('right');
  const sync = () => requestAnimationFrame(() => { const s = scale(); if (s) { btn.hidden = s.options().autoScale; onMove(); } });
  const auto = () => { scale()?.applyOptions({ autoScale: true }); sync(); };
  btn.onclick = auto;
  const off = new AbortController(); // the window listeners go away with the chart
  const down = new Set();
  let drag = null;
  box.addEventListener('pointerdown', (e) => {
    down.add(e.pointerId);
    drag = null;
    const { chart } = ctx();
    if (!chart || down.size > 1 || e.button || !canDrag(e)) return;
    const r = box.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    // Only the candles, and only while the scale is automatic: a manual one is moved by the library itself.
    if (x > chart.timeScale().width() || y > chart.panes()[0].getHeight() || !scale().options().autoScale) return;
    drag = { y: e.clientY, range: null };
  }, { capture: true });
  window.addEventListener('pointermove', (e) => {
    if (!down.has(e.pointerId)) return;
    if (!ctx().chart) { drag = null; return; }
    if (drag) {
      const dy = e.clientY - drag.y;
      if (!drag.range && Math.abs(dy) > 14) { // a sideways drag that wavers a little keeps the automatic scale
        const { candles } = ctx(), a = candles.coordinateToPrice(0), b = candles.coordinateToPrice(100);
        drag = { y: e.clientY, range: scale().getVisibleRange(), perPx: (a - b) / 100 };
      } else if (drag.range) scale().setVisibleRange({ from: drag.range.from + dy * drag.perPx, to: drag.range.to + dy * drag.perPx });
    }
    requestAnimationFrame(onMove);
  }, { capture: true, signal: off.signal });
  const up = (e) => { if (down.delete(e.pointerId)) { drag = null; sync(); } };
  for (const t of ['pointerup', 'pointercancel']) window.addEventListener(t, up, { capture: true, signal: off.signal });
  box.addEventListener('dblclick', sync);
  return { auto, sync, destroy: () => { off.abort(); btn.remove(); }, manual: () => scale()?.options().autoScale === false };
}
