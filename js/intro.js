// Opening screen: an original dusk-over-the-city image with a slow push-in, the app name, then sign-in
// when cloud sync is set up and nobody is signed in.
export async function runIntro({ needLogin, signIn, resetPassword, friendly }) {
  if (sessionStorage.getItem('introShown')) { if (!(await needLogin())) return; }
  sessionStorage.setItem('introShown', '1');
  const el = document.createElement('div');
  el.id = 'intro';
  el.innerHTML = `<div class="intro-bg"></div><div class="intro-shade"></div>
    <div class="intro-title"><div class="t1">TRADE</div><div class="t2">REVIEW</div><div class="bar"></div><div class="tag">Journal · Playbook · Training</div></div>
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
  setTimeout(next, matchMedia('(prefers-reduced-motion: reduce)').matches ? 600 : 2600);
  const msg = (t) => (el.querySelector('#i-msg').textContent = t);
  const creds = () => [el.querySelector('#i-em').value.trim(), el.querySelector('#i-pw').value];
  const act = async (fn, wait) => { msg(wait); try { await fn(); } catch (e) { msg(friendly(e)); } };
  login.onsubmit = (e) => { e.preventDefault(); act(async () => { await signIn(...creds(), false); close(); }, 'Signing in…'); };
  el.querySelector('#i-su').onclick = () => act(async () => { await signIn(...creds(), true); close(); }, 'Creating account…');
  el.querySelector('#i-rp').onclick = () => act(async () => { await resetPassword(creds()[0]); msg('Password reset email sent.'); }, 'Sending…');
  el.querySelector('#i-skip').onclick = () => { localStorage.setItem('skipLogin', '1'); close(); };
}
