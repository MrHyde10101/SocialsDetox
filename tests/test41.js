// Build 641: the app allows landscape only while a video is fullscreen, as the page tells it. Yali,
// Dec 16: after listening in the background, turning the phone turned the page instead of opening
// the video fullscreen: the app had heard "on" and never "off". Here a stand-in for WebKit's video
// fullscreen: its own mode per video, the events sent a moment later to the video itself, "enter"
// ignored for a video it counts as fullscreen and refused while it's still leaving.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test41.js <detox.js> <filters.json>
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
const VW = 393, VH = 793;
const open = [];

// opts: url, site, mini, leaving (ms WebKit takes to finish leaving), noState (a WebKit that doesn't say)
function setup(opts) {
  opts = opts || {};
  const site = opts.site || 'youtube';
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' +
    '<div id="player" class="html5-video-player" data-r="48,221"><video data-r="48,221"></video></div>' +
    '<button id="fs" data-r="230,40"></button><div id="about" data-r="280,60">description</div></body></html>',
    { url: opts.url || (site === 'youtube' ? 'https://m.youtube.com/watch?v=first' : 'https://www.instagram.com/p/ABCDEFG/'),
      runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document, posts = [];
  open.push(win);
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  win.scrollTo = () => {};
  win.Element.prototype.getBoundingClientRect = function () {
    const r = this.getAttribute && this.getAttribute('data-r');
    if (!r || !this.isConnected) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 };
    const [t, h] = r.split(',').map(Number);
    return { top: t, bottom: t + h, left: 0, right: VW, width: VW, height: h, x: 0, y: t };
  };
  doc.elementFromPoint = () => doc.body;
  const MP = win.HTMLMediaElement.prototype, VP = win.HTMLVideoElement.prototype;
  MP.play = () => Promise.resolve();
  MP.pause = () => {};
  Object.defineProperty(MP, 'paused', { configurable: true, get: () => false });
  Object.defineProperty(MP, 'ended', { configurable: true, get: () => false });
  Object.defineProperty(MP, 'readyState', { configurable: true, get: () => 4 });
  Object.defineProperty(MP, 'duration', { configurable: true, get: () => 300 });

  // WebKit (HTMLVideoElement.cpp, HTMLMediaElement.cpp)
  const wk = { entered: 0, refused: 0, ignored: 0, exits: 0 };
  const mode = new Map(), changing = new Map();
  const send = (v, name) => setTimeout(() => v.dispatchEvent(new win.Event(name)), 5);   // to the video, as WebKit does
  if (!opts.noState) Object.defineProperty(VP, 'webkitDisplayingFullscreen', { configurable: true, get() { return !!mode.get(this); } });
  VP.webkitEnterFullscreen = function () {
    if (mode.get(this)) { wk.ignored++; return; }
    if (changing.get(this)) { wk.refused++; throw new win.DOMException('changing', 'InvalidStateError'); }
    const v = this;
    setTimeout(() => { mode.set(v, true); wk.entered++; send(v, 'webkitbeginfullscreen'); }, 10);
  };
  VP.webkitExitFullscreen = function () {
    if (!mode.get(this) || changing.get(this)) return;
    wk.exits++;
    mode.set(this, false);
    changing.set(this, true);
    setTimeout(() => changing.set(this, false), opts.leaving || 50);
    send(this, 'webkitendfullscreen');
  };
  wk.drop = (v) => mode.set(v, false);   // over without a word
  wk.is = (v) => !!mode.get(v);

  win.__detoxConfig = { site, rules: FILTERS, mini: !!opts.mini, prefs: { miniPlayer: true, pip: true, blockAds: false } };
  win.eval(ENGINE);
  const v = doc.querySelector('video'), d = win.__detox;
  // the app (WebViewStore): what it believes, and its answer to "fullscreenAgain"
  const app = { on: false, agains: 0, landscape: true, read: 0 };
  const told = () => posts.filter((p) => p && p.type === 'fullscreen').map((p) => p.on);
  app.pump = setInterval(() => {
    while (app.read < posts.length) {
      const p = posts[app.read++];
      if (p && p.type === 'fullscreen') app.on = p.on;
      if (p && p.type === 'fullscreenAgain') { app.agains++; if (!app.on && (p.tap || app.landscape)) d.autoFullscreen(true, p.tap); }
    }
  }, 5);
  const touch = (el) => el.dispatchEvent(Object.assign(new win.Event('touchstart', { bubbles: true, cancelable: true }), { touches: [{ clientX: 5, clientY: 5 }], changedTouches: [] }));
  return { win, doc, v, d, wk, posts, told, app, touch, log: () => d.videoLog ? d.videoLog() : '' };
}

