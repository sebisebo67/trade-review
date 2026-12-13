// Optional cloud sync through the user's own Firebase project (Auth + Firestore).
// Local IndexedDB stays the working copy; Firestore keeps devices in step and
// queues writes while offline.
//
// Layout under users/{uid}:
//   fills/{YYYY-MM}   { f: { [hash]: fill } }
//   meta/tags         { t: { [hash]: { id, ...tag } } }
//   meta/manual       { m: { [id]: manualTrade } }
//   meta/library      { l: { [id]: libraryEntry } }
//   meta/settings     { patterns, mappings, tz, chartTf }
import { FIREBASE_CONFIG } from './firebase-config.js';
import * as S from './store.js';

let fb = null;       // the Firebase module, loaded on demand
let auth, db, user = null;
let unsub = [];
let cloud = { fills: {}, tags: {}, manual: {}, library: {}, sims: {}, settings: null, loaded: new Set() };
let onRemote = () => {};
let onStatus = () => {};
let status = 'off';
let authResolve; const authP = new Promise((r) => (authResolve = r));
// Resolves once we know whether someone is signed in (or that sync isn't available).
export const authKnown = (ms = 4000) => Promise.race([authP, new Promise((r) => setTimeout(r, ms))]);

export const getStatus = () => status;
export const getUser = () => user;
const setStatus = (s, detail) => { status = s; onStatus(s, detail); };

export async function getConfig() {
  if (FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey) return FIREBASE_CONFIG;
  return (await S.get('firebaseConfig')) || null;
}
export async function setConfig(cfg) { return cfg ? S.set('firebaseConfig', cfg) : S.del('firebaseConfig'); }
export const builtInConfig = () => !!(FIREBASE_CONFIG && FIREBASE_CONFIG.apiKey);

// Short stable hash for map keys (Firestore field names can't hold dots etc.).
export function h(str) {
  let a = 0x811c9dc5, b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < str.length; i++) {
    const c = str.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x5bd1e995);
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

export async function init({ remote, statusCb }) {
  onRemote = remote; onStatus = statusCb;
  const cfg = await getConfig();
  if (!cfg) { setStatus('off'); authResolve(); return; }
  try {
    fb = await import('../vendor/firebase.mjs');
    const app = fb.initializeApp(cfg);
    auth = fb.initializeAuth(app, { persistence: fb.indexedDBLocalPersistence });
    db = fb.initializeFirestore(app, { localCache: fb.persistentLocalCache({ tabManager: fb.persistentMultipleTabManager() }) });
    if (cfg.emulatorHost) { // local testing only
      fb.connectAuthEmulator(auth, `http://${cfg.emulatorHost}:9099`, { disableWarnings: true });
      fb.connectFirestoreEmulator(db, cfg.emulatorHost, 8080);
    }
  } catch (e) { setStatus('error', e.message); authResolve(); return; }
  setStatus('signedout');
  fb.onAuthStateChanged(auth, (u) => {
    user = u; authResolve();
    unsub.forEach((f) => f()); unsub = [];
    cloud = { fills: {}, tags: {}, manual: {}, library: {}, sims: {}, settings: null, loaded: new Set() };
    if (u) listen(); else setStatus('signedout');
  });
}

export async function signIn(email, pass, create) {
  if (!auth) throw new Error('Cloud sync is not set up yet.');
  return create ? fb.createUserWithEmailAndPassword(auth, email, pass) : fb.signInWithEmailAndPassword(auth, email, pass);
}
export const signOutNow = () => auth && fb.signOut(auth);
export const resetPassword = (email) => fb.sendPasswordResetEmail(auth, email);

function listen() {
  setStatus('syncing');
  const base = `users/${user.uid}`;
  const parts = ['fills', 'tags', 'manual', 'library', 'sims', 'settings'];
  const ready = () => parts.every((p) => cloud.loaded.has(p));
  const changed = () => { if (ready()) { onRemote(snapshotState()); setStatus('on'); } };
  const err = (e) => setStatus('error', e.code === 'permission-denied' ? 'Firestore refused access. Check the security rules (see the setup steps).' : e.message);
  unsub.push(fb.onSnapshot(fb.collection(db, base + '/fills'), (snap) => {
    const all = {};
    snap.forEach((d) => Object.assign(all, d.data().f || {}));
    cloud.fills = all; cloud.loaded.add('fills'); changed();
  }, err));
  for (const [name, field] of [['tags', 't'], ['manual', 'm'], ['library', 'l'], ['sims', 's']]) {
    unsub.push(fb.onSnapshot(fb.doc(db, `${base}/meta/${name}`), (d) => {
      cloud[name] = (d.exists() && d.data()[field]) || {}; cloud.loaded.add(name); changed();
    }, err));
  }
  unsub.push(fb.onSnapshot(fb.doc(db, `${base}/meta/settings`), (d) => {
    cloud.settings = d.exists() ? d.data() : null; cloud.loaded.add('settings'); changed();
  }, err));
}

function snapshotState() {
  const tags = {};
  for (const v of Object.values(cloud.tags)) { const { id, ...t } = v; tags[id] = t; }
  return {
    fills: Object.values(cloud.fills),
    tags,
    manual: Object.values(cloud.manual),
    library: Object.values(cloud.library),
    sims: Object.values(cloud.sims),
    settings: cloud.settings,
    empty: !Object.keys(cloud.fills).length && !Object.keys(cloud.tags).length && !Object.keys(cloud.manual).length && !Object.keys(cloud.library).length && !cloud.settings,
  };
}

