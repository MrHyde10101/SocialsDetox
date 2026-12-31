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
let expireOnce = false, busy = 0, badKey = false;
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
    if (busy > 0) { busy--; return say(503, 'ServiceUnavailable'); }
    if (body.length > 4096) return say(413, 'PayloadTooLarge');
    if (token.startsWith('0')) return say(400, 'BadDeviceToken');
    if (token.startsWith('1')) return say(410, 'Unregistered');
    say(200);
  });
}).listen(0, '127.0.0.1');
await wait(100);
const appleAt = `http://127.0.0.1:${apple.address().port}`;

// Mozilla's push service: hello, register, notifications, acknowledgements
const mozilla = { users: new Map(), hellos: 0, acks: [], pending: [], sockets: new Set(), hello: 200 };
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
    } else if (m.messageType === 'ack') {
      mozilla.acks.push(m); mozilla.pending = mozilla.pending.filter((n) => n.version !== m.updates[0].version);
    }
  });
});
if (!mozServer.address()) await new Promise((r) => mozServer.once('listening', r));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
const vars = { APNS_KEY: p8, APNS_KEY_ID: 'ABCDE12345', TEAM_ID: 'TEAM123456', TOPIC: 'com.yali.SocialsDetox', APNS_HOST: appleAt, ...(real ? {} : { MOZILLA: `http://127.0.0.1:${mozServer.address().port}/` }) };
fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify({ name: 'socials-relay', main: path.join(repo, 'relay/worker.js'), compatibility_date: '2026-12-01', vars, send_metrics: false,
  durable_objects: { bindings: [{ name: 'LISTENER', class_name: 'Listener' }] }, migrations: [{ tag: 'v1', new_sqlite_classes: ['Listener'] }] }));
