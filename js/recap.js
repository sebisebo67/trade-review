// Weekly recap: the numbers of one trading week (pure, testable with Node) and
// a shareable image of them drawn on a canvas (Instagram post 4:5 or story 9:16).
// With "hide amounts" on, no dollar figure is drawn: results show in R (or in %
// of the account), so the image can be shared without exposing the account.

import { summarize, tradeMetrics, IMPULSE } from './core.js';

const DAY = 864e5;
const utc = (iso) => Date.parse(iso.slice(0, 10) + 'T12:00:00Z');
const isoOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// Monday of the week holding this date ("YYYY-MM-DD").
export function weekStart(iso) {
  const ms = utc(iso);
  const dow = (new Date(ms).getUTCDay() + 6) % 7; // 0 = Monday
  return isoOf(ms - dow * DAY);
}
export const addDays = (iso, n) => isoOf(utc(iso) + n * DAY);

// ISO 8601 week number and its year.
export function isoWeek(iso) {
  const thu = utc(weekStart(iso)) + 3 * DAY; // the week belongs to the year of its Thursday
  const year = new Date(thu).getUTCFullYear();
  const thu1 = utc(weekStart(`${year}-01-04`)) + 3 * DAY;
  return { year, week: 1 + Math.round((thu - thu1) / (7 * DAY)) };
}

const closeDate = (t) => (t.exitTime || t.entryTime).slice(0, 10);

// Mondays of the weeks that hold at least one closed trade, oldest first.
export function tradedWeeks(trades) {
  return [...new Set(trades.filter((t) => !t.open).map((t) => weekStart(closeDate(t))))].sort();
}

// opts.planStatus(t) -> 'followed' | 'broken' | null (not reviewed)
// opts.accountSize: used for the % return when amounts are hidden.
export function weekRecap(trades, tags, monday, opts = {}) {
  const end = addDays(monday, 6);
  const list = trades.filter((t) => !t.open && closeDate(t) >= monday && closeDate(t) <= end);
  const st = summarize(list, tags);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i);
    const ts = list.filter((t) => closeDate(t) === d);
    if (i >= 5 && !ts.length) continue; // weekends only when traded
    let r = 0, rn = 0;
    for (const t of ts) { const m = tradeMetrics(t, tags[t.id]); if (m.realizedR != null) { r += m.realizedR; rn++; } }
    days.push({ date: d, pnl: ts.reduce((s, t) => s + t.pnl, 0), count: ts.length, r: rn ? r : null });
  }
  let totalR = 0;
  for (const t of list) { const m = tradeMetrics(t, tags[t.id]); if (m.realizedR != null) totalR += m.realizedR; }
  // Best pattern of the week: most net P&L, at least one trade.
  const by = {};
  for (const t of list) { const p = tags[t.id]?.pattern; if (p && p !== IMPULSE) (by[p] ||= []).push(t); }
  const best = Object.entries(by).map(([name, ts]) => ({ name, st: summarize(ts, tags) }))
    .filter((x) => x.st.total > 0).sort((a, b) => b.st.total - a.st.total)[0] || null;
  // Discipline: share of the reviewed trades that followed the plan.
  let followed = 0, reviewed = 0;
  if (opts.planStatus) for (const t of list) { const s = opts.planStatus(t); if (s) { reviewed++; if (s === 'followed') followed++; } }
  const acct = +opts.accountSize || 0;
  return {
    monday, end, week: isoWeek(monday), trades: list.length, stats: st, days,
    tradedDays: days.filter((d) => d.count).length,
    totalR: st.rCount ? totalR : null,
    returnPct: acct > 0 ? st.total / acct : null,
    best: best && { name: best.name, total: best.st.total, winRate: best.st.winRate, count: best.st.count, avgR: best.st.avgR },
    discipline: reviewed ? { followed, reviewed, rate: followed / reviewed } : null,
    paper: list.length > 0 && list.every((t) => t.source === 'tv_paper' || t.account === 'paper'),
  };
}

// ---------- Drawing ----------

