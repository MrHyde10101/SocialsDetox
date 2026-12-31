// A made-up sender for android/ci/push.sh: `key` prints its public key, `send <address file> <encoding> <text>`
// sends a message shaped like Instagram's. Its own keys are made for the run and kept in /tmp.
const fs = require('fs');
const webpush = require('web-push');
const FILE = '/tmp/push-sender.json';
if (!fs.existsSync(FILE)) fs.writeFileSync(FILE, JSON.stringify(webpush.generateVAPIDKeys()));
const vapid = JSON.parse(fs.readFileSync(FILE, 'utf8'));
const [what, file, encoding, text] = process.argv.slice(2);
if (what === 'key') { console.log(vapid.publicKey); process.exit(0); }
const now = Date.now();
const message = {
  type: 'direct_v2_text', message: text, t: 'maya_c', n: '0a1b2c', time: Math.floor(now / 1000),
  params: {
    a: 'https://scontent.cdninstagram.com/test/maya.jpg?stp=x', badge: '1', cc: '7000000000000000001', f: '104500000000001',
    ig: 'direct_v2?id=340282366841710300949128123456789012345', im: text, it: 'maya_c', mid: 'mid.$cAAA' + now, s: '10000000077',
    t_id: '340282366841710300949128123456789012345', ts: String(now), u: '100000001'
  }
};
webpush.sendNotification(JSON.parse(fs.readFileSync(file, 'utf8')), JSON.stringify(message), {
  vapidDetails: { subject: 'mailto:test@example.com', publicKey: vapid.publicKey, privateKey: vapid.privateKey },
  contentEncoding: encoding, urgency: 'high', TTL: 600
}).then((r) => console.log('sent (' + encoding + '): HTTP ' + r.statusCode),
  (e) => { console.log('not sent (' + encoding + '): HTTP ' + e.statusCode + ' ' + String(e.body || e.message).slice(0, 200)); process.exit(1); });
