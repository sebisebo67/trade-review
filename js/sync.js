// Optional cloud sync through the user's own Firebase project (Auth + Firestore).
// Local IndexedDB stays the working copy; Firestore keeps devices in step and
// queues writes while offline.
//
// Layout under users/{uid}:
//   fills/{YYYY-MM}   { f: { [hash]: fill } }   a busy month goes on in {YYYY-MM}_2, _3…
//   meta/tags         { t: { [hash]: { id, ...tag } } }
//   meta/manual       { m: { [id]: manualTrade } }
//   meta/library      { l: { [id]: libraryEntry } }
//   meta/settings     { patterns, mappings, tz, chartTf }
//
// A write can be refused by the server. Firestore then shows the old content again, as if the change had been
// undone, so nothing is passed to the app while a write is on its way, and what comes back is merged with
// what the app has: a change that was not accepted stays on this device and goes out with the next save.
import { FIREBASE_CONFIG } from './firebase-config.js';
import * as S from './store.js';

let fb = null;       // the Firebase module, loaded on demand
let auth, db, user = null;
let unsub = [];
const PARTS = ['fills', 'tags', 'manual', 'library', 'sims', 'settings'];
const MAPS = PARTS.slice(0, 5);
const DOC_FILLS = 1000; // Firestore refuses documents over 1 MB or 40,000 index entries
const blank = () => ({
  fills: {}, tags: {}, manual: {}, library: {}, sims: {}, settings: null, loaded: new Set(),
  docs: {},           // fill documents: id -> its fills
  waiting: new Set(), // parts that show a write the server has not confirmed yet
  base: null,         // the content the app and the server last agreed on
  seen: null,         // the content the app last received or sent
  sending: 0, failed: false, unsent: '', early: false, broken: false,
  note: null,         // what is not confirmed yet, also kept in localStorage
});
let cloud = blank();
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
    cloud = blank();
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
  const c = cloud;
  c.note = readNote();
  const base = `users/${user.uid}`;
  const opts = { includeMetadataChanges: true };
  const got = (name, snap) => {
    c.loaded.add(name);
    if (snap.metadata.hasPendingWrites) c.waiting.add(name); else c.waiting.delete(name);
    settle(c);
  };
  const err = (e) => {
    if (c !== cloud) return;
    c.broken = true;
    setStatus('error', e.code === 'permission-denied' ? 'Firestore refused access. Check the security rules (see the setup steps).' : e.message);
  };
  unsub.push(fb.onSnapshot(fb.collection(db, base + '/fills'), opts, (snap) => {
    if (!c.loaded.has('fills') || snap.docChanges().length) {
      c.docs = {};
      snap.forEach((d) => { c.docs[d.id] = d.data().f || {}; });
      c.fills = Object.assign({}, ...Object.values(c.docs));
    }
    got('fills', snap);
  }, err));
  for (const [name, field] of [['tags', 't'], ['manual', 'm'], ['library', 'l'], ['sims', 's']]) {
    unsub.push(fb.onSnapshot(fb.doc(db, `${base}/meta/${name}`), opts, (d) => {
      c[name] = (d.exists() && d.data()[field]) || {};
      got(name, d);
    }, err));
  }
  unsub.push(fb.onSnapshot(fb.doc(db, `${base}/meta/settings`), opts, (d) => {
    c.settings = d.exists() ? d.data() : null;
    got('settings', d);
  }, err));
}

const ready = (c) => PARTS.every((p) => c.loaded.has(p));
const content = (c) => ({ fills: c.fills, tags: c.tags, manual: c.manual, library: c.library, sims: c.sims, settings: c.settings });
const sameContent = (a, b) => MAPS.every((p) => same(a[p], b[p])) && same(a.settings && settingsDoc(a.settings), b.settings && settingsDoc(b.settings));

