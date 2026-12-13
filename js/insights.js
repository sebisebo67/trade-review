// Automatic insights: short, data-driven observations about the trader's own
// results ("your shorts after 11:00 lose 70% of the time").
//
// Credibility rules:
// - a segment needs MIN_SEG decided trades, and the rest of the sample too;
// - a difference is only reported when it is large enough to matter and unlikely
//   to be noise: z (win rate) or Welch t (P&L per trade) above Z_MIN. The bar is
//   high (p < 0.005) because ~45 segments are tested on every refresh; on random
//   data this yields well under one spurious insight per 100-trade journal;
// - every insight carries its sample size so the user can judge it.
// Pure module: no DOM, no state; app.js renders the result.

export const MIN_TRADES = 20;   // closed trades before any statistical insight
const MIN_SEG = 10;             // decided trades in a segment (and outside it)
const MIN_WR_DIFF = 0.15;       // win-rate gap worth mentioning
const Z_MIN = 2.6;

const IMPULSE = '__impulse';
const hourOf = (t) => +t.entryTime.slice(11, 13) + +t.entryTime.slice(14, 16) / 60;
const minsHeld = (t) => (t.exitTime ? (Date.parse(t.exitTime) - Date.parse(t.entryTime)) / 60000 : null);
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const variance = (a) => { const m = mean(a); return a.length > 1 ? a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1) : 0; };
const pct = (v) => Math.round(v * 100) + '%';
const usd = (v) => (v < 0 ? '−$' : '+$') + Math.abs(v).toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : 2, minimumFractionDigits: Math.abs(v) >= 100 ? 0 : 2 });
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// Two-proportion z statistic (pooled).
function zProp(w1, n1, w2, n2) {
  const p = (w1 + w2) / (n1 + n2);
  const se = Math.sqrt(p * (1 - p) * (1 / n1 + 1 / n2));
  return se > 0 ? (w1 / n1 - w2 / n2) / se : 0;
}
// Welch t statistic on two samples of P&L.
function tWelch(a, b) {
  const se = Math.sqrt(variance(a) / a.length + variance(b) / b.length);
  return se > 0 ? (mean(a) - mean(b)) / se : 0;
}

// Segments: each is a set of "parts" (dimension:value) with a predicate and a
// phrase. Combined side × time segments give the most actionable sentences.
function segments(closed) {
  const sides = [
    { part: 'side:long', label: 'longs', f: (t) => t.side === 'long' },
    { part: 'side:short', label: 'shorts', f: (t) => t.side === 'short' },
  ];
  const times = [
    { part: 'time:pre', label: 'before the open', f: (t) => hourOf(t) < 9.5 },
    { part: 'time:first30', label: 'in the first 30 minutes', f: (t) => hourOf(t) >= 9.5 && hourOf(t) < 10 },
    { part: 'time:before10', label: 'before 10:00', f: (t) => hourOf(t) < 10 },
    { part: 'time:after11', label: 'after 11:00', f: (t) => hourOf(t) >= 11 },
    { part: 'time:midday', label: 'between 12:00 and 14:00', f: (t) => hourOf(t) >= 12 && hourOf(t) < 14 },
    { part: 'time:after14', label: 'after 14:00', f: (t) => hourOf(t) >= 14 },
  ];
  const out = [];
  for (const s of sides) out.push({ parts: [s.part], subject: `Your ${s.label}`, f: s.f });
  for (const tm of times) out.push({ parts: [tm.part], subject: `Trades taken ${tm.label}`, f: tm.f });
  for (const s of sides) for (const tm of times) out.push({ parts: [s.part, tm.part], subject: `Your ${s.label} ${tm.label}`, f: (t) => s.f(t) && tm.f(t) });
  for (let d = 1; d <= 5; d++) out.push({ parts: ['dow:' + d], subject: `Your ${WEEKDAYS[d]} trades`, f: (t) => new Date(t.date + 'T12:00:00').getDay() === d });
  out.push({ parts: ['hold:quick'], subject: 'Trades held under 5 minutes', f: (t) => minsHeld(t) != null && minsHeld(t) < 5 });
  out.push({ parts: ['hold:long'], subject: 'Trades held over an hour', f: (t) => minsHeld(t) != null && minsHeld(t) >= 60 && t.exitTime.slice(0, 10) === t.date });
  out.push({ parts: ['price:under5'], subject: 'Your trades on stocks under $5', f: (t) => t.entryPrice > 0 && t.entryPrice < 5 });
  out.push({ parts: ['price:over20'], subject: 'Your trades on stocks over $20', f: (t) => t.entryPrice >= 20 });

  // Context of the day: rank of the trade in its day, and trades right after a loss.
  const byDay = {};
  for (const t of closed) (byDay[t.date] ||= []).push(t);
  const rank = new Map(), afterLoss = new Set();
  for (const ts of Object.values(byDay)) {
    ts.sort((a, b) => (a.entryTime < b.entryTime ? -1 : 1));
    ts.forEach((t, i) => {
      rank.set(t, i + 1);
      const prev = ts.slice(0, i).filter((p) => p.exitTime && p.exitTime <= t.entryTime).pop();
      if (prev && prev.pnl < 0 && (Date.parse(t.entryTime) - Date.parse(prev.exitTime)) / 60000 <= 30) afterLoss.add(t);
    });
  }
  out.push({ parts: ['ctx:4th+'], subject: 'From your 4th trade of the day on, trades', f: (t) => rank.get(t) >= 4 });
  out.push({ parts: ['ctx:afterloss'], subject: 'Trades taken within 30 minutes of a loss', f: (t) => afterLoss.has(t) });
  return out;
}