const port = 18787 + Math.floor(Math.random() * 500);
const dev = spawn(process.execPath, [path.join(mods, 'wrangler/bin/wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--config', path.join(dir, 'wrangler.json')],
  { cwd: dir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let out = ''; dev.stdout.on('data', (d) => (out += d)); dev.stderr.on('data', (d) => (out += d));
const relay = `http://127.0.0.1:${port}`;
const stop = (code) => { try { process.kill(-dev.pid); } catch {} apple.close(); mozServer.close(); process.exit(code); };
let up = false;
for (let i = 0; i < 80 && !up; i++) { await wait(500); up = await fetch(relay + '/').then((r) => r.ok, () => false); }
if (!up) { console.log('the relay did not start\n' + out.slice(-3000)); stop(1); }

const about = await (await fetch(relay + '/')).json();
check(about.relay === 'socials' && about.ready === true, 'says it is ready', JSON.stringify(about));
check((await fetch(relay + '/x')).status === 404, 'nothing else there');
check((await fetch(relay + '/to/zz')).status === 404, 'a token is hex');
const good = 'ab'.repeat(32);
check((await fetch(`${relay}/to/${good}`)).status === 405, 'POST only');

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
async function push(text, token = good, contentEncoding = 'aesgcm', options = {}) {
  const sub = { endpoint: `https://relay.example/to/${token}`, keys: { p256dh: v.public, auth: v.auth } };
  const d = webpush.generateRequestDetails(sub, text, { contentEncoding, TTL: 60, ...options });
  const headers = { ...d.headers }; delete headers['Content-Length'];
  return fetch(d.endpoint.replace('https://relay.example', relay), { method: 'POST', headers, body: d.body });
}
for (const encoding of ['aesgcm', 'aes128gcm']) {
  const text = v.cases[0].text;
  const r = await push(text, good, encoding);
  const last = seen.at(-1);
  check(r.status === 201, `${encoding}: Instagram hears 201`, String(r.status));
  check(last.good && last.head.kid === 'ABCDE12345' && last.head.alg === 'ES256' && last.claims.iss === 'TEAM123456', `${encoding}: signed with the key`);
  check(last.url === `/3/device/${good}` && last.headers['apns-topic'] === 'com.yali.SocialsDetox' && last.headers['apns-push-type'] === 'alert' && last.headers['apns-priority'] === '10', `${encoding}: Apple's headers`);
  check(Number(last.headers['apns-expiration']) - Date.now() / 1000 > 86000, `${encoding}: kept a day for a phone that's off`);
  const sent = JSON.parse(last.body);
  check(sent.aps['mutable-content'] === 1 && sent.aps.alert.title === 'Instagram', `${encoding}: the phone gets to open it`);
  check(!last.body.toString().includes('maya') && sent.w.r === 'direct', `${encoding}: Apple can't read it`);
  check(open(sent.w) === text, `${encoding}: the phone can`);
}
for (const [tag, route] of [['desktop', 'direct-desktop'], ['%22%7Dx', 'direct-x']]) {
  await push('hi', good + '?d=' + tag);
  check(JSON.parse(seen.at(-1).body).w.r === route, 'which sign-up it came by: ' + route, seen.at(-1).body.toString().slice(-120));
}
const jwts = new Set(seen.map((s) => s.jwt));
check(jwts.size === 1, 'the signature is reused', String(jwts.size));
let r = await push('x'.repeat(2600)); // about the most that fits
check(r.status === 201 && open(JSON.parse(seen.at(-1).body).w) === 'x'.repeat(2600), 'a long one fits');
r = await push('x'.repeat(3900));
let big = JSON.parse(seen.at(-1).body);
check(r.status === 201 && big.w.x === 'too big' && !big.w.b && seen.at(-1).body.length <= 4096, 'too long for Apple: still a notification');
r = await fetch(`${relay}/to/${good}`, { method: 'POST' });
check(r.status === 201 && JSON.parse(seen.at(-1).body).w.x === 'empty', 'an empty one');
r = await fetch(`${relay}/to/${good}`, { method: 'POST', body: 'y'.repeat(9000) });
check(r.status === 413, 'far too long is refused');
r = await push('hi', '00'.repeat(32)); check(r.status === 410, 'a wrong token: 410', String(r.status));
r = await push('hi', '11'.repeat(32)); check(r.status === 410, 'a phone that left: 410', String(r.status));
r = await push('hi', good, 'aesgcm', { urgency: 'very-low' }); check(seen.at(-1).headers['apns-priority'] === '5', 'not urgent');
let before = seen.length; expireOnce = true;
r = await push('hi'); check(r.status === 201 && seen.length === before + 2 && seen.at(-1).jwt !== seen.at(-2).jwt, 'a signature Apple finds too old is made again');
before = seen.length; busy = 2; r = await push('hi'); check(r.status === 201 && seen.length === before + 3, 'Apple busy: tried again');
busy = 9; r = await push('hi'); check(r.status === 503 && r.headers.get('retry-after'), 'Apple down: Instagram is told to try later', String(r.status)); busy = 0;
badKey = true; r = await push('hi'); check(r.status === 502, 'a bad key'); badKey = false;
// the other way in: an address at Mozilla's push service
const until = async (what, ms = 15000) => { for (let t = 0; t < ms && !what(); t += 50) await wait(50); return !!what(); };
const phone = 'cd'.repeat(32), ask = (token, method = 'POST') => fetch(`${relay}/listen/${token}`, { method });
r = await ask('00'.repeat(32)); check(r.status === 410, 'listens only for a phone Apple knows', String(r.status));
r = await ask(phone); const address = (await r.json()).endpoint;
check(r.status === 200 && /^https:\/\/updates\.push\.services\.mozilla\.com\/wpush\//.test(address), "gives Mozilla's address", String(r.status) + address);
const quiet = seen.filter((s) => s.url.endsWith(phone))[0];
check(quiet && quiet.headers['apns-push-type'] === 'background' && quiet.headers['apns-priority'] === '5' && !JSON.parse(quiet.body).aps.alert, 'checked with a silent notification');
check((await (await ask(phone)).json()).endpoint === address, 'the same address each time');
const signer = webpush.generateVAPIDKeys();   // signed, as Instagram's are
const sealed = (text, contentEncoding) => webpush.generateRequestDetails({ endpoint: address, keys: { p256dh: v.public, auth: v.auth } }, text, { contentEncoding, TTL: 60, vapidDetails: { subject: 'mailto:test@example.com', ...signer } });
const mozAlerts = () => seen.filter((s) => s.url.endsWith(phone) && s.headers['apns-push-type'] === 'alert');
for (const encoding of ['aesgcm', 'aes128gcm']) {
  const text = v.cases[0].text, d = sealed(text, encoding), n = mozAlerts().length, started = Date.now();
  if (real) {
    const headers = { ...d.headers }; delete headers['Content-Length'];
    const sent = await fetch(address, { method: 'POST', headers, body: d.body });
    check(sent.status === 201, `Mozilla takes ${encoding}`, sent.status + ' ' + (await sent.text()).slice(0, 200));
  } else {
    const note = { messageType: 'notification', channelID: 'c', version: 'v-' + encoding, ttl: 60, data: Buffer.from(d.body).toString('base64url'),
      headers: encoding === 'aesgcm' ? { encoding, encryption: d.headers.Encryption, crypto_key: d.headers['Crypto-Key'] } : { encoding } };
    for (const ws of mozilla.sockets) ws.send(JSON.stringify(note));
  }
  check(await until(() => mozAlerts().length > n), `Mozilla, ${encoding}: reaches Apple`);
  const got = mozAlerts().at(-1), w = got && JSON.parse(got.body).w;
  check(w && w.r === 'mozilla' && open(w) === text, `Mozilla, ${encoding}: the phone can open it`);
  if (got) console.log(`  (${real ? 'the real' : 'stand-in'} Mozilla, ${encoding}: ${got.at - started} ms)`);
}
// an address only one sender can use (?key=)
if (real) {
  const mine = webpush.generateVAPIDKeys(), other = webpush.generateVAPIDKeys(), token = 'ba'.repeat(32);
  const only = (await (await fetch(`${relay}/listen/${token}?key=${mine.publicKey}`, { method: 'POST' })).json()).endpoint;
  check(/\/wpush\/v2\//.test(only), 'an address for one sender', only);
  for (const [who, keys, status] of [['that sender', mine, 201], ['another', other, 401]]) {
    const d = webpush.generateRequestDetails({ endpoint: only, keys: { p256dh: v.public, auth: v.auth } }, 'hi', { contentEncoding: 'aesgcm', TTL: 60, vapidDetails: { subject: 'mailto:test@example.com', publicKey: keys.publicKey, privateKey: keys.privateKey } });
    const headers = { ...d.headers }; delete headers['Content-Length'];
    const sent = await fetch(only, { method: 'POST', headers, body: d.body });
    check(sent.status === status, `Mozilla, ${who}: ${status}`, sent.status + ' ' + (await sent.text()).slice(0, 200));
  }
  check(await until(() => seen.some((s) => s.url.endsWith(token) && s.headers['apns-push-type'] === 'alert')), 'and it arrives (with the sender\'s key among the headers)');
  const got = seen.filter((s) => s.url.endsWith(token)).at(-1);
  check(got.headers['apns-push-type'] === 'alert' && open(JSON.parse(got.body).w) === 'hi', 'the phone can open it');
}
const how = await (await ask(phone, 'GET')).json();
check(how.listening === true && how.received === 2 && how.address === true && !JSON.stringify(how).includes('wpush'), 'says how it is going', JSON.stringify(how));
if (!real) {
  check(await until(() => mozilla.acks.length === 2), 'tells Mozilla it has them');
  check(mozilla.hellos === 1, 'one connection', String(mozilla.hellos));
  // the connection drops: back by itself, the same address, and what came meanwhile arrives
  const d = sealed('later', 'aesgcm');
  mozilla.pending.push({ messageType: 'notification', channelID: 'c', version: 'v-later', ttl: 60, data: Buffer.from(d.body).toString('base64url'), headers: { encoding: 'aesgcm', encryption: d.headers.Encryption, crypto_key: d.headers['Crypto-Key'] } });
  for (const ws of mozilla.sockets) ws.terminate();
  await wait(200); const n = mozAlerts().length; busy = 3;
  check(await until(() => mozilla.hellos === 2, 60000), 'connects again by itself');
  await wait(1500); check(mozAlerts().length >= n + 3 && mozilla.pending.length === 1, 'Apple down: Mozilla is not told it arrived');
  for (const ws of mozilla.sockets) ws.terminate(); await wait(200);
  check((await (await ask(phone)).json()).endpoint === address, 'still the same address');
  check(await until(() => mozilla.pending.length === 0), 'and it arrives on the next connection');
  check(open(JSON.parse(mozAlerts().at(-1).body).w) === 'later', 'whole');
  mozilla.users.clear(); for (const ws of mozilla.sockets) ws.terminate(); await wait(200);
  const fresh = (await (await ask(phone)).json()).endpoint;
  check(fresh && fresh !== address, 'Mozilla forgot us: a new address');
  const keyed = async (key) => (await (await fetch(`${relay}/listen/${phone}?key=${key}`, { method: 'POST' })).json()).endpoint;
  const v2 = await keyed('BKey_-1'); check(/\/v2\//.test(v2), "with the sender's key: a new address", String(v2));
  check(await keyed('BKey_-1') === v2 && (await (await ask(phone)).json()).endpoint === v2, 'the same one after that');
  mozilla.hello = 500; r = await ask('ef'.repeat(32)); check(r.status === 503 && /Mozilla/.test((await r.json()).error), 'Mozilla down: says so', String(r.status)); mozilla.hello = 200;
}
const lookAs = (key) => fetch(relay + '/listen', { headers: { 'x-look': key } });
r = await lookAs(crypto.createHash('sha256').update('look ' + p8).digest('hex')); const all0 = await r.json();
check(r.status === 200 && all0.phones.length >= 1 && all0.phones.some((p) => p.received >= 2) && !/cdcd|wpush/.test(JSON.stringify(all0)), 'how it goes altogether, without addresses', JSON.stringify(all0));
check((await lookAs('no')).status === 404, 'but not for others');
const own = out.split('\n').filter((l) => /^\s*(direct|mozilla)/.test(l));   // (wrangler prints each address itself; Cloudflare's own logs are off)
check(own.length > 5 && !/maya|abababab|bearer/i.test(own.join('')), 'nothing private in what it logs', own[0]);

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
