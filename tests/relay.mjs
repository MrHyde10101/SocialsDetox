// The relay (relay/worker.js) in Cloudflare's own runtime, with a stand-in for Apple and one for
// Cloudflare's API. Needs: mkdir -p /tmp/pt && cd /tmp/pt && npm init -y && npm install http_ece web-push wrangler@4
// Then from the repo: NODE_MODULES=/tmp/pt/node_modules node tests/relay.mjs
// REAL_MOZILLA=1: with Mozilla's real push service in place of the stand-in (the "Relay" workflow does).
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const mods = process.env.NODE_MODULES || '/tmp/pt/node_modules';
const require = createRequire(path.join(mods, 'x.js'));
const webpush = require('web-push'), ece = require('http_ece'), { WebSocketServer } = require('ws');
const real = !!process.env.REAL_MOZILLA;
const repo = path.resolve(import.meta.dirname, '..');
let passed = 0, failed = 0;
const check = (ok, name, more = '') => { if (ok) passed++; else { failed++; console.log('FAILED:', name, more); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// Apple: checks the signature, answers by the token's first letter
const pair = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const p8 = pair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const seen = [];
let expireOnce = false, busy = 0, badKey = false, refuse = null;
const apple = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => {
    const jwt = (req.headers.authorization || '').replace(/^bearer /, '');
    const [h, c, s] = jwt.split('.');
    const good = !badKey && crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key: pair.publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s || '', 'base64url'));
    const head = JSON.parse(Buffer.from(h, 'base64url')), claims = JSON.parse(Buffer.from(c, 'base64url'));
    const token = req.url.split('/').pop();
    const body = Buffer.concat(chunks);
    seen.push({ url: req.url, headers: req.headers, good, head, claims, body, jwt, at: Date.now() });
    const say = (status, reason) => { res.writeHead(status); res.end(reason ? JSON.stringify({ reason }) : ''); };
    if (!good) return say(403, 'InvalidProviderToken');
    if (expireOnce) { expireOnce = false; return say(403, 'ExpiredProviderToken'); }
    if (busy > 0 || (refuse && refuse(body))) { busy = Math.max(0, busy - 1); return say(503, 'ServiceUnavailable'); }
    if (body.length > 4096) return say(413, 'PayloadTooLarge');
    if (token.startsWith('0')) return say(400, 'BadDeviceToken');
    if (token.startsWith('1')) return say(410, 'Unregistered');
    say(200);
  });
}).listen(0, '127.0.0.1');
await wait(100);
const appleAt = `http://127.0.0.1:${apple.address().port}`;

