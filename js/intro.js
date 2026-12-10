// Opening animation: your price line draws itself, the community's lines converge onto it,
// it folds into the logo, the name rises, then the logo glides into the header.
// Full version once a day; otherwise a short logo glide. Tap to skip. Then sign-in if needed.

const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 1 - Math.pow(1 - t, 3));
const eio = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const lerp = (a, b, f) => a.map((p, i) => [p[0] + (b[i][0] - p[0]) * f, p[1] + (b[i][1] - p[1]) * f]);
const N = 24;

function resample(pts, n) {
  const seg = []; let L = 0;
  for (let i = 1; i < pts.length; i++) { const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); seg.push(d); L += d; }
  const out = [];
  for (let k = 0; k < n; k++) {
    let t = (L * k) / (n - 1), i = 0;
    while (i < seg.length - 1 && t > seg[i]) { t -= seg[i]; i++; }
    const f = seg[i] ? Math.min(1, t / seg[i]) : 0;
    out.push([pts[i][0] + (pts[i + 1][0] - pts[i][0]) * f, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * f]);
  }
  return out;
}
const ZIG = resample([[3, 13], [7, 8], [10, 10], [15, 4]], N); // the logo's line, in an 18-unit box
const logoAt = (cx, cy, s) => ZIG.map(([a, b]) => [cx + ((a - 9) * s) / 18, cy + ((b - 9) * s) / 18]);

const today = () => new Date().toISOString().slice(0, 10);