function segmentInsights(closed) {
  const decided = closed.filter((t) => t.pnl !== 0);
  const out = [];
  for (const seg of segments(closed)) {
    const inS = decided.filter(seg.f), outS = decided.filter((t) => !seg.f(t));
    if (inS.length < MIN_SEG || outS.length < MIN_SEG) continue;
    const w1 = inS.filter((t) => t.pnl > 0).length, w2 = outS.filter((t) => t.pnl > 0).length;
    const wr1 = w1 / inS.length, wr2 = w2 / outS.length;
    const z = zProp(w1, inS.length, w2, outS.length);
    const a = inS.map((t) => t.pnl), b = outS.map((t) => t.pnl);
    const e1 = mean(a), e2 = mean(b), tt = tWelch(a, b);
    const net = a.reduce((s, x) => s + x, 0);
    const n = inS.length;
    const base = { parts: seg.parts, n, kind: 'segment', members: new Set(inS) };
    const scale = mean(decided.map((t) => Math.abs(t.pnl))) || 1;
    // Win rate: say "lose X% of the time" for the weak side, "win X%" for the strong side.
    if (Math.abs(wr1 - wr2) >= MIN_WR_DIFF && Math.abs(z) >= Z_MIN) {
      const lose = wr1 < wr2;
      out.push({
        ...base, id: `seg:${seg.parts.join('+')}:wr${lose ? '-' : '+'}`, tone: lose ? 'neg' : 'pos', score: Math.abs(z), effect: Math.abs(wr1 - wr2) * 2,
        title: `${seg.subject} ${lose ? `lose ${pct(1 - wr1)}` : `win ${pct(wr1)}`} of the time`,
        detail: `${n} trades · win rate ${pct(wr1)} vs ${pct(wr2)} otherwise · ${usd(net)} net`,
      });
    }
    // Expectancy: average P&L per trade clearly different from the rest.
    // Only phrased when it reads true on its own: a losing segment, or a winning one.
    const neg = e1 < e2;
    if (Math.abs(tt) >= Z_MIN && Math.abs(e1 - e2) >= 0.3 * scale && (neg ? e1 < 0 : e1 > 0)) {
      out.push({
        ...base, id: `seg:${seg.parts.join('+')}:ev${neg ? '-' : '+'}`, tone: neg ? 'neg' : 'pos', score: Math.abs(tt) * 0.95, effect: Math.abs(e1 - e2) / scale,
        title: neg ? `${seg.subject} cost you ${usd(-e1).slice(1)} each on average` : `${seg.subject} make ${usd(e1)} each on average`,
        detail: `${n} trades · ${usd(e1)} per trade vs ${usd(e2)} otherwise · ${usd(net)} net`,
      });
    }
  }
  return out;
}

// Best (and worst) pattern of the current calendar month.
function patternOfMonth(monthTrades, tags, monthName) {
  const by = {};
  for (const t of monthTrades) { const p = tags[t.id]?.pattern; if (p && p !== IMPULSE) (by[p] ||= []).push(t); }
  const rows = Object.entries(by).filter(([, ts]) => ts.length >= 5).map(([p, ts]) => {
    const total = ts.reduce((s, t) => s + t.pnl, 0);
    const d = ts.filter((t) => t.pnl !== 0);
    return { p, n: ts.length, total, wr: d.length ? d.filter((t) => t.pnl > 0).length / d.length : null };
  }).sort((a, b) => b.total - a.total);
  const out = [];
  const label = (p) => p.replace(' / ', ' › ');
  const best = rows[0];
  if (best && best.total > 0) out.push({
    id: `pat:best:${monthName}:${best.p}`, kind: 'pattern', tone: 'pos', score: 2.2, n: best.n, pattern: best.p,
    title: `Your best pattern in ${monthName}: ${label(best.p)}`,
    detail: `${best.n} trades · ${best.wr == null ? '' : 'win rate ' + pct(best.wr) + ' · '}${usd(best.total)} net`,
  });
  const worst = rows[rows.length - 1];
  if (worst && worst !== best && worst.total < 0) out.push({
    id: `pat:worst:${monthName}:${worst.p}`, kind: 'pattern', tone: 'neg', score: 2.0, n: worst.n, pattern: worst.p,
    title: `${label(worst.p)} is your weakest pattern in ${monthName}`,
    detail: `${worst.n} trades · ${worst.wr == null ? '' : 'win rate ' + pct(worst.wr) + ' · '}${usd(worst.total)} net`,
  });
  return out;
}

