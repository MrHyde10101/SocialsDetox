// Build 631: on Instagram a double tap on a video likes it without pausing it and starting it
// again on the way; one tap still pauses and plays (a moment later, once no second tap follows).
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test40.js <detox.js> <filters.json>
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

// two video posts and a photo post. Rects come from data-r="top,height,left,width"; what's under a
// point is the last element in the page (with a rect) that holds it. Instagram's part: a layer over
// the video that toggles it on a click, a play icon in the middle while it's paused, a mute button,
// a like button whose icon changes; all through one listener on the root, as React does.
const post = (n, top, media) => '<article id="art' + n + '" data-r="' + top + ',560,0,393">' +
  '<header><a id="name' + n + '" href="/someone/" data-r="' + top + ',40,10,100">someone</a></header>' +
  (media === 'photo'
    ? '<div data-r="' + (top + 50) + ',400,0,393"><img id="img' + n + '" data-r="' + (top + 50) + ',400,0,393"></div>'
    : '<div data-r="' + (top + 50) + ',400,0,393"><video id="v' + n + '" data-r="' + (top + 50) + ',400,0,393"></video>' +
      '<div id="layer' + n + '" data-do="toggle" data-n="' + n + '" data-r="' + (top + 50) + ',400,0,393"></div>' +
      '<div id="play' + n + '" role="button" data-do="toggle" data-n="' + n + '" data-hide="' + (top + 215) + ',70,161,70"><svg aria-label="Play"><title>Play</title></svg></div>' +
      '<button id="mute' + n + '" data-do="mute" data-n="' + n + '" data-r="' + (top + 400) + ',40,345,40"></button></div>') +
  '<section><div role="button" id="like' + n + '" data-do="like" data-n="' + n + '" data-r="' + (top + 460) + ',40,10,40">' +
  '<svg id="heart' + n + '" aria-label="Like" data-r="' + (top + 468) + ',24,18,24"></svg></div></section>' +
  '<a href="/someone/p/ABCDE' + n + '/"><time>1h</time></a></article>';
const FEED = '<div id="root"><main>' + post(1, 60) + post(2, 640) + '</main></div>';

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><body>' + (opts.body || FEED) + '</body></html>',
    { url: opts.url || 'https://www.instagram.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  win.webkit = { messageHandlers: { detox: { postMessage() {} } } };
  const rectOf = (el) => {
    const a = el.getAttribute && el.getAttribute('data-r');
    return a ? rect.apply(null, a.split(',').map(Number)) : rect(0, 0, 0, 0);
  };
  win.Element.prototype.getBoundingClientRect = function () { return rectOf(this); };
  doc.elementFromPoint = (x, y) => {
    let hit = doc.body;
    doc.querySelectorAll('[data-r]').forEach((el) => {
      const r = rectOf(el);
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) hit = el;
    });
    return hit;
  };
  // videos that play and pause (and say so)
  const P = win.HTMLMediaElement.prototype;
  Object.defineProperty(P, 'paused', { get() { return !this._on; }, configurable: true });
  P.play = function () { if (!this._on) { this._on = true; this.dispatchEvent(new win.Event('play')); } return Promise.resolve(); };
  P.pause = function () { if (this._on) { this._on = false; this.dispatchEvent(new win.Event('pause')); } };
  const $ = (id) => doc.getElementById(id);

  win.__detoxConfig = { site: 'instagram', rules: opts.filters || FILTERS, prefs: {} };
  win.eval(ENGINE);

  const log = [];   // what Instagram did: {what, n, at}
  function playIcon(n) {
    const p = $('play' + n), v = $('v' + n);
    if (v.paused) p.setAttribute('data-r', p.getAttribute('data-hide')); else p.removeAttribute('data-r');
  }
  function toggle(n) { const v = $('v' + n); if (v.paused) v.play(); else v.pause(); playIcon(n); }
  $('root').addEventListener(opts.acts || 'click', (e) => {
    const b = e.target.closest('[data-do]');
    if (!b) { e.preventDefault(); log.push({ what: 'other', at: Date.now() }); return; }
    const n = b.getAttribute('data-n'), what = b.getAttribute('data-do');
    log.push({ what, n, at: Date.now(), x: e.clientX, y: e.clientY });
    if (what === 'toggle') toggle(n);
    if (what === 'mute') $('v' + n).muted = !$('v' + n).muted;
    if (what === 'like') { const h = $('heart' + n); h.setAttribute('aria-label', h.getAttribute('aria-label') === 'Like' ? 'Unlike' : 'Like'); }
  });
  ['1', '2'].forEach((n) => { if ($('v' + n)) { $('v' + n).play(); playIcon(n); } });

  function touchEv(type, x, y, el, ended) {
    const ev = new win.Event(type, { bubbles: true, cancelable: true });
    const p = { clientX: x, clientY: y, target: el };
    ev.touches = ended ? [] : [p];
    ev.changedTouches = [p];
    el.dispatchEvent(ev);
    return ev;
  }
  const at = (x, y) => doc.elementFromPoint(x, y);
  function click(x, y, el) { (el || at(x, y)).dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })); }
  // a tap as iOS sends it: touchstart, touchend, and the click a few ms later
  async function tap(x, y, o) {
    o = o || {};
    const el = at(x, y);
    touchEv('touchstart', x, y, el);
    await sleep(o.press || 50);
    const up = Date.now();
    touchEv('touchend', x, y, el, true);
    await sleep(o.clickAfter || 5);
    click(x, y, el);
    return up;
  }
  const did = (what, n) => log.filter((l) => l.what === what && (!n || l.n === String(n)));
  const line = () => (win.__detox.diagnose().match(/double tap to like: .*/) || [''])[0];
  return { win, doc, $, log, did, tap, click, touchEv, at, line };
}
const ready = async (o) => { const t = setup(o); await sleep(300); return t; };
const hearts = (t) => t.doc.querySelectorAll('.detox-heart').length;

