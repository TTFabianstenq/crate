// Crate's home server: serves the app and stores optional accounts on this computer.
// No packages needed. Run with: node server.js
'use strict';
if (+process.versions.node.split('.')[0] < 18) { console.log('Crate needs Node.js 18 or newer. Get it from https://nodejs.org'); process.exit(1); }
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const { promisify } = require('util');
const { spawn } = require('child_process');
const scrypt = promisify(crypto.scrypt);

const PORT = +process.env.CRATE_PORT || 4817, URL_ = `http://localhost:${PORT}`;
const HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const dirArg = process.argv.find(a => a.startsWith('--data='));
const DIR = dirArg ? path.resolve(dirArg.slice(7)) : path.join(__dirname, 'crate-data');
const KEYS = { liked:'array', lists:'array', recent:'array', follows:'array', saved:'array', blocked:'array', searches:'array', stats:'object', settings:'object', wall:'string' };
const DAYS_90 = 90 * 864e5, MAX_BODY = 8e6;

fs.mkdirSync(DIR, { recursive: true });
const file = n => path.join(DIR, n);
// A power cut can leave a file half written, so the copy from the save before is always kept next to it
const kind = v => Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v;
const parse = (n, d) => { const v = JSON.parse(fs.readFileSync(file(n), 'utf8')); if (kind(v) !== kind(d)) throw new Error('not what Crate saved'); return v; };
function read(n, d) {
  try { return parse(n, d); } catch (e) {
    if (e.code && e.code !== 'ENOENT') throw e; // locked or no permission: the file itself may be fine, so leave it alone
    if (!e.code) { console.error(n + ' is damaged, using the copy from the save before.'); try { fs.renameSync(file(n), file(n) + '.broken'); } catch {} }
    let v; try { v = parse(n + '.bak', d); } catch { return d; }
    try { fs.copyFileSync(file(n) + '.bak', file(n)); } catch {} return v;
  }
}
function write(n, v) {
  const f = file(n), h = fs.openSync(f + '.tmp', 'w'); try { fs.writeFileSync(h, JSON.stringify(v)); fs.fsyncSync(h); } finally { fs.closeSync(h); } // really on the disk before it replaces the old one
  try { fs.renameSync(f, f + '.bak'); } catch {} fs.renameSync(f + '.tmp', f);
}
const erase = n => { for (const x of ['', '.bak', '.broken', '.tmp']) fs.rmSync(file(n) + x, { force: true }); };
const users = read('users.json', {}), sessions = read('sessions.json', {});
const sha = t => crypto.createHash('sha256').update(t).digest('hex');
const fail = (code, msg) => Object.assign(new Error(msg), { code });
const publicUser = u => ({ id: u.id, name: u.name, display: u.display, email: u.email || '', bio: u.bio || '', color: u.color || '', pics: u.pics || {}, hide: hideOf(u), net: u.net ? { on: u.net.on, id: u.net.p, late: !!u.net.late } : null });

async function hash(pw, salt) { return (await scrypt(pw, salt, 64)).toString('hex'); }
async function matches(u, pw) {
  const got = await hash(String(pw || ''), u ? u.salt : 'no-such-user');
  return !!u && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(u.hash));
}
const misses = new Map();
async function check(u, name, pw) {
  const m = misses.get(name);
  if (m && m.n >= 10 && Date.now() - m.t < 9e5) throw fail(429, 'Too many tries. Wait 15 minutes and try again.');
  if (await matches(u, pw)) { misses.delete(name); return; }
  if (misses.size > 1000) misses.clear();
  misses.set(name, { n: m && Date.now() - m.t < 9e5 ? m.n + 1 : 1, t: Date.now() });
  throw fail(403, 'That email or password is wrong.');
}
function goodPw(pw) { if (typeof pw !== 'string' || pw.length < 8 || pw.length > 200) throw fail(400, 'Use a password with at least 8 characters.'); }

const token = req => (/(?:^|;\s*)crate_session=([\w-]+)/.exec(req.headers.cookie || '') || [])[1];
function who(req) {
  const t = token(req), s = t && sessions[sha(t)];
  if (!s || s.exp < Date.now() || !users[s.uid]) throw fail(401, 'Not signed in.');
  return users[s.uid];
}
function signIn(res, u) {
  const t = crypto.randomBytes(32).toString('base64url');
  for (const k in sessions) if (sessions[k].exp < Date.now()) delete sessions[k];
  sessions[sha(t)] = { uid: u.id, exp: Date.now() + DAYS_90 }; write('sessions.json', sessions);
  res.setHeader('Set-Cookie', `crate_session=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${DAYS_90 / 1000}`);
}
function dropSessions(uid) { for (const k in sessions) if (sessions[k].uid === uid) delete sessions[k]; write('sessions.json', sessions); }
const byName = n => Object.values(users).find(u => u.name === n), byEmail = m => Object.values(users).find(u => u.email === m);
function goodEmail(v) {
  const m = String(v || '').trim().toLowerCase();
  if (m.length > 254 || !/^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(m)) throw fail(400, 'Enter a full email address, like name@example.com.');
  return m;
}
const TAKEN = /^(crate|trycrate|admin|administrator|mod|moderator|staff|owner|official|support|help|system|security|root|null|undefined|everyone)$|crate(app|team|support|admin|staff|official|help|mod)|(admin|support|official)crate/;
const nameKey = n => n.replace(/[_.-]/g, '').replace(/0/g, 'o').replace(/1/g, 'i').replace(/3/g, 'e').replace(/4/g, 'a').replace(/5/g, 's'); // cr4te and c.r.a.t.e are still crate
const NAME = /^(?=.*[a-z0-9].*[a-z0-9])[a-z0-9_.-]{3,24}$/i;
function startName() { // says nothing about the person, since profiles can be online. They can change it later
  let n; do n = 'listener' + crypto.randomInt(10000, 1000000); while (byName(n)); return n;
}
const clearCookie = res => res.setHeader('Set-Cookie', 'crate_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');

