// The relay (relay/worker.js) in Cloudflare's own runtime, with a stand-in for Apple and one for
// Cloudflare's API. Needs: mkdir -p /tmp/pt && cd /tmp/pt && npm init -y && npm install http_ece web-push wrangler@4
// Then from the repo: NODE_MODULES=/tmp/pt/node_modules node tests/relay.mjs
import { createRequire } from 'node:module';
import { spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const mods = process.env.NODE_MODULES || '/tmp/pt/node_modules';
const require = createRequire(path.join(mods, 'x.js'));
const webpush = require('web-push'), ece = require('http_ece');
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
    seen.push({ url: req.url, headers: req.headers, good, head, claims, body, jwt });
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
const vars = { APNS_KEY: p8, APNS_KEY_ID: 'ABCDE12345', TEAM_ID: 'TEAM123456', TOPIC: 'com.yali.SocialsDetox', APNS_HOST: appleAt };
fs.writeFileSync(path.join(dir, 'wrangler.json'), JSON.stringify({ name: 'socials-relay', main: path.join(repo, 'relay/worker.js'), compatibility_date: '2026-12-01', vars, send_metrics: false }));
const port = 18787 + Math.floor(Math.random() * 500);
const dev = spawn(process.execPath, [path.join(mods, 'wrangler/bin/wrangler.js'), 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--config', path.join(dir, 'wrangler.json')],
  { cwd: dir, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let out = ''; dev.stdout.on('data', (d) => (out += d)); dev.stderr.on('data', (d) => (out += d));
const relay = `http://127.0.0.1:${port}`;
const stop = (code) => { try { process.kill(-dev.pid); } catch {} apple.close(); process.exit(code); };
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
  check(!last.body.toString().includes('maya'), `${encoding}: Apple can't read it`);
  check(open(sent.w) === text, `${encoding}: the phone can`);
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
const own = out.split('\n').filter((l) => l.includes('apple:'));   // (wrangler prints each address itself; Cloudflare's own logs are off)
check(own.length > 5 && !/maya|abababab|bearer/i.test(own.join('')), 'nothing private in what it logs', own[0]);

// ci/relay.py, against a stand-in for Cloudflare's API
const calls = [];
let sub = null;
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
check(calls.some((c) => c.u === '/accounts/acc1/workers/scripts/socials-relay/subdomain' && c.body.includes('true')), 'switches the address on');
check(/^socials-[0-9a-f]{8}$/.test(sub), 'names a new account', String(sub));
let f = JSON.parse(fs.readFileSync(filters));
check(f.instagram.push.relay === relay && f.version === start + 1 && f.instagram.push.path === '/api/v1/web/push/register/', 'the filters have the address');
check(fs.readFileSync(filters, 'utf8').split('\n').length === fs.readFileSync(path.join(repo, 'filters/filters.json'), 'utf8').split('\n').length, 'and nothing else changed');
d = await deploy(full); check(d.out === 'unchanged' && version() === start + 1, 'a second time: nothing to change', d.out + d.err);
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