(async function main() {
  console.log('One tap still pauses and plays');
  {
    const t = await ready();
    const up = await t.tap(200, 250);
    ok(t.did('toggle').length === 0 && !t.$('v1').paused, 'right after the tap nothing has happened yet');
    await sleep(350);
    const one = t.did('toggle');
    ok(one.length === 1 && t.$('v1').paused, 'a moment later the video is paused, once');
    ok(one.length === 1 && one[0].at - up >= 235 && one[0].at - up < 330, '… about 250 ms after the finger lifted (' + (one[0] && one[0].at - up) + ')');
    ok(one.length === 1 && one[0].x === 200 && one[0].y === 250, '… by a click in the same spot');
    ok(t.did('like').length === 0 && hearts(t) === 0, 'no like');
    await sleep(200);
    await t.tap(100, 400);
    await sleep(350);
    ok(t.did('toggle').length === 2 && !t.$('v1').paused, 'another tap: it plays again');
    await t.tap(200, 250);
    await sleep(500);
    await t.tap(200, 250);
    await sleep(500);
    ok(t.did('toggle').length === 4 && t.did('like').length === 0, 'two taps half a second apart: paused, then played, no like');
  }

  console.log('A double tap likes and leaves the video alone');
  for (const gap of [60, 130, 200]) {
    const t = await ready();
    let events = 0;
    ['play', 'pause'].forEach((n) => t.$('v1').addEventListener(n, () => events++));
    await t.tap(200, 250);
    await sleep(gap);
    await t.tap(206, 255);
    ok(hearts(t) === 1, gap + ' ms between the taps: the heart shows at once');
    await sleep(800);
    ok(t.did('toggle').length === 0 && events === 0 && !t.$('v1').paused, '… the video never stopped');
    ok(t.did('like', 1).length === 1 && t.$('heart1').getAttribute('aria-label') === 'Unlike', '… and the post is liked');
    if (gap === 130) {
      await t.tap(200, 250);
      await sleep(gap);
      await t.tap(200, 250);
      await sleep(800);
      ok(t.did('like').length === 1 && events === 0, 'double-tapped again: still liked, still playing');
      await t.tap(200, 250);
      await sleep(400);
      ok(t.$('v1').paused, 'and one tap after that still pauses');
    }
  }
  {
    const t = await ready();
    for (let i = 0; i < 5; i++) { await t.tap(200, 250); await sleep(110); }
    await sleep(800);
    ok(t.did('toggle').length === 0 && t.did('like').length === 1, 'five quick taps: one like, the video untouched');
  }

  console.log('A paused video');
  {
    const t = await ready();
    await t.tap(80, 250);
    await sleep(400);
    ok(t.$('v1').paused && t.at(196, 310) === t.$('play1'), 'paused, with the play icon in the middle');
    await t.tap(196, 310);
    await sleep(120);
    await t.tap(196, 310);
    await sleep(800);
    ok(t.$('v1').paused && t.did('toggle').length === 1 && t.did('like').length === 1, 'a double tap on the play icon: liked, still paused');
    await t.tap(196, 310);
    await sleep(400);
    ok(!t.$('v1').paused, 'one tap on it: it plays');
  }

  console.log('Other taps');
  {
    const t = await ready();
    await t.tap(365, 480);
    ok(t.did('mute').length === 1, 'the mute button works at once');
    await sleep(400);
    await t.tap(200, 250);
    await sleep(60);
    await t.tap(365, 480);
    ok(t.did('toggle').length === 1 && t.did('mute').length === 2, 'a tap on the video, then quickly mute: both happen');
    await sleep(400);
    ok(t.did('toggle').length === 1, '… once each');
    await t.tap(30, 540);
    ok(t.did('like').length === 1, 'the like button works at once');
    // a finger just beside the mute button: iOS gives the click to the button
    t.touchEv('touchstart', 338, 480, t.at(338, 480));
    await sleep(50);
    t.touchEv('touchend', 338, 480, t.at(338, 480), true);
    t.click(338, 480, t.$('mute1'));
    ok(t.did('mute').length === 3, 'a tap just beside the mute button that iOS gives to it works at once');
    await sleep(400);
    ok(t.did('toggle').length === 1, '… and doesn\'t touch the video');
    await t.tap(50, 80);
    ok(t.did('other').length === 1, 'a name works at once');
    t.click(200, 250);
    ok(t.did('toggle').length === 2, 'a click without a finger (VoiceOver) goes straight through');
  }
  {
    const t = await ready();
    await t.tap(200, 480);
    await sleep(60);
    const y = 700;   // the second post's video
    await t.tap(200, y);
    await sleep(500);
    ok(t.did('toggle', 1).length === 1 && t.did('toggle', 2).length === 1 && t.did('like').length === 0, 'quick taps on two posts: each video toggles, no like');
  }
  {
    const t = await ready();
    await t.tap(200, 250);
    await sleep(40);
    const el = t.at(200, 250);
    t.touchEv('touchstart', 200, 250, el);
    t.touchEv('touchmove', 200, 180, el);
    await sleep(80);
    t.touchEv('touchend', 200, 100, el, true);
    ok(t.did('toggle').length === 1, 'a tap, then a flick to scroll: the tap still counts');
    await sleep(500);
    ok(t.did('toggle').length === 1 && t.did('like').length === 0, '… once, and nothing is liked');
  }
  {
    const t = await ready();
    const el = t.at(200, 250);
    t.touchEv('touchstart', 200, 250, el);
    await sleep(500);
    t.touchEv('touchend', 200, 250, el, true);
    t.click(200, 250);
    ok(t.did('toggle').length === 1, 'a long press\'s click is left as it was');
    await t.tap(200, 250, { clickAfter: 360 });
    ok(t.did('toggle').length === 2, 'a click that comes late (iOS waited itself) isn\'t held any longer');
  }
  {
    const t = await ready();
    await t.tap(200, 250);
    const old = t.$('layer1'), fresh = old.cloneNode(true);
    old.replaceWith(fresh);
    await sleep(400);
    ok(t.did('toggle').length === 1, 'Instagram drew the layer anew meanwhile: the click goes to the new one');
  }

  console.log('Photos are as before');
  {
    const t = await ready({ body: '<div id="root"><main>' + post(1, 60, 'photo') + '</main></div>' });
    await t.tap(200, 250);
    ok(t.did('other').length === 1, 'a tap reaches Instagram at once');
    await sleep(120);
    await t.tap(200, 250);
    await sleep(500);
    ok(t.did('like').length === 1 && t.did('other').length === 2, 'a double tap likes');
  }

  console.log('A post\'s own page, drawn without an article');
  {
    const body = FEED.replace(/<article/g, '<div').replace(/<\/article>/g, '</div>').replace(/<div id="art2"[\s\S]*<\/a><\/div>(?=<\/main>)/, '');
    const t = await ready({ body, url: 'https://www.instagram.com/someone/p/ABCDE1/' });
    await t.tap(200, 250);
    await sleep(120);
    await t.tap(200, 250);
    await sleep(800);
    ok(t.did('toggle').length === 0 && t.did('like', 1).length === 1, 'a double tap likes, the video plays on');
    await t.tap(200, 250);
    await sleep(400);
    ok(t.$('v1').paused, 'one tap pauses');
  }

  console.log('Settings in the filters, and the diagnostics');
  {
    const f = clone(FILTERS);
    f.instagram.doubleTapLike.wait = 0;
    const t = await ready({ filters: f });
    await t.tap(200, 250);
    ok(t.did('toggle').length === 1, '"wait": 0: a tap goes straight through');
    await sleep(120);
    await t.tap(200, 250);
    await sleep(500);
    ok(t.did('toggle').length === 2 && t.did('like').length === 1, '… and a double tap is as it used to be');
    const g = clone(FILTERS);
    delete g.instagram.doubleTapLike.wait;
    const u = await ready({ filters: g });
    await u.tap(200, 250);
    await sleep(120);
    await u.tap(200, 250);
    await sleep(500);
    ok(u.did('toggle').length === 0 && u.did('like').length === 1, 'no "wait" in the filters: 250 ms');
    ok(/liked 1x; taps on videos wait 250 ms: held 1, passed on 0, dropped \(double taps\) 2, paused or played anyway 0/.test(u.line()), 'diagnostics: ' + u.line());
  }
  for (const acts of ['touchend', 'touchstart']) {
    const t = await ready({ acts });
    await t.tap(200, 250);
    await sleep(400);
    ok(/paused or played anyway 1;/.test(t.line()) && /although Instagram got no click/.test(t.line()), 'if Instagram goes by ' + acts + ' and not the click, the diagnostics say so');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
