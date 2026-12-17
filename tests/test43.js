// Build 661: once a YouTube video has ended, its player goes up with the page instead of staying
// pinned over the list (Yali, Dec 17: "It should like go up, you know, not sit in front").
// The page below stands in for m.youtube.com: a player pinned at 48 px, a row of filters held right
// under it, a top bar, a comments panel that opens under the player. Rects follow the scroll and
// the engine's mark on <html>.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test43.js <detox.js> <filters.json>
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
const clone = (o) => JSON.parse(JSON.stringify(o));
const VW = 393, VH = 793, TOP = 48, H = 221;

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html class="watch-scroll sticky-player"><head><style>' +
    '#header-bar{position:fixed;top:0px;z-index:' + (opts.headerZ || 4) + '}' +
    '#player-container-id{position:fixed;top:48px;z-index:3}' +
    '.chips{position:sticky;top:269px}#panel{position:fixed;top:269px}' +
    '</style></head><body>' +
    '<div id="player-container-id" class="player-container sticky-player"><div id="player" class="html5-video-player"><video></video></div></div>' +
    '<div id="header-bar"></div><div id="meta"></div><div class="chips"></div><div id="list"></div>' +
    '<div id="panel" style="display:none"></div></body></html>',
    { url: 'https://m.youtube.com/watch?v=first', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document, posts = [], anims = [];
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  let y = 0;
  Object.defineProperty(win, 'scrollY', { get: () => y });
  win.scrollTo = () => {};
  const $ = (s) => doc.querySelector(s), panel = $('#panel'), chips = $('.chips');
  const up = () => doc.documentElement.hasAttribute('data-detox-ended');
  const rect = (top, h) => ({ top, bottom: top + h, left: 0, right: VW, width: VW, height: h, x: 0, y: top });
  const chipsTop = () => Math.max(569 - y, chips.hasAttribute('data-detox-ended-under') ? TOP : TOP + H);
  win.Element.prototype.getBoundingClientRect = function () {
    if (this.closest('#player-container-id')) return rect(up() ? TOP - y : TOP, H);
    if (this === chips) return rect(chipsTop(), 48);
    if (this === panel) return panel.style.display === 'none' ? rect(0, 0) : rect(TOP + H, VH - TOP - H);
    if (this.id === 'header-bar') return rect(0, 48);
    if (this.id === 'list') return rect(617 - y, 4000);
    return rect(0, 0);
  };
  win.Element.prototype.animate = function (frames) { anims.push({ el: this, from: frames[0].transform, to: frames[1].transform }); return {}; };
  doc.elementFromPoint = (x, yy) => [panel, chips, $('video'), $('#list')].find((el) => {
    const r = el.getBoundingClientRect(); return r.height > 0 && yy >= r.top && yy < r.bottom;
  }) || doc.body;
  const MP = win.HTMLMediaElement.prototype, st = { paused: false, ended: false };
  const v = $('video'), fire = (name) => v.dispatchEvent(new win.Event(name));
  MP.play = function () { st.ended = false; st.paused = false; fire('play'); fire('playing'); return Promise.resolve(); };
  MP.pause = function () { st.paused = true; fire('pause'); };
  Object.defineProperty(MP, 'paused', { configurable: true, get: () => st.paused });
  Object.defineProperty(MP, 'ended', { configurable: true, get: () => st.ended });
  Object.defineProperty(MP, 'currentSrc', { configurable: true, get: () => 'blob:x' });
  Object.defineProperty(MP, 'duration', { configurable: true, get: () => 300 });
  win.__detoxConfig = { site: 'youtube', rules: opts.filters || FILTERS, mini: !!opts.mini,
    prefs: Object.assign({ miniPlayer: true, pip: true, blockAds: false, autoplayNext: false }, opts.prefs) };
  win.eval(ENGINE);
  function touch(type, x, yy) {
    const ev = new win.Event(type, { bubbles: true, cancelable: true }), t = { clientX: x, clientY: yy, target: v };
    ev.touches = type === 'touchend' ? [] : [t];
    ev.changedTouches = [t];
    v.dispatchEvent(ev);
    return ev;
  }
  return { win, doc, v, st, posts, anims, up, chips, panel, touch, css: () => (doc.getElementById('detox-ended-player') || {}).textContent || '',
    end() { st.ended = true; st.paused = true; fire('pause'); fire('ended'); },
    scroll(n) { y = n; win.dispatchEvent(new win.Event('scroll')); },
    drag(x, y0, y1) { touch('touchstart', x, y0); const evs = []; for (let i = 1; i <= 10; i++) evs.push(touch('touchmove', x, y0 + (y1 - y0) * i / 10)); touch('touchend', x, y1); return evs; },
    click() { doc.body.dispatchEvent(new win.MouseEvent('click', { bubbles: true })); } };
}

