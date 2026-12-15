// Build 621: "Autoplay next video" in Settings. Off: a YouTube video that ends stays there, and
// whatever YouTube brings up next by itself doesn't play until you tap it. On: YouTube carries on.
// The page below stands in for YouTube: its autoplay switch, its countdown, and a "go to the next
// video" that changes the address and starts the video, as a single-page site does.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test39.js <detox.js> <filters.json>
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
const VW = 393, VH = 793;

// opts: prefs, filters, toggle (YouTube's switch on the page: 'on' / 'off'), countdown (ms, with a
// Cancel button), list (a playlist: goes on at once, whatever the switch says), mini
function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' +
    '<div id="player-container-id" data-r="48,221"><div id="player" class="html5-video-player" data-r="48,221"><video data-r="48,221"></video>' +
    (opts.toggle ? '<button class="ytm-autonav-toggle-button-container" aria-pressed="' + (opts.toggle === 'on') + '" aria-label="Autoplay" data-r="52,40"><div class="knob" data-r="52,40"></div></button>' : '') +
    '<button id="next" data-r="140,40"></button></div></div>' +
    '<div id="about" data-r="280,60">description</div>' +
    '<a id="rel" href="/watch?v=picked" data-r="400,200"><img></a></body></html>',
    { url: 'https://m.youtube.com/watch?v=first' + (opts.list ? '&list=PL1' : ''), runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document, posts = [];
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  win.scrollTo = () => {};
  win.Element.prototype.getBoundingClientRect = function () {
    const r = this.getAttribute && this.getAttribute('data-r');
    if (!r) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 };
    const [t, h] = r.split(',').map(Number);
    return { top: t, bottom: t + h, left: 0, right: VW, width: VW, height: h, x: 0, y: t };
  };
  doc.elementFromPoint = (x, y) => [...doc.querySelectorAll('video, #about, #rel')].find((el) => {
    const r = el.getBoundingClientRect(); return y >= r.top && y < r.bottom;
  }) || doc.body;
  // media, on the prototype (the engine wraps the prototype's play)
  const MP = win.HTMLMediaElement.prototype;
  const st = { paused: false, ended: false, src: 'blob:first', starts: 0 };
  const fire = (v, name) => v.dispatchEvent(new win.Event(name));
  MP.play = function () {
    if (st.ended) st.ended = false;
    if (st.paused) { st.paused = false; st.starts++; fire(this, 'play'); setTimeout(() => { if (!st.paused) fire(this, 'playing'); }, 5); }
    return Promise.resolve();
  };
  MP.pause = function () { if (!st.paused) { st.paused = true; fire(this, 'pause'); } };
  Object.defineProperty(MP, 'paused', { configurable: true, get: () => st.paused });
  Object.defineProperty(MP, 'ended', { configurable: true, get: () => st.ended });
  Object.defineProperty(MP, 'currentSrc', { configurable: true, get: () => st.src });
  Object.defineProperty(MP, 'readyState', { configurable: true, get: () => 4 });
  Object.defineProperty(MP, 'duration', { configurable: true, get: () => 300 });

  win.__detoxConfig = { site: 'youtube', rules: opts.filters || FILTERS, mini: !!opts.mini,
    prefs: Object.assign({ miniPlayer: true, pip: true, blockAds: false }, opts.prefs) };
  win.eval(ENGINE);

  const v = doc.querySelector('video'), tg = doc.querySelector('.ytm-autonav-toggle-button-container');
  const yt = { on: opts.toggle !== 'off', taps: 0, refused: 0, n: 0, timer: null };
  if (tg) tg.addEventListener('click', () => { yt.taps++; yt.on = !yt.on; tg.setAttribute('aria-pressed', String(yt.on)); });
  // YouTube goes to another video by itself (or for a tap)
  yt.go = function (id, early) {
    const play = () => { const p = v.play(); if (p && p.catch) p.catch(() => { yt.refused++; }); };
    st.paused = true; st.ended = false; st.src = 'blob:' + id;
    if (early) play();
    win.history.pushState({}, '', '/watch?v=' + id);
    if (!early) play();
  };
  v.addEventListener('ended', () => {
    if (opts.list) { yt.go('next' + (yt.n++ || '')); return; }
    if (!yt.on) return;
    const b = doc.createElement('button');
    b.textContent = opts.cancelText || 'Cancel';
    b.setAttribute('data-r', '200,40');
    b.addEventListener('click', () => { clearTimeout(yt.timer); b.remove(); yt.cancelled = true; });
    doc.getElementById('player').appendChild(b);
    yt.timer = setTimeout(() => { b.remove(); yt.go('next', opts.early); }, opts.countdown || 1200);
  });
  doc.getElementById('rel').addEventListener('click', (e) => { e.preventDefault(); clearTimeout(yt.timer); yt.go('picked'); });
  function end() { st.paused = true; st.ended = true; fire(v, 'pause'); fire(v, 'ended'); }
  function tap(el) {
    const r = el.getBoundingClientRect(), t = { clientX: 100, clientY: r.top + r.height / 2, target: el };
    const ev = (type, on) => { const e = new win.Event(type, { bubbles: true, cancelable: true }); e.touches = on ? [t] : []; e.changedTouches = [t]; el.dispatchEvent(e); return e; };
    ev('touchstart', true);
    const e = ev('touchend', false);
    if (!e.defaultPrevented) el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  }
  const play = () => { const p = v.play(); if (p && p.catch) p.catch(() => {}); };
  return { win, doc, v, tg, play, st, yt, posts, end, tap, id: () => new win.URLSearchParams(win.location.search).get('v'),
    line: () => (win.__detox.diagnose().match(/autoplay next video:[^\n]*/) || [''])[0] };
}
const OFF = { autoplayNext: false }, ON = { autoplayNext: true };
const noToggle = () => { const f = clone(FILTERS); f.youtube.autoplayNext.cancel = ['(none)']; return f; };

