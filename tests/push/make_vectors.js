// Writes vectors.json: notifications encrypted as Instagram (web push) does, by another implementation
// (npm install http_ece), for tests/push/main.swift (run in CI on the Mac) and tests/relay.mjs.
// The keys are made for the test and used nowhere else.
const ece = require('http_ece'), crypto = require('crypto'), fs = require('fs'), path = require('path');
const u = (b) => Buffer.from(b).toString('base64url');
const phone = crypto.createECDH('prime256v1'); phone.generateKeys();
const auth = crypto.randomBytes(16);
// rawRepresentation in CryptoKit is always 32 bytes
const secret = Buffer.concat([Buffer.alloc(32), phone.getPrivateKey()]).subarray(-32);

function seal(version, text) {
  const sender = crypto.createECDH('prime256v1'); sender.generateKeys();
  const salt = crypto.randomBytes(16);
  const body = ece.encrypt(Buffer.from(text), { version, privateKey: sender, dh: u(phone.getPublicKey()), authSecret: u(auth), salt: u(salt), pad: version === 'aesgcm' ? 7 : 0 });
  const w = { v: 1, e: version, b: body.toString('base64') };
  if (version === 'aesgcm') { w.s = u(salt); w.k = u(sender.getPublicKey()); }
  return w;
}
const chat = JSON.stringify({ type: 'direct_v2_message', time: 1798650000, message: 'maya: שלום! are we on? 🙂', href: 'https://www.instagram.com/direct/t/17842000000000001/', t: '', n: 'x', params: { ts: '1798650000123', cc: '7000000000000000001', u: '4444' } });
const long = JSON.stringify({ message: 'a'.repeat(2600), href: '/direct/inbox/', type: 'direct' });
// Too long for one notification: the relay's own code makes the halves. Shaped like Instagram's (names, numbers
// and links made up; the order of the fields and what an attachment brings are guesses).
const link = (n) => 'https://scontent-x.cdninstagram.com/v/t51/m.jpg?oh=' + 'a'.repeat(n);
const attachment = JSON.stringify({ type: 'direct_v2_xma', time: 1798687360, message: 'maya_c sent an attachment.', t: 'maya_c', n: '0a1b2c', params: { a: link(400), im: 'maya_c sent an attachment.', it: 'maya_c', big: link(2300), f: '104500000000001', s: '10000000077', ts: '1798687360000', t_id: '340282366841710300949128123456789012345' } });
const relay = new Function(fs.readFileSync(path.join(__dirname, '../../relay/worker.js'), 'utf8').replace(/^export (default|class)/gm, (_, w) => (w === 'class' ? 'class' : 'const site =')) + '\nreturn notifications;')();
async function halves(version) {
  const w = seal(version, attachment);
  const { payloads } = await relay({ encoding: version, encryption: 'salt=' + w.s, cryptoKey: 'dh=' + w.k + ';p256ecdsa=x' }, new Uint8Array(Buffer.from(w.b, 'base64')));
  if (payloads.length !== 2) throw new Error('halves');
  return { name: version + ', two halves', text: attachment, w, halves: payloads.map((p) => JSON.parse(p).w) };
}
(async () => {
const out = {
  secret: u(secret), public: u(phone.getPublicKey()), auth: u(auth),
  cases: [
    { name: 'aesgcm, a message', w: seal('aesgcm', chat), text: chat },
    { name: 'aesgcm, long', w: seal('aesgcm', long), text: long },
    { name: 'aes128gcm, a message', w: seal('aes128gcm', chat), text: chat },
    { name: 'aes128gcm, long', w: seal('aes128gcm', long), text: long },
  ],
  long: [await halves('aesgcm'), await halves('aes128gcm')],
  // RFC 8291, section 5
  rfc: {
    secret: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    public: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    text: 'When I grow up, I want to be a watermelon',
    w: { v: 1, e: 'aes128gcm', b: Buffer.from('DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN', 'base64url').toString('base64') },
  },
};
// check them here first
function open(w, key, a) {
  const e = crypto.createECDH('prime256v1'); e.setPrivateKey(Buffer.from(key, 'base64url'));
  const p = { version: w.e, privateKey: e, authSecret: a };
  if (w.e === 'aesgcm') { p.dh = w.k; p.salt = w.s; }
  return ece.decrypt(Buffer.from(w.b, 'base64'), p).toString();
}
for (const c of [...out.cases, ...out.long]) if (open(c.w, out.secret, out.auth) !== c.text) throw new Error(c.name);
if (open(out.rfc.w, out.rfc.secret, out.rfc.auth) !== out.rfc.text) throw new Error('rfc');
fs.writeFileSync(path.join(__dirname, 'vectors.json'), JSON.stringify(out, null, 1) + '\n');
console.log('ok', out.cases.length + out.long.length + 1);
})();