(async function main() {
  console.log('the end of a video');
  {
    const t = setup();
    await sleep(20);
    ok(!t.up(), 'playing: pinned');
    t.st.paused = true; t.scroll(850); await sleep(200);
    ok(!t.up(), 'paused half way, scrolled: still pinned');
    t.scroll(0); t.end(); await sleep(20);
    ok(t.up(), 'ended: goes with the page');
    ok(/#player-container-id\.sticky-player\)\{position:absolute!important;top:48px!important\}/.test(t.css()), 'at the spot where it was pinned');
    ok(/touch-action:pan-y!important/.test(t.css()), 'a finger on it can scroll the page');
    ok(t.chips.getAttribute('data-detox-ended-under') === 'top', 'the row held under it moves up with it');
    ok(!t.doc.getElementById('header-bar').hasAttribute('data-detox-ended-under'), 'the top bar stays');
    ok(!/z-index/.test(t.css()), 'the top bar is above the player already: left alone');
    ok(t.anims.length === 0, 'page at its top: nothing slides');
    t.v.play();
    ok(!t.up() && !t.chips.hasAttribute('data-detox-ended-under'), 'played again: pinned, the row back under it');
  }
  {
    const t = setup({ headerZ: 3 });
    await sleep(20); t.end(); await sleep(20);
    ok(/:is\(#header-bar\)\{z-index:4!important\}/.test(t.css()), 'a top bar no higher than the player is put above it');
  }
  console.log('ended while scrolled down');
  {
    const t = setup();
    await sleep(20); t.scroll(850); t.end(); await sleep(20);
    const p = t.anims.find((a) => a.el.id === 'player-container-id'), c = t.anims.find((a) => a.el === t.chips);
    ok(p && p.from === 'translateY(850px)' && p.to === 'translateY(581px)', 'the player slides from its pinned spot to just above the screen');
    ok(c && c.from === 'translateY(221px)' && c.to === 'translateY(0px)', 'the row slides up with it');
    ok(/top:48px!important/.test(t.css()), 'its place is the top of the page');
  }
  console.log('fullscreen, other videos, settings');
  {
    const t = setup();
    await sleep(20);
    t.v.dispatchEvent(new t.win.Event('webkitbeginfullscreen', { bubbles: true }));
    t.end(); await sleep(50);
    ok(!t.up(), 'ended in fullscreen: waits');
    t.v.dispatchEvent(new t.win.Event('webkitendfullscreen', { bubbles: true }));
    await sleep(400);
    ok(t.up(), 'after fullscreen: goes with the page');
    t.win.history.pushState({}, '', '/watch?v=second');
    t.scroll(10); await sleep(200);
    ok(!t.up(), 'another video: pinned');
  }
  {
    const t = setup({ prefs: { autoplayNext: true } });
    await sleep(20); t.end(); await sleep(300);
    ok(!t.up(), '"Autoplay next video" on: pinned while YouTube counts down');
  }
  {
    const f = clone(FILTERS); delete f.youtube.endedPlayer;
    const t = setup({ filters: f });
    await sleep(20); t.end(); await sleep(50);
    ok(!t.up(), 'not in the filters: off');
  }
  {
    const t = setup();
    await sleep(20);
    const ad = t.doc.createElement('div'); ad.className = 'ad-showing'; t.doc.body.appendChild(ad);
    t.end(); await sleep(50);
    ok(!t.up(), 'the end of an ad: nothing');
  }
  console.log('the comments open under the player');
  {
    const t = setup();
    await sleep(20); t.end(); t.scroll(120); await sleep(200);
    t.panel.style.display = 'block'; t.click(); await sleep(450);
    ok(!t.up(), 'open: pinned above them');
    t.panel.style.display = 'none'; t.click(); await sleep(450);
    ok(t.up(), 'closed: with the page again');
    ok(!t.panel.hasAttribute('data-detox-ended-under'), 'the panel itself is never moved');
  }
  console.log('a finger on the player');
  {
    const t = setup();
    await sleep(20); t.end(); await sleep(20);
    let seen = [];
    ['touchmove', 'touchend'].forEach((n) => t.v.addEventListener(n, () => seen.push(n)));
    let evs = t.drag(200, 220, 100);
    ok(evs.every((e) => !e.defaultPrevented), 'up: left to the browser, so the page scrolls');
    ok(!seen.length, 'and YouTube doesn\'t take it for a tap or a drag of its own');
    t.scroll(100); await sleep(150);
    t.posts.length = 0;
    t.drag(200, 60, 160);
    ok(!t.posts.some((m) => m.type === 'minimize'), 'down, page scrolled: scrolls back, no mini player');
    t.scroll(0); await sleep(150);
    evs = t.drag(200, 80, 200);
    ok(evs[0].defaultPrevented && t.posts.some((m) => m.type === 'minimize'), 'down at the very top: the mini player, and no page reload');
  }
  console.log('diagnostics and style');
  {
    const t = setup();
    await sleep(20); t.end(); await sleep(20);
    const d = t.win.__detox.diagnose();
    ok(/player once its video has ended: goes with the page now \(top 48, 221 high\); went up 1x/.test(d), 'diagnostics say so');
    ok(!/engine errors/.test(d), 'no engine errors');
    ok(FILTERS.youtube.style.some((r) => /html\.watch-scroll #header-bar.*background-color:#0f0f0f!important/.test(r)), 'the top bar of a video page is solid');
  }
  console.log(passed + ' ok, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