// Mozilla's push service: hello, register, notifications, acknowledgements
const mozilla = { users: new Map(), hellos: 0, acks: [], pending: [], sockets: new Set(), hello: 200, left: [] };
const mozServer = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (set) => (set.has('push-notification') ? 'push-notification' : false) });
mozServer.on('connection', (ws) => {
  mozilla.sockets.add(ws); ws.on('close', () => mozilla.sockets.delete(ws));
  ws.on('message', (raw) => {
    const m = JSON.parse(raw); const say = (o) => ws.send(JSON.stringify(o));
    if (m.messageType === 'hello') {
      mozilla.hellos++;
      const uaid = mozilla.users.has(m.uaid) ? m.uaid : crypto.randomUUID().replace(/-/g, '');
      if (!mozilla.users.has(uaid)) mozilla.users.set(uaid, new Map());
      ws.uaid = uaid; say({ messageType: 'hello', status: mozilla.hello, uaid, use_webpush: true, broadcasts: {} });
      for (const n of mozilla.pending) say(n);
    } else if (m.messageType === 'register') {
      const url = 'https://updates.push.services.mozilla.com/wpush/' + (m.key ? 'v2/' : 'v1/') + crypto.randomBytes(24).toString('base64url');
      mozilla.users.get(ws.uaid).set(m.channelID, url);
      say({ messageType: 'register', channelID: m.channelID, status: 200, pushEndpoint: url });
    } else if (m.messageType === 'unregister') {
      mozilla.left.push(mozilla.users.get(ws.uaid).get(m.channelID)); mozilla.users.get(ws.uaid).delete(m.channelID);
      say({ messageType: 'unregister', channelID: m.channelID, status: 200 });
    } else if (m.messageType === 'ack') {
      mozilla.acks.push(m); mozilla.pending = mozilla.pending.filter((n) => n.version !== m.updates[0].version);
    }
  });
});
if (!mozServer.address()) await new Promise((r) => mozServer.once('listening', r));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
// the key as ci/relay.py puts it there, and the word only Socials knows
const py = (code) => spawnSync('python3', ['-B', '-c', 'import os,sys;sys.path.insert(0,os.environ["CI_DIR"]);import relay;' + code], { env: { ...process.env, CI_DIR: path.join(repo, 'ci'), APNS_KEY_P8: p8 } }).stdout.toString().trim();
const cleaned = py('print(relay.clean_key(os.environ["APNS_KEY_P8"]))');
const word = spawnSync('python3', ['-B', path.join(repo, 'ci/relay.py'), 'app-key'], { env: { ...process.env, APNS_KEY_P8: p8 } }).stdout.toString().trim();
check(/^[0-9a-f]{64}$/.test(word), 'the word for the app', word);
check(spawnSync('python3', ['-B', path.join(repo, 'ci/relay.py'), 'app-key'], { env: { ...process.env, APNS_KEY_P8: '' } }).stdout.toString() === '\n', 'none without the key');
const vars = { APNS_KEY: cleaned, APNS_KEY_ID: 'ABCDE12345', TEAM_ID: 'TEAM123456', TOPIC: 'com.yali.SocialsDetox', APNS_HOST: appleAt, ...(real ? {} : { MOZILLA: `http://127.0.0.1:${mozServer.address().port}/` }) };
fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify({ name: 'socials-relay', main: path.join(repo, 'relay/worker.js'), compatibility_date: '2026-12-01', vars, send_metrics: false,
  durable_objects: { bindings: [{ name: 'LISTENER', class_name: 'Listener' }] }, migrations: [{ tag: 'v1', new_sqlite_classes: ['Listener'] }] }));
