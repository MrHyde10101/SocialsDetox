// Build 571: after sound stops, the app has every page put "ambient" again (audioQuiet → audReassert).
// Build 561: the comments sheet closes once the post is scrolled out of the room above it; the
// page's audio type ("ambient" while nothing has sound, "playback" once something does) so a muted
// video never stops another app's sound (Netflix's picture in picture); videos off the screen on
// Instagram and Facebook are paused.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test35.js <detox.js> <filters.json>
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
const rect = (top, h, left, w) => ({ top, bottom: top + h, left, right: left + w, width: w, height: h, x: left, y: top });
const clone = (o) => JSON.parse(JSON.stringify(o));

// A page of one of the sites with videos whose places are given by id (they move with scrollY),
// media that really pauses and plays (stubbed before the engine, like the browser's own), and
// navigator.audioSession recording what the page asks for. allow: false = a page whose
// Permissions-Policy turns the type down (it keeps reading "auto").
function setup(opts) {
  opts = opts || {};
  const site = opts.site || 'instagram';
  const url = opts.url || (site === 'youtube' ? 'https://m.youtube.com/watch?v=abc' : site === 'facebook' ? 'https://m.facebook.com/' : 'https://www.instagram.com/');
  const dom = new JSDOM('<!DOCTYPE html><html><head><style>span,a{display:inline}#bar{position:fixed}</style></head><body>' +
    (opts.body || '') + '</body></html>', { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  let scrollY = 0;
  Object.defineProperty(win, 'scrollY', { get: () => scrollY, configurable: true });
  Object.defineProperty(win, 'pageYOffset', { get: () => scrollY, configurable: true });
  const scrolls = [];
  win.scrollBy = function (x, y) { if (typeof x === 'object') y = x.top; scrolls.push(y); scrollY += y; };
  win.scrollTo = function (x, y) { if (typeof x === 'object') y = x.top; scrollY = y; };
  const at = Object.assign({ bar: rect(0, 50, 0, VW) }, opts.at || {});
  win.Element.prototype.getBoundingClientRect = function () {
    if (this.id === 'bar') return at.bar;
    const r = at[this.id];
    if (!r) return rect(0, 0, 0, 0);
    return rect(r.top - scrollY, r.height, r.left, r.width);
  };
  doc.elementFromPoint = (x, y) => (y < 50 && doc.getElementById('bar') ? doc.getElementById('bar') : doc.body);
  // media as the browser has them
  const MP = win.HTMLMediaElement.prototype;
  const plays = [];
  Object.defineProperty(MP, 'paused', { configurable: true, get() { return this._paused !== false; } });
  Object.defineProperty(MP, 'ended', { configurable: true, get() { return false; } });
  Object.defineProperty(MP, 'readyState', { configurable: true, get() { return this._ready != null ? this._ready : (this._paused === false ? 4 : 1); } });
  Object.defineProperty(MP, 'muted', { configurable: true, enumerable: true, get() { return this._muted !== false; },
    set(x) { const was = this._muted !== false; this._muted = !!x; if (was !== !!x) setTimeout(() => this.dispatchEvent(new win.Event('volumechange')), 0); } });
  Object.defineProperty(MP, 'volume', { configurable: true, enumerable: true, get() { return this._volume == null ? 1 : this._volume; },
    set(x) { this._volume = +x; setTimeout(() => this.dispatchEvent(new win.Event('volumechange')), 0); } });
  MP.play = function () {
    plays.push(this.id);
    if (this._paused === false) return Promise.resolve();
    this._paused = false;
    setTimeout(() => { this.dispatchEvent(new win.Event('play')); this.dispatchEvent(new win.Event('playing')); }, 0);
    return Promise.resolve();
  };
  MP.pause = function () {
    if (this._paused !== false) return;
    this._paused = true;
    setTimeout(() => this.dispatchEvent(new win.Event('pause')), 0);
  };
  // the Audio Session API
  const sets = [];
  if (opts.audioSession !== false) {
    let type = 'auto';
    const as = {};
    Object.defineProperty(as, 'type', { get: () => type, set: (v) => { sets.push(v); if (opts.allow !== false) type = v; } });
    Object.defineProperty(win.navigator, 'audioSession', { configurable: true, get: () => as });
  }
  if (opts.before) opts.before(win);
  win.__detoxConfig = Object.assign({ site, rules: opts.filters || FILTERS, prefs: opts.prefs || {} }, opts.extra || {});
  win.eval(ENGINE);
  const $ = (id) => doc.getElementById(id);
  function click(el) {
    const ev = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev;
  }
  function touch(el) {
    const ev = new win.Event('touchstart', { bubbles: true, cancelable: true });
    const t = { clientX: 200, clientY: 200, target: el || doc.body };
    ev.touches = [t];
    ev.changedTouches = [t];
    (el || doc.body).dispatchEvent(ev);
    const end = new win.Event('touchend', { bubbles: true, cancelable: true });
    end.touches = [];
    end.changedTouches = [t];
    (el || doc.body).dispatchEvent(end);
  }
  // a finger that scrolls the feed (moves 40 px): not a tap, so an open sheet isn't closed by it
  function drag(el) {
    const at = (type, y) => {
      const ev = new win.Event(type, { bubbles: true, cancelable: true });
      const t = { clientX: 200, clientY: y, target: el || doc.body };
      ev.touches = type === 'touchend' ? [] : [t];
      ev.changedTouches = [t];
      (el || doc.body).dispatchEvent(ev);
    };
    at('touchstart', 300); at('touchmove', 260); at('touchend', 260);
  }
  async function scrollTo(y) {
    scrollY = y;
    win.dispatchEvent(new win.Event('scroll'));
    await sleep(60);
  }
  const type = () => (win.navigator.audioSession ? win.navigator.audioSession.type : 'none');
  return { win, doc, $, posts, plays, scrolls, click, touch, drag, scrollTo, sets, type, setY: (y) => { scrollY = y; },
    opened: () => posts.filter((m) => m && m.type === 'openComments'), closes: () => posts.filter((m) => m && m.type === 'closeComments').length };
}

// test34's feed post: the fixed logo bar (50 px) and a video post at 300..791
const FEED = '<div id="bar">Instagram</div><main>' +
  '<article id="art"><header><a href="/someone/">someone</a></header>' +
  '<div id="media"><video id="v"></video></div>' +
  '<section><div role="button" id="cbtn"><svg id="cicon" aria-label="Comment"><path id="cpath"></path></svg></div></section>' +
  '<a id="time" href="/p/ABC123/"><time>10 minutes ago</time></a></article>' +
  '<article id="art2"><div id="media2"><video id="v2"></video></div></article>' +
  '</main>';
const FEED_AT = { v: rect(300, 491, 0, VW), media: rect(300, 491, 0, VW), art: rect(250, 800, 0, VW), v2: rect(1100, 491, 0, VW), art2: rect(1050, 600, 0, VW) };

(async function main() {
  console.log('The comments sheet closes once the post is scrolled away');
  {
    const t = setup({ body: FEED, at: FEED_AT });
    await sleep(300);
    t.click(t.$('cpath'));
    ok(t.opened().length === 1 && t.opened()[0].mediaBottom === 541, 'the sheet opens with the video under the top bar (ends at ' + (t.opened()[0] && t.opened()[0].mediaBottom) + ')');
    t.win.__detox.csSheet(541);
    await sleep(450);
    await t.scrollTo(250 + 400);
    ok(t.closes() === 0, "the page moving without a finger on the feed (Instagram's or the app's own scroll): stays");
    await t.scrollTo(250);
    t.drag();
    await t.scrollTo(250 + 200);
    ok(t.closes() === 0, 'scrolled 200 px with a finger: most of the video still shows above the sheet, stays');
    await t.scrollTo(250 + 400);
    ok(t.closes() === 1, 'scrolled on until under 35% of it shows: the sheet closes');
    await t.scrollTo(250 + 800);
    ok(t.closes() === 1, '… once');
    const d = t.win.__detox.diagnose();
    ok(/closed by scrolling 1 \(under 35% of the post showing\).*closed: scrolled past the post/.test(d), 'diagnostics: ' + (d.match(/closed by scrolling[^\n]*/) || [''])[0].slice(0, 120));

    // scrolling back up: the sheet ends up over the post
    await t.scrollTo(0);
    t.click(t.$('cpath'));
    t.win.__detox.csSheet(541);
    await sleep(450);
    t.drag();
    await t.scrollTo(250 - 150);
    ok(t.closes() === 1, 'opened again, scrolled back up 150 px: stays');
    await t.scrollTo(250 - 400);
    ok(t.closes() === 2 && /scrolled back up/.test(t.win.__detox.diagnose()), 'scrolled up until the sheet covers most of it: closes');

    // dragged up to the whole screen: nothing of the feed shows
    await t.scrollTo(0);
    t.click(t.$('cpath'));
    t.win.__detox.csSheet(60);
    await sleep(450);
    t.drag();
    await t.scrollTo(250 + 600);
    ok(t.closes() === 2, 'the sheet dragged up over the whole feed: nothing judged');
    t.win.__detox.csSheet(541);
    await t.scrollTo(250 + 610);
    ok(t.closes() === 3, '… down again to its first height with the post gone: closes');

    // closed by the app (dragged down): the page stops watching
    await t.scrollTo(0);
    t.click(t.$('cpath'));
    t.win.__detox.csClosed();
    await sleep(450);
    t.drag();
    await t.scrollTo(250 + 600);
    ok(t.closes() === 3, 'after the app says the sheet closed, scrolling sends nothing');

    // Instagram takes the post off the page
    await t.scrollTo(0);
    t.click(t.$('cpath'));
    t.win.__detox.csSheet(541);
    await sleep(450);
    t.drag();
    t.$('art').remove();
    await t.scrollTo(260);
    ok(t.closes() === 4 && /no longer on the page/.test(t.win.__detox.diagnose()), 'the post gone from the page: closes');
  }
  {
    const f2 = clone(FILTERS);
    f2.instagram.commentsSheet.leaveAt = 0;
    const t = setup({ body: FEED, at: FEED_AT, filters: f2 });
    await sleep(300);
    t.click(t.$('cpath'));
    t.win.__detox.csSheet(541);
    await sleep(450);
    t.drag();
    await t.scrollTo(250 + 600);
    ok(t.opened().length === 1 && t.closes() === 0, '"leaveAt": 0 in the filters: the sheet stays');
  }

  console.log('Sound and other apps: the page\'s audio type');
  {
    const t = setup({ body: FEED, at: FEED_AT });
    ok(t.type() === 'ambient' && t.sets[0] === 'ambient', 'Instagram: "ambient" from the start (mixes with Netflix, never stops it)');
    await sleep(300);
    const v = t.$('v');
    v.muted = true;
    v.play();
    await sleep(600);
    ok(t.type() === 'ambient', 'a muted video playing: still ambient');
    // Instagram's own code starting the next video unmuted for a moment, without a tap
    const v2 = t.$('v2');
    v2._muted = false;
    v2.play();
    await sleep(100);
    v2.muted = true;
    await sleep(700);
    ok(t.type() === 'ambient' && t.sets.indexOf('playback') < 0, 'a video started unmuted for a moment without a tap: never "playback"');
    v2.pause();
    // a long unmuted load (not playing yet) doesn't count either
    await sleep(1600);
    v2._ready = 1;
    v2._muted = false;
    v2.play();
    await sleep(700);
    ok(t.type() === 'ambient', 'a video unmuted while it loads (not playing yet), 0.7 s: still ambient');
    v2.muted = true;
    v2.pause();
    v2._ready = null;
    // a scroll (the finger moves) isn't a tap: a video unmuted right after it waits like any script's
    const sc = (type, y) => { const ev = new t.win.Event(type, { bubbles: true }); ev.touches = type === 'touchend' ? [] : [{ clientX: 200, clientY: y }]; ev.changedTouches = [{ clientX: 200, clientY: y }]; t.doc.body.dispatchEvent(ev); };
    v.play();
    sc('touchstart', 600); sc('touchmove', 400); sc('touchend', 400);
    v.muted = false;
    ok(t.type() === 'ambient', 'unmuted right after a scroll (no tap): not at once');
    v.muted = true;
    await sleep(100);
    // a tap on the sound button: "playback" before the sound starts
    t.touch(v);
    v.muted = false;
    ok(t.type() === 'playback', 'a tap, then the playing video unmuted: "playback" at once (Netflix stops, as for Instagram\'s app)');
    await sleep(800);
    ok(t.type() === 'playback', '… and stays while it plays');
    const quiet0 = t.posts.filter((m) => m && m.type === 'audioQuiet').length;
    ok(t.win.__detox.audReassert() === 'playback' && t.sets[t.sets.length - 1] === 'playback', 'while it has sound, the app asking to put "ambient" again changes nothing');
    v.pause();
    await sleep(900);
    ok(t.type() === 'playback', 'paused: still playback for a moment (0.9 s)');
    await sleep(900);
    ok(t.type() === 'ambient', '… ambient 1.5 s after the sound stopped');
    ok(t.posts.filter((m) => m && m.type === 'audioQuiet').length === quiet0 + 1, '… and the app is told the sound stopped (so every page puts its type again)');
    // the app's broadcast: "auto", then "ambient" after WebKit's own update
    const n0 = t.sets.length;
    ok(t.win.__detox.audReassert() === 'ok' && t.sets[n0] === 'auto' && t.type() === 'auto', 'put again: "auto" first');
    await sleep(80);
    ok(t.sets[n0 + 1] === 'ambient' && t.type() === 'ambient' && t.sets.length === n0 + 2, '… then "ambient" 40 ms later');
    // the sound memory (no tap) giving the next video its sound: counted once it keeps it
    await sleep(1300);
    v.play();
    v.muted = false;
    await sleep(150);
    ok(t.type() === 'ambient', 'a video unmuted by a script (the sound memory), 0.15 s: not yet');
    await sleep(450);
    ok(t.type() === 'playback', '… after 0.4 s with its sound: playback');
    v.pause();
    await sleep(1700);
    const d = t.win.__detox.diagnose();
    ok(/sound and other apps: now "ambient" \(reads "ambient"\), set to playback 2x, ambient 3x, put again 1x/.test(d), 'diagnostics: ' + (d.match(/sound and other apps:[^\n]*/) || [''])[0].slice(0, 150));
    ok(/started unmuted without a tap/.test(d), '… with the unmuted start noted');
  }
  {
    const t = setup({ body: FEED, at: FEED_AT, allow: false });
    await sleep(300);
    const d = t.win.__detox.diagnose();
    ok(/but it reads "auto" \(the page doesn't allow it\)/.test(d), 'a page that turns the type down: the diagnostics say so (' + (d.match(/problem:[^|\n]*/) || [''])[0].slice(0, 90) + ')');
  }
  {
    const t = setup({ body: FEED, at: FEED_AT, audioSession: false });
    await sleep(300);
    const d = t.win.__detox.diagnose();
    ok(/no navigator.audioSession in this WebKit/.test(d), 'no Audio Session API: noted, nothing breaks');
  }
  {
    const f2 = clone(FILTERS);
    delete f2.instagram.audioSession;
    const t = setup({ body: FEED, at: FEED_AT, filters: f2 });
    await sleep(300);
    t.touch();
    t.$('v').muted = false;
    t.$('v').play();
    await sleep(600);
    ok(t.sets.length === 0 && t.type() === 'auto', 'no "audioSession" in the filters: left to WebKit');
  }
  {
    // YouTube: a video you open plays with sound at once; the lock screen keeps it while away
    const t = setup({ site: 'youtube', body: '<div id="player"><video id="yv"></video></div>', at: { yv: rect(48, 221, 0, VW) }, prefs: { pip: true } });
    await sleep(300);
    ok(t.type() === 'ambient', 'YouTube: ambient while nothing plays');
    const v = t.$('yv');
    v._muted = false;
    v.play();
    ok(t.type() === 'playback', 'a video on the watch page starting with sound: "playback" before it starts');
    await sleep(100);
    t.win.__detox.backgrounding();
    t.win.__detox.enteredBackground();
    v.muted = true;   // no sound any more (the lock screen's pause goes through YouTube's own handlers)
    await sleep(2600);
    ok(t.type() === 'playback', 'no sound with the app in the background: stays playback (the lock screen\'s controls stay)');
    t.win.__detox.foregrounded();
    await sleep(2600);
    ok(t.type() === 'ambient', '… back in the app: ambient after 1.5 s');
  }
  {
    // YouTube's home: the feed's play() is turned down before the app's audio type sees it
    const t = setup({ site: 'youtube', url: 'https://m.youtube.com/', body: '<video id="hv"></video>', at: { hv: rect(100, 221, 0, VW) } });
    await sleep(300);
    const v = t.$('hv');
    v._muted = false;
    let refused = false;
    v.play().catch(() => { refused = true; });
    await sleep(500);
    ok(refused && t.sets.indexOf('playback') < 0 && t.type() === 'ambient', 'YouTube home: a preview turned down (no playback in feeds) never asks for "playback"');
  }
  {
    // the mini player's page and the comments sheet's page: ambient too
    const t = setup({ site: 'youtube', body: '<video id="mv"></video>', extra: { mini: true } });
    await sleep(200);
    ok(t.type() === 'ambient', 'the mini player\'s own page: ambient while nothing plays');
    ok(t.win.__detox.audReassert && t.win.__detox.audReassert() === 'ok', '… and it can be asked to put it again');
    const s = setup({ body: FEED, at: FEED_AT, url: 'https://www.instagram.com/p/ABC123/comments/', extra: { sheet: true } });
    await sleep(200);
    ok(s.type() === 'ambient', 'the comments sheet\'s page: ambient');
  }

  console.log('Videos off the screen');
  {
    const t = setup({ body: FEED, at: FEED_AT });
    await sleep(300);
    const v = t.$('v'), v2 = t.$('v2');
    v.play();
    v2.play();
    await sleep(100);
    ok(!v.paused, 'the video on the screen plays');
    ok(v2.paused, 'one entirely below the screen that starts: paused');
    v2._paused = false;   // playing again (as if Instagram started it while it came into view)
    await t.scrollTo(600);
    await sleep(450);
    ok(!v.paused && !v2.paused, 'scrolled so the second shows and the first still partly does: both left playing');
    await t.scrollTo(1700);
    await sleep(450);
    ok(v.paused && v2.paused, 'scrolled on until both are above the screen: both paused once scrolling stops');
    // Instagram starting the same off-screen video again and again: left alone after 4
    for (let i = 0; i < 6; i++) { v._paused = false; v.dispatchEvent(new t.win.Event('playing')); await sleep(20); }
    ok(!v.paused, 'the site starting it again 5 times in a row: left alone (no tug of war)');
    const d = t.win.__detox.diagnose();
    ok(/videos off the screen: on: paused \d+, left alone 1/.test(d), 'diagnostics: ' + (d.match(/videos off the screen:[^\n]*/) || [''])[0].slice(0, 130));
  }
  {
    const f2 = clone(FILTERS);
    delete f2.instagram.pauseOffscreen;
    const t = setup({ body: FEED, at: FEED_AT, filters: f2 });
    await sleep(300);
    t.$('v2').play();
    await sleep(100);
    ok(!t.$('v2').paused, 'no "pauseOffscreen" in the filters: left playing');
  }
  {
    const t = setup({ site: 'facebook', body: '<div><video id="fv"></video><video id="fv2"></video></div>', at: { fv: rect(100, 300, 0, VW), fv2: rect(2000, 300, 0, VW) } });
    await sleep(300);
    t.$('fv').play();
    t.$('fv2').play();
    await sleep(100);
    ok(!t.$('fv').paused && t.$('fv2').paused, 'Facebook too: the one on the screen plays, the one far below is paused');
    ok(t.type() === 'ambient', 'Facebook: ambient');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
