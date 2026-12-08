// Opening animation (original artwork: sunset, ocean, palms and a skyline made of candlesticks),
// then the sign-in screen when cloud sync is set up and nobody is signed in.
const PALM = `<g class="palm-fronds">
  <path d="M0 0 c-28 -14 -62 -8 -84 16 c26 -12 56 -14 80 -6z"/>
  <path d="M0 0 c-20 -26 -54 -36 -82 -26 c28 2 54 12 74 30z"/>
  <path d="M0 0 c6 -30 30 -50 62 -54 c-24 12 -44 30 -56 58z"/>
  <path d="M0 0 c26 -12 60 -8 84 14 c-28 -8 -56 -8 -80 -2z"/>
  <path d="M0 0 c22 8 42 30 46 60 c-12 -24 -30 -42 -50 -52z"/>
  <path d="M0 0 c-20 10 -36 32 -38 62 c10 -24 24 -42 42 -54z"/>
</g>`;
const palm = (x, y, h, s, d) => `<g transform="translate(${x} ${y}) scale(${s})">
  <path d="M-6 0 C-2 ${-h * 0.4} 6 ${-h * 0.75} 18 ${-h} L24 ${-h + 2} C14 ${-h * 0.72} 8 ${-h * 0.4} 6 0Z"/>
  <g transform="translate(21 ${-h})"><g class="sway" style="animation-delay:${d}s">${PALM}</g></g></g>`;

function scene() {
  // skyline of candlesticks: [x, bodyTop, bodyH, wickTop, wickBottom, up?]
  const c = [];
  let x = 8, base = 600;
  const seq = [110, 80, 140, 115, 170, 140, 200, 175, 230, 200, 260, 230, 290, 255, 320, 300, 270, 330, 305];
  seq.forEach((hgt, i) => {
    const w = 15;
    const up = i % 3 !== 1;
    const wick = 14 + (i * 7) % 18;
    c.push(`<g class="candle" style="animation-delay:${0.35 + i * 0.05}s">
      <rect x="${x + w / 2 - 1.5}" y="${base - hgt - wick}" width="3" height="${hgt + wick}" />
      <rect x="${x}" y="${base - hgt}" width="${w}" height="${hgt}" rx="2" class="${up ? 'up' : 'dn'}"/>
      ${Array.from({ length: Math.floor(hgt / 22) }, (_, k) => `<rect x="${x + 4}" y="${base - hgt + 8 + k * 22}" width="${w - 8}" height="6" class="win" style="animation-delay:${1.2 + ((i * 3 + k) % 9) * 0.12}s"/>`).join('')}
    </g>`);
    x += w + 5;
  });
  return `<svg class="intro-scene" viewBox="0 0 390 844" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
  <defs>
    <linearGradient id="isky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#4b2a9a"/><stop offset=".32" stop-color="#b3449f"/><stop offset=".55" stop-color="#ff6f8f"/><stop offset=".72" stop-color="#ffa06a"/><stop offset=".78" stop-color="#ffd27a"/>
    </linearGradient>
    <linearGradient id="isun" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff3a8"/><stop offset=".5" stop-color="#ffc35c"/><stop offset="1" stop-color="#ff5e8a"/></linearGradient>
    <linearGradient id="isea" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff8fa8"/><stop offset=".25" stop-color="#7c4fc4"/><stop offset="1" stop-color="#2a1a6e"/></linearGradient>
    <clipPath id="isunclip"><rect x="0" y="0" width="390" height="600"/></clipPath>
  </defs>
  <rect width="390" height="844" fill="url(#isky)"/>
  <g class="clouds"><ellipse cx="80" cy="190" rx="70" ry="10" fill="#ffb3d0" opacity=".5"/><ellipse cx="300" cy="250" rx="90" ry="9" fill="#ffc9b8" opacity=".45"/><ellipse cx="200" cy="140" rx="60" ry="7" fill="#e7a3f0" opacity=".4"/></g>
  <g clip-path="url(#isunclip)"><g class="sun">
    <circle cx="195" cy="520" r="150" fill="url(#isun)"/>
    <g fill="#ff6f8f"><rect x="40" y="520" width="310" height="6"/><rect x="40" y="546" width="310" height="9"/><rect x="40" y="574" width="310" height="12"/></g>
  </g></g>
  <g class="birds" fill="none" stroke="#3a1850" stroke-width="2" stroke-linecap="round"><path d="M60 300 q8 -8 16 0 q8 -8 16 0"/><path d="M110 330 q6 -6 12 0 q6 -6 12 0"/><path d="M300 290 q7 -7 14 0 q7 -7 14 0"/></g>
  <g class="skyline" fill="#3a1850">${c.join('')}</g>
  <rect y="600" width="390" height="244" fill="url(#isea)"/>
  <g class="waves" stroke="#ffd27a" stroke-width="2" stroke-linecap="round" opacity=".7">
    <path d="M150 622 h90"/><path d="M120 644 h150" opacity=".7"/><path d="M90 672 h210" opacity=".5"/><path d="M60 706 h270" opacity=".35"/>
  </g>
  <g fill="#2a1240">${palm(18, 844, 300, 1.1, 0)}${palm(372, 844, 250, -1, 0.6)}${palm(330, 844, 170, -0.8, 1.1)}</g>
</svg>`;
}