const THEMES = {
  dark: { page: '#0B0C0F', glow: '#2A2215', surface: '#15171C', surface2: '#1B1D23', ink: '#F2EFE9', ink2: '#A3A8B1', ink3: '#7C818B', hair: 'rgba(255,255,255,.08)',
    accent: '#FFB547', accentText: '#FFC56A', pos: '#7CC3F5', neg: '#F59A6E', posFill: '#5AB4F0', negFill: '#F08A5A', track: 'rgba(255,255,255,.06)' },
  light: { page: '#F4F2ED', glow: '#FFE9C4', surface: '#FFFFFF', surface2: '#FBFAF7', ink: '#16181D', ink2: '#555B66', ink3: '#6E737D', hair: 'rgba(0,0,0,.08)',
    accent: '#FFB547', accentText: '#A35F00', pos: '#1D6FB0', neg: '#C24E1F', posFill: '#2E86CC', negFill: '#DE6A3A', track: 'rgba(0,0,0,.05)' },
};
export const SIZES = { post: [1080, 1350], story: [1080, 1920] };
const DISPLAY = "'Space Grotesk', 'Inter', system-ui, sans-serif";
const TEXT = "'Inter', system-ui, sans-serif";
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WD = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const minus = (v) => (v < 0 ? '−' : v > 0 ? '+' : '');
export const fmtMoney = (v, dec = true) => minus(v) + '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dec ? 2 : 0, maximumFractionDigits: dec ? 2 : 0 });
const fmtMoneyShort = (v) => { const a = Math.abs(v); return minus(v) + '$' + (a >= 10000 ? (a / 1000).toFixed(0) + 'k' : a >= 1000 ? (a / 1000).toFixed(1) + 'k' : a.toFixed(0)); };
export const fmtR = (v, d = 1) => minus(+v.toFixed(d)) + Math.abs(v).toFixed(d) + ' R';
const fmtPct = (v, d = 1) => minus(+(v * 100).toFixed(d)) + Math.abs(v * 100).toFixed(d) + '%';

export function weekLabel(rc) {
  const a = new Date(utc(rc.monday)), b = new Date(utc(rc.days.length > 5 ? rc.end : addDays(rc.monday, 4)));
  const ma = MONTHS[a.getUTCMonth()], mb = MONTHS[b.getUTCMonth()];
  return ma === mb ? `${ma} ${a.getUTCDate()}–${b.getUTCDate()}, ${b.getUTCFullYear()}` : `${ma} ${a.getUTCDate()} – ${mb} ${b.getUTCDate()}, ${b.getUTCFullYear()}`;
}

// The headline of the week, with or without dollars.
export function headline(rc, hideMoney) {
  if (!hideMoney) return { value: fmtMoney(rc.stats.total, Math.abs(rc.stats.total) < 10000), label: 'Net P&L', sign: rc.stats.total };
  if (rc.totalR != null) return { value: fmtR(rc.totalR), label: rc.stats.rCount === rc.trades ? 'Net result in R' : `Net R · ${rc.stats.rCount} of ${rc.trades} trades with a stop`, sign: rc.totalR };
  if (rc.returnPct != null) return { value: fmtPct(rc.returnPct, 2), label: 'Return on the account', sign: rc.returnPct };
  return { value: rc.stats.winRate == null ? '–' : Math.round(rc.stats.winRate * 100) + '%', label: 'Win rate', sign: 0 };
}

function rrect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let s = text;
  while (s.length > 1 && ctx.measureText(s + '…').width > max) s = s.slice(0, -1);
  return s.trimEnd() + '…';
}

