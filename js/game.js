// Gamification: XP, levels, streaks, weekly challenges, badges, edge labels.
// XP rewards process and discipline (reviewing, studying, following the plan), never P/L.
import { IMPULSE, patternGroup } from './core.js';

const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
export const today = () => iso(new Date());

export function logActivity(settings, type, n = 1) {
  const a = (settings.activity ||= {});
  const d = today();
  (a[d] ||= {})[type] = (a[d][type] || 0) + n;
  // keep ~6 months
  const cut = iso(addDays(new Date(), -190));
  for (const k of Object.keys(a)) if (k < cut) delete a[k];
}

// Streaks count calendar days with any activity; weekends without activity don't break a streak.
export function streaks(settings) {
  const a = settings.activity || {};
  const active = (d) => a[iso(d)] && Object.values(a[iso(d)]).some((v) => v > 0);
  const weekend = (d) => d.getDay() === 0 || d.getDay() === 6;
  let cur = 0;
  let d = new Date();
  if (!active(d)) d = addDays(d, -1); // today not done yet: streak still alive from yesterday
  for (let i = 0; i < 400; i++, d = addDays(d, -1)) {
    if (active(d)) cur++;
    else if (!weekend(d)) break;
  }
  // best streak over the stored history
  const days = Object.keys(a).sort();
  let best = 0, run = 0, prev = null;
  if (days.length) {
    for (let x = new Date(days[0] + 'T12:00:00'); iso(x) <= today(); x = addDays(x, 1)) {
      if (active(x)) { run++; best = Math.max(best, run); } else if (!weekend(x)) run = 0;
      prev = x;
    }
  }
  return { current: cur, best: Math.max(best, cur), activeDays: Object.keys(a).filter((k) => Object.values(a[k]).some((v) => v > 0)).length, doneToday: !!(a[today()] && Object.values(a[today()]).some((v) => v > 0)) };
}

const RANKS = [[1, 'Rookie'], [3, 'Chart Reader'], [5, 'Setup Hunter'], [8, 'Tape Sniper'], [12, 'Edge Builder'], [16, 'Playbook Master'], [20, 'Legend']];
export const rankFor = (lvl) => RANKS.filter(([l]) => lvl >= l).pop()[1];
// Level L needs 150 × L XP to reach L+1.
export function levelFor(xp) {
  let lvl = 1, base = 0;
  while (xp >= base + 150 * lvl) { base += 150 * lvl; lvl++; }
  return { level: lvl, into: xp - base, need: 150 * lvl, rank: rankFor(lvl) };
}

export function weekId(d = new Date()) {
  const x = new Date(d); const day = (x.getDay() + 6) % 7; x.setDate(x.getDate() - day);
  return iso(x); // Monday of the week
}
const weekDays = () => { const m = new Date(weekId() + 'T12:00:00'); return [...Array(7)].map((_, i) => iso(addDays(m, i))); };