export async function runIntro({ needLogin, signIn, resetPassword, friendly }) {
  if (sessionStorage.getItem('introShown')) { if (!(await needLogin())) return; }
  sessionStorage.setItem('introShown', '1');
  const el = document.createElement('div');
  el.id = 'intro';
  el.innerHTML = `${scene()}
    <div class="intro-title"><div class="t1">Trade</div><div class="t2">Review</div><div class="tag">Review · Train · Level up</div></div>
    <div class="intro-tap">Tap to start</div>
    <form class="intro-login" hidden autocomplete="on">
      <h2>Sign in</h2>
      <p>Same email and password on every device, so your journal follows you.</p>
      <input id="i-em" type="email" placeholder="Email" autocomplete="username" autocapitalize="off" required>
      <input id="i-pw" type="password" placeholder="Password" autocomplete="current-password" required>
      <button type="submit" id="i-si">Sign in</button>
      <div class="row"><button type="button" class="secondary" id="i-su">Create account</button><button type="button" class="secondary" id="i-rp">Forgot password</button></div>
      <button type="button" class="link" id="i-skip">Continue without an account</button>
      <div class="i-msg" id="i-msg"></div>
    </form>`;
  document.body.append(el);
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 600); };
  const login = el.querySelector('.intro-login');
  let moved = false;
  const next = async () => {
    if (moved) return; moved = true;
    el.querySelector('.intro-tap').hidden = true;
    if (!(await needLogin())) return close();
    el.classList.add('login');
    login.hidden = false;
  };
  el.addEventListener('click', (e) => { if (!login.contains(e.target)) next(); });
  setTimeout(next, matchMedia('(prefers-reduced-motion: reduce)').matches ? 600 : 3200);
  const msg = (t) => (el.querySelector('#i-msg').textContent = t);
  const creds = () => [el.querySelector('#i-em').value.trim(), el.querySelector('#i-pw').value];
  const act = async (fn, wait) => { msg(wait); try { await fn(); } catch (e) { msg(friendly(e)); } };
  login.onsubmit = (e) => { e.preventDefault(); act(async () => { await signIn(...creds(), false); close(); }, 'Signing in…'); };
  el.querySelector('#i-su').onclick = () => act(async () => { await signIn(...creds(), true); close(); }, 'Creating account…');
  el.querySelector('#i-rp').onclick = () => act(async () => { await resetPassword(creds()[0]); msg('Password reset email sent.'); }, 'Sending…');
  el.querySelector('#i-skip').onclick = () => { localStorage.setItem('skipLogin', '1'); close(); };
}