const stable = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}') : JSON.stringify(v));
const same = (a, b) => stable(a) === stable(b);
const clean = (o) => JSON.parse(JSON.stringify(o)); // drop undefined

// Write whatever differs between the local state and the cloud copy.
export async function push(state, { removeMissing = true } = {}) {
  if (!user || !db || !['fills', 'tags', 'manual', 'library', 'sims', 'settings'].every((p) => cloud.loaded.has(p))) return;
  const base = `users/${user.uid}`;
  const batch = fb.writeBatch(db);
  let n = 0;
  // fills, grouped by month
  const months = {};
  for (const f of state.fills) {
    const k = h(f.key);
    if (!same(cloud.fills[k], f)) { (months[f.time.slice(0, 7)] ||= {})[k] = clean(f); }
  }
  for (const [m, f] of Object.entries(months)) { batch.set(fb.doc(db, `${base}/fills/${m}`), { f }, { merge: true }); n++; }
  if (removeMissing) {
    const have = new Set(state.fills.map((f) => h(f.key)));
    const gone = {};
    for (const [k, f] of Object.entries(cloud.fills)) if (!have.has(k)) (gone[f.time.slice(0, 7)] ||= {})[k] = fb.deleteField();
    for (const [m, f] of Object.entries(gone)) { batch.set(fb.doc(db, `${base}/fills/${m}`), { f }, { merge: true }); n++; }
  }
  // tags
  const tagUpd = {};
  const localTagKeys = new Set();
  for (const [id, t] of Object.entries(state.tags)) {
    const k = h(id); localTagKeys.add(k);
    const v = clean({ id, ...t });
    if (!same(cloud.tags[k], v)) tagUpd[k] = v;
  }
  if (removeMissing) for (const k of Object.keys(cloud.tags)) if (!localTagKeys.has(k)) tagUpd[k] = fb.deleteField();
  if (Object.keys(tagUpd).length) { batch.set(fb.doc(db, `${base}/meta/tags`), { t: tagUpd }, { merge: true }); n++; }
  // manual trades
  const manUpd = {};
  const localMan = new Set();
  for (const m of state.manual) { localMan.add(m.id); if (!same(cloud.manual[m.id], m)) manUpd[m.id] = clean(m); }
  if (removeMissing) for (const id of Object.keys(cloud.manual)) if (!localMan.has(id)) manUpd[id] = fb.deleteField();
  if (Object.keys(manUpd).length) { batch.set(fb.doc(db, `${base}/meta/manual`), { m: manUpd }, { merge: true }); n++; }
  // library
  const libUpd = {};
  const localLib = new Set();
  for (const e of state.library || []) { localLib.add(e.id); if (!same(cloud.library[e.id], e)) libUpd[e.id] = clean(e); }
  if (removeMissing) for (const id of Object.keys(cloud.library)) if (!localLib.has(id)) libUpd[id] = fb.deleteField();
  if (Object.keys(libUpd).length) { batch.set(fb.doc(db, `${base}/meta/library`), { l: libUpd }, { merge: true }); n++; }
  // simulator sessions
  const simUpd = {};
  const localSims = new Set();
  for (const e of state.sims || []) { localSims.add(e.id); if (!same(cloud.sims[e.id], e)) simUpd[e.id] = clean(e); }
  if (removeMissing) for (const id of Object.keys(cloud.sims)) if (!localSims.has(id)) simUpd[id] = fb.deleteField();
  if (Object.keys(simUpd).length) { batch.set(fb.doc(db, `${base}/meta/sims`), { s: simUpd }, { merge: true }); n++; }
  // settings (whole doc)
  const s = clean({ patterns: state.settings.patterns, mappings: state.settings.mappings || {}, tz: state.settings.tz || 'ET', chartTf: state.settings.chartTf || '5', fees: state.settings.fees || null, playbook: state.settings.playbook || null, mistakes: state.settings.mistakes || null, train: state.settings.train || null, activity: state.settings.activity || null, challengesDone: state.settings.challengesDone || null, badgesSeen: state.settings.badgesSeen || null, hunt: state.settings.hunt || null, focus: state.settings.focus || null, lastLevel: state.settings.lastLevel ?? null, legacyDefaultsCleaned: state.settings.legacyDefaultsCleaned || null });
  if (!same(cloud.settings && { patterns: cloud.settings.patterns, mappings: cloud.settings.mappings || {}, tz: cloud.settings.tz || 'ET', chartTf: cloud.settings.chartTf || '5', fees: cloud.settings.fees || null, playbook: cloud.settings.playbook || null, mistakes: cloud.settings.mistakes || null, train: cloud.settings.train || null, activity: cloud.settings.activity || null, challengesDone: cloud.settings.challengesDone || null, badgesSeen: cloud.settings.badgesSeen || null, hunt: cloud.settings.hunt || null, focus: cloud.settings.focus || null, lastLevel: cloud.settings.lastLevel ?? null, legacyDefaultsCleaned: cloud.settings.legacyDefaultsCleaned || null }, s)) { batch.set(fb.doc(db, `${base}/meta/settings`), s); n++; }
  if (n) await batch.commit();
}
