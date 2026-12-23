// Build 681: YouTube's sound carries on when you leave the app, more surely (Yali, Dec 20:
// "sometimes video sound still pauses when I get out of the YouTube window"). The ways it could
// stay paused: iOS's pause reaching the page before the app's "leaving" call (nothing remembered),
// a pause after the short window that followed "in the background", a play() refused on the way out.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test46.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');

const ENGINE = fs.readFileSync(process.argv[2] || 'SocialsDetox/Web/detox.js', 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(process.argv[3] || 'filters/filters.json', 'utf8'));

let failed = 0, passed = 0;
function ok(cond, what) {
  if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="player-container-id"><div id="player" class="html5-video-player"><video></video></div></div></body></html>',
    { url: 'https://m.youtube.com/watch?v=first', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document, posts = [];
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.scrollTo = () => {};
  win.Element.prototype.getBoundingClientRect = () => ({ top: 0, bottom: 221, left: 0, right: 393, width: 393, height: 221, x: 0, y: 0 });
  doc.elementFromPoint = () => doc.body;
  const MP = win.HTMLMediaElement.prototype, st = { paused: false, refuse: 0, starts: 0, refused: 0 };
  const v = doc.querySelector('video'), fire = (n) => v.dispatchEvent(new win.Event(n));
  MP.play = function () {
    if (st.refuse > 0) { st.refuse--; st.refused++; const e = new Error('not now'); e.name = 'NotAllowedError'; return Promise.reject(e); }
    if (st.paused) { st.paused = false; st.starts++; fire('play'); fire('playing'); }
    return Promise.resolve();
  };
  MP.pause = function () { if (!st.paused) { st.paused = true; fire('pause'); } };
  const prop = (n, get, set) => Object.defineProperty(MP, n, { configurable: true, get, set: set || (() => {}) });
  prop('paused', () => st.paused); prop('ended', () => false); prop('readyState', () => 4); prop('duration', () => 300);
  prop('currentTime', () => 12); prop('muted', () => false); prop('volume', () => 1);
  // (iOS: the phone's sound is this app's own; test49.js has another app taking it)
  Object.defineProperty(win.navigator, 'audioSession', { configurable: true, value: { type: 'auto', state: 'active', addEventListener() {} } });
  const remote = {};
  Object.defineProperty(win.navigator, 'mediaSession', { configurable: true, value: { setActionHandler: (n, f) => { remote[n] = f; } } });
  win.__detoxConfig = { site: 'youtube', rules: FILTERS, prefs: Object.assign({ miniPlayer: true, pip: true, blockAds: false, autoplayNext: false }, opts.prefs) };
  win.eval(ENGINE);
  win.navigator.mediaSession.setActionHandler('pause', () => v.pause());   // YouTube's own
  // iOS pausing the video itself (not through the page's pause())
  const iosPause = () => { st.paused = true; fire('pause'); };
  const tap = () => { const e = new win.Event('touchend', { bubbles: true }); e.touches = []; e.changedTouches = []; doc.body.dispatchEvent(e); };
  const log = () => (win.__detox.diagnose().split('page video log (latest):')[1] || '');
  return { win, v, st, posts, remote, api: win.__detox, iosPause, tap, log };
}

(async function main() {
  console.log('leaving the app while a video plays');
  {
    const t = setup(); await sleep(30);
    t.api.backgrounding(); await sleep(50);
    t.iosPause(); await sleep(30);
    ok(!t.st.paused, 'iOS pauses it on the way out: started again (as before)');
  }
  {
    const t = setup(); await sleep(30);
    t.iosPause(); await sleep(100);
    ok(t.st.paused, '(iOS\'s pause got there first)');
    t.api.backgrounding(); await sleep(30);
    ok(!t.st.paused, 'then the app\'s "leaving" call: started again');
    ok(/paused just before \(by iOS\), started again/.test(t.log()), 'video log: "paused just before (by iOS), started again"');
  }
  {
    const t = setup(); await sleep(30);
    t.iosPause(); await sleep(100);
    t.api.enteredBackground(); await sleep(30);
    ok(!t.st.paused, 'iOS\'s pause first and no "leaving" call at all, then "in the background": started again');
  }
  {
    const t = setup(); await sleep(30);
    t.api.backgrounding(); await sleep(50);
    t.api.enteredBackground(); await sleep(3500);
    t.iosPause(); await sleep(600);   // (0.4 s since 701: another app may be taking the sound)
    ok(!t.st.paused, 'paused 3.5 s into the background: started again (the window used to end at 2.5 s)');
  }
  {
    const t = setup(); await sleep(30);
    t.api.backgrounding(); await sleep(50);
    t.st.refuse = 1;
    t.iosPause(); await sleep(200);
    ok(t.st.refused === 1, '(play() refused once on the way out)');
    await sleep(600);
    ok(!t.st.paused, 'tried again a moment later: playing');
    ok(/play refused \(at once\): NotAllowedError/.test(t.log()), 'video log: "play refused (at once): NotAllowedError"');
  }
  {
    const t = setup(); await sleep(30);
    t.api.backgrounding(); t.api.enteredBackground(); await sleep(50);
    t.st.refuse = 5;
    t.iosPause(); await sleep(2200);
    ok(t.st.paused && t.st.refused === 5, '(refused 5 times: still paused after the pause\'s own tries and the 1 s look)');
    await sleep(2600);
    ok(!t.st.paused, 'looked at again 4.5 s into the background: playing');
  }

  console.log('pauses that are yours stay');
  {
    const t = setup(); await sleep(30);
    t.tap(); await sleep(100); t.v.pause(); await sleep(100);
    t.api.backgrounding(); t.api.enteredBackground(); await sleep(5000);
    ok(t.st.paused && t.st.starts === 0, 'paused with a tap in the page, then left: stays paused');
  }
  {
    const t = setup(); await sleep(30);
    t.api.backgrounding(); t.api.enteredBackground(); await sleep(50);
    t.remote.pause(); await sleep(5000);
    ok(t.st.paused, 'paused from the lock screen in the background: stays paused');
  }
  {
    const t = setup({ prefs: { pip: false } }); await sleep(30);
    t.iosPause(); await sleep(50);
    t.api.backgrounding(); t.api.enteredBackground(); await sleep(1200);
    ok(t.st.paused, '"Keep the sound playing" off: stays paused');
  }
  {
    const t = setup(); await sleep(30);
    t.api.backgrounding(); t.api.enteredBackground(); await sleep(50);
    t.api.foregrounded(); await sleep(50);
    t.iosPause(); await sleep(1200);
    ok(t.st.paused, 'back in the app, then paused: stays paused');
  }
  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
