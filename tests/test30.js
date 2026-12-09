// Build 421: YouTube's player gestures (pull down to the mini player, double-tap to skip) only
// when the player itself is under the finger, not YouTube's search list or anything else drawn
// over it (Yali, Dec 9: scrolling the search list over a playing video pulled the video down).
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test30.js <detox.js> <filters.json>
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

const VW = 393, VH = 793, PLAYER = { top: 48, h: 221 };

function setup() {
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' +
    '<div id="player-container-id"><div id="player" class="html5-video-player"><video></video></div></div>' +
    '<div id="below" style="height:2000px"></div>' +
    '<div id="search" class="searchbox-dropdown" style="display:none"><div class="suggestion">cats</div></div>' +
    '</body></html>', { url: 'https://m.youtube.com/watch?v=abc123', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  const v = doc.querySelector('video');
  let paused = false;
  Object.defineProperty(v, 'paused', { get: () => paused });
  Object.defineProperty(v, 'duration', { get: () => 300 });
  v.play = () => { paused = false; return Promise.resolve(); };
  v.pause = () => { paused = true; };
  const search = doc.getElementById('search');
  const rect = (top, h) => ({ top, bottom: top + h, left: 0, right: VW, width: VW, height: h, x: 0, y: top });
  win.Element.prototype.getBoundingClientRect = function () {
    if (this.id === 'search' || this.closest('#search')) return search.style.display === 'none' ? rect(0, 0) : rect(48, 600);
    if (this.closest('#player-container-id') || this === v) return rect(PLAYER.top, PLAYER.h);
    if (this.id === 'below') return rect(PLAYER.top + PLAYER.h, 2000);
    return rect(0, 0);
  };
  doc.elementFromPoint = (x, y) => {
    if (search.style.display !== 'none' && y >= 48 && y < 648) return search.querySelector('.suggestion');
    if (y >= PLAYER.top && y < PLAYER.top + PLAYER.h) return v;
    return doc.getElementById('below');
  };
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  win.__detoxConfig = { site: 'youtube', rules: FILTERS, prefs: { miniPlayer: true, pip: true, blockAds: false } };
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.eval(ENGINE);
  function touch(type, x, y, target) {
    const ev = new win.Event(type, { bubbles: true, cancelable: true });
    const t = { clientX: x, clientY: y, target: target || doc.elementFromPoint(x, y) };
    ev.touches = type === 'touchend' || type === 'touchcancel' ? [] : [t];
    ev.changedTouches = [t];
    (t.target || doc.body).dispatchEvent(ev);
    return ev;
  }
  function drag(x, y0, y1) {
    touch('touchstart', x, y0);
    for (let i = 1; i <= 5; i++) touch('touchmove', x, y0 + (y1 - y0) * i / 5);
    touch('touchend', x, y1);
  }
  return { win, doc, v, search, posts, touch, drag, log: () => win.__detox.videoLog() };
}

(async function main() {
  console.log('pulling down the player');
  {
    const t = setup();
    await sleep(20);
    t.drag(200, 120, 220);
    ok(t.posts.some((m) => m && m.type === 'minimize'), 'a pull down on the playing video: to the mini player');
  }
  {
    const t = setup();
    await sleep(20);
    t.search.style.display = 'block';        // YouTube's search list opens over the player
    t.drag(200, 120, 220);
    ok(!t.posts.some((m) => m && m.type === 'minimize'), 'the same pull on the search list over the player: nothing (the list scrolls)');
    const lg = String(t.log());
    ok(/a touch over the player, but div\.suggestion is on top: left to the page/.test(lg), 'the video log says what was on top');
    t.search.style.display = 'none';         // search closed again
    t.drag(200, 120, 220);
    ok(t.posts.some((m) => m && m.type === 'minimize'), 'search closed: the pull works again');
  }

  console.log('double-tap to skip');
  {
    const t = setup();
    await sleep(20);
    t.v.currentTime = 100;
    t.touch('touchstart', 40, 160); t.touch('touchend', 40, 160);
    await sleep(60);
    const e2 = t.touch('touchstart', 40, 160);
    ok(e2.defaultPrevented, 'second tap on the left of the player: the app takes it (skip back)');
    t.touch('touchend', 40, 160);
    await sleep(800);
    t.search.style.display = 'block';
    t.touch('touchstart', 40, 160); t.touch('touchend', 40, 160);
    await sleep(60);
    const e4 = t.touch('touchstart', 40, 160);
    ok(!e4.defaultPrevented, 'the same double tap on the search list: left to the page');
    t.touch('touchend', 40, 160);
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