// ---- confirming an email address. Firebase sends the link; the account itself stays on this computer.
// The released app has Crate's own key here. This copy doesn't, so new accounts and online profiles are off. The password sent along is made up from the address, never the person's own.
const MAIL_KEY = process.env.CRATE_MAIL_KEY || '', MAIL_URL = process.env.CRATE_MAIL_URL || 'https://identitytoolkit.googleapis.com/v1/accounts:';
const FEED_URL = process.env.CRATE_FEED_URL || 'https://trycrate.vercel.app/api/feedback', fbTimes = [];
const newest = { t: 0, d: { version: '', notes: [] } };
const pending = read('pending.json', {}), tokens = new Map(), DAY = 864e5, PAUSE = 6e4;
const savePending = () => write('pending.json', pending), mailPw = m => 'crate.' + sha('crate-verify:' + m).slice(0, 40);
async function mail(what, b) {
  if (!MAIL_KEY) throw fail(503, "This copy of Crate can't send emails yet, so new accounts are off.");
  let r; try { r = await fetch(MAIL_URL + what, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': MAIL_KEY }, body: JSON.stringify(b), signal: AbortSignal.timeout(12000) }); } catch { throw fail(503, "Can't reach the email service. Check your internet and try again."); }
  const j = await r.json().catch(() => ({})); if (r.ok) return j;
  const why = String((j.error || {}).message || ''), e = /INVALID_EMAIL|INVALID_RECIPIENT|MISSING_EMAIL/.test(why) ? fail(400, "That email address doesn't work. Check the spelling.") : /TOO_MANY_ATTEMPTS|QUOTA|RESOURCE_EXHAUSTED/.test(why) || r.status === 429 ? fail(429, 'Too many emails were sent. Wait a while, then try again.') : fail(502, "The email couldn't be sent. Try again in a moment.");
  if (e.code === 502 && !/^(EMAIL_EXISTS|INVALID_LOGIN|EMAIL_NOT_FOUND|INVALID_PASSWORD|INVALID_ID_TOKEN|TOKEN_EXPIRED|USER_NOT_FOUND)/.test(why)) console.error('Email service said: ' + why.slice(0, 200));
  throw Object.assign(e, { why });
}
const mailIn = async m => { const t = (await mail('signInWithPassword', { email: m, password: mailPw(m), returnSecureToken: true })).idToken; tokens.set(m, t); return t; };
const mailNew = async m => { const t = (await mail('signUp', { email: m, password: mailPw(m), displayName: 'there', returnSecureToken: true })).idToken; tokens.set(m, t); return t; };
async function confirmed(m) { // has the link been clicked?
  const look = async t => !!((await mail('lookup', { idToken: t })).users || [])[0]?.emailVerified;
  if (tokens.has(m)) { try { return await look(tokens.get(m)); } catch (e) { tokens.delete(m); if (!/TOKEN|USER_NOT_FOUND/.test(e.why || '')) throw e; } }
  try { return await look(await mailIn(m)); } catch (e) { if (/LOGIN|NOT_FOUND|PASSWORD/.test(e.why || '')) return false; throw e; }
}
async function forget(m) { try { await mail('delete', { idToken: tokens.get(m) || await mailIn(m) }); } catch {} tokens.delete(m); } // take the address off the email service again
async function sendLink(q) {
  let t; try { t = await mailNew(q.email); } catch (e) { if (!/^EMAIL_EXISTS/.test(e.why || '')) throw e; if (await confirmed(q.email)) { await forget(q.email); t = await mailNew(q.email); } else t = tokens.get(q.email) || await mailIn(q.email); }
  await mail('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: t }); q.sent = Date.now();
}
const waitOf = q => Math.max(0, Math.ceil((q.sent + PAUSE - Date.now()) / 1000));
function tidyPending() { let hit = false; for (const [k, q] of Object.entries(pending)) if (Date.now() - q.created > DAY) { delete pending[k]; hit = true; if (!Object.values(pending).some(x => x.email === q.email)) forget(q.email); } if (hit) savePending(); }
async function begin(q) { // send the link, then remember what to do once it's clicked
  tidyPending(); const same = () => Object.entries(pending).filter(([, x]) => x.email === q.email); if (Object.keys(pending).length > 50) throw fail(429, 'Too many accounts are waiting for their email. Try again tomorrow.');
  q.created = Date.now(); q.sent = Math.max(0, ...same().map(([, x]) => x.sent)); if (!waitOf(q)) await sendLink(q);
  for (const [k, x] of same()) if (x.kind === q.kind && x.uid === q.uid) delete pending[k]; // starting again replaces the last try
  return ticket(q);
}
function ticket(q) { const id = crypto.randomBytes(24).toString('base64url'); pending[sha(id)] = q; savePending(); return { pending: id, email: q.email, wait: waitOf(q) }; }
function waiting(req, id) { const k = sha(String(id || '')), q = Object.hasOwn(pending, k) ? pending[k] : null; if (!q || Date.now() - q.created > DAY) throw fail(410, 'That link ran out. Start again to get a new one.'); if (q.kind !== 'signup' && who(req).id !== q.uid) throw fail(403, 'Sign in to the right account first.'); return [k, q]; }
async function finish(res, k, q) {
  if (q.kind === 'online') { const u = users[q.uid]; await birth(u, q.email); delete pending[k]; savePending(); forget(q.email); later(u, 500); return { user: publicUser(u) }; }
  delete pending[k]; savePending(); if (!(q.kind === 'signup' && q.online === true && !byEmail(q.email))) forget(q.email); const other = byEmail(q.email);
  if (q.kind === 'email') { if (other && other.id !== q.uid) throw fail(409, 'That email already has an account.'); const u = users[q.uid]; u.email = q.email; u.checked = Date.now(); write('users.json', users); return { user: publicUser(u) }; }
  if (other) throw fail(409, 'That email already has an account. Sign in instead.');
  const name = startName(), u = { id: crypto.randomUUID(), email: q.email, checked: Date.now(), name, display: name, hide: { followers: false, following: false, playlists: false }, salt: q.salt, hash: q.hash, created: Date.now() };
  users[u.id] = u; write('users.json', users); signIn(res, u);
  if (q.online === true) { const job = birth(u, q.email).then(() => later(u, 500), e => console.error('Online profile: ' + e.message)).finally(() => forget(q.email)); await Promise.race([job, new Promise(r => setTimeout(r, 8000))]); }
  return { user: publicUser(u) };
}

// ---- online profiles: what people choose to show to everyone who uses Crate. Kept in Google Firestore.
// The rules in online/firestore.rules decide who may change what. Each profile belongs to an ID without a name or email, and only this computer has its key.
const NET_URL = process.env.CRATE_NET_URL || (process.env.CRATE_MAIL_URL ? '' : 'https://firestore.googleapis.com/v1/projects/crate-4d14f/databases/(default)/documents'), NET_DB = 'projects/crate-4d14f/databases/(default)/documents/', TOKEN_URL = process.env.CRATE_TOKEN_URL || 'https://securetoken.googleapis.com/v1/token';
const gone = read('gone.json', []), passes = new Map(), timers = new Map(), working = new Set(), births = new Map(), seen = new Map(), finds = []; let netRest = 0;
async function cloud(url, b, pass) {
  if (!NET_URL || !MAIL_KEY) throw fail(503, 'Online profiles are off in this copy of Crate.');
  let r; try { r = await fetch(url, { method: b ? 'POST' : 'GET', headers: { ...(b && { 'Content-Type': 'application/json' }), 'X-Goog-Api-Key': MAIL_KEY, ...(pass && { Authorization: 'Bearer ' + pass }) }, body: b && JSON.stringify(b), signal: AbortSignal.timeout(12000) }); } catch { throw fail(503, "Can't reach Crate's online profiles. Check your internet and try again."); }
  const j = await r.json().catch(() => ({})); if (r.ok) return j;
  const why = String((((Array.isArray(j) ? j[0] : j) || {}).error || {}).message || ''); if (r.status === 429) netRest = Date.now() + 6e5;
  throw Object.assign(r.status === 404 ? fail(404, 'That was deleted or made private.') : r.status === 429 ? fail(429, 'Lots of people are searching right now. Try again in a while.') : fail(502, "Online profiles aren't working right now. Try again in a moment."), { why, http: r.status });
}
const toVal = v => typeof v === 'string' ? { stringValue: v } : typeof v === 'boolean' ? { booleanValue: v } : Array.isArray(v) ? { arrayValue: { values: v.map(toVal) } } : { integerValue: String(v) };
const fromDoc = d => { const o = { id: String(d.name).split('/').pop() }; for (const [k, v] of Object.entries(d.fields || {})) o[k] = 'integerValue' in v ? +v.integerValue : v.stringValue ?? v.booleanValue; return tame(o); };
const isName = x => typeof x === 'string' && NAME.test(x), seen_ = (t, n, or = '') => { const x = typeof t === 'string' ? clip(t, n) : ''; return /[\p{L}\p{N}\p{P}\p{S}]/u.test(x) ? x : or; };
function tame(o) {
  if ('p' in o) { o.p = typeof o.p === 'string' && PID.test(o.p) ? o.p : ''; o.by = isName(o.by) ? o.by : 'Someone'; o.name = seen_(o.name, 80, 'Untitled playlist'); o.about = seen_(o.about, 300); if (typeof o.z !== 'string') delete o.z; if (!/^https:\/\/([a-z0-9-]+\.)?(ytimg|sndcdn)\.com\//.test(o.art || '')) o.art = ''; }
  else { o.on = o.on === true && isName(o.name); if (!o.on) o.name = ''; o.bio = seen_(o.bio, 300); if (!/^#[0-9a-f]{6}$/i.test(o.color)) o.color = ''; }
  o.n = Number.isInteger(o.n) && o.n >= 0 && o.n < 1e6 ? o.n : 0; return o;
}
const setDoc = (p, o, at = true) => ({ update: { name: NET_DB + p, fields: Object.fromEntries(Object.entries(o).map(([k, v]) => [k, toVal(v)])) }, ...(at && { updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }] }) }), delDoc = p => ({ delete: NET_DB + p });
const commit = (writes, pass) => cloud(NET_URL + ':commit', { writes }, pass), nobody = () => mail('signUp', { returnSecureToken: true });
async function passOf(n) { // the short-lived pass that proves a profile is ours
  const had = passes.get(n.uid); if (had && had.exp > Date.now()) return had.t;
  const r = await cloud(TOKEN_URL, { grant_type: 'refresh_token', refresh_token: n.key }); if (r.refresh_token) n.key = r.refresh_token;
  passes.set(n.uid, { t: r.id_token, exp: Date.now() + (Math.min(+r.expires_in || 3600, 3600) - 300) * 1000 }); return r.id_token;
}

// Search works on small pieces of a name, so a similar spelling still finds it
// Letters that hide, flip the text around or pile up on top of each other. Emoji and every normal language are left alone
const neat = t => String(t ?? '').normalize('NFC').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\u3164\ufeff\uffa0\ufff9-\ufffb]|(?<!\u{1F3F4}[\u{E0020}-\u{E007F}]*)[\u{E0000}-\u{E007F}]/gu, '').replace(/(\p{M}{3})\p{M}+/gu, '$1').trim();
const clip = (t, n) => neat(t).replace(/[\u0000-\u0008\u000b-\u001f]/g, '').slice(0, n).replace(/[\ud800-\udbff]$/, '');
const plain = t => String(t || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(), cut = (t, a, b) => [...t].slice(a, b).join('');
const threes = t => { const c = [...t].slice(0, 30), o = []; for (let i = 0; i + 3 <= c.length; i++) o.push('3' + c.slice(i, i + 3).join('')); return [...new Set(o)]; };
function pieces(name) {
  const f = plain(name), all = f.replace(/ /g, ''), o = new Set(); if (!all) return []; o.add('=' + cut(all, 0, 80));
  for (let i = 2; i <= Math.min(16, [...all].length); i++) o.add('^' + cut(all, 0, i));
  for (const w of [...new Set(f.split(' '))].slice(0, 8)) for (let i = Math.min(2, [...w].length); i <= Math.min(12, [...w].length); i++) o.add(cut(w, 0, i));
  for (const x of threes(all)) o.add(x); return [...o].slice(0, 160);
}
function close(q, name) { // 0 is unrelated, 100 is the same name
  const a = plain(q), b = plain(name), x = a.replace(/ /g, ''), y = b.replace(/ /g, ''); if (!x || !y) return 0; if (x === y) return 100; if (y.startsWith(x)) return 90;
  const w = b.split(' '); if (a.split(' ').every(p => w.some(z => z.startsWith(p)))) return 80; if (y.includes(x)) return 70;
  const s = threes(x), t = new Set(threes(y)), hit = s.filter(p => t.has(p)).length, dice = s.length + t.size ? 2 * hit / (s.length + t.size) : 0; const p = [...x].slice(0, 40), r = [...y].slice(0, 40); let v = r.map((_, i) => i + 1); v.unshift(0); p.forEach((g, i) => { const l = [i + 1]; r.forEach((z, j) => l.push(Math.min(l[j] + 1, v[j + 1] + 1, v[j] + (g === z ? 0 : 1)))); v = l; }); const same = 1 - v[r.length] / Math.max(p.length, r.length, 1); return Math.max(dice >= .4 ? Math.round(dice * 60) : 0, same >= .6 ? Math.round(same * 60) : 0);
}
const FIELDS = { profiles: ['name', 'bio', 'color', 'n', 'on'], playlists: ['p', 'by', 'name', 'about', 'n', 'art'] };
const ask = async (c, op, field, v, limit) => (await cloud(NET_URL + ':runQuery', { structuredQuery: { select: { fields: FIELDS[c].map(fieldPath => ({ fieldPath })) }, from: [{ collectionId: c }], where: { fieldFilter: { field: { fieldPath: field }, op, value: toVal(v) } }, limit } })).filter(x => x.document).map(x => fromDoc(x.document));
async function once(key, ms, job) { // the same question isn't asked twice in a row
  const had = seen.get(key); if (had && Date.now() - had.t < ms) return had.v; if (seen.size > 300) for (const k of [...seen.keys()].slice(0, 100)) seen.delete(k);
  const v = job(); seen.set(key, { t: Date.now(), v }); try { return await v; } catch (e) { seen.delete(key); throw e; }
}
async function look(c, q, deep) {
  const f = plain(q), all = f.replace(/ /g, ''), got = new Map(), add = l => l.forEach(x => got.set(x.id, x)); if ([...all].length < 2) return [];
  const word = cut(f.split(' ').sort((a, b) => b.length - a.length)[0], 0, 12);
  const now = Date.now(); while (finds.length && now - finds[0] > 6e4) finds.shift(); if (finds.length > 60 || now < netRest) throw fail(429, 'Lots of people are searching right now. Try again in a while.'); finds.push(now);
  (await Promise.all([ask(c, 'ARRAY_CONTAINS_ANY', 'k', ['=' + cut(all, 0, 80), '^' + cut(all, 0, 16)], deep ? 30 : 10), ask(c, 'ARRAY_CONTAINS', 'k', word, deep ? 30 : 10)])).forEach(add);
  const t = threes(all); if (got.size < 5 && t.length) add(await ask(c, 'ARRAY_CONTAINS_ANY', 'k', t, deep ? 60 : 30));
  return [...got.values()].map(x => [close(q, x.name), x]).filter(x => x[0]).sort((a, b) => b[0] - a[0] || b[1].n - a[1].n || String(a[1].name).localeCompare(b[1].name)).map(x => x[1]).slice(0, 40);
}

async function birth(u, email) { // a clicked email link makes one online profile
  if (u.net) { u.net.on = true; write('users.json', users); return; } if (births.has(email)) return births.get(email);
  const job = (async () => {
    const proof = await mailIn(email), a = await nobody(), n = { p: crypto.randomBytes(16).toString('base64url'), uid: a.localId, key: a.refreshToken, on: true, hash: '', slots: {} }, d = profileDoc(u, n);
    await commit([setDoc('gates/' + JSON.parse(Buffer.from(proof.split('.')[1], 'base64url')).user_id, { p: n.p }, false), setDoc('profiles/' + n.p, d)], proof);
    if (!Object.hasOwn(users, u.id)) { gone.push(n); write('gone.json', gone); bury(); return; }
    n.hash = sha(JSON.stringify(d)); n.at = Date.now(); u.net = n; write('users.json', users);
  })(); births.set(email, job); try { return await job; } finally { births.delete(email); }
}
const shown = u => u.net.on && !hideOf(u).playlists ? publicLists(u).filter(l => l.items.length).slice(0, 100) : [];
const profileDoc = (u, n) => n.on ? { owner: n.uid, on: true, name: u.display, k: pieces(u.display), bio: clip(u.bio, 300), color: u.color || '', n: u.net ? shown(u).length : 0 } : { owner: n.uid, on: false, name: '', k: [], bio: '', color: '', n: 0 };
function songCode(l) { // the same format as a shared link
  const row = s => { const a = [s.id, s.title, s.artist, s.aid, s.dur, s.genre, s.year || 0, s.yt || '', s.sc || '', s.url || '', s.mb || '', /^data:/.test(s.art) ? '' : s.art || '']; while (a.length && !a.at(-1)) a.pop(); return a; };
  for (let n = Math.min(500, l.items.length); n > 0; n = Math.floor(n * .85)) { const z = 'CP1' + require('zlib').deflateRawSync(JSON.stringify({ n: String(l.name).slice(0, 80), a: String(l.about || '').slice(0, 300), s: l.items.slice(0, n).map(row) }), { level: 9 }).toString('base64url'); if (z.length <= 59000) return [z, n]; }
  return ['', 0];
}
function listDoc(u, l) {
  const [z, n] = songCode(l), s = l.items.find(x => x.yt || x.art) || {}, okArt = x => /^https:\/\/([a-z0-9-]+\.)?(ytimg|sndcdn)\.com\/\S{0,150}$/.test(x || ''), art = okArt(s.art) ? s.art : /^[\w-]{11}$/.test(s.yt) ? 'https://i.ytimg.com/vi/' + s.yt + '/mqdefault.jpg' : '', name = clip(String(l.name || '').trim(), 80).trim() || 'Playlist';
  return { owner: u.net.uid, p: u.net.p, by: u.display, name, k: pieces(name), about: clip(l.about, 300), n, art, z };
}
function later(u, ms = 4000) { if (!u.net || !NET_URL) return; clearTimeout(timers.get(u.id)); const t = setTimeout(() => sync(u), ms); t.unref(); timers.set(u.id, t); }
async function sync(u) { // send only what changed
  if (!u.net || !Object.hasOwn(users, u.id)) return; if (working.has(u.id)) return later(u, 3000); working.add(u.id); const n = u.net, keep = () => write('users.json', users);
  try {
    const wait = (n.at || 0) + 4000 - Date.now(); if (wait > 0) await new Promise(r => setTimeout(r, Math.min(wait, 4000)));
    const lists = shown(u), want = new Set(lists.map(l => l.id)), doc = profileDoc(u, n), h = sha(JSON.stringify(doc)), jobs = [], pass = await passOf(n);
    if (n.on && h !== n.hash) { await commit([setDoc('profiles/' + n.p, doc)], pass); n.hash = h; n.at = Date.now(); keep(); }
    const old = Object.keys(n.slots).filter(id => !want.has(id)); for (let i = 0; i < old.length; i += 20) { const part = old.slice(i, i + 20); await commit(part.map(id => delDoc('playlists/' + n.p + '_' + n.slots[id].s)), pass); part.forEach(id => delete n.slots[id]); keep(); }
    const used = new Set(Object.values(n.slots).map(x => x.s));
    for (const l of lists) { const d = listDoc(u, l), x = sha(JSON.stringify(d)); if (!d.n || Object.hasOwn(n.slots, l.id) && n.slots[l.id].h === x) continue; let slot = Object.hasOwn(n.slots, l.id) ? n.slots[l.id].s : 0; if (!Object.hasOwn(n.slots, l.id)) while (used.has(slot)) slot++; if (slot > 99) continue; used.add(slot); jobs.push([l.id, slot, x, d]); }
    let bad = null; for (const j of jobs) { try { await commit([setDoc('playlists/' + n.p + '_' + j[1], j[3])], pass); } catch (e) { if (e.http !== 400 && e.http !== 403) throw e; bad = e; continue; } n.slots[j[0]] = { s: j[1], h: j[2] }; n.at = Date.now(); keep(); } if (bad) throw bad; // one odd playlist doesn't hold up the rest
    if (!n.on && h !== n.hash) { await commit([setDoc('profiles/' + n.p, doc)], pass); n.hash = h; n.at = Date.now(); }
    n.late = 0; keep(); seen.clear();
  } catch (e) { // offline or busy: try again later, less and less often
    if (/USER_NOT_FOUND|USER_DISABLED|INVALID_REFRESH_TOKEN|TOKEN_EXPIRED/.test(e.why || '')) { delete u.net; keep(); } else if (u.net) { n.late = Math.min((n.late || 0) + 1, 7); keep(); later(u, 15000 * 2 ** n.late); } if (typeof e.code !== 'number') console.error(e);
  } finally { working.delete(u.id); }
}
let burying = null;
function bury() { // take deleted accounts offline, and keep trying if there's no internet
  return burying ||= (async () => { for (const n of [...gone]) { try { const pass = await passOf(n), d = Object.values(n.slots).map(x => delDoc('playlists/' + n.p + '_' + x.s)); d.push(delDoc('profiles/' + n.p)); for (let i = 0; i < d.length; i += 20) await commit(d.slice(i, i + 20), pass); await mail('delete', { idToken: pass }).catch(() => {}); } catch (e) { if (!/USER_NOT_FOUND|USER_DISABLED|INVALID_REFRESH_TOKEN|TOKEN_EXPIRED/.test(e.why || '')) continue; } gone.splice(gone.indexOf(n), 1); write('gone.json', gone); } })().finally(() => { burying = null; if (gone.length) setTimeout(bury, 6e5).unref(); });
}
const PID = /^[\w-]{22}$/, LID = /^[\w-]{22}_\d{1,2}$/;

// ---- profiles: what other people on this Crate can see. Hidden parts are never sent to anyone but their owner.
const HIDES = ['followers', 'following', 'playlists'], PICS = ['avatar', 'banner'];
const hideOf = u => ({ followers: false, following: !u.hide, playlists: false, ...u.hide }); // accounts from before profiles start with "following" hidden
const viewer = req => { try { return who(req); } catch { return null; } };
const param = (req, k) => new URL(req.url, URL_).searchParams.get(k) || '';
const userBy = id => { if (typeof id !== 'string' || !Object.hasOwn(users, id)) throw fail(404, "That profile doesn't exist any more."); return users[id]; };
const personOf = u => ({ id: u.id, username: u.display, color: u.color || '', pics: u.pics || {}, net: u.net && u.net.on ? u.net.p : '' });
const libOf = u => read(`lib-${u.id}.json`, { rev: 0, keys: {} }).keys;
const publicLists = u => (libOf(u).lists || []).filter(l => l && l.pub === true && Array.isArray(l.items));
const picFile = (u, k) => file(`pic-${u.id}-${k}`);
function profileOf(u, v) {
  const own = v === u, hide = hideOf(u), show = k => own || !hide[k], fans = Object.values(users).filter(x => (x.follows || []).includes(u.id));
  const seen = fans.filter(x => own || x === v || !hideOf(x).following); // someone who hides who they follow isn't given away here
  const people = (u.follows || []).filter(i => Object.hasOwn(users, i)).map(i => personOf(users[i])), artists = show('following') ? (libOf(u).follows || []) : [];
  return { ...personOf(u), bio: u.bio || '', own, hide,
    followers: show('followers') ? { n: fans.length, people: seen.map(personOf), secret: fans.length - seen.length } : null,
    following: show('following') ? { n: people.length + artists.length, people, artists } : null,
    playlists: show('playlists') ? publicLists(u).map(l => ({ id: l.id, name: l.name, about: l.about, img: l.img, n: l.items.length, items: l.items.slice(0, 1) })) : null,
    iFollow: !!v && (v.follows || []).includes(u.id), followsMe: !!v && !own && (u.follows || []).includes(v.id) };
}
function readPic(v) {
  const m = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(typeof v === 'string' ? v : ''), b = m && Buffer.from(m[1], 'base64');
  if (!b || !picType(b)) throw fail(400, "That picture didn't work. Try another one.");
  if (b.length > 1.5e6) throw fail(413, 'That picture is too big.');
  return b;
}
const picType = b => b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : b.toString('latin1', 1, 4) === 'PNG' ? 'image/png' : b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' ? 'image/webp' : '';

// ---- "Listening to" on Discord, through the Discord app on this computer
const net = require('net'), dc = { id: '', sock: null, ready: null, want: null, sent: '', err: '', at: 0, timer: null, idle: null };
const pipes = () => process.env.CRATE_DISCORD ? [process.env.CRATE_DISCORD] : Array.from({ length: 10 }, (_, i) => process.platform === 'win32' ? '\\\\?\\pipe\\discord-ipc-' + i : path.join(process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || '/tmp', 'discord-ipc-' + i));
const packet = (op, v) => { const b = Buffer.from(JSON.stringify(v)), h = Buffer.alloc(8); h.writeInt32LE(op, 0); h.writeInt32LE(b.length, 4); return Buffer.concat([h, b]); };
function dcOff() { const s = dc.sock; dc.sock = dc.ready = null; dc.sent = ''; if (s) s.destroy(); }
const dial = p => new Promise((ok, no) => { const s = net.connect(p); s.once('connect', () => { s.removeListener('error', no); ok(s); }); s.once('error', no); });
function dcOn(id) {
  if (dc.ready && dc.id === id) return dc.ready;
  dcOff(); dc.id = id;
  const job = (async () => {
    let s = null; for (const p of pipes()) { try { s = await dial(p); break; } catch {} }
    if (!s) throw fail(503, "Discord isn't open on this computer.");
    if (dc.ready !== job) { s.destroy(); throw fail(503, 'Try again.'); }
    dc.sock = s;
    await new Promise((ok, no) => {
      let buf = Buffer.alloc(0); const t = setTimeout(() => { no(fail(503, "Discord didn't answer.")); s.destroy(); }, 8000);
      s.on('error', () => {}); s.on('close', () => { clearTimeout(t); no(fail(503, 'Discord closed the connection.')); if (dc.sock === s) dcOff(); });
      s.on('data', b => {
        buf = Buffer.concat([buf, b]);
        while (buf.length >= 8) {
          const op = buf.readInt32LE(0), n = buf.readInt32LE(4); if (n < 0 || n > 1e6) return s.destroy(); if (buf.length < 8 + n) return;
          let m = {}; try { m = JSON.parse(buf.subarray(8, 8 + n).toString()); } catch {} buf = buf.subarray(8 + n);
          if (op === 3) s.write(packet(4, m));
          else if (op === 2) { no(fail(400, m.code === 4000 ? "Discord doesn't recognise Crate right now." : 'Discord said no: ' + String(m.message || 'unknown reason').slice(0, 100))); s.destroy(); }
          else if (m.evt === 'READY') { clearTimeout(t); ok(); }
          else if (m.evt === 'ERROR') { dc.err = "Discord didn't accept the song: " + String((m.data || {}).message || 'unknown reason').slice(0, 150); console.log(dc.err); }
          else if (m.cmd === 'SET_ACTIVITY') dc.err = '';
        }
      });
      s.write(packet(0, { v: 1, client_id: id }));
    });
  })();
  dc.ready = job; job.catch(() => { if (dc.ready === job) dcOff(); }); return job;
}
function dcSend() { // Discord only takes a few updates every 20 seconds
  clearTimeout(dc.timer); const key = JSON.stringify(dc.want); if (!dc.sock || key === dc.sent) return;
  const wait = dc.at + 4200 - Date.now(); if (wait > 0) { dc.timer = setTimeout(dcSend, wait); return; }
  dc.at = Date.now(); dc.sent = key; dc.sock.write(packet(1, { cmd: 'SET_ACTIVITY', args: { pid: process.pid, activity: dc.want }, nonce: crypto.randomUUID() }));
}
const words = v => { const t = String(v || '').replace(/\s+/g, ' ').trim(), c = [...t].slice(0, 120).join(''); return c.length === 1 ? c + '\u200b' : c; };

const charts = new Map();
const ROUTES = {
  async 'GET /api/ping'() { return { crate: 1 }; },
  async 'GET /api/update'() { // is there a newer Crate? Only asks for a small file on the website, at most every 6 hours
    if (Date.now() - newest.t < 216e5) return newest.d;
    try {
      const r = await fetch(process.env.CRATE_UPDATE_URL || 'https://trycrate.vercel.app/version.json', { signal: AbortSignal.timeout(8000) }); if (!r.ok) throw 0;
      const j = await r.json(); if (!/^\d{1,3}(\.\d{1,3}){1,2}$/.test(j.version)) throw 0;
      newest.d = { version: j.version, notes: (Array.isArray(j.notes) ? j.notes : []).filter(x => typeof x === 'string').slice(0, 12).map(x => x.slice(0, 200)) }; newest.t = Date.now();
    } catch { newest.t = Date.now() - 216e5 + 6e5; } // couldn't look: try again in 10 minutes
    return newest.d;
  },
  async 'GET /api/chart'(req) { // Apple's public most-played feed, refreshed every 3 hours
    let c = new URL(req.url, URL_).searchParams.get('c') || 'us'; if (!/^[a-z]{2}$/.test(c)) c = 'us';
    const old = charts.get(c); if (old && Date.now() - old.t < 108e5) return old.d;
    try {
      const r = await fetch(`https://rss.marketingtools.apple.com/api/v2/${c}/music/most-played/100/songs.json`, { signal: AbortSignal.timeout(6000) });
      if (!r.ok) throw new Error(String(r.status));
      const d = { songs: (await r.json()).feed.results.map(x => ({ name: String(x.name), artist: String(x.artistName) })) };
      charts.set(c, { t: Date.now(), d }); return d;
    } catch { if (old) return old.d; throw fail(502, "Can't load the chart."); }
  },
  async 'POST /api/feedback'(req, res, b) { // the website passes it on to the people who make Crate
    const s = (x, n) => typeof x === 'string' ? x.trim().slice(0, n) : '', out = { kind: s(b.kind, 10), text: s(b.text, 1500), contact: s(b.contact, 100), info: s(b.info, 900), version: s(b.version, 20) };
    if (out.text.length < 3) throw fail(400, 'Write a little more first.');
    const now = Date.now(); while (fbTimes.length && now - fbTimes[0] > 6e5) fbTimes.shift(); if (fbTimes.length >= 5) throw fail(429, 'You\'ve sent a lot. Try again in 10 minutes.');
    let r; try { r = await fetch(FEED_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out), redirect: 'error', signal: AbortSignal.timeout(12000) }); } catch { throw fail(503, "Can't reach Crate's website. Check your internet and try again."); }
    const j = await r.json().catch(() => ({})); if (!r.ok || !j.ok) throw fail(r.status === 429 ? 429 : r.status === 400 ? 400 : 502, typeof j.error === 'string' ? j.error.slice(0, 200) : "Couldn't send it. Try again later.");
    fbTimes.push(now); return { ok: true };
  },
  async 'POST /api/discord'(req, res, b) {
    clearTimeout(dc.idle); if (b.off) { dcOff(); dc.want = null; return { ok: 1 }; }
    if (!/^\d{17,20}$/.test(b.id)) throw fail(400, 'An Application ID is 17 to 20 numbers.');
    const s = kind(b.song) === 'object' ? b.song : null, title = s && words(s.title);
    if (!title) dc.want = null;
    else {
      const start = +s.start || 0, len = +s.len || 0, artist = words(s.artist);
      dc.want = { type: 2, status_display_type: 2, details: title, ...(artist && { state: artist }), ...(start > 0 && { timestamps: { start: Math.round(start), ...(len > 0 && { end: Math.round(start + len) }) } }) };
      if (/^https:\/\/\S{1,240}$/.test(s.art)) dc.want.assets = { large_image: s.art };
      dc.want.buttons = [{ label: 'Try Crate', url: 'https://trycrate.vercel.app' }]; // Discord allows two buttons
      if (/^[\w-]{11}$/.test(s.yt)) dc.want.buttons.push({ label: 'Play on YouTube', url: 'https://www.youtube.com/watch?v=' + s.yt });
      else if (/^https:\/\/soundcloud\.com\/[\w\/-]{1,200}$/.test(s.sc)) dc.want.buttons.push({ label: 'Play on SoundCloud', url: s.sc });
    }
    if (dc.want || b.test) await dcOn(b.id); dcSend();
    dc.idle = setTimeout(() => { dc.want = null; dcSend(); }, 15e4); dc.idle.unref(); // the page went away without saying so
    return { ok: 1, err: dc.err };
  },
  async 'GET /api/yt'(req) { // title for a pasted video link, no key needed
    const id = new URL(req.url, URL_).searchParams.get('id') || '';
    if (!/^[\w-]{11}$/.test(id)) throw fail(400, 'That is not a YouTube link.');
    let r; try { r = await fetch('https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + id), { signal: AbortSignal.timeout(10000) }); } catch { throw fail(502, "Can't reach YouTube."); }
    if (!r.ok) throw fail(404, "That video can't be played outside YouTube.");
    const j = await r.json(); return { title: String(j.title), artist: String(j.author_name) };
  },
  async 'GET /api/me'(req) { return publicUser(who(req)); },
  async 'POST /api/signup'(req, res, b) {
    const email = goodEmail(b.email); goodPw(b.password);
    const salt = crypto.randomBytes(16).toString('hex'), h = await hash(b.password, salt);
    if (byEmail(email)) throw fail(409, 'That email already has an account. Sign in instead.');
    return begin({ kind: 'signup', email, salt, hash: h, online: b.online === true }); // no account until the link in the email is clicked
  },
  async 'POST /api/verify'(req, res, b) {
    const [k, q] = waiting(req, b.id); if (!await confirmed(q.email)) return { waiting: true, wait: waitOf(q) };
    if (!Object.hasOwn(pending, k)) throw fail(410, 'That was already confirmed. Sign in with your password.'); return finish(res, k, q);
  },
  async 'POST /api/resend'(req, res, b) {
    const [k, q] = waiting(req, b.id); if (waitOf(q)) return { waiting: true, wait: waitOf(q) };
    if (await confirmed(q.email)) { if (!Object.hasOwn(pending, k)) throw fail(410, 'That was already confirmed. Sign in with your password.'); return finish(res, k, q); }
    await sendLink(q); savePending(); return { waiting: true, wait: waitOf(q) };
  },
  async 'POST /api/cancel'(req, res, b) {
    const k = sha(String(b.id || '')); if (Object.hasOwn(pending, k)) { const m = pending[k].email; delete pending[k]; savePending(); if (!Object.values(pending).some(x => x.email === m)) await forget(m); } return {};
  },
  async 'POST /api/login'(req, res, b) {
    const login = String(b.email || '').trim().toLowerCase(), u = login ? byEmail(login) || byName(login) : undefined; // accounts made before emails still use their username
    const w = !u && login ? Object.entries(pending).find(([, q]) => q.kind === 'signup' && q.email === login && Date.now() - q.created < DAY) : null;
    if (w) { await check(w[1], login, b.password); delete pending[w[0]]; return ticket(w[1]); } // signed up, but never clicked the link
    await check(u, u ? u.id : login, b.password); signIn(res, u);
    return publicUser(u);
  },
  async 'POST /api/logout'(req, res) {
    const t = token(req); if (t) { delete sessions[sha(t)]; write('sessions.json', sessions); }
    clearCookie(res); return {};
  },
  async 'POST /api/profile'(req, res, b) {
    const u = who(req), next = {}, pics = {}; // check everything first, then change it all at once
    if ('username' in b) {
      const d = typeof b.username === 'string' ? b.username.trim() : '', n = d.toLowerCase(), other = byName(n);
      if (d !== u.display) {
        if (!NAME.test(n)) throw fail(400, 'Usernames are 3 to 24 letters, numbers, dots, dashes or underscores.');
        if (TAKEN.test(nameKey(n))) throw fail(400, "That name looks like it's from Crate itself. Pick another one.");
        if (other && other !== u) throw fail(409, 'That username is taken.');
        next.name = n; next.display = d;
      }
    }
    if ('bio' in b) { if (typeof b.bio !== 'string') throw fail(400, 'Bad request.'); const x = neat(b.bio); if (x.length > 300) throw fail(400, 'Keep your description under 300 characters.'); next.bio = x; }
    if ('color' in b) { if (b.color !== '' && !/^#[0-9a-f]{6}$/i.test(b.color)) throw fail(400, 'Pick a colour.'); next.color = b.color; }
    if ('hide' in b) { next.hide = hideOf(u); for (const k of HIDES) if (typeof (b.hide || {})[k] === 'boolean') next.hide[k] = b.hide[k]; }
    for (const k of PICS) if (k in b) pics[k] = b[k] === '' ? null : readPic(b[k]);
    for (const k in pics) { next.pics = { ...(next.pics || u.pics) }; if (pics[k]) { fs.writeFileSync(picFile(u, k), pics[k]); next.pics[k] = Date.now(); } else { fs.rmSync(picFile(u, k), { force: true }); delete next.pics[k]; } }
    Object.assign(u, next); write('users.json', users); later(u); return publicUser(u);
  },
  async 'GET /api/user'(req) { return profileOf(userBy(param(req, 'id')), viewer(req)); },
  async 'GET /api/people'(req) {
    const q = param(req, 'q').trim().toLowerCase().replace(/^@/, '').slice(0, 40), all = Object.values(users).filter(u => u.name.includes(q));
    return { people: all.sort((a, b) => (b.name === q) - (a.name === q) || b.name.startsWith(q) - a.name.startsWith(q) || a.name.localeCompare(b.name)).slice(0, 60).map(personOf) };
  },
  async 'GET /api/playlist'(req) {
    const u = userBy(param(req, 'u')), l = (viewer(req) === u || !hideOf(u).playlists) && publicLists(u).find(x => x.id === param(req, 'id'));
    if (!l) throw fail(404, 'That playlist is private or was deleted.');
    return { by: personOf(u), list: l };
  },
  async 'POST /api/follow'(req, res, b) {
    const u = who(req), t = userBy(b.id); if (t === u) throw fail(400, "You can't follow yourself.");
    u.follows = (u.follows || []).filter(i => i !== t.id && Object.hasOwn(users, i)); if (b.on === true) u.follows.unshift(t.id);
    write('users.json', users); return { on: b.on === true };
  },
  async 'POST /api/email'(req, res, b) {
    const u = who(req), email = goodEmail(b.email); await check(u, u.id, b.password);
    const other = byEmail(email); if (other && other !== u) throw fail(409, 'That email already has an account.');
    if (email === u.email) return publicUser(u); return begin({ kind: 'email', email, uid: u.id });
  },
  async 'POST /api/password'(req, res, b) {
    const u = who(req); goodPw(b.password); await check(u, u.id, b.current);
    const salt = crypto.randomBytes(16).toString('hex'), h = await hash(b.password, salt);
    u.salt = salt; u.hash = h; write('users.json', users); dropSessions(u.id); signIn(res, u); return {};
  },
  async 'POST /api/delete'(req, res, b) {
    const u = who(req); await check(u, u.id, b.password);
    for (const [k, q] of Object.entries(pending)) if (q.uid === u.id) { delete pending[k]; savePending(); forget(q.email); }
    if (u.net) { gone.push(u.net); write('gone.json', gone); clearTimeout(timers.get(u.id)); }
    delete users[u.id]; for (const x of Object.values(users)) if (x.follows) x.follows = x.follows.filter(i => i !== u.id);
    for (const k of PICS) fs.rmSync(picFile(u, k), { force: true });
    write('users.json', users); write('users.json', users); fs.rmSync(file('users.json.broken'), { force: true }); dropSessions(u.id); // saved twice, so the spare copy forgets them too
    erase(`lib-${u.id}.json`); clearCookie(res); if (u.net) await Promise.race([bury(), new Promise(r => setTimeout(r, 6000))]); return { left: !!u.net && gone.includes(u.net) };
  },
  async 'POST /api/online'(req, res, b) { // show or hide my profile online
    const u = who(req); if (typeof b.on !== 'boolean') throw fail(400, 'Bad request.');
    if (u.net) { u.net.on = b.on; write('users.json', users); await Promise.race([sync(u), new Promise(r => setTimeout(r, 9000))]); return { user: publicUser(u) }; }
    if (!b.on) return { user: publicUser(u) }; if (!NET_URL) throw fail(503, 'Online profiles are off in this copy of Crate.'); if (!u.email) throw fail(400, 'Add your email on the Account page first.');
    return begin({ kind: 'online', email: u.email, uid: u.id });
  },
  async 'GET /api/find'(req) { // people and playlists from everyone who is online
    const q = param(req, 'q').trim().slice(0, 80), t = param(req, 't'), deep = t !== 'all', out = { people: [], lists: [] }; if (!NET_URL) return out;
    const job = c => once(c + deep + plain(q), 3e5, () => look(c, q, deep)), [a, b] = await Promise.all([t !== 'lists' ? job('profiles') : [], t !== 'people' ? job('playlists') : []]); return { people: a.filter(x => x.on), lists: b.filter(x => x.p) };
  },
  async 'GET /api/person'(req) {
    const p = param(req, 'id'); if (!PID.test(p)) throw fail(404, "That profile doesn't exist."); if (Date.now() < netRest) throw fail(429, 'Lots of people are searching right now. Try again in a while.');
    return once('person' + p, 12e4, async () => { const [d, lists] = await Promise.all([cloud(NET_URL + '/profiles/' + p), ask('playlists', 'EQUAL', 'p', p, 60)]), o = fromDoc(d); if (!o.on) throw fail(404, 'This profile was made private.'); return { id: p, name: o.name, bio: o.bio, color: o.color, lists }; });
  },
  async 'GET /api/online-list'(req) {
    const id = param(req, 'id'); if (!LID.test(id)) throw fail(404, "That playlist doesn't exist."); if (Date.now() < netRest) throw fail(429, 'Lots of people are searching right now. Try again in a while.');
    return once('list' + id, 12e4, async () => { const o = fromDoc(await cloud(NET_URL + '/playlists/' + id)); return { id, p: o.p, by: o.by, name: o.name, about: o.about, z: o.z }; });
  },
  async 'POST /api/report'(req, res, b) { // only the people who make Crate can read these
    const id = String(b.id || ''), what = PID.test(id) ? 'profiles/' + id : LID.test(id) ? 'playlists/' + id : ''; if (!what) throw fail(400, 'Bad request.');
    const now = Date.now(); while (fbTimes.length && now - fbTimes[0] > 6e5) fbTimes.shift(); if (fbTimes.length >= 5) throw fail(429, "You've sent a lot. Try again in 10 minutes."); fbTimes.push(now);
    const a = await nobody(); try { await commit([setDoc('reports/' + a.localId + '_' + id, { what, why: String(b.why || '').trim().slice(0, 300) })], a.idToken); } finally { mail('delete', { idToken: a.idToken }).catch(() => {}); } return { ok: true };
  },
  async 'GET /api/data'(req) { const u = who(req); return { ...read(`lib-${u.id}.json`, { rev: 0, keys: {} }), user: publicUser(u) }; },
  async 'PUT /api/data'(req, res, b) {
    const u = who(req), n = `lib-${u.id}.json`, d = read(n, { rev: 0, keys: {} });
    for (const [k, v] of Object.entries(b.keys || {})) {
      if (!Object.hasOwn(KEYS, k) || kind(v) !== KEYS[k]) throw fail(400, 'Unexpected data.');
      d.keys[k] = v;
    }
    d.rev++; write(n, d); if ('lists' in (b.keys || {})) later(u); return { rev: d.rev };
  }
};

async function body(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw fail(415, 'JSON only.');
  const parts = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > MAX_BODY) throw fail(413, 'Too much data.'); parts.push(c); }
  try { const b = JSON.parse(Buffer.concat(parts).toString()); if (kind(b) === 'object') return b; } catch {}
  throw fail(400, 'Bad request.');
}

let pageHad = 0, pageRules = '';
function rulesFor(html, at) {
  if (at !== pageHad) { pageHad = at; pageRules = [...html.toString().replace(/\r\n/g, '\n').matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => " 'sha256-" + crypto.createHash('sha256').update(m[1]).digest('base64') + "'").join(''); }
  return "default-src 'none'; script-src 'self'" + pageRules + " https://www.youtube.com https://w.soundcloud.com; frame-src https://www.youtube.com https://w.soundcloud.com; style-src 'unsafe-inline'; img-src 'self' https: data: blob:; manifest-src 'self'; connect-src 'self' https://soundcloud.com https://www.googleapis.com; base-uri 'none'; form-action 'none'";
}
const server = http.createServer(async (req, res) => {
  const p = req.url.split('?')[0], send = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(v)); };
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('X-Frame-Options', 'SAMEORIGIN'); res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin'); // YouTube's player needs to know which site it's on
  try {
    // Only answer this computer's own pages
    if (!HOSTS.has(req.headers.host)) throw fail(403, 'Forbidden.');
    if (p === '/' && req.method === 'GET') {
      const page = path.join(__dirname, 'crate.html'), html = fs.readFileSync(page); res.setHeader('Content-Security-Policy', rulesFor(html, fs.statSync(page).mtimeMs));
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(html);
    }
    if (p === '/thumb' && req.method === 'GET') { // same-site copy of a cover so the app can read its colours
      const id = new URL(req.url, URL_).searchParams.get('id') || '';
      if (!/^[\w-]{11}$/.test(id)) throw fail(400, 'Bad request.');
      let r; try { r = await fetch(`https://i.ytimg.com/vi/${id}/mqdefault.jpg`, { signal: AbortSignal.timeout(8000) }); } catch { throw fail(502, 'No cover.'); }
      if (!r.ok) throw fail(404, 'No cover.');
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (p === '/pic' && req.method === 'GET') {
      const u = userBy(param(req, 'id')), k = param(req, 'k'); if (!PICS.includes(k) || !(u.pics || {})[k]) throw fail(404, 'No picture.');
      const b = fs.readFileSync(picFile(u, k)); res.writeHead(200, { 'Content-Type': picType(b) || 'application/octet-stream', 'Cache-Control': 'private, max-age=86400' });
      return res.end(b);
    }
    if (p === '/app.webmanifest' && req.method === 'GET') { // lets the browser install Crate in its own window
      res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache' });
      return res.end(JSON.stringify({ name: 'Crate', short_name: 'Crate', start_url: '/', scope: '/', display: 'standalone', background_color: '#0b0b0d', theme_color: '#0b0b0d', icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] }));
    }
    if (p === '/icon.svg' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml', 'Cache-Control': 'max-age=86400' });
      return res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="512" height="512"><rect width="32" height="32" rx="7" fill="#ff6a3d"/><path d="M7 9h18v4H7zm2 6h14v4H9zm2 6h10v4H11z" fill="#0b0b0d"/></svg>');
    }
    if (p === '/songs.js' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(fs.readFileSync(path.join(__dirname, 'songs.js')));
    }
    const key = `${req.method} ${p}`;
    if (!Object.hasOwn(ROUTES, key)) throw fail(404, 'Not found.');
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw fail(403, 'Forbidden.');
    send(200, await ROUTES[key](req, res, req.method === 'GET' ? null : await body(req)));
  } catch (e) {
    if (typeof e.code !== 'number') console.error(e);
    if (!res.headersSent) send(typeof e.code === 'number' ? e.code : 500, { error: typeof e.code === 'number' ? e.message : 'Something broke on the server.' });
  }
});

const open = () => { if (!process.argv.includes('--no-open') && !process.env.CRATE_NO_OPEN && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', URL_], { stdio: 'ignore', detached: true }).unref(); };
server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    fetch(URL_ + '/api/ping', { signal: AbortSignal.timeout(3000) }).then(r => r.json()).then(j => { if (j.crate !== 1) throw 0; console.log('Crate is already running. Opening it now.'); open(); })
      .catch(() => { console.log(`Something else is using port ${PORT}, or an older Crate is still open. Close it, then start Crate again.`); process.exitCode = 1; });
    return;
  }
  throw e;
});
server.listen(PORT, '127.0.0.1', () => { for (const u of Object.values(users)) later(u, 5000); if (gone.length) setTimeout(bury, 5000).unref(); console.log(`Crate is running at ${URL_}\nKeep this window open while you listen. Close it to stop Crate.`); open(); });
module.exports = server; // the Windows app waits for this