(async function main() {
  console.log('off: the video ends and stays there');
  {
    const t = setup({ prefs: OFF, toggle: 'on' });
    await sleep(10);
    t.end();
    ok(!t.yt.on && t.yt.taps === 1, 'YouTube\'s own switch is turned off before YouTube looks at it');
    await sleep(1500);
    ok(t.id() === 'first' && t.st.paused && t.st.ended, 'nothing else opens or plays');
    ok(/autoplay next video: off; YouTube's switch: button\.ytm-autonav[^;]* off/.test(t.line()) && /videos ended 1/.test(t.line()), 'diagnostics: ' + t.line().slice(0, 150));
  }
  {
    const t = setup({ prefs: OFF, toggle: 'on' });
    await sleep(1700);
    ok(!t.yt.on && t.yt.taps === 1, 'the switch is turned off while the video plays too (within 1.5 s), once');
    ok(!t.st.paused, '… and the video plays on');
  }
  {
    const t = setup({ prefs: OFF });
    await sleep(10);
    t.end();
    await sleep(1600);
    ok(t.yt.cancelled && t.id() === 'first', 'no switch found: the countdown is cancelled');
    ok(/countdowns cancelled 1/.test(t.line()), '… and counted');
  }
  {
    const t = setup({ prefs: OFF, filters: noToggle() });
    await sleep(10);
    t.end();
    await sleep(1600);
    ok(t.id() === 'next' && t.st.paused && t.st.starts === 0 && t.yt.refused === 1, 'neither found: the next video opens but doesn\'t start');
    ok(/held 1 \(waiting for you now\)/.test(t.line()), '… the diagnostics say it waits');
    t.tap(t.v);
    t.play();
    await sleep(20);
    ok(!t.st.paused, 'a tap on the player plays it');
  }
  {
    const t = setup({ prefs: OFF, filters: noToggle(), early: true });
    await sleep(10);
    t.end();
    await sleep(1600);
    ok(t.id() === 'next' && t.st.paused, 'a next video that starts a moment before the address changes: paused');
  }
  {
    const t = setup({ prefs: OFF, list: true, toggle: 'off' });
    await sleep(10);
    t.end();
    await sleep(100);
    ok(t.id() === 'next' && t.st.paused && t.st.starts === 0, 'a playlist: the next one opens, paused');
    t.play();
    ok(t.st.paused, '… YouTube trying again by itself: still held');
    t.tap(t.doc.getElementById('about'));
    t.play();
    ok(t.st.paused, '… a tap elsewhere on the page: still held');
    t.tap(t.v);
    t.play();
    ok(!t.st.paused, '… a tap on the player: plays');
    await sleep(30);
    t.end();
    await sleep(50);
    ok(t.id() === 'next1' && t.st.paused, '… and the one after it is held as well');
  }

  console.log('off: what you pick plays');
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    t.end();
    await sleep(50);
    t.tap(t.doc.getElementById('rel'));
    await sleep(20);
    ok(t.id() === 'picked' && !t.st.paused, 'a video from the list: opens and plays');
    t.end();                 // a very short one
    await sleep(20);
    t.yt.go('next');
    ok(t.st.paused, '… and if it ends within seconds, the one after it is held');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    const rel = t.doc.getElementById('rel');
    rel.addEventListener('click', (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, true);
    t.tap(rel);              // a slow connection: the old video ends before the picked one comes up
    t.end();
    await sleep(50);
    t.yt.go('picked');
    ok(!t.st.paused, 'picked just before the old one ended, slow connection: plays');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    t.end();
    await sleep(30);
    t.tap(t.doc.getElementById('next'));
    t.yt.go('next');
    ok(!t.st.paused, 'YouTube\'s "next" button after the end: plays');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    t.end();
    await sleep(30);
    t.tap(t.v);
    t.play();              // replay
    await sleep(30);
    ok(!t.st.paused && !/waiting/.test(t.line()), 'replay: plays');
    t.yt.go('other');
    ok(!t.st.paused, '… and from then on nothing is held (no video has ended)');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    t.win.history.pushState({}, '', '/watch?v=second');
    t.end();
    t.win.history.back();
    await sleep(60);
    t.st.src = 'blob:first'; t.st.ended = false;
    t.play();
    ok(t.id() === 'first' && !t.st.paused, 'back to the video before: plays');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    t.doc.getElementById('player').classList.add('ad-showing');
    t.end();
    t.doc.getElementById('player').classList.remove('ad-showing');
    ok(/videos ended 0/.test(t.line()), 'an ad that ends isn\'t the video\'s end');
    t.end();
    t.st.src = 'blob:content'; t.play();
    ok(!t.st.paused, 'the same page\'s video always may play');
  }

  console.log('off: fullscreen, leaving the app');
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    let left = 0, full = true;
    Object.defineProperty(t.v, 'webkitDisplayingFullscreen', { get: () => full });
    t.v.webkitExitFullscreen = () => { left++; full = false; };
    t.end();
    await sleep(750);
    ok(left === 1, 'fullscreen is left at the end, so the list shows');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    t.win.__detox.backgrounding();
    t.end();
    t.win.__detox.enteredBackground();
    await sleep(200);
    ok(t.st.paused && t.st.starts === 0, 'a video that ends just as you leave the app isn\'t started over');
  }

  console.log('off: the mini player');
  {
    const t = setup({ prefs: OFF, toggle: 'off', list: true });
    await sleep(10);
    t.win.__detox.enterMini();
    t.end();
    ok(t.posts.some((m) => m && m.type === 'miniState' && m.paused === true), 'the app is told: its button shows "play"');
    await sleep(1200);
    ok(t.st.paused && t.st.starts === 0, 'the next one in a playlist stays paused there');
    ok(t.win.__detox.miniToggle() === 'playing' && !t.st.paused, '… the button plays it');
  }
  {
    const t = setup({ prefs: OFF, mini: true });
    await sleep(500);
    t.end();
    await sleep(1000);
    ok(t.st.paused && t.st.starts === 0, 'the separate mini player page: an ended video isn\'t started over');
    ok(t.win.__detox.miniToggle() === 'playing' && !t.st.paused, '… its button replays it');
  }
  {
    const t = setup({ prefs: ON, mini: true });
    await sleep(500);
    t.win.__detox.setPrefs({ autoplayNext: false, miniPlayer: true, pip: true });
    t.end();
    ok(t.posts.some((m) => m && m.type === 'miniState'), 'the setting changed while the mini player plays: it knows');
  }

  console.log('on, and changing it');
  {
    const t = setup({ prefs: ON, toggle: 'on' });
    await sleep(10);
    t.end();
    await sleep(1500);
    ok(t.id() === 'next' && !t.st.paused && t.yt.taps === 0, 'on: YouTube goes on to the next video by itself');
  }
  {
    const t = setup({ prefs: ON, toggle: 'off' });
    await sleep(1700);
    ok(t.yt.on && t.yt.taps === 1, 'on, with YouTube\'s switch off: turned on');
  }
  {
    const t = setup({ prefs: ON, toggle: 'on' });
    await sleep(10);
    t.win.__detox.update(null, { autoplayNext: false, miniPlayer: true, pip: true });
    ok(!t.yt.on, 'turned off in Settings: YouTube\'s switch follows at once');
    t.win.__detox.update(null, { autoplayNext: true, miniPlayer: true, pip: true });
    await sleep(2800);
    ok(t.yt.on, 'and back on');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'off' });
    await sleep(10);
    t.tap(t.doc.querySelector('.knob'));
    await sleep(2200);
    ok(t.yt.on && t.yt.taps === 1 && t.posts.some((m) => m && m.type === 'setPref' && m.name === 'autoplayNext' && m.on === true),
      'you tap YouTube\'s own switch: it stays, and Settings is told');
    t.end();
    await sleep(1400);
    ok(t.id() === 'next' && !t.st.paused, '… and the next video plays');
  }
  {
    const t = setup({ prefs: OFF, toggle: 'on' });
    await sleep(10);
    t.tg.replaceWith(t.tg.cloneNode(true));   // a switch that doesn't listen
    await sleep(8000);
    ok((t.line().match(/YouTube's own switch was on/g) || []).length === 4, 'a switch that doesn\'t react: tapped 4 times at most');
  }
  {
    const t = setup({ toggle: 'on' });
    await sleep(1700);
    t.end();
    await sleep(1400);
    ok(t.yt.taps === 0 && t.id() === 'next' && !t.st.paused, 'an app without the setting: left to YouTube');
    const f = clone(FILTERS); f.youtube.autoplayNext = false;
    const u = setup({ prefs: OFF, toggle: 'on', filters: f });
    await sleep(10);
    u.end();
    await sleep(1400);
    ok(u.yt.taps === 0 && u.id() === 'next' && !u.st.paused, '"autoplayNext": false in the filters: left to YouTube');
  }

  console.log('YouTube\'s data');
  {
    const data = (on) => JSON.stringify({ playerOverlays: { playerOverlayRenderer: { autonavToggle: { autoplaySwitchButtonRenderer: { enabled: on } } } } });
    const at = (o) => o.playerOverlays.playerOverlayRenderer.autonavToggle.autoplaySwitchButtonRenderer.enabled;
    const t = setup({ prefs: OFF }), u = setup({ prefs: ON });
    ok(at(t.win.JSON.parse(data(true))) === false && at(u.win.JSON.parse(data(false))) === true, 'the switch in it starts the way Settings has it');
    ok(at(t.win.JSON.parse('[{"page":"watch"},{"response":' + data(true) + '}]')[1].response) === false, '… also inside a list of responses');
    ok(t.win.JSON.parse('null') === null && t.win.JSON.parse('3') === 3 && t.win.JSON.parse('{"playerOverlays":{}}').playerOverlays, 'other data passes as it is');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
