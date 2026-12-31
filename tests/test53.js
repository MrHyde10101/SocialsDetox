// Build 811 (Yali, Dec 31: "I want to receive notifications even when I'm in Socials, like in YouTube"):
// with message notifications on, Instagram's page closes its live connections a few seconds after you've
// left it and holds off new ones; back on Instagram it connects again.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test53.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ENGINE = fs.readFileSync(process.argv[2] || 'SocialsDetox/Web/detox.js', 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(process.argv[3] || 'filters/filters.json', 'utf8'));
let failed = 0, passed = 0;
function ok(cond, what) { if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function page(site, prefs, change) {
  const url = { instagram: 'https://www.instagram.com/', facebook: 'https://m.facebook.com/' }[site];
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><main>feed</main></body></html>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  const made = [];
  class WS extends w.EventTarget {
    constructor(address, protocols) { super(); this.url = address; this.protocols = protocols; this.readyState = 0; made.push(this); setTimeout(() => { if (this.readyState === 0) this.readyState = 1; }, 5); }
    close() { if (this.readyState >= 2) return; this.readyState = 3; setTimeout(() => this.dispatchEvent(new w.Event('close')), 1); }
  }
  WS.OPEN = 1;
  w.WebSocket = WS;
  w.webkit = { messageHandlers: { detox: { postMessage() {} } } };
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addEventListener() {}, addListener() {} }));
  w.scrollTo = () => {};
  const rules = JSON.parse(JSON.stringify(FILTERS));
  if (change) change(rules);
  w.__detoxConfig = { site, rules, prefs: Object.assign({ pip: true }, prefs) };
  let online = 0; w.addEventListener('online', () => online++);
  w.eval(ENGINE);
  return { w, made, Real: WS, online: () => online, api: () => w.__detox };
}

(async () => {
  let p = page('instagram', { messageAlerts: true });
  let ws = p.w.eval('window.a = new WebSocket("wss://edge-chat.instagram.com/chat", ["x"]); a');
  ok(p.made.length === 1 && ws.url === 'wss://edge-chat.instagram.com/chat' && ws.protocols[0] === 'x', 'a connection is made as asked');
  ok(p.w.eval('a instanceof WebSocket && WebSocket.OPEN === 1'), 'and looks like any other');
  await wait(20);
  p.api().leave(false);
  await wait(1500);
  ok(ws.readyState === 1, 'just left: still open (something may be on its way)');
  p.api().cameBack();
  await wait(3500);
  ok(ws.readyState === 1 && p.online() === 0, 'back within a few seconds: nothing happened');
  p.api().leave(false);
  await wait(4300);
  ok(ws.readyState === 3, 'left for good: closed');
  const held = p.w.eval('window.b = new WebSocket("wss://gateway.instagram.com/ws"); b');
  let closed = 0; held.addEventListener('close', () => closed++);
  await wait(10);
  ok(held.readyState === 3 && closed === 1, 'a new one meanwhile fails, and says so');
  p.api().cameBack();
  await wait(80);
  ok(p.online() === 1, 'back: Instagram is told to connect again');
  const again = p.w.eval('new WebSocket("wss://gateway.instagram.com/ws")');
  await wait(20);
  ok(again.readyState === 1, 'and can');
  ok(/live connection: closed while you are away; open now 1, closed 1, held off 1/.test(p.api().diagnose()), 'in the diagnostics');
  ok(p.api().live(false) === 'away' && again.readyState === 3, 'the app is left: closed at once');
  p.w.dispatchEvent(new p.w.Event('touchstart'));
  await wait(80);
  ok(p.online() === 2 && p.w.eval('new WebSocket("wss://x")').readyState === 0, 'a finger on the page: back, even if the app forgot to say so');

  p = page('instagram', { messageAlerts: false });
  ws = p.w.eval('new WebSocket("wss://x")'); await wait(20);
  p.api().leave(false); await wait(4300);
  ok(ws.readyState === 1 && p.api().live(false) === 'left alone', 'without notifications: left alone');
  p = page('instagram', { messageAlerts: true }, (f) => { delete f.instagram.offlineAway; });
  ws = p.w.eval('new WebSocket("wss://x")'); await wait(20);
  ok(p.api().live(false) === 'left alone' && ws.readyState === 1, 'off in the filters: left alone');
  p = page('facebook', { messageAlerts: true });
  ok(p.w.WebSocket === p.Real && p.api().live(false) === 'not here', "Facebook's are its own");
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
