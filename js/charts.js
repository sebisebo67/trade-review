// Small SVG line chart with a crosshair + tooltip (mouse and touch).
const tipEl = () => document.getElementById('tip');

function niceTicks(min, max, count = 4) {
  if (min === max) { min -= 1; max += 1; }
  const span = max - min;
  const step0 = span / count;
  const mag = Math.pow(10, Math.floor(Math.log10(step0)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || 10 * mag;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toFixed(10));
  return ticks;
}

const shortMoney = (v) => {
  const a = Math.abs(v);
  const s = a >= 1000 ? (a / 1000).toFixed(a >= 10000 ? 0 : 1) + 'k' : a.toFixed(0);
  return (v < 0 ? '−$' : '$') + s;
};

export function lineChart(el, pts, { xLabel, tip, onTap }) {
  const W = Math.max(300, el.clientWidth || 340);
  const H = Math.round(Math.min(320, Math.max(200, W * 0.5)));
  const m = { l: 48, r: 12, t: 10, b: 24 };
  const ys = pts.map((p) => p.y).concat(0);
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys));
  const y0 = ticks[0], y1 = ticks[ticks.length - 1];
  const n = pts.length;
  const X = (i) => m.l + (n === 1 ? (W - m.l - m.r) / 2 : (i / (n - 1)) * (W - m.l - m.r));
  const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
  const path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  const area = `${path}L${X(n - 1).toFixed(1)},${Y(0).toFixed(1)}L${X(0).toFixed(1)},${Y(0).toFixed(1)}Z`;
  const xt = [];
  const k = Math.min(n, Math.max(2, Math.floor(W / 90)));
  for (let j = 0; j < k; j++) xt.push(Math.round((j * (n - 1)) / Math.max(1, k - 1)));
  const last = pts[n - 1];
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Equity curve: ${n} trades, ending at ${shortMoney(last.y)}">
    <defs><linearGradient id="eqfill" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="var(--line)" stop-opacity=".18"/><stop offset="1" stop-color="var(--line)" stop-opacity="0"/></linearGradient></defs>
    ${ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(${t === 0 ? '--axis' : '--grid'})" stroke-width="1"/><text x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${shortMoney(t)}</text>`).join('')}
    ${[...new Set(xt)].map((i) => `<text x="${X(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${xLabel(pts[i])}</text>`).join('')}
    <path d="${area}" fill="url(#eqfill)"/>
    <path d="${path}" fill="none" stroke="var(--line)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${X(n - 1)}" cy="${Y(last.y)}" r="4" fill="var(--line)" stroke="var(--surface)" stroke-width="2"/>
    <g class="hover" style="display:none"><line class="vx" y1="${m.t}" y2="${H - m.b}" stroke="var(--axis)" stroke-dasharray="3 3"/><circle class="dot" r="5" fill="var(--line)" stroke="var(--surface)" stroke-width="2"/></g>
    <rect x="${m.l}" y="0" width="${W - m.l - m.r}" height="${H}" fill="transparent" class="hit"/>
  </svg>`;
  const svg = el.querySelector('svg');
  const g = svg.querySelector('.hover');
  const t = tipEl();
  let cur = null;
  const at = (clientX) => {
    const r = svg.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((x - m.l) / (W - m.l - m.r)) * (n - 1))));
    return i;
  };
  const show = (clientX, clientY) => {
    const i = at(clientX);
    cur = pts[i];
    g.style.display = '';
    g.querySelector('.vx').setAttribute('x1', X(i)); g.querySelector('.vx').setAttribute('x2', X(i));
    g.querySelector('.dot').setAttribute('cx', X(i)); g.querySelector('.dot').setAttribute('cy', Y(cur.y));
    t.innerHTML = tip(cur); t.hidden = false;
    const tw = t.offsetWidth, th = t.offsetHeight;
    let left = clientX + 12; if (left + tw > innerWidth - 8) left = clientX - tw - 12;
    t.style.left = Math.max(8, left) + 'px';
    t.style.top = Math.max(8, clientY - th - 12) + 'px';
  };
  const hide = () => { g.style.display = 'none'; t.hidden = true; };
  svg.addEventListener('pointermove', (e) => show(e.clientX, e.clientY));
  // Mouse: click opens the trade. Touch: first tap shows the tooltip, a second tap on the same point opens it.
  let armed = false;
  svg.addEventListener('pointerdown', (e) => {
    const before = t.hidden ? null : cur;
    show(e.clientX, e.clientY);
    armed = e.pointerType === 'mouse' || before === cur;
  });
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  svg.addEventListener('click', () => { if (armed && cur && onTap) { const c = cur; hide(); onTap(c); } });
  window.addEventListener('hashchange', hide, { once: true });
}