// Once the server has answered every write, tell the app what the cloud holds.
function settle(c) {
  if (c !== cloud || c.broken || !ready(c) || c.sending) return;
  // The first content is needed even offline, with writes still queued from an earlier visit.
  if (c.waiting.size && c.seen) return;
  const first = !c.seen;
  if (c.failed) { c.failed = false; c.seen = c.base; } else c.base = c.seen;
  if (!c.seen || !sameContent(c, c.seen)) {
    const { base, early, note } = c;
    const now = content(c);
    c.base = c.seen = now;
    c.early = c.waiting.size > 0;
    onRemote(snapshotState(), (state) => merge(base, state, now, early && (note || {})));
  } else if (!c.waiting.size) c.early = false;
  if (!first && !c.sending && !c.unsent && !c.waiting.size) writeNote(c, null);
  if (!c.sending) setStatus(c.unsent ? 'unsent' : 'on', c.unsent);
}

// The app's content by the same keys as the cloud's.
function localContent(state) {
  const by = (list, key) => Object.fromEntries((list || []).map((e) => [key(e), clean(e)]));
  return {
    fills: by(state.fills, (f) => h(f.key)),
    tags: Object.fromEntries(Object.entries(state.tags).map(([id, t]) => [h(id), clean({ id, ...t })])),
    manual: by(state.manual, (m) => m.id), library: by(state.library, (e) => e.id), sims: by(state.sims, (e) => e.id),
    settings: settingsDoc(state.settings),
  };
}

// The cloud's content, plus what changed on this device since `base` and was not accepted yet.
// `keep`: writes queued in an earlier visit were part of `base`. What differs now may be one that was
// refused, so this device's version stays, and `resend` says to send it again.
function merge(base, state, now, keep) {
  const local = localContent(state);
  const out = {};
  let resend = false;
  for (const p of MAPS) {
    const m = { ...now[p] };
    for (const k of new Set([...Object.keys(base[p]), ...Object.keys(local[p])])) {
      if (!same(local[p][k], base[p][k])) { if (local[p][k] === undefined) delete m[k]; else m[k] = local[p][k]; }
      else if (keep && k in local[p] && (!(k in m) || (keep.changed?.[p]?.includes(k) && !same(m[k], local[p][k])))) { m[k] = local[p][k]; resend = true; }
    }
    if (keep) for (const k of keep.gone?.[p] || []) if (k in m && !(k in local[p])) { delete m[k]; resend = true; }
    out[p] = m;
  }
  const settings = now.settings && { ...now.settings };
  if (settings && base.settings) {
    const was = settingsDoc(base.settings);
    for (const k of Object.keys(local.settings)) if (!same(local.settings[k], was[k])) delete settings[k]; // keep this device's
  }
  return { ...asState(out), settings, resend };
}

const asState = (c) => ({
  fills: Object.values(c.fills),
  tags: Object.fromEntries(Object.values(c.tags).map(({ id, ...t }) => [id, t])),
  manual: Object.values(c.manual),
  library: Object.values(c.library),
  sims: Object.values(c.sims),
});
const snapshotState = () => ({ ...asState(cloud), settings: cloud.settings });

const stable = (v) => (v && typeof v === 'object' ? (Array.isArray(v) ? '[' + v.map(stable).join(',') + ']' : '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}') : JSON.stringify(v));
const same = (a, b) => stable(a) === stable(b);
const clean = (o) => JSON.parse(JSON.stringify(o)); // drop undefined

const settingsDoc = (s) => clean({
  patterns: s.patterns, mappings: s.mappings || {}, tz: s.tz || 'ET', chartTf: s.chartTf || '5', fees: s.fees || null,
  playbook: s.playbook || null, mistakes: s.mistakes || null, train: s.train || null, activity: s.activity || null,
  challengesDone: s.challengesDone || null, badgesSeen: s.badgesSeen || null, hunt: s.hunt || null, focus: s.focus || null,
  lastLevel: s.lastLevel ?? null, legacyDefaultsCleaned: s.legacyDefaultsCleaned || null,
});