export function challenges(state, trades, planStatus) {
  const days = weekDays();
  const a = state.settings.activity || {};
  const sum = (k) => days.reduce((s, d) => s + ((a[d] && a[d][k]) || 0), 0);
  const wk = trades.filter((t) => !t.open && days.includes(t.date));
  const reviewed = wk.filter((t) => planStatus(t) != null).length;
  const impulse = wk.filter((t) => state.tags[t.id]?.pattern === IMPULSE).length;
  const list = [];
  if (wk.length) list.push({ id: 'review', title: 'Review every trade of the week', note: 'Pattern + plan respected yes/no', have: reviewed, need: wk.length });
  // The rest rotates from week to week so it doesn't get repetitive, and never asks for what your data can't give yet.
  const focus = state.settings.focus && state.settings.patterns.some((g) => g.group === state.settings.focus) ? state.settings.focus : '';
  const libN = state.library.filter((e) => !focus || e.pattern === focus).length;
  const pool = [
    { id: 'lib3', title: focus ? `Find 3 new examples of ${focus}` : 'Add 3 charts to your library', note: 'Search them yourself: that is how the eye learns', have: focus ? sum('lib:' + focus) : sum('lib'), need: 3 },
    ...(libN >= 1 ? [{ id: 'sim3', title: 'Run 3 simulator sessions', note: 'Practice the execution', have: sum('sim'), need: 3 }] : []),
    ...(libN >= 3 ? [{ id: 'mystery5', title: focus ? `Trade 5 ${focus} charts blind` : 'Trade 5 mystery charts', note: 'Ticker and date hidden until the end', have: sum('mystery'), need: 5 }] : []),
    ...(libN >= 8 ? [{ id: 'quiz10', title: 'Quiz: 10 charts', note: `${sum('quizOk')} right so far`, have: sum('quiz'), need: 10 }] : []),
    ...(libN >= 8 ? [{ id: 'quiz8ok', title: 'Get 8 quiz answers right', note: 'Spaced repetition brings back your misses', have: sum('quizOk'), need: 8 }] : []),
    { id: 'rules', title: 'Write or improve the rules of a pattern', note: 'Playbook › pattern › rules', have: sum('rules') ? 1 : 0, need: 1 },
    { id: 'days4', title: 'Study 4 days this week', note: 'Any review, example, quiz or simulation', have: days.filter((d) => a[d] && Object.values(a[d]).some((v) => v > 0)).length, need: 4 },
  ];
  // pick 3 per week, stable within the week
  let seed = [...weekId()].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const order = pool.map((c) => [rnd(), c]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
  list.push(...order.slice(0, wk.length ? 2 : 3));
  if (wk.length >= 3) list.push({ id: 'noimp', title: 'Zero impulse trades', note: impulse ? `${impulse} off-plan trade${impulse > 1 ? 's' : ''} this week` : 'Keep it clean', have: impulse ? 0 : 1, need: 1, failed: impulse > 0 });
  for (const c of list) c.done = !c.failed && c.have >= c.need;
  return { week: weekId(), list };
}

// Record completed challenges so their XP is kept after the week ends.
export function recordChallenges(settings, ch) {
  const done = (settings.challengesDone ||= {});
  let added = 0;
  for (const c of ch.list) { const k = ch.week + ':' + c.id; if (c.done && !done[k]) { done[k] = true; added++; } }
  return added;
}

export function xpBreakdown(state, trades, planStatus) {
  const closed = trades.filter((t) => !t.open);
  const reviewed = closed.filter((t) => planStatus(t) != null).length;
  const followed = closed.filter((t) => planStatus(t) === 'followed').length;
  const pb = state.settings.playbook || {};
  const withRules = Object.values(pb).filter((r) => (r.criteria || []).length).length;
  const tr = state.settings.train || { n: 0, ok: 0 };
  const st = streaks(state.settings);
  const chal = Object.keys(state.settings.challengesDone || {}).length;
  const parts = [
    ['Trades reviewed', reviewed, 10],
    ['Plan respected', followed, 15],
    ['Library charts', state.library.length, 5],
    ['Patterns with rules', withRules, 20],
    ['Quiz right', tr.ok || 0, 5],
    ['Quiz tries', (tr.n || 0) - (tr.ok || 0), 1],
    ['Simulator sessions', (state.sims || []).length, 10],
    ['Active days', st.activeDays, 5],
    ['Weekly challenges', chal, 50],
  ];
  const xp = parts.reduce((s, [, n, w]) => s + n * w, 0);
  return { xp, parts, ...levelFor(xp), streak: st };
}

// ---- badges
const B = (id, name, desc, glyph, colors, test) => ({ id, name, desc, glyph, colors, test });
export const BADGES = [
  B('first', 'First Review', 'Review your first trade', '★', ['#2ee6ff', '#8b5cf6'], (c) => c.reviewed >= 1),
  B('fire5', 'On Fire', '5-day streak', '🔥', ['#ff8a3d', '#ff3d8b'], (c) => c.bestStreak >= 5),
  B('fire20', 'Unstoppable', '20-day streak', '⚡', ['#ffd23d', '#ff3d8b'], (c) => c.bestStreak >= 20),
  B('lib25', 'Collector', '25 library charts', '▤', ['#41f0a8', '#2ee6ff'], (c) => c.lib >= 25),
  B('lib100', 'Archivist', '100 library charts', '◆', ['#8b5cf6', '#ff3d8b'], (c) => c.lib >= 100),
  B('arch', 'Architect', 'Rules written for 3 patterns', '⌂', ['#ffd23d', '#ff8a3d'], (c) => c.withRules >= 3),
  B('disc10', 'Disciplined', '10 trades in a row within plan', '✓', ['#41f0a8', '#22d39a'], (c) => c.planRun >= 10),
  B('eye50', 'Sharp Eye', '50 quiz charts right', '◉', ['#2ee6ff', '#41f0a8'], (c) => c.quizOk >= 50),
  B('hawk', 'Hawk Eye', '90% accuracy over 20+ quiz charts', '✦', ['#ffd23d', '#2ee6ff'], (c) => c.quizN >= 20 && c.quizOk / c.quizN >= 0.9),
  B('pilot', 'Sim Pilot', '10 simulator sessions', '✈', ['#ff3d8b', '#8b5cf6'], (c) => c.sims >= 10),
  B('cold', 'Cold Blood', 'A week of 5+ trades with zero impulse', '❄', ['#2ee6ff', '#8b5cf6'], (c) => c.coldWeek),
  B('green', 'Green Month', 'A month with 10+ trades in profit', '$', ['#41f0a8', '#ffd23d'], (c) => c.greenMonth),
];

export function badgeContext(state, trades, planStatus) {
  const closed = trades.filter((t) => !t.open).sort((a, b) => (a.entryTime < b.entryTime ? -1 : 1));
  let run = 0, planRun = 0;
  for (const t of closed) { const s = planStatus(t); if (s === 'followed') { run++; planRun = Math.max(planRun, run); } else if (s === 'broken') run = 0; }
  const weeks = {}, months = {};
  for (const t of closed) {
    const w = weekId(new Date(t.date + 'T12:00:00'));
    (weeks[w] ||= { n: 0, imp: 0 }).n++;
    if (state.tags[t.id]?.pattern === IMPULSE) weeks[w].imp++;
    const m = t.date.slice(0, 7);
    (months[m] ||= { n: 0, pnl: 0 }).n++; months[m].pnl += t.pnl;
  }
  const tr = state.settings.train || {};
  return {
    reviewed: closed.filter((t) => planStatus(t) != null).length,
    bestStreak: streaks(state.settings).best,
    lib: state.library.length,
    withRules: Object.values(state.settings.playbook || {}).filter((r) => (r.criteria || []).length).length,
    planRun, quizOk: tr.ok || 0, quizN: tr.n || 0, sims: (state.sims || []).length,
    coldWeek: Object.values(weeks).some((w) => w.n >= 5 && !w.imp),
    greenMonth: Object.values(months).some((m) => m.n >= 10 && m.pnl > 0),
  };
}

export function badgeSvg(b, i = 0) {
  const id = 'bg' + b.id + i;
  return `<svg viewBox="0 0 64 64" aria-hidden="true"><defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${b.colors[0]}"/><stop offset="1" stop-color="${b.colors[1]}"/></linearGradient></defs>
    <path d="M32 3 L56 17 L56 47 L32 61 L8 47 L8 17 Z" fill="url(#${id})"/>
    <path d="M32 9 L51 20 L51 44 L32 55 L13 44 L13 20 Z" fill="#120a26" opacity=".35"/>
    <text x="32" y="41" text-anchor="middle" font-size="22" font-family="Rubik, sans-serif" font-weight="800" fill="#fff">${b.glyph}</text></svg>`;
}

// ---- edge label per pattern (expectancy and sample size)
export function edgeLabel(st) {
  if (st.count < 10) return { cls: 'unproven', text: st.count ? `Unproven · ${st.count}/10 trades` : 'No trades yet' };
  const e = st.avgR != null ? st.avgR : st.avgPnl > 0 ? 0.1 : -0.1;
  if (e < 0) return { cls: 'negative', text: 'Negative edge' };
  if (st.count >= 20 && e >= 0.3) return { cls: 'strong', text: 'Strong edge' };
  return { cls: 'promising', text: 'Promising edge' };
}
