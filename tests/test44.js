// Build 661: a closed mini player stays silent. The mini player starts a paused video again by
// itself (YouTube pauses it when its page moves), and that also undid the pause of closing it:
// until its page was gone, the sound came back half a second later (Yali, Dec 17: "I threw it
// down ... but the sound just kept going").
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test44.js <detox.js> <filters.json>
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
  const MP = win.HTMLMediaElement.prototype, st = { paused: false, muted: false, starts: 0 };
  const v = doc.querySelector('video'), fire = (n) => v.dispatchEvent(new win.Event(n));
  MP.play = function () { if (st.paused) { st.paused = false; st.starts++; fire('play'); if (!st.paused) fire('playing'); } return Promise.resolve(); };
  MP.pause = function () { if (!st.paused) { st.paused = true; fire('pause'); } };
  const prop = (n, get, set) => Object.defineProperty(MP, n, { configurable: true, get, set: set || (() => {}) });
  prop('paused', () => st.paused); prop('ended', () => false); prop('readyState', () => 4); prop('duration', () => 300);
  prop('currentTime', () => 12); prop('muted', () => st.muted, (x) => { st.muted = !!x; });
  const remote = {};
  Object.defineProperty(win.navigator, 'mediaSession', { configurable: true, value: { setActionHandler: (n, f) => { remote[n] = f; } } });
  win.__detoxConfig = { site: 'youtube', rules: FILTERS, mini: !!opts.mini, prefs: Object.assign({ miniPlayer: true, pip: true, blockAds: false, autoplayNext: false }, opts.prefs) };
  win.eval(ENGINE);
  win.navigator.mediaSession.setActionHandler('pause', () => v.pause());   // YouTube's own
  win.navigator.mediaSession.setActionHandler('play', () => v.play());
  return { win, v, st, posts, remote, api: win.__detox };
}

(async function main() {
  for (const mini of [false, true]) {
    console.log(mini ? 'the separate mini page' : 'the video page in the mini player');
    const enter = (t) => { if (!mini) t.api.enterMini(); };
    {
      const t = setup({ mini }); await sleep(20); enter(t); await sleep(50);
      t.st.paused = true; await sleep(1100);
      ok(!t.st.paused, 'YouTube pauses it as its page moves: started again, as before');
      ok(t.api.close && t.api.close() === 'closed', 'closed');
      ok(t.st.paused, 'paused at once');
      await sleep(1300);
      ok(t.st.paused && t.st.muted, 'a second later: still paused, and muted');
      t.v.play(); await sleep(20);
      ok(t.st.paused && t.st.muted, 'YouTube starts it by itself: stopped again, not heard');
      t.api.enteredBackground(); t.api.foregrounded(); await sleep(200);
      ok(t.st.paused, 'leaving the app and coming back: still paused');
    }
    {
      const t = setup({ mini, prefs: { pip: false } }); await sleep(20); enter(t); await sleep(50);
      t.api.leave(false); await sleep(1300);
      ok(t.st.paused, 'another site in the app, background sound off: stays paused');
      ok(t.posts.some((m) => m.type === 'miniState' && m.paused === true), 'and the button shows "play"');
      t.api.cameBack(); t.api.miniToggle(); await sleep(20);
      ok(!t.st.paused && !t.st.muted, 'its button plays it again, with sound');
    }
    {
      const t = setup({ mini }); await sleep(20); enter(t); await sleep(50);
      t.remote.pause(); await sleep(1300);
      ok(t.st.paused && t.posts.some((m) => m.type === 'miniState' && m.paused === true), 'paused from the lock screen: stays paused, the button shows "play"');
      t.remote.play(); await sleep(50); t.st.paused = true; await sleep(700);
      ok(!t.st.paused, 'played from there: looked after again');
    }
    {
      const t = setup({ mini }); await sleep(20); enter(t); await sleep(50);
      t.api.leave(true); await sleep(1300);
      ok(!t.st.paused, 'another site in the app, background sound on: plays on');
    }
  }
  console.log(passed + ' ok, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
