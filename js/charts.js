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

// minimal: no axes or grid, a smooth line and a soft fill (used for the Desk hero).
export function lineChart(el, pts, { xLabel, tip, onTap, minimal, color = 'var(--line)', zero = true, drawdown = false }) {
  const W = Math.max(300, el.clientWidth || 340);
  const H = minimal ? 104 : Math.round(Math.min(320, Math.max(200, W * 0.5)));
  const m = minimal ? { l: 16, r: 16, t: 10, b: 4 } : { l: 48, r: 12, t: 10, b: 24 };
  const ys = zero ? pts.map((p) => p.y).concat(0) : pts.map((p) => p.y);
  const ticks = niceTicks(Math.min(...ys), Math.max(...ys));
  let y0 = ticks[0], y1 = ticks[ticks.length - 1];
  if (!zero && minimal) { const lo = Math.min(...ys), hi = Math.max(...ys), pad = (hi - lo || Math.abs(hi) * 0.01 || 1) * 0.08; y0 = lo - pad; y1 = hi + pad; }
  const n = pts.length;
  const X = (i) => m.l + (n === 1 ? (W - m.l - m.r) / 2 : (i / (n - 1)) * (W - m.l - m.r));
  const Y = (v) => m.t + (1 - (v - y0) / (y1 - y0)) * (H - m.t - m.b);
  let path = pts.map((p, i) => `${i ? 'L' : 'M'}${X(i).toFixed(1)},${Y(p.y).toFixed(1)}`).join('');
  if (minimal && n > 2) { // Catmull-Rom to Bezier: a smooth curve through every point
    const P = pts.map((p, i) => [X(i), Y(p.y)]);
    path = `M${P[0][0].toFixed(1)},${P[0][1].toFixed(1)}`;
    for (let i = 0; i < n - 1; i++) {
      const p0 = P[i - 1] || P[i], p1 = P[i], p2 = P[i + 1], p3 = P[i + 2] || p2;
      path += `C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(1)},${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(1)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(1)},${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
  }
  const base = minimal ? H : Y(0);
  const area = `${path}L${X(n - 1).toFixed(1)},${base.toFixed(1)}L${X(0).toFixed(1)},${base.toFixed(1)}Z`;
  let dd = '';
  if (drawdown && n > 1) { // shade the gap between the running peak and the curve
    let peak = -Infinity; const top = [], bot = [];
    pts.forEach((p, i) => { peak = Math.max(peak, p.y); top.push(`${X(i).toFixed(1)},${Y(peak).toFixed(1)}`); bot.push(`${X(i).toFixed(1)},${Y(p.y).toFixed(1)}`); });
    dd = `<polygon points="${top.join(' ')} ${bot.reverse().join(' ')}" fill="var(--neg-fill)" fill-opacity=".22"/>`;
  }
  const xt = [];
  const k = Math.min(n, Math.max(2, Math.floor(W / 90)));
  for (let j = 0; j < k; j++) xt.push(Math.round((j * (n - 1)) / Math.max(1, k - 1)));
  const last = pts[n - 1];
  const gid = (lineChart.n = (lineChart.n || 0) + 1);
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Equity curve: ${n} trades, ending at ${shortMoney(last.y)}">
    <defs><linearGradient id="eqfill${gid}" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity="${drawdown ? .12 : .22}"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    ${minimal ? '' : ticks.map((t) => `<line x1="${m.l}" x2="${W - m.r}" y1="${Y(t)}" y2="${Y(t)}" stroke="var(${t === 0 ? '--axis' : '--grid'})" stroke-width="1"/><text x="${m.l - 6}" y="${Y(t) + 4}" text-anchor="end">${shortMoney(t)}</text>`).join('')}
    ${minimal ? '' : [...new Set(xt)].map((i) => `<text x="${X(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === n - 1 ? 'end' : 'middle'}">${xLabel(pts[i])}</text>`).join('')}
    <path d="${area}" fill="url(#eqfill${gid})"/>${dd}
    <path d="${path}" fill="none" stroke="${color}" stroke-width="${minimal ? 1.6 : 2}" stroke-linejoin="round" stroke-linecap="round"/>
    ${minimal ? `<circle cx="${X(n - 1)}" cy="${Y(last.y)}" r="7" fill="${color}" fill-opacity=".18"/>` : ''}<circle cx="${X(n - 1)}" cy="${Y(last.y)}" r="${minimal ? 3 : 4}" fill="${color}" stroke="var(--surface)" stroke-width="${minimal ? 0 : 2}"/>
    <g class="hover" style="display:none"><line class="vx" y1="${m.t}" y2="${H - m.b}" stroke="var(--axis)" stroke-dasharray="3 3"/><circle class="dot" r="5" fill="${color}" stroke="var(--surface)" stroke-width="2"/></g>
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