// Send what changed on this device since the app last received or sent something. A write the server
// refuses ends in the status 'unsent': nothing is lost here, and the next save sends it again.
export async function push(state, { removeMissing = true } = {}) {
  const c = cloud;
  if (!user || !db || c.broken || !c.seen) return;
  const base = `users/${user.uid}`;
  const batch = fb.writeBatch(db);
  let n = 0;
  const local = localContent(state);
  const { seen } = c;
  const changes = {};
  for (const p of MAPS) {
    const upd = (changes[p] = {});
    // Something that only differs from the cloud was changed by another device, and is on its way here.
    for (const [k, v] of Object.entries(local[p])) if (!same(v, c[p][k]) && !same(v, seen[p][k])) upd[k] = v;
    if (removeMissing) for (const k of Object.keys(seen[p])) if (!(k in local[p]) && k in c[p]) upd[k] = fb.deleteField();
  }
  // fills, grouped by month
  const docs = {};
  const size = Object.fromEntries(Object.entries(c.docs).map(([id, f]) => [id, Object.keys(f).length]));
  for (const [k, v] of Object.entries(changes.fills)) {
    let ids = Object.keys(c.docs).filter((id) => k in c.docs[id]);
    if (!ids.length) {
      const m = v.time.slice(0, 7);
      let id = m;
      for (let i = 2; (size[id] || 0) >= DOC_FILLS; i++) id = `${m}_${i}`;
      size[id] = (size[id] || 0) + 1;
      ids = [id];
    }
    for (const id of ids) (docs[id] ||= {})[k] = v;
  }
  for (const [id, f] of Object.entries(docs)) { batch.set(fb.doc(db, `${base}/fills/${id}`), { f }, { merge: true }); n++; }
  for (const [name, field] of [['tags', 't'], ['manual', 'm'], ['library', 'l'], ['sims', 's']]) {
    if (Object.keys(changes[name]).length) { batch.set(fb.doc(db, `${base}/meta/${name}`), { [field]: changes[name] }, { merge: true }); n++; }
  }
  // settings (whole doc)
  if (!same(c.settings && settingsDoc(c.settings), local.settings) && !same(seen.settings && settingsDoc(seen.settings), local.settings)) { batch.set(fb.doc(db, `${base}/meta/settings`), local.settings); n++; }
  c.seen = local;
  if (n) writeNote(c, unconfirmed(c, local));
  if (!n) { if (!c.sending) { c.unsent = ''; settle(c); } return; }
  c.sending++;
  setStatus('syncing');
  try {
    await batch.commit();
    if (!c.failed) c.unsent = '';
  } catch (e) {
    c.failed = true;
    c.unsent = e.message || 'refused by the server';
    throw e;
  } finally {
    c.sending--;
    settle(c);
  }
}

// Every write is noted until the server confirms it. If the app closes before that, or after a refusal, the
// first sync of the next visit knows what this device changed and deleted, so neither is undone.
const NOTE = 'syncUnsent';
function readNote() {
  try { const n = JSON.parse(localStorage.getItem(NOTE)); return n && n.uid === user.uid ? n : null; } catch { return null; }
}
function writeNote(c, note) {
  if (c !== cloud) return;
  c.note = note;
  try { if (note) localStorage.setItem(NOTE, JSON.stringify(note)); else localStorage.removeItem(NOTE); } catch { /* storage full or blocked */ }
}
function unconfirmed(c, local) {
  const note = { uid: user.uid, gone: {}, changed: {}, settings: !same(local.settings, c.base.settings && settingsDoc(c.base.settings)) || !!(c.early && c.note?.settings) };
  for (const p of MAPS) {
    const older = (kind) => (c.early && c.note?.[kind]?.[p]) || [];
    note.gone[p] = [...new Set([...older('gone'), ...Object.keys(c.base[p])])].filter((k) => !(k in local[p]));
    // Fills never change: a missing one is simply added again.
    note.changed[p] = p === 'fills' ? [] : [...new Set([...older('changed'), ...Object.keys(local[p]).filter((k) => !same(local[p][k], c.base[p][k]))])].filter((k) => k in local[p]);
  }
  return note;
}
// For the first sync of a visit: did this device change or delete this and never get an answer?
export const wasChanged = (part, id) => !!cloud.note && (part === 'settings' ? cloud.note.settings : cloud.note.changed[part].includes(id));
export const wasDeleted = (part, id) => !!cloud.note?.gone[part].includes(id);
export const hasNote = () => !!cloud.note;