const port = 18787 + Math.floor(Math.random() * 500);
const dev = spawn(process.execPath, [path.join(mods, 'wrangler/bin/wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--config', path.join(dir, 'wrangler.json')],
  { cwd: dir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let out = ''; dev.stdout.on('data', (d) => (out += d)); dev.stderr.on('data', (d) => (out += d));
const relay = `http://127.0.0.1:${port}`;
const stop = (code) => { try { process.kill(-dev.pid); } catch {} apple.close(); mozServer.close(); process.exit(code); };
let up = false;
for (let i = 0; i < 80 && !up; i++) { await wait(500); up = await fetch(relay + '/').then((r) => r.status === 404, () => false); }
if (!up) { console.log('the relay did not start\n' + out.slice(-3000)); stop(1); }

const good = 'ab'.repeat(32), phone = 'cd'.repeat(32);
const ask = (method, body, said = word) => fetch(relay + '/phone', { method, headers: { 'x-socials': said, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
const signUp = async (token, key = '') => { const r = await ask('POST', { token, key }); return { status: r.status, ...(await r.json().catch(() => ({}))) }; };
for (const [name, r] of [['the front page', await fetch(relay + '/')], ['the old addresses', await fetch(`${relay}/to/${good}`, { method: 'POST', body: 'x' })],
  ['the old way to sign up', await fetch(`${relay}/listen/${good}`, { method: 'POST' })], ['no word', await ask('GET', null, '')], ['a wrong word', await ask('POST', { token: good }, 'f'.repeat(64))],
  ['a part of the word', await ask('GET', null, word.slice(0, 40))]]) check(r.status === 404 && (await r.text()) === '', 'nothing here for strangers: ' + name, String(r.status));
check(seen.length === 0 && mozilla.hellos === 0, 'and nothing happens');

// a real web push library as Instagram, the phone's keys as the app makes them
const v = JSON.parse(fs.readFileSync(path.join(repo, 'tests/push/vectors.json')));
const vapid = webpush.generateVAPIDKeys();
webpush.setVapidDetails('mailto:a@b.c', vapid.publicKey, vapid.privateKey);
function open(w) {
  const e = crypto.createECDH('prime256v1'); e.setPrivateKey(Buffer.from(v.secret, 'base64url'));
  const p = { version: w.e, privateKey: e, authSecret: v.auth };
  if (w.e === 'aesgcm') { p.dh = w.k; p.salt = w.s; }
  return ece.decrypt(Buffer.from(w.b, 'base64'), p).toString();
}
const until = async (what, ms = 15000) => { for (let t = 0; t < ms && !what(); t += 50) await wait(50); return !!what(); };
const alerts = (token = phone) => seen.filter((s) => s.url.endsWith(token) && s.headers['apns-push-type'] === 'alert');

let r = await signUp('zz'); check(r.status === 400, 'a token is hex', String(r.status));
r = await signUp('00'.repeat(32)); check(r.status === 410 && r.reason === 'BadDeviceToken', 'only for a phone Apple knows', JSON.stringify(r));
r = await signUp('11'.repeat(32)); check(r.status === 410, 'not for one that left', JSON.stringify(r));
let how = await (await ask('GET')).json(); check(how.address === false && how.listening === false, 'and nothing is kept of those', JSON.stringify(how));
r = await signUp(phone); const address = r.endpoint;
check(r.status === 200 && /^https:\/\/updates\.push\.services\.mozilla\.com\/wpush\//.test(address), "gives Mozilla's address", JSON.stringify(r));
const quiet = seen.filter((s) => s.url.endsWith(phone))[0];
check(quiet && quiet.headers['apns-push-type'] === 'background' && quiet.headers['apns-priority'] === '5' && !JSON.parse(quiet.body).aps.alert, 'checked with a silent notification');
check((await signUp(phone)).endpoint === address, 'the same address each time');

// Instagram sends: through Mozilla to Apple to the phone
const signer = webpush.generateVAPIDKeys();   // signed, as Instagram's are
async function send(text, { encoding = 'aesgcm', to = address, by = signer, ttl = 60, version = 'v' + Math.random() } = {}) {
  const d = webpush.generateRequestDetails({ endpoint: to, keys: { p256dh: v.public, auth: v.auth } }, text, { contentEncoding: encoding, TTL: ttl, vapidDetails: { subject: 'mailto:test@example.com', ...by } });
  if (real) {
    const headers = { ...d.headers }; delete headers['Content-Length'];
    const sent = await fetch(to, { method: 'POST', headers, body: d.body });
    return sent.status;
  }
  const note = { messageType: 'notification', channelID: 'c', version, ttl, ...(text === null ? {} : { data: Buffer.from(d.body).toString('base64url') }),
    headers: encoding === 'aesgcm' ? { encoding, encryption: d.headers.Encryption, crypto_key: d.headers['Crypto-Key'] } : { encoding } };
  mozilla.pending.push(note);
  for (const ws of mozilla.sockets) ws.send(JSON.stringify(note));
  return 201;
}
async function arrives(text, options) {
  const n = alerts().length, started = Date.now(), status = await send(text, options);
  const ok = status === 201 && await until(() => alerts().length > n);
  return ok ? { ...alerts().at(-1), took: alerts().at(-1).at - started } : { status, body: '{"w":{}}', headers: {} };
}
const sizes = new Set();
for (const encoding of ['aesgcm', 'aes128gcm']) {
  const text = v.cases[0].text, got = await arrives(text, { encoding }), all = JSON.parse(got.body);
  check(got.good && got.head.kid === 'ABCDE12345' && got.head.alg === 'ES256' && got.claims.iss === 'TEAM123456', `${encoding}: signed with the key`, String(got.status));
  check(got.url === `/3/device/${phone}` && got.headers['apns-topic'] === 'com.yali.SocialsDetox' && got.headers['apns-priority'] === '10', `${encoding}: Apple's headers`);
  check(all.w.e && open(all.w) === text, `${encoding}: the phone can open it`);
  check(all.aps['mutable-content'] === 1 && !/instagram|mozilla|maya/i.test(got.body.toString()), `${encoding}: Apple isn't told what it is or from where`);
  sizes.add(got.body.length);
  console.log(`  (${real ? 'the real' : 'stand-in'} Mozilla, ${encoding}: ${got.took} ms)`);
}
const long = await arrives('x'.repeat(2600)); sizes.add(long.body.length);
check(open(JSON.parse(long.body).w) === 'x'.repeat(2600), 'a long one fits');
const short = await arrives('y', { ttl: 90000 }); sizes.add(short.body.length);
check(sizes.size === 1 && sizes.has(4000), 'each the same size', [...sizes].join());
// too long for one: two halves, the end first and without a sound, the beginning in its place
for (const encoding of ['aesgcm', 'aes128gcm']) {
  const text = 'maya'.repeat(975), n = alerts().length;
  check(await send(text, { encoding }) === 201 && await until(() => alerts().length >= n + 2), `${encoding}, long: comes in two`, String(alerts().length - n));
  await wait(300);
  const two = alerts().slice(n), [end, front] = two.map((s) => JSON.parse(s.body));
  check(two.length === 2 && end.w.n === 2 && front.w.n === 1 && end.w.id === front.w.id && /^[0-9a-f]{16}$/.test(end.w.id), `${encoding}, long: the end, then the beginning`);
  check(two.every((s) => s.headers['apns-collapse-id'] === end.w.id && s.headers['apns-push-type'] === 'alert' && s.body.length === 4000), `${encoding}, long: the second takes the first one's place, both as big as any other`);
  check(!end.aps.sound && end.aps['interruption-level'] === 'passive' && front.aps.sound === 'default' && !front.aps['interruption-level'] && [end, front].every((p) => p.aps['mutable-content'] === 1), `${encoding}, long: one sound`);
  check(front.w.b.length % 4 === 0 && front.w.b.length > end.w.b.length && open({ ...front.w, b: front.w.b + end.w.b }) === text, `${encoding}, long: the phone can open it`);
}
check(alerts().filter((s) => !JSON.parse(s.body).w.id).every((s) => !('apns-collapse-id' in s.headers)), 'the others take no place but their own');
const keeps = alerts().map((s) => Math.round((Number(s.headers['apns-expiration']) - s.at / 1000) / 100));
check(new Set(keeps).size === 1 && keeps[0] === 864, 'each kept a day', [...new Set(keeps)].join());
check(new Set(seen.map((s) => s.jwt)).size === 1, 'the signature is reused');
if (!real) {
  const big = await arrives('x'.repeat(6500)); check(JSON.parse(big.body).w.x === 'too big' && big.body.length === 4000, 'longer than Mozilla lets through: still a notification');
  const none = await arrives(null); check(JSON.parse(none.body).w.x === 'empty', 'an empty one');
  check(await until(() => mozilla.pending.length === 0), 'Mozilla is told they arrived');
  let before = seen.length; expireOnce = true; await arrives('hi');
  check(seen.length === before + 2 && seen.at(-1).jwt !== seen.at(-2).jwt, 'a signature Apple finds too old is made again');
  before = seen.length; busy = 2; await arrives('hi'); await until(() => seen.length === before + 3); check(seen.length === before + 3, 'Apple busy: tried again');
  await until(() => mozilla.pending.length === 0);
  // the vectors' halves (tests/push) are what this relay makes
  for (const c of v.long) {
    const note = { messageType: 'notification', channelID: 'c', version: 'v' + Math.random(), ttl: 60, data: Buffer.from(c.w.b, 'base64').toString('base64url'),
      headers: c.w.e === 'aesgcm' ? { encoding: c.w.e, encryption: `salt=${c.w.s}`, crypto_key: `dh=${c.w.k};p256ecdsa=x` } : { encoding: c.w.e } };
    const n = alerts().length; mozilla.pending.push(note);
    for (const ws of mozilla.sockets) ws.send(JSON.stringify(note));
    await until(() => alerts().length >= n + 2);
    check(JSON.stringify(alerts().slice(n).map((s) => JSON.parse(s.body).w)) === JSON.stringify(c.halves), `${c.name}: the phone is tested with these`);
  }
  // Apple goes down after the first half: both come again
  await until(() => mozilla.pending.length === 0);
  refuse = (body) => JSON.parse(body).w.n === 1;
  let at = alerts().length; await send('z'.repeat(3500));
  check(await until(() => alerts().length === at + 4) && (await wait(1500), mozilla.pending.length === 1), 'Apple down after the first half: Mozilla is not told it arrived', String(alerts().length - at));
  refuse = null; at = alerts().length;
  for (const ws of mozilla.sockets) ws.terminate(); await wait(200); await signUp(phone);
  check(await until(() => mozilla.pending.length === 0 && alerts().length === at + 2), 'and both come again', String(alerts().length - at));
  const [z2, z1] = alerts().slice(-2).map((s) => JSON.parse(s.body).w);
  check(z2.id === z1.id && z1.id === JSON.parse(alerts().at(-3).body).w.id && open({ ...z1, b: z1.b + z2.b }) === 'z'.repeat(3500), 'as the same notification');
  // the connection drops: back by itself, the same address, and what came meanwhile arrives
  const hellos = mozilla.hellos; check(hellos === 2, 'one connection at a time', String(hellos));
  for (const ws of mozilla.sockets) ws.terminate();
  await wait(200); let n = alerts().length; busy = 3; await send('later');
  check(await until(() => mozilla.hellos === hellos + 1, 60000), 'connects again by itself');
  await wait(1500); check(alerts().length >= n + 3 && mozilla.pending.length === 1, 'Apple down: Mozilla is not told it arrived');
  for (const ws of mozilla.sockets) ws.terminate(); await wait(200);
  check((await signUp(phone)).endpoint === address, 'still the same address');
  check(await until(() => mozilla.pending.length === 0) && open(JSON.parse(alerts().at(-1).body).w) === 'later', 'and it arrives on the next connection');
  mozilla.users.clear(); for (const ws of mozilla.sockets) ws.terminate(); await wait(200);
  const fresh = (await signUp(phone)).endpoint; check(fresh && fresh !== address, 'Mozilla forgot us: a new address');
}
// an address only one sender can use (Instagram's public key)
const mine = webpush.generateVAPIDKeys(), last = (await signUp(phone)).endpoint, silent = seen.length;
const only = (await signUp(phone, mine.publicKey)).endpoint;
check(/\/wpush\/v2\//.test(only) && seen.length === silent, 'an address for one sender', only);
check((await signUp(phone, mine.publicKey)).endpoint === only, 'the same one after that');
if (real) {
  check(await send('hi', { to: last }) === 410, 'the one before is gone at Mozilla');
  check(await send('hi', { to: only, by: webpush.generateVAPIDKeys() }) === 401, 'another sender is refused there');
  const got = await arrives('only you', { to: only, by: mine }); check(open(JSON.parse(got.body).w) === 'only you', 'that sender comes through', String(got.status));
} else check(mozilla.left.at(-1) === last, 'the one before is given up at Mozilla', String(mozilla.left));
how = await (await ask('GET')).json();
check(how.listening === true && how.address === true && Object.keys(how).join() === 'listening,address,seconds,before' && !/cdcd|wpush/.test(JSON.stringify(how)), 'says whether it works, no more', JSON.stringify(how));
// another phone takes its place
const other = await signUp(good); check(other.status === 200 && other.endpoint !== only, 'a new phone', JSON.stringify(other));
if (real) check(await send('hi', { to: only, by: mine }) === 410, "the other phone's address is gone at Mozilla");
else { check(mozilla.left.at(-1) === only, "the other phone's address is given up"); const n = alerts().length; await send('hi'); check(await until(() => alerts(good).length === 1) && alerts().length === n, 'messages go to the new one only'); }
// kept on Cloudflare: what's needed and no more
await wait(300);
const kept = spawnSync('bash', ['-c', `cat $(find '${dir}' -name '*.sqlite*')`], { maxBuffer: 1e9 }).stdout.toString('latin1');
check(kept.includes(good) && !/received|"last"|drops|ends|since/.test(kept), 'no counts or times are kept', (kept.match(/received|"last"|drops|ends|since/g) || []).join());
if (!real) {
  mozilla.hello = 500; r = await signUp('ef'.repeat(32)); check(r.status === 503 && /Mozilla/.test(r.error), 'Mozilla down: says so', JSON.stringify(r)); mozilla.hello = 200;
}
r = await signUp(phone); check((await ask('DELETE')).status === 200, 'notifications turned off');
how = await (await ask('GET')).json(); check(how.address === false && how.listening === false, 'nothing is left', JSON.stringify(how));
if (real) check(await send('hi', { to: r.endpoint }) === 410, 'at Mozilla either'); else check(mozilla.left.at(-1) === r.endpoint, 'at Mozilla either');
check(!/console\./.test(fs.readFileSync(path.join(repo, 'relay/worker.js'), 'utf8')), 'it writes no log');

// ci/relay.py, against a stand-in for Cloudflare's API
const calls = [];
let sub = null, uploads = 0;
const cloud = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c)).on('end', () => {
    const body = Buffer.concat(chunks).toString();
    calls.push({ m: req.method, u: req.url, body, type: req.headers['content-type'], auth: req.headers.authorization });
    const say = (status, result, errors = []) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ success: status < 300, result, errors })); };
    if (req.headers.authorization !== 'Bearer cf_token-1') return say(400, null, [{ code: 6003, message: 'Invalid request headers' }]);
    if (req.url.startsWith('/accounts?')) return say(200, [{ id: 'acc1' }]);
    if (req.url === '/accounts/acc1/workers/subdomain') {
      if (req.method === 'PUT') { sub = JSON.parse(body).subdomain; return say(200, { subdomain: sub }); }
      return sub ? say(200, { subdomain: sub }) : say(404, null, [{ code: 10007, message: 'none' }]);
    }
    if (req.url === '/accounts/acc1/workers/scripts') return say(200, uploads ? [{ id: 'other' }, { id: 'socials-relay', migration_tag: 'v1' }] : [{ id: 'socials-relay' }]);
    if (req.method === 'PUT') uploads++;
    say(200, {});
  });
}).listen(0, '127.0.0.1');
await wait(50);
const filters = path.join(dir, 'filters.json');
fs.copyFileSync(path.join(repo, 'filters/filters.json'), filters);
const version = () => JSON.parse(fs.readFileSync(filters)).version;
const start = version();
async function deploy(env) {
  const child = spawn('python3', [path.join(repo, 'ci/relay.py'), filters], { env: { ...process.env, CLOUDFLARE_API: `http://127.0.0.1:${cloud.address().port}`, RELAY_URL: relay, RELAY_WAIT: '0', ...env } });
  let o = '', e = ''; child.stdout.on('data', (d) => (o += d)); child.stderr.on('data', (d) => (e += d));
  const code = await new Promise((done) => child.on('close', done));
  return { code, out: o.trim(), err: e };
}
const full = { CLOUDFLARE_API_TOKEN: 'cf_token-1\n', APNS_KEY_P8: p8.replace(/\n/g, ' '), APNS_KEY_ID: 'AuthKey_ABCDE12345.p8 ' };
let d = await deploy({ CLOUDFLARE_API_TOKEN: '', APNS_KEY_P8: '', APNS_KEY_ID: '' });
check(d.code === 0 && d.out === 'waiting' && version() === start, 'no secrets yet: waits', d.err);
d = await deploy(full);
check(d.code === 0 && d.out === 'changed', 'puts it online', d.out + d.err);
const put = calls.find((c) => c.m === 'PUT' && c.u === '/accounts/acc1/workers/scripts/socials-relay');
check(put && /multipart\/form-data/.test(put.type) && put.body.includes('application/javascript+module') && put.body.includes('"name": "APNS_KEY_ID", "text": "ABCDE12345"') && put.body.includes('export default'), 'uploads the code and its settings');
check(put && put.body.includes('"new_sqlite_classes": ["Listener"]') && put.body.includes('"name": "LISTENER"'), 'announces the listener the first time');
check(put && put.body.includes('"observability": {"enabled": false}') && put.body.includes('"logpush": false'), 'Cloudflare is told to keep no log');
check(calls.some((c) => c.u === '/accounts/acc1/workers/scripts/socials-relay/subdomain' && c.body.includes('true')), 'switches the address on');
check(/^socials-[0-9a-f]{8}$/.test(sub), 'names a new account', String(sub));
let f = JSON.parse(fs.readFileSync(filters));
check(f.instagram.push.relay === relay && f.version === start + 1 && f.instagram.push.path === '/api/v1/web/push/register/', 'the filters have the address');
check(fs.readFileSync(filters, 'utf8').split('\n').length === fs.readFileSync(path.join(repo, 'filters/filters.json'), 'utf8').split('\n').length, 'and nothing else changed');
d = await deploy(full); check(d.out === 'unchanged' && version() === start + 1, 'a second time: nothing to change', d.out + d.err);
check(!calls.filter((c) => c.m === 'PUT' && c.u.endsWith('/socials-relay')).at(-1).body.includes('new_sqlite_classes'), 'and not again');
d = await deploy({ ...full, CLOUDFLARE_API_TOKEN: 'curl "https://api…" -H "Authorization: Bearer cf_token-1"' }); check(d.out === 'unchanged', 'the page\'s whole test command pasted', d.out + d.err);
d = await deploy({ ...full, CLOUDFLARE_API_TOKEN: 'nope' }); check(d.code === 1 && /CLOUDFLARE_API_TOKEN/.test(d.err), 'a wrong token is explained', d.err);
d = await deploy({ ...full, APNS_KEY_P8: 'nope' }); check(d.code === 1 && /APNS_KEY_P8/.test(d.err), 'a wrong key file is explained', d.err);
d = await deploy({ ...full, APNS_KEY_ID: 'nope' }); check(d.code === 1 && /APNS_KEY_ID/.test(d.err), 'a wrong key ID is explained', d.err);
d = await deploy({ ...full, ASC_KEY_ID: 'ABCDE12345' }); check(d.code === 1 && /App Store Connect/.test(d.err), 'the other key is noticed', d.err);
badKey = true; d = await deploy(full); check(d.code === 1 && /Apple doesn't accept/.test(d.err), 'a key Apple refuses is explained', d.err); badKey = false;
const all = calls.map(() => '').join('') + d.err + d.out;
check(!all.includes('cf_token-1') && !all.includes(p8.split('\n')[1]), 'no secret printed');
cloud.close();
console.log(`relay: ${passed} passed, ${failed} failed`);
stop(failed ? 1 : 0);
