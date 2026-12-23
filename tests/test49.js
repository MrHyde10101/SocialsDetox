// Build 701: another app takes the sound (a WhatsApp voice recording, a call): YouTube stops for good
// (Yali, Dec 23: the recording "starts and then stops ... I need the app to stop the sound completely").
// The phone below: one app has the sound. When another takes it, WebKit pauses the video and
// navigator.audioSession.state turns to "interrupted"; a play() from the page meanwhile takes the
// sound back and ends the recording (`killed`); once the other app is done, WebKit plays a video on
// by itself unless the page has called pause() during the interruption.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test49.js <detox.js> <filters.json>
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
  const MP = win.HTMLMediaElement.prototype, v = doc.querySelector('video'), fire = (n) => v.dispatchEvent(new win.Event(n));
  const st = { paused: false, starts: 0, killed: 0, recording: false, restore: false };
  const as = new win.EventTarget(); as.type = 'auto'; as.state = 'active';
  const say = (s) => { if (as.state !== s) { as.state = s; as.dispatchEvent(new win.Event('statechange')); } };
  if (!opts.noSession) Object.defineProperty(win.navigator, 'audioSession', { configurable: true, value: as });
  const start = () => { if (st.paused) { st.paused = false; st.starts++; fire('play'); fire('playing'); } };
  MP.play = function () {
    if (st.recording) { st.recording = false; st.killed++; say('active'); }
    start(); return Promise.resolve();
  };
  MP.pause = function () { if (st.recording) st.restore = false; if (!st.paused) { st.paused = true; fire('pause'); } };
  const prop = (n, get, set) => Object.defineProperty(MP, n, { configurable: true, get, set: set || (() => {}) });
  prop('paused', () => st.paused); prop('ended', () => false); prop('readyState', () => 4); prop('duration', () => 300);
  prop('currentTime', () => 12); prop('muted', () => false); prop('volume', () => 1);
  const remote = {};
  Object.defineProperty(win.navigator, 'mediaSession', { configurable: true, value: { setActionHandler: (n, f) => { remote[n] = f; } } });
  const rules = JSON.parse(JSON.stringify(FILTERS));
  if (opts.rules) opts.rules(rules);
  win.__detoxConfig = { site: 'youtube', rules, mini: !!opts.mini, prefs: { miniPlayer: true, pip: true, blockAds: false, autoplayNext: false } };
  win.eval(ENGINE);
  win.navigator.mediaSession.setActionHandler('pause', () => v.pause());
  win.navigator.mediaSession.setActionHandler('play', () => v.play());
  const phone = {
    // late: the word "interrupted" comes that many ms after the pause (null: never)
    async record(late) {
      st.recording = true; st.restore = !st.paused;
      if (!st.paused) { st.paused = true; fire('pause'); }
      if (late === null) return;
      if (late) await sleep(late);
      if (st.recording) say('interrupted');
    },
    done(resume) { if (!st.recording) return; st.recording = false; say('active'); if (resume !== false && st.restore) start(); }
  };
  const tap = () => { const e = new win.Event('touchend', { bubbles: true }); e.touches = []; e.changedTouches = []; doc.body.dispatchEvent(e); };
  const diag = () => (win.__detox.diagnose().match(/another app's sound \(rec.*/) || [''])[0];
  return { win, v, st, posts, remote, api: win.__detox, phone, tap, diag, start, close: () => win.close() };
}
const leave = async (t, ms) => { t.api.backgrounding(); await sleep(50); t.api.enteredBackground(); await sleep(ms); };

(async () => {
  const jobs = [];
  const run = (name, fn) => jobs.push([name, fn]);

  run('recording 4 s after leaving', async (ck) => {
    const t = setup(); await sleep(30); await leave(t, 4000);
    ck(!t.st.paused, '(playing outside the app)');
    await t.phone.record(); await sleep(5000);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'the recording goes on, the video stays stopped');
    t.phone.done(); await sleep(2000);
    ck(t.st.paused, 'the recording is done: still stopped');
    ck(/stopped for another app 1x, stopped now/.test(t.diag()), 'diagnostics: ' + t.diag().slice(0, 130));
    t.remote.play(); await sleep(50);
    ck(!t.st.paused, 'play on the lock screen: plays');
    await sleep(2000); await t.phone.record(); await sleep(2500);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'a second recording goes on too');
    t.close();
  });
  run('recording 1 s after leaving', async (ck) => {
    const t = setup(); await sleep(30); await leave(t, 1000);
    t.st.recording = true; t.st.restore = true;   // here the word comes first, then the pause
    t.win.navigator.audioSession.state = 'interrupted'; t.win.navigator.audioSession.dispatchEvent(new t.win.Event('statechange'));
    await sleep(6000);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'the recording goes on, the video stays stopped');
    t.close();
  });
  run('the pause comes 200 ms before the word', async (ck) => {
    const t = setup(); await sleep(30); await leave(t, 3500);
    await t.phone.record(200); await sleep(3000);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'the recording goes on');
    t.close();
  });
  run('recording 1.6 s after leaving, the pause first', async (ck) => {
    const t = setup(); await sleep(30); await leave(t, 1600);
    await t.phone.record(200); await sleep(3000);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'the recording goes on');
    t.close();
  });
  run('the mini player', async (ck) => {
    const t = setup(); await sleep(30); t.api.enterMini(); await sleep(50); await leave(t, 3500);
    ck(!t.st.paused, '(playing outside the app)');
    await t.phone.record(150); await sleep(3000);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'the recording goes on');
    ck(t.posts.some((m) => m && m.type === 'miniState' && m.paused === true), 'its button shows "play"');
    t.phone.done(); t.api.foregrounded(); await sleep(2500);
    ck(t.st.paused, 'back in the app: still stopped');
    t.api.miniToggle(); await sleep(1200);
    ck(!t.st.paused, 'its button plays it'); t.close();
  });
  run('the separate mini player page', async (ck) => {
    const t = setup({ mini: true }); await sleep(30); await leave(t, 3500);
    await t.phone.record(150); await sleep(3000);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'the recording goes on'); t.close();
  });
  run('YouTube playing on under Instagram, then outside', async (ck) => {
    const t = setup(); await sleep(30); t.api.leave(true); await sleep(200); await leave(t, 7000);
    ck(!t.st.paused, '(playing outside the app)');
    await t.phone.record(100); await sleep(4000);
    ck(t.st.recording && !t.st.killed && t.st.paused, 'the recording goes on'); t.close();
  });
  run('YouTube\'s own page', async (ck) => {
    const t = setup(); await sleep(30); await leave(t, 3000); await t.phone.record(); await sleep(300);
    let err = ''; await t.v.play().catch((e) => { err = e.name; });
    ck(err === 'NotAllowedError' && !t.st.killed, 'wants to play meanwhile: refused'); t.close();
  });
  run('WebKit starts it by itself all the same', async (ck) => {
    const t = setup(); await sleep(30); await leave(t, 3000); await t.phone.record(); await sleep(300);
    t.phone.done(); t.st.restore = false; t.start(); await sleep(100);
    ck(t.st.paused, 'when the other app is done: stopped again');
    await sleep(1500); t.api.foregrounded(); t.start(); await sleep(100);
    ck(t.st.paused, 'on coming back to the app: stopped again');
    t.start(); await sleep(100);
    ck(!t.st.paused, 'a third time it is let through (a play button the page doesn\'t hear of)'); t.close();
  });
  run('back in the app', async (ck) => {
    const t = setup(); await sleep(30); await leave(t, 3000); await t.phone.record(); await sleep(300);
    t.phone.done(); t.api.foregrounded(); await sleep(300);
    ck(t.st.paused, 'stopped'); t.tap(); t.v.play(); await sleep(100);
    ck(!t.st.paused, 'a tap on play plays it');
    await leave(t, 200); t.st.paused = true; t.v.dispatchEvent(new t.win.Event('pause')); await sleep(50);
    ck(!t.st.paused, 'leaving again: the sound carries on as always'); t.close();
  });
  run('no recording', async (ck) => {
    const t = setup(); await sleep(30); t.api.backgrounding(); await sleep(50);
    t.st.paused = true; t.v.dispatchEvent(new t.win.Event('pause')); await sleep(20);
    ck(!t.st.paused, 'iOS\'s pause on leaving: started again at once');
    t.api.enteredBackground(); await sleep(300); t.st.paused = true; t.v.dispatchEvent(new t.win.Event('pause')); await sleep(20);
    ck(!t.st.paused, 'and again just after'); t.close();
  });
  run('in the app', async (ck) => {
    const t = setup(); await sleep(30); await t.phone.record(); await sleep(300);
    ck(t.st.paused && /stopped for another app 0x/.test(t.diag()), 'a call: left to WebKit');
    t.phone.done(); ck(!t.st.paused, 'which plays on after it'); t.close();
  });
  run('no audioSession to ask (Android)', async (ck) => {
    let t = setup({ noSession: true }); await sleep(30); await leave(t, 4000);
    await t.phone.record(null); await sleep(4000);
    ck(t.st.recording && !t.st.killed, 'a pause well after leaving counts as another app'); t.close();
    t = setup({ noSession: true }); await sleep(30); await leave(t, 300);
    t.st.paused = true; t.v.dispatchEvent(new t.win.Event('pause')); await sleep(50);
    ck(!t.st.paused, 'one just after leaving doesn\'t'); t.close();
  });
  run('switched off in the filters', async (ck) => {
    const t = setup({ rules: (r) => { r.youtube.stopForOthers = false; } }); await sleep(30);
    ck(/sound \(recording, call\): off/.test(t.diag()), 'off'); t.close();
  });

  const out = await Promise.all(jobs.map(async ([name, fn]) => {
    const lines = []; try { await fn((c, w) => lines.push([c, w])); } catch (e) { lines.push([false, 'threw ' + e.message]); } return [name, lines];
  }));
  out.forEach(([name, lines]) => { console.log(name); lines.forEach(([c, w]) => ok(c, w)); });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