(async () => {
  console.log('The ordinary way: opened, closed');
  {
    const t = setup();
    ok(t.d.autoFullscreen() === 'native', 'turned sideways on a video page: opens');
    await sleep(60);
    ok(t.wk.is(t.v) && t.app.on, 'the app knows');
    await sleep(1300);
    ok(t.app.on && t.told().length === 1, 'still on a second later, told once');
    ok(t.d.autoFullscreen() === 'already' && t.wk.exits === 0, 'turned again: "already", nothing closed');
    ok(t.d.exitFullscreen() === 'native', 'upright: closes');
    await sleep(60);
    ok(!t.app.on && t.told().join() === 'true,false', 'the app knows');
    ok(t.app.agains === 0, 'no extra tries');
  }

  console.log('Yali\'s case: it ended without an end event');
  {
    const t = setup();
    t.d.autoFullscreen();
    await sleep(60);
    t.d.backgrounding(); t.d.enteredBackground();
    t.wk.drop(t.v);
    t.d.foregrounded();
    await sleep(20);
    ok(!t.app.on, 'the app is told on coming back');
    ok(t.d.autoFullscreen() === 'native', 'turned sideways: opens');
    await sleep(60);
    ok(t.wk.is(t.v) && t.app.on, 'fullscreen, and the app knows');
  }
  {
    const t = setup();
    t.d.autoFullscreen();
    await sleep(60);
    t.wk.drop(t.v);
    await sleep(1200);
    ok(!t.app.on, 'also found out by itself within a second');
  }
  {
    const t = setup();
    t.d.autoFullscreen();
    await sleep(60);
    t.wk.drop(t.v);
    ok(t.d.fullscreenState && t.d.fullscreenState(false) === 'off', 'and when the app asks');
    await sleep(20);
    ok(!t.app.on, 'the app is told');
  }

  console.log('The video left the page while fullscreen: its end event never reaches the document');
  {
    const t = setup();
    t.d.autoFullscreen();
    await sleep(60);
    const box = t.v.parentElement;
    t.v.remove();
    t.v.webkitExitFullscreen();      // what WebKit does for a video taken out of the page
    await sleep(40);
    ok(!t.app.on, 'the app is told at once');
    const nv = t.doc.createElement('video');
    nv.setAttribute('data-r', '48,221');
    box.appendChild(nv);
    ok(t.d.autoFullscreen() === 'native', 'the new video opens');
    await sleep(60);
    ok(t.wk.is(nv) && t.app.on, 'fullscreen, and the app knows');
  }

  console.log('WebKit still counts it as fullscreen, but its window is gone');
  {
    const t = setup({ leaving: 400 });
    t.d.autoFullscreen();
    await sleep(60);
    ok(t.d.fullscreenState && t.d.fullscreenState(false) === 'on', 'window there: still on');
    ok(t.d.fullscreenState && t.d.fullscreenState(true) === 'off', 'window gone: off');
    await sleep(20);
    ok(!t.wk.is(t.v) && !t.app.on, 'WebKit let go, the app knows');
    t.d.autoFullscreen();
    ok(t.wk.refused === 1, 'WebKit, still leaving, refuses at first');
    await sleep(900);
    ok(t.app.agains === 1 && t.wk.is(t.v) && t.app.on, 'tried again a moment later: opens');
  }
  {
    const t = setup({ leaving: 60000 });
    t.d.autoFullscreen();
    await sleep(60);
    if (t.d.fullscreenState) t.d.fullscreenState(true);
    t.d.autoFullscreen();
    await sleep(3200);
    ok(t.app.agains === 3, 'WebKit never ready: three more tries, then it stops (' + t.app.agains + ')');
  }

  console.log('The same, noticed by a finger on the page');
  {
    const t = setup({ leaving: 300 });
    // YouTube's own fullscreen button
    t.doc.getElementById('fs').addEventListener('click', () => t.v.webkitEnterFullscreen());
    t.d.autoFullscreen();
    await sleep(60);
    t.touch(t.doc.getElementById('about'));
    await sleep(30);
    ok(t.app.on && t.wk.is(t.v), 'a touch right after opening changes nothing');
    await sleep(2100);
    t.touch(t.doc.getElementById('fs'));
    ok(!t.wk.is(t.v), 'a touch on the page later: it isn\'t covered, WebKit let go');
    let threw = false;
    t.win.addEventListener('error', () => { threw = true; });
    t.doc.getElementById('fs').dispatchEvent(new t.win.Event('click', { bubbles: true }));
    ok(!threw, 'YouTube\'s button is not hit by WebKit\'s refusal');
    t.app.landscape = false;
    await sleep(900);
    ok(t.wk.is(t.v) && t.app.on, 'the tap on YouTube\'s button opens it, a moment later');
  }

  console.log('Left alone');
  {
    const t = setup({ url: 'https://m.youtube.com/' });
    ok(t.d.autoFullscreen() === 'not a video page', 'a feed turned sideways');
  }
  {
    const t = setup({ noState: true });
    t.d.autoFullscreen();
    await sleep(1400);
    ok(t.app.on, 'a WebKit that never says: the events decide, as before');
    t.v.dispatchEvent(new t.win.Event('webkitendfullscreen'));
    await sleep(20);
    ok(!t.app.on, 'and the end event ends it');
  }
  {
    const t = setup();
    let el = t.v.parentElement;
    Object.defineProperty(t.doc, 'fullscreenElement', { configurable: true, get: () => el });
    t.doc.dispatchEvent(new t.win.Event('fullscreenchange'));
    await sleep(2200);
    t.touch(t.v);
    await sleep(20);
    ok(t.app.on, 'element fullscreen (the page itself): touches don\'t end it');
    el = null;
    t.doc.dispatchEvent(new t.win.Event('fullscreenchange'));
    await sleep(20);
    ok(!t.app.on, 'leaving it does');
  }
  {
    const t = setup({ mini: true });
    ok(t.d.foregrounded() === 'ok', 'the separate mini page: coming back works');
  }
  {
    const t = setup({ site: 'instagram' });
    t.v.webkitEnterFullscreen();
    await sleep(60);
    ok(t.app.on, 'Instagram: a video opened fullscreen');
    t.wk.drop(t.v);
    await sleep(1200);
    ok(!t.app.on, 'ended without a word: the app is told');
  }
  {
    const t = setup();
    const text = t.d.diagnose();
    ok(/video fullscreen: told the app off, WebKit says off/.test(text), 'the diagnostics have it');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  open.forEach((w) => w.close());
  process.exit(failed ? 1 : 0);
})();