export async function runIntro({ needLogin, signIn, resetPassword, friendly }) {
  if (sessionStorage.getItem('introShown') && !(await needLogin())) return;
  sessionStorage.setItem('introShown', '1');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const full = !reduce && localStorage.getItem('introDay') !== today();
  if (full) localStorage.setItem('introDay', today());

  const el = document.createElement('div');
  el.id = 'intro'; if (!full) el.className = 'short';
  el.innerHTML = `<canvas aria-hidden="true"></canvas>
    <div class="kw" aria-hidden="true"><span>JOURNAL</span><i>·</i><span>PLAYBOOK</span><i>·</i><span>REPLAY</span><i>·</i><span>COMMUNITY</span></div>
    <div class="word" role="img" aria-label="Trade Review"></div><div class="tagl">Learn from every trade</div>
    <button type="button" class="skip">Skip</button>
    <form class="intro-login" hidden autocomplete="on">
      <h2>Sign in</h2>
      <p>Same email and password on every device, so your journal follows you.</p>
      <input id="i-em" type="email" placeholder="Email" autocomplete="username" autocapitalize="off" required>
      <input id="i-pw" type="password" placeholder="Password" autocomplete="current-password" required>
      <button type="submit" class="primary" id="i-si">Sign in</button>
      <div class="row"><button type="button" id="i-su">Create account</button><button type="button" id="i-rp">Forgot password</button></div>
      <button type="button" class="link" id="i-skip">Continue without an account</button>
      <div class="i-msg" id="i-msg"></div>
    </form>`;
  document.body.append(el);
  const word = el.querySelector('.word');
  [...'Trade Review'].forEach((ch) => { const b = document.createElement('b'); const s = document.createElement('span'); s.textContent = ch === ' ' ? ' ' : ch; b.append(s); word.append(b); });
  const kws = [...el.querySelectorAll('.kw span')];
  const canvas = el.querySelector('canvas');
  const x = canvas.getContext('2d');
  let W, H, D;
  const size = () => { W = innerWidth; H = innerHeight; D = Math.min(3, devicePixelRatio || 1); canvas.width = W * D; canvas.height = H * D; };
  size(); addEventListener('resize', size);

  // Geometry, in CSS pixels
  const cy0 = H / 2 - 10, S0 = 72;
  const main = []; for (let k = 0; k < N; k++) { const u = k / (N - 1); main.push([24 + u * (W - 48), H * 0.56 - u * 110 + Math.sin(u * 9.5) * 16 * (1 - u * 0.4)]); }
  let seed = 11; const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const others = [...Array(12)].map((_, k) => {
    const far = k % 3 === 0, off = (k % 2 ? 1 : -1) * (50 + r() * 190);
    return { far, d: 0.25 + r() * 0.4, drift: (far ? 6 : 16) * (k % 2 ? 1 : -1), pts: main.map(([px, py], i) => [px, py + off * (0.6 + 0.4 * Math.sin(i * 0.5 + k)) + (r() - 0.5) * 18]) };
  });
  const stroke = (pts, prog, col, w, alpha, glow) => {
    const upto = prog * (pts.length - 1); if (upto <= 0 || alpha <= 0) return;
    x.save(); x.globalAlpha = alpha; x.strokeStyle = col; x.lineWidth = w; x.lineJoin = x.lineCap = 'round';
    if (glow) { x.shadowColor = glow; x.shadowBlur = 14; }
    x.beginPath(); x.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i <= Math.ceil(upto); i++) { const f = Math.min(1, upto - (i - 1)); x.lineTo(pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f); }
    x.stroke(); x.restore();
  };
  const rr = (cx, cy, s) => { x.beginPath(); x.roundRect ? x.roundRect(cx - s / 2, cy - s / 2, s, s, s * 0.28) : x.rect(cx - s / 2, cy - s / 2, s, s); };

  // Timeline (seconds). The short version starts with the logo already formed.
  const T = full ? { fold: 3.15, outline: 3.45, fill: 3.8, sweep: 4.15, word: 4.05, tag: 4.5, out: 4.95, glide: 5.3 }
    : { fold: -1, outline: -1, fill: -1, sweep: 0.1, word: 99, tag: 99, out: 99, glide: 0.45 };
  const target = () => { const b = document.getElementById('brandlogo')?.getBoundingClientRect(); return b && b.width ? [b.left + b.width / 2, b.top + b.height / 2, b.width] : [36, 32, 28]; };
  let t0 = performance.now(), hold = null, stopped = false;
  const fired = {};
  const once = (k, at, t, fn) => { if (t > at && !fired[k]) { fired[k] = 1; fn(); } };
  let waitLogin = null;

  const finish = () => { if (stopped) return; stopped = true; el.classList.add('done'); document.getElementById('brandlogo')?.style.removeProperty('visibility'); setTimeout(() => el.remove(), 550); removeEventListener('resize', size); };
  const skipTo = (t) => { t0 = performance.now() - t * 1000; };

  function frame(now) {
    if (stopped) return;
    let t = (now - t0) / 1000;
    if (hold != null && t > hold) { t = hold; t0 = now - hold * 1000; } // paused on the sign-in card
    x.setTransform(D, 0, 0, D, 0, 0); x.clearRect(0, 0, W, H);
    const [tx, ty, ts] = target();
    const glide = eio((t - T.glide) / 0.75);
    x.fillStyle = `rgba(8,9,12,${1 - ease((t - T.glide - 0.05) / 0.5)})`; x.fillRect(0, 0, W, H);
    el.style.background = 'transparent';
    const amb = (ease((t - 0.2) / 1.5) * 0.5 + ease((t - T.outline) / 0.6) * 0.5) * (1 - glide);
    const g = x.createRadialGradient(W / 2, cy0, 10, W / 2, cy0, 320); g.addColorStop(0, `rgba(255,170,60,${0.1 * amb})`); g.addColorStop(1, 'rgba(255,170,60,0)'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    const merge = full ? eio((t - 1.0) / 1.6) : 1, fold = full ? eio((t - T.fold) / 0.6) : 1;
    const outline = full ? ease((t - T.outline) / 0.45) : 1, fill = full ? ease((t - T.fill) / 0.3) : ease(t / 0.25);
    const cx = W / 2 + (tx - W / 2) * glide, cy = cy0 + (ty - cy0) * glide, S = S0 + (ts - S0) * glide;
    const lg = logoAt(cx, cy, S * 0.62);
    if (full) for (const o of others) {
      const p = ease((t - o.d) / 0.8); if (p <= 0) continue;
      const dx = o.drift * (1 - merge) * Math.min(1, t);
      stroke(lerp(lerp(o.pts.map(([a, b]) => [a + dx, b]), main, merge), lg, fold), p, '#C9C5BD', o.far ? 0.7 : 1.1, (o.far ? 0.12 : 0.24) * (1 - merge * 0.85) * (1 - fold));
    }
    if (outline > 0) {
      x.save(); x.strokeStyle = '#FFB547'; x.lineWidth = 1.4; x.globalAlpha = 1 - fill; x.setLineDash([4 * S, 4 * S]); x.lineDashOffset = 4 * S * (1 - outline); rr(cx, cy, S); x.stroke(); x.restore();
      if (fill > 0) {
        x.save(); const fg = x.createLinearGradient(0, cy - S / 2, 0, cy + S / 2); fg.addColorStop(0, '#FFC56A'); fg.addColorStop(1, '#F0A030');
        x.fillStyle = fg; x.globalAlpha = fill; x.shadowColor = 'rgba(255,170,60,.45)'; x.shadowBlur = (36 - 22 * glide) * fill; rr(cx, cy, S); x.fill(); x.restore();
        const sw = (t - T.sweep) / 0.55;
        if (sw > 0 && sw < 1) {
          x.save(); rr(cx, cy, S); x.clip(); const bx = cx - S + sw * 2 * S;
          const sg = x.createLinearGradient(bx - 18, cy - S / 2, bx + 18, cy + S / 2); sg.addColorStop(0, 'rgba(255,255,255,0)'); sg.addColorStop(0.5, 'rgba(255,255,255,.55)'); sg.addColorStop(1, 'rgba(255,255,255,0)');
          x.fillStyle = sg; x.fillRect(cx - S / 2, cy - S / 2, S, S); x.restore();
        }
      }
    }
    const mp = full ? ease(t / 0.9) : 1;
    stroke(full ? lerp(main, lg, fold) : lg, mp, fill > 0.5 ? '#14110B' : '#FFB547', (full ? 2.2 + merge * 0.8 + fold * 1.4 : 4.4) * (1 - glide * 0.55) * (S / S0 + (1 - S / S0) * 0) , 1, fill > 0.5 ? null : 'rgba(255,181,71,.55)');
    if (full) {
      [1.15, 1.6, 2.05, 2.5].forEach((k, i) => once('k' + i, k, t, () => kws[i].classList.add('on')));
      once('ko', 3.25, t, () => el.querySelector('.kw').classList.add('out'));
      [...word.children].forEach((b, i) => once('w' + i, T.word + i * 0.035, t, () => b.classList.add('on')));
      once('tag', T.tag, t, () => el.querySelector('.tagl').classList.add('on'));
    }
    once('login', T.glide - 0.4, t, () => { waitLogin = needLogin().then((need) => { if (need) { hold = T.glide - 0.4; showLogin(); } }); });
    once('out', T.out, t, () => { word.classList.add('gone'); el.querySelector('.tagl').classList.add('gone'); });
    once('noskip', T.glide - 0.6, t, () => el.querySelector('.skip').classList.add('gone'));
    once('hide', T.glide, t, () => { el.querySelector('.skip').hidden = true; const b = document.getElementById('brandlogo'); if (b) b.style.visibility = 'hidden'; });
    if (t > T.glide + 0.8) return finish();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);

  // Skip: jump to the moment the logo glides home.
  el.querySelector('.skip').onclick = (e) => { e.stopPropagation(); if (hold == null) skipTo(Math.max(T.glide - 0.45, 0)); };
  el.addEventListener('click', (e) => { if (!e.target.closest('.intro-login') && hold == null && full) skipTo(Math.max(T.glide - 0.45, 0)); });

  const login = el.querySelector('.intro-login');
  function showLogin() { word.classList.add('gone'); el.querySelector('.tagl').classList.add('gone'); el.querySelector('.skip').hidden = true; login.hidden = false; }
  const close = () => { login.hidden = true; hold = null; };
  const msg = (t) => (el.querySelector('#i-msg').textContent = t);
  const creds = () => [el.querySelector('#i-em').value.trim(), el.querySelector('#i-pw').value];
  const act = async (fn, wait) => { msg(wait); try { await fn(); } catch (e) { msg(friendly(e)); } };
  login.onsubmit = (e) => { e.preventDefault(); act(async () => { await signIn(...creds(), false); close(); }, 'Signing in…'); };
  el.querySelector('#i-su').onclick = () => act(async () => { await signIn(...creds(), true); close(); }, 'Creating account…');
  el.querySelector('#i-rp').onclick = () => act(async () => { await resetPassword(creds()[0]); msg('Password reset email sent.'); }, 'Sending…');
  el.querySelector('#i-skip').onclick = () => { localStorage.setItem('skipLogin', '1'); close(); };
  return waitLogin;
}
