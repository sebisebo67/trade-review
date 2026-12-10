// Chart indicators: settings model, maths, and how each one is drawn.
// An indicator is { id, type, on, color, p?, k?, fast?, slow?, sig? } and lives in settings.chInds.

export const PALETTE = ['#FFB547', '#B39DFF', '#5ED3C9', '#F28DC7', '#7FA8FF', '#9BE27A', '#C9CDD6', '#FF8A65'];

export const TYPES = {
  vwap: { name: 'VWAP', pane: 'price', params: [] },
  ema: { name: 'EMA', pane: 'price', params: [['p', 'Length', 2, 500]] },
  sma: { name: 'SMA', pane: 'price', params: [['p', 'Length', 2, 500]] },
  bb: { name: 'Bollinger', pane: 'price', params: [['p', 'Length', 2, 200], ['k', 'StdDev', 0.5, 5]] },
  rsi: { name: 'RSI', pane: 'osc', params: [['p', 'Length', 2, 100]] },
  macd: { name: 'MACD', pane: 'osc', params: [['fast', 'Fast', 2, 100], ['slow', 'Slow', 3, 200], ['sig', 'Signal', 2, 50]] },
};

const DEFAULT_PARAMS = { vwap: {}, ema: { p: 9 }, sma: { p: 50 }, bb: { p: 20, k: 2 }, rsi: { p: 14 }, macd: { fast: 12, slow: 26, sig: 9 } };

let seq = 0;
const newId = () => 'i' + Date.now().toString(36) + (seq++).toString(36);

export function make(type, color) {
  return { id: newId(), type, on: true, color, ...DEFAULT_PARAMS[type] };
}

export function label(ind) {
  const t = TYPES[ind.type];
  if (ind.type === 'vwap') return 'VWAP';
  if (ind.type === 'bb') return `BB ${ind.p} ${ind.k}`;
  if (ind.type === 'macd') return `MACD ${ind.fast} ${ind.slow} ${ind.sig}`;
  return `${t.name} ${ind.p}`;
}

// Bring older settings (chVwap + chMAs) into the new list, once.
export function migrate(settings) {
  if (Array.isArray(settings.chInds)) return settings.chInds;
  const out = [{ ...make('vwap', PALETTE[0]), on: settings.chVwap !== false }];
  const mas = Array.isArray(settings.chMAs) ? settings.chMAs : [{ t: 'ema', p: 9, on: true }, { t: 'ema', p: 20, on: false }, { t: 'sma', p: 200, on: false }];
  mas.forEach((m, i) => out.push({ ...make(m.t === 'sma' ? 'sma' : 'ema', PALETTE[(i + 1) % PALETTE.length]), p: m.p, on: !!m.on }));
  settings.chInds = out;
  return out;
}

const emaArr = (src, p) => {
  const a = 2 / (p + 1); let e = null; let n = 0;
  return src.map((v) => {
    if (v == null) return null;
    e = e == null ? v : v * a + e * (1 - a); n++;
    return n >= p ? e : null;
  });
};
const smaArr = (src, p) => {
  let s = 0; const out = [];
  src.forEach((v, i) => { s += v; if (i >= p) s -= src[i - p]; out.push(i >= p - 1 ? s / p : null); });
  return out;
};

// Returns { key: values[] } aligned with data.
export function compute(ind, data) {
  const close = data.map((b) => b.close);
  switch (ind.type) {
    case 'vwap': return { v: data.map((b) => b.vwap ?? null) };
    case 'ema': return { v: emaArr(close, ind.p) };
    case 'sma': return { v: smaArr(close, ind.p) };
    case 'bb': {
      const m = smaArr(close, ind.p), up = [], lo = [];
      close.forEach((_, i) => {
        if (m[i] == null) { up.push(null); lo.push(null); return; }
        let s = 0; for (let j = i - ind.p + 1; j <= i; j++) s += (close[j] - m[i]) ** 2;
        const sd = Math.sqrt(s / ind.p);
        up.push(m[i] + ind.k * sd); lo.push(m[i] - ind.k * sd);
      });
      return { m, up, lo };
    }
    case 'rsi': {
      const out = [null]; let g = 0, l = 0;
      for (let i = 1; i < close.length; i++) {
        const d = close[i] - close[i - 1], up = Math.max(0, d), dn = Math.max(0, -d);
        if (i <= ind.p) { g += up / ind.p; l += dn / ind.p; out.push(i === ind.p ? (l ? 100 - 100 / (1 + g / l) : 100) : null); continue; }
        g = (g * (ind.p - 1) + up) / ind.p; l = (l * (ind.p - 1) + dn) / ind.p;
        out.push(l ? 100 - 100 / (1 + g / l) : 100);
      }
      return { v: out };
    }
    case 'macd': {
      const f = emaArr(close, ind.fast), s = emaArr(close, ind.slow);
      const macd = close.map((_, i) => (f[i] != null && s[i] != null ? f[i] - s[i] : null));
      const sig = emaArr(macd, ind.sig);
      return { macd, sig, hist: macd.map((v, i) => (v != null && sig[i] != null ? v - sig[i] : null)) };
    }
    default: return {};
  }
}

// How each output is drawn: series kind, colour and width.
export function outputs(ind, alpha) {
  switch (ind.type) {
    case 'bb': return [
      { key: 'up', kind: 'line', color: ind.color, width: 1 },
      { key: 'm', kind: 'line', color: alpha(ind.color, 0.55), width: 1, dashed: true },
      { key: 'lo', kind: 'line', color: ind.color, width: 1 },
    ];
    case 'macd': return [
      { key: 'hist', kind: 'hist' },
      { key: 'macd', kind: 'line', color: ind.color, width: 1.5 },
      { key: 'sig', kind: 'line', color: '#FF8A65', width: 1.2 },
    ];
    case 'rsi': return [{ key: 'v', kind: 'line', color: ind.color, width: 1.5, levels: [70, 30] }];
    default: return [{ key: 'v', kind: 'line', color: ind.color, width: ind.type === 'vwap' ? 1.6 : 1.5 }];
  }
}