// Draws the recap on the canvas, sized for the format ('post' or 'story').
export function drawRecap(canvas, rc, { hideMoney = false, theme = 'dark', format = 'post' } = {}) {
  const [W, H] = SIZES[format] || SIZES.post;
  canvas.width = W; canvas.height = H;
  const c = THEMES[theme] || THEMES.dark;
  const ctx = canvas.getContext('2d');
  const P = 84; // side padding
  const IW = W - 2 * P;

  // Background: page colour with the app's warm glow at the top.
  ctx.fillStyle = c.page; ctx.fillRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W / 2, -H * 0.05, 0, W / 2, -H * 0.05, H * 0.75);
  g.addColorStop(0, c.glow); g.addColorStop(1, c.page);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);

  // Content height (fixed blocks); the story format centres it between header and footer.
  // Fixed-height content block; the taller story format centres it.
  const top = 72;
  let y = 214 + Math.max(0, (H - 1350) / 2);

  // Header: logo, name, week.
  const lg = ctx.createLinearGradient(P, top, P + 64, top + 64);
  lg.addColorStop(0, '#FFC56A'); lg.addColorStop(1, '#F0A030');
  ctx.fillStyle = lg; rrect(ctx, P, top, 64, 64, 18); ctx.fill();
  ctx.save(); ctx.translate(P + 7, top + 7); ctx.scale(50 / 18, 50 / 18);
  ctx.strokeStyle = '#14110B'; ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(3, 13); ctx.lineTo(7, 8); ctx.lineTo(10, 10); ctx.lineTo(15, 4); ctx.stroke(); ctx.restore();
  ctx.fillStyle = c.ink; ctx.font = `600 34px ${DISPLAY}`; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  ctx.fillText('Trade Review', P + 88, top + 32);
  ctx.textAlign = 'right'; ctx.fillStyle = c.ink2; ctx.font = `500 28px ${TEXT}`;
  ctx.fillText(`Week ${rc.week.week}`, W - P, top + 32);

  // Eyebrow + week range.
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = c.accentText; ctx.font = `600 24px ${TEXT}`;
  ctx.letterSpacing = '4px';
  ctx.fillText('WEEKLY RECAP', P, y);
  ctx.letterSpacing = '0px';
  ctx.fillStyle = c.ink2; ctx.font = `400 30px ${TEXT}`;
  const sub = weekLabel(rc) + (rc.paper ? '  ·  Paper' : '');
  ctx.fillText(sub, P, y + 46);
  y += 46;

  // Headline number.
  const hl = headline(rc, hideMoney);
  ctx.fillStyle = hl.sign > 0 ? c.pos : hl.sign < 0 ? c.neg : c.ink;
  let fs = 140;
  ctx.font = `600 ${fs}px ${DISPLAY}`;
  while (ctx.measureText(hl.value).width > IW && fs > 80) { fs -= 6; ctx.font = `600 ${fs}px ${DISPLAY}`; }
  ctx.fillText(hl.value, P - 6, y + 152);
  ctx.fillStyle = c.ink2; ctx.font = `400 28px ${TEXT}`;
  const n = rc.trades;
  ctx.fillText(`${hl.label}  ·  ${n} trade${n === 1 ? '' : 's'} over ${rc.tradedDays} day${rc.tradedDays === 1 ? '' : 's'}`, P, y + 202);
  y += 230;

  // Day bars.
  const barH = 190, labelGap = 40;
  const vals = rc.days.map((d) => (hideMoney ? d.r : d.pnl));
  const useVals = !hideMoney || vals.some((v) => v != null);
  const series = rc.days.map((d) => (hideMoney ? (useVals ? d.r || 0 : d.pnl) : d.pnl));
  const hi = Math.max(0, ...series), lo = Math.min(0, ...series), range = hi - lo || 1;
  const scale = barH / range;
  const zeroY = y + labelGap + hi * scale;
  const cols = rc.days.length, gap = 26, bw = (IW - gap * (cols - 1)) / cols;
  ctx.strokeStyle = c.hair; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(P, zeroY); ctx.lineTo(W - P, zeroY); ctx.stroke();
  rc.days.forEach((d, i) => {
    const x = P + i * (bw + gap), v = series[i];
    const h = Math.abs(v) * scale;
    if (d.count && h > 0.5) {
      ctx.fillStyle = v >= 0 ? c.posFill : c.negFill;
      const by = v >= 0 ? zeroY - h : zeroY;
      rrect(ctx, x, by, bw, Math.max(h, 6), Math.min(14, bw / 4, Math.max(h, 6) / 2)); ctx.fill();
    } else {
      ctx.fillStyle = c.track; rrect(ctx, x + bw / 2 - 5, zeroY - 5, 10, 10, 5); ctx.fill();
    }
    // value above / below the bar
    ctx.textAlign = 'center';
    if (d.count && (!hideMoney || d.r != null)) {
      ctx.font = `600 24px ${TEXT}`; ctx.fillStyle = v >= 0 ? c.pos : c.neg;
      const label = hideMoney ? fmtR(d.r) : fmtMoneyShort(d.pnl);
      ctx.fillText(label, x + bw / 2, v >= 0 ? zeroY - h - 14 : zeroY + h + 34);
    }
    ctx.font = `500 24px ${TEXT}`; ctx.fillStyle = d.count ? c.ink2 : c.ink3;
    ctx.fillText(WD[(new Date(utc(d.date)).getUTCDay() + 6) % 7], x + bw / 2, y + labelGap + barH + 66);
  });
  ctx.textAlign = 'left';
  y += labelGap + barH + 102;

  // 2 × 2 stat tiles.
  const st = rc.stats;
  const tiles = [
    { k: 'Win rate', v: st.winRate == null ? '–' : Math.round(st.winRate * 100) + '%', s: `${st.wins} W · ${st.losses} L${st.breakeven ? ` · ${st.breakeven} BE` : ''}` },
    { k: 'Avg R per trade', v: st.avgR == null ? '–' : fmtR(st.avgR, 2), s: st.avgPlannedRR != null ? `planned 1 : ${st.avgPlannedRR.toFixed(1)}` : st.avgR == null ? 'add stops to see it' : `${st.rCount} trade${st.rCount === 1 ? '' : 's'} with a stop`, tone: st.avgR },
    { k: 'Best pattern', v: rc.best ? rc.best.name : '–', s: rc.best ? (hideMoney ? `${Math.round(rc.best.winRate * 100)}% win · ${rc.best.count} trade${rc.best.count === 1 ? '' : 's'}${rc.best.avgR != null ? ' · ' + fmtR(rc.best.avgR) : ''}` : `${fmtMoney(rc.best.total, false)} · ${rc.best.count} trade${rc.best.count === 1 ? '' : 's'}`) : 'no winning pattern', small: true },
    { k: 'Discipline', v: rc.discipline ? Math.round(rc.discipline.rate * 100) + '%' : '–', s: rc.discipline ? `plan followed on ${rc.discipline.followed} of ${rc.discipline.reviewed}` : 'review trades to track it', meter: rc.discipline?.rate },
  ];
  const tg = 22, tw = (IW - tg) / 2, th = 176;
  tiles.forEach((t, i) => {
    const x = P + (i % 2) * (tw + tg), ty = y + Math.floor(i / 2) * (th + tg);
    const sg = ctx.createLinearGradient(0, ty, 0, ty + th);
    sg.addColorStop(0, c.surface2); sg.addColorStop(1, c.surface);
    ctx.fillStyle = sg; rrect(ctx, x, ty, tw, th, 30); ctx.fill();
    ctx.strokeStyle = c.hair; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = c.ink3; ctx.font = `500 24px ${TEXT}`;
    ctx.fillText(t.k, x + 32, ty + 50);
    ctx.fillStyle = t.tone > 0 ? c.pos : t.tone < 0 ? c.neg : c.ink;
    ctx.font = `600 ${t.small ? 44 : 58}px ${DISPLAY}`;
    ctx.fillText(fit(ctx, t.v, tw - 64), x + 32, ty + (t.small ? 108 : 114));
    ctx.fillStyle = c.ink2; ctx.font = `400 23px ${TEXT}`;
    ctx.fillText(fit(ctx, t.s, tw - 64), x + 32, ty + 150);
    if (t.meter != null) {
      const mx = x + tw - 32 - 120, my = ty + 94;
      ctx.fillStyle = c.track; rrect(ctx, mx, my, 120, 10, 5); ctx.fill();
      ctx.fillStyle = c.accent; rrect(ctx, mx, my, Math.max(10, 120 * t.meter), 10, 5); ctx.fill();
    }
  });

  // Footer.
  ctx.fillStyle = c.ink3; ctx.font = `400 22px ${TEXT}`; ctx.textBaseline = 'alphabetic';
  ctx.fillText(hideMoney ? 'Amounts hidden · results in R' : 'Results net of fees', P, H - 58);
  ctx.textAlign = 'right';
  ctx.fillText('Reviewed with Trade Review', W - P, H - 58);
  ctx.textAlign = 'left';
  return canvas;
}