// Plan followed vs broken, and the costliest mistake.
function disciplineInsights(closed, tags, planStatus) {
  const out = [];
  const fol = closed.filter((t) => planStatus(t) === 'followed').map((t) => t.pnl);
  const brk = closed.filter((t) => planStatus(t) === 'broken').map((t) => t.pnl);
  if (fol.length >= 5 && brk.length >= 5) {
    const ef = mean(fol), eb = mean(brk), tt = tWelch(fol, brk);
    if (ef > eb && tt >= Z_MIN) out.push({
      id: 'plan:pays', kind: 'plan', tone: 'pos', score: Math.max(2.4, tt), n: fol.length + brk.length,
      title: `Following your plan pays: ${usd(ef)} per trade vs ${usd(eb)} when you break it`,
      detail: `${fol.length} trades on plan · ${brk.length} off plan`,
    });
    else if (eb > ef && -tt >= Z_MIN) out.push({
      id: 'plan:review', kind: 'plan', tone: 'neutral', score: 2.0, n: fol.length + brk.length,
      title: 'Your off-plan trades did better than your on-plan ones: your rules may need a review',
      detail: `${usd(ef)} per trade on plan (${fol.length}) vs ${usd(eb)} off plan (${brk.length})`,
    });
  }
  const byM = {};
  for (const t of closed) for (const m of tags[t.id]?.mistakes || []) (byM[m] ||= []).push(t.pnl);
  const losses = closed.filter((t) => t.pnl < 0).map((t) => -t.pnl);
  const avgLoss = losses.length ? mean(losses) : 1;
  const worst = Object.entries(byM).filter(([, a]) => a.length >= 3).map(([m, a]) => ({ m, n: a.length, total: a.reduce((s, x) => s + x, 0) })).sort((a, b) => a.total - b.total)[0];
  if (worst && worst.total < 0) out.push({
    id: `mistake:${worst.m}`, kind: 'mistake', tone: 'neg', score: 1.8 + Math.min(1.5, -worst.total / avgLoss / 5), n: worst.n,
    title: `“${worst.m}” cost you ${usd(-worst.total).slice(1)}`,
    detail: `${worst.n} trades tagged with this mistake`,
  });
  return out;
}

// Insights that mostly cover the same trades with the same tone ("after 11:00"
// and "shorts after 11:00", or "first 30 minutes" and "before 10:00") collapse
// into one. The more specific one wins unless its effect is clearly smaller.
function overlaps(a, b) {
  if (!a.members || !b.members || a.tone !== b.tone) return false;
  let common = 0;
  for (const t of a.members) if (b.members.has(t)) common++;
  return common >= 0.5 * Math.max(a.members.size, b.members.size);
}
const better = (c, k) => (c.parts.length > k.parts.length ? c.effect >= 0.85 * k.effect : c.parts.length < k.parts.length ? c.effect > k.effect / 0.85 : c.effect > k.effect * 1.15);
function dedupe(list) {
  const kept = [];
  for (const c of list) {
    const i = kept.findIndex((k) => overlaps(k, c));
    if (i < 0) kept.push(c);
    else if (better(c, kept[i])) kept[i] = { ...c, score: Math.max(c.score, kept[i].score) };
  }
  // A replacement can now overlap another kept insight: keep the first.
  return kept.filter((c, i) => !kept.slice(0, i).some((k) => overlaps(k, c))).map(({ members, effect, ...x }) => x);
}

// trades: closed and open trades of the selected period/account.
// monthTrades: trades of the current calendar month (same account filter).
export function computeInsights({ trades, monthTrades = [], tags = {}, planStatus = () => null, now = new Date() }) {
  const closed = trades.filter((t) => !t.open && t.entryTime);
  const monthName = now.toLocaleDateString('en-US', { month: 'long' });
  const out = [
    ...patternOfMonth(monthTrades.filter((t) => !t.open), tags, monthName),
    ...disciplineInsights(closed, tags, planStatus),
  ];
  if (closed.length >= MIN_TRADES) out.push(...segmentInsights(closed));
  out.sort((a, b) => b.score - a.score);
  return dedupe(out);
}
