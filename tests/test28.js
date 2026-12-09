// Build 381: the post you're looking at stays in place when Instagram's feed changes above it
// (holdPost), and the sound you chose last carries over to the next video (keepSound).
// Self-contained: its own layout model (a header, stacked feed rows, a tail), a page scroll that
// the engine's guard wraps, elementFromPoint, fake videos, frames run by hand.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test28.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');

const enginePath = process.argv[2] || 'SocialsDetox/Web/detox.js';
const filtersPath = process.argv[3] || 'filters/filters.json';
const ENGINE = fs.readFileSync(enginePath, 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(filtersPath, 'utf8'));

let failed = 0, passed = 0;
function ok(cond, what) {
  if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const VW = 393, VH = 793, HEADER = 411, TAIL = 200, MEDIA_TOP = 56;

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><header id="hdr"></header><main><div id="feed"></div></main><div id="tail"></div></body></html>',
    { url: 'https://www.instagram.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const feed = doc.getElementById('feed');
  let SY = 0;
  const frames = [];

  function hidden(el) {
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) {
      if (a.hasAttribute('data-detox-hidden')) return true;
      if (a.style && a.style.display === 'none') return true;
    }
    return false;
  }
  function rowHeight(row) {
    if (hidden(row)) return 0;
    const art = row.querySelector('article');
    if (row.dataset.h) return +row.dataset.h;
    return art && !hidden(art) ? +(art.dataset.h || 700) : 0;
  }
  function padTop() { return parseFloat(feed.style.paddingTop) || 0; }
  function padBottom() { return parseFloat(feed.style.paddingBottom) || 0; }
  function rows() { return Array.prototype.slice.call(feed.children); }
  function feedHeight() { return padTop() + rows().reduce((s, r) => s + rowHeight(r), 0) + padBottom(); }
  function pageH() { return HEADER + feedHeight() + TAIL; }
  function rowTop(row) {   // page Y
    let y = HEADER + padTop();
    for (const r of rows()) { if (r === row) return y; y += rowHeight(r); }
    return null;
  }
  function rect(top, h, left, w) {
    left = left || 0; w = w === undefined ? VW : w;
    return { top, bottom: top + h, left, right: left + w, width: w, height: h, x: left, y: top };
  }
  function rectOf(el) {
    if (hidden(el)) return rect(0, 0, 0, 0);
    if (el === doc.documentElement || el === doc.body) return rect(-SY, pageH());
    if (el.id === 'hdr') return rect(-SY, HEADER);
    if (el.tagName === 'MAIN' || el === feed) return rect(HEADER - SY, feedHeight());
    if (el.id === 'tail') return rect(HEADER + feedHeight() - SY, TAIL);
    const row = el.closest('#feed > *');
    if (!row) return rect(0, 0, 0, 0);
    const top = rowTop(row) - SY, h = rowHeight(row);
    if (el === row || el.tagName === 'ARTICLE') return rect(top, h);
    const art = el.closest('article');
    const vh = art ? +(art.dataset.vh || 491) : 491;
    if (el.tagName === 'VIDEO' || el.classList.contains('media')) return rect(top + MEDIA_TOP, vh);
    if (el.classList.contains('snd')) return rect(top + MEDIA_TOP + vh - 40, 30, VW - 40, 30);
    return rect(top, Math.min(h, 40));
  }
  win.Element.prototype.getBoundingClientRect = function () { return rectOf(this); };
  win.Element.prototype.getClientRects = function () { const r = rectOf(this); return r.height ? [r] : []; };
  function atPoint(x, y) {
    if (y < HEADER - SY) return doc.getElementById('hdr');
    for (const r of rows()) {
      const b = rectOf(r);
      if (b.height && y >= b.top && y < b.bottom) {
        const art = r.querySelector('article');
        if (!art || hidden(art)) return r;
        const m = art.querySelector('.media');
        if (m) { const mb = rectOf(m); if (y >= mb.top && y < mb.bottom) return m; }
        return art;
      }
    }
    return doc.body;
  }
  doc.elementFromPoint = (x, y) => atPoint(x, y);
  doc.elementsFromPoint = (x, y) => { const e = atPoint(x, y); return e ? [e, doc.body, doc.documentElement] : []; };
  Object.defineProperty(doc, 'scrollingElement', { configurable: true, get: () => doc.documentElement });
  Object.defineProperty(doc.documentElement, 'scrollHeight', { configurable: true, get: () => pageH() });
  Object.defineProperty(doc.documentElement, 'clientHeight', { configurable: true, get: () => VH });
  Object.defineProperty(doc.documentElement, 'clientWidth', { configurable: true, get: () => VW });
  Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => VH });
  Object.defineProperty(win, 'innerWidth', { configurable: true, get: () => VW });
  Object.defineProperty(win, 'scrollY', { configurable: true, get: () => SY });
  Object.defineProperty(win, 'pageYOffset', { configurable: true, get: () => SY });
  Object.defineProperty(win, 'scrollX', { configurable: true, get: () => 0 });
  function setScroll(y) {
    const max = Math.max(0, pageH() - VH);
    const ny = Math.max(0, Math.min(max, Math.round(y)));
    if (ny === SY) return;
    SY = ny;
    setTimeout(() => win.dispatchEvent(new win.Event('scroll')), 0);
  }
  win.scrollTo = function (a, b) { const y = a && typeof a === 'object' ? a.top : b; if (y != null) setScroll(+y); };
  win.scroll = win.scrollTo;
  win.scrollBy = function (a, b) { const dy = a && typeof a === 'object' ? a.top : b; if (dy != null) setScroll(SY + (+dy)); };
  win.requestAnimationFrame = (f) => { frames.push(f); return frames.length; };
  win.cancelAnimationFrame = () => {};
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  win.HTMLMediaElement.prototype.pause = function () {};
  win.__detoxConfig = { site: 'instagram', rules: opts.filters || FILTERS, prefs: { blockAds: true, followedReels: true } };
  if (opts.storage) win.localStorage.setItem('detox-ig-sound', opts.storage);
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.eval(ENGINE);

  let n = 0;
  function makeVideo(art, o) {
    o = o || {};
    const media = doc.createElement('div');
    media.className = 'media';
    const v = doc.createElement('video');
    let muted = o.muted !== false, paused = o.paused !== undefined ? o.paused : true;
    Object.defineProperty(v, 'muted', { configurable: true, get: () => muted, set: (x) => {
      x = !!x; if (x === muted) return; muted = x; setTimeout(() => v.dispatchEvent(new win.Event('volumechange')), 0);
    } });
    Object.defineProperty(v, 'paused', { configurable: true, get: () => paused });
    Object.defineProperty(v, 'duration', { configurable: true, get: () => 30 });
    v.currentTime = 0;
    v._play = () => { paused = false; v.dispatchEvent(new win.Event('play')); v.dispatchEvent(new win.Event('playing')); };
    v._pause = () => { paused = true; v.dispatchEvent(new win.Event('pause')); };
    media.appendChild(v);
    if (o.button !== false) {
      // Instagram's own sound button: its state and the video's (it sets the video from its state)
      const b = doc.createElement('button');
      b.className = 'snd';
      b._state = muted;
      const svg = doc.createElement('span');
      const label = () => svg.setAttribute('aria-label', b._state ? 'Audio is muted' : 'Audio is playing');
      label();
      b.setAttribute('aria-label', 'Toggle audio');
      b.appendChild(svg);
      b.addEventListener('click', () => { b._state = !b._state; label(); v.muted = b._state; b._clicks = (b._clicks || 0) + 1; });
      media.appendChild(b);
      v._btn = b;
    }
    art.appendChild(media);
    return v;
  }
  function makeRow(o) {
    o = o || {};
    const id = o.id || 'P' + (++n);
    const row = doc.createElement('div');
    const art = doc.createElement('article');
    art.dataset.h = String(o.h || 700);
    const who = doc.createElement('a'); who.setAttribute('href', '/' + (o.author || 'friend' + n) + '/'); who.textContent = o.author || 'friend';
    const p = doc.createElement('a'); p.setAttribute('href', '/p/' + id + '/'); p.textContent = 'post ' + id;
    art.appendChild(who); art.appendChild(p);
    row.appendChild(art);
    if (o.video) row._video = makeVideo(art, o.video);
    return row;
  }
  function frame(k) { for (let i = 0; i < (k || 1); i++) { const f = frames.splice(0); f.forEach((fn) => { try { fn(Date.now()); } catch (e) { console.log('frame error', e); } }); } }
  async function settle() { await sleep(5); frame(); await sleep(5); }
  function topOf(id) {   // client top of a post
    const a = doc.querySelector('a[href="/p/' + id + '/"]');
    return a ? rectOf(a.closest('article')).top : null;
  }
  function tap(el) {
    const r = rectOf(el), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const T = (type) => {
      const ev = new win.Event(type, { bubbles: true, cancelable: true });
      const t = { clientX: x, clientY: y, target: el };
      ev.touches = type === 'touchend' ? [] : [t];
      ev.changedTouches = [t];
      el.dispatchEvent(ev);
    };
    T('touchstart'); T('touchend');
    el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y }));
  }
  return {
    win, doc, feed, makeRow, frame, settle, topOf, tap, setScroll, pageH, rectOf,
    get scrollY() { return SY; },
    userScroll(y) { SY = Math.max(0, Math.min(pageH() - VH, y)); win.dispatchEvent(new win.Event('scroll')); },
    diagnose() { return win.__detox.diagnose(); }
  };
}

(async function main() {
  // ------------------------------------------------------------ the post stays put
  console.log('post held in place');
  {
    const t = setup();
    for (let i = 0; i < 12; i++) t.feed.appendChild(t.makeRow({ id: 'A' + i }));
    await t.settle();
    t.userScroll(411 + 3 * 700 - 200);        // A3 starts 200 px down the screen
    await t.settle();
    t.frame();
    const top0 = t.topOf('A3');
    ok(Math.abs(top0 - 200) < 1, 'A3 at 200 to begin with (' + top0 + ')');

    // Instagram puts a real post in above the screen
    t.feed.insertBefore(t.makeRow({ id: 'NEW1', h: 703 }), t.feed.children[1]);
    await t.settle();
    ok(Math.abs(t.topOf('A3') - top0) < 1, 'a post put in above: A3 stays where it was (' + t.topOf('A3') + ')');

    // its list's spacer above grows (no element added or removed: caught on the next frame)
    const y1 = t.scrollY;
    t.feed.style.paddingTop = '1112px';
    t.frame();
    ok(Math.abs(t.topOf('A3') - top0) < 1, 'the spacer above grows by 1112: A3 stays (' + t.topOf('A3') + ')');
    ok(Math.abs(t.scrollY - y1 - 1112) < 1, 'the page moved by 1112');

    // it shrinks again, and two rows above go
    t.feed.style.paddingTop = '0px';
    t.feed.removeChild(t.feed.children[0]);
    t.feed.removeChild(t.feed.children[0]);
    await t.settle();
    ok(Math.abs(t.topOf('A3') - top0) < 1, 'spacer gone and two rows above taken away: A3 stays (' + t.topOf('A3') + ')');

    // changes below the screen move nothing
    const y2 = t.scrollY;
    for (let i = 0; i < 3; i++) t.feed.appendChild(t.makeRow({ id: 'B' + i }));
    t.feed.style.paddingBottom = '4000px';
    await t.settle();
    ok(t.scrollY === y2, 'posts and a spacer added below: no scroll');

    // your own scrolling is left alone
    t.userScroll(t.scrollY + 300);
    await t.settle();
    const yU = t.scrollY;
    t.frame(3);
    ok(t.scrollY === yU, 'you scroll 300 px: nothing pulls it back');

    // Instagram making up for its own change: no second correction
    t.frame();
    const anchorId = (function () { const a = t.doc.elementFromPoint(VW / 2, VH * 0.4).closest('article'); return a.querySelector('a[href^="/p/"]').getAttribute('href').split('/')[2]; })();
    const topA = t.topOf(anchorId), yA = t.scrollY;
    t.feed.insertBefore(t.makeRow({ id: 'NEW2', h: 650 }), t.feed.children[0]);
    t.win.scrollBy(0, 650);                 // in the same go, before the engine sees the change
    await t.settle();
    ok(Math.abs(t.scrollY - yA - 650) < 1 && Math.abs(t.topOf(anchorId) - topA) < 1,
      'Instagram scrolls 650 for its own 650 above: moved once, not twice (' + (t.scrollY - yA) + ')');

    // Instagram half making up for it: the app does the rest
    const topB = t.topOf(anchorId), yB = t.scrollY;
    t.feed.insertBefore(t.makeRow({ id: 'NEW3', h: 600 }), t.feed.children[0]);
    t.win.scrollBy(0, 200);
    await t.settle();
    ok(Math.abs(t.scrollY - yB - 600) < 1 && Math.abs(t.topOf(anchorId) - topB) < 1, 'Instagram makes up 200 of 600: the app adds 400');

    // a script's scroll on purpose (small enough for the guard) isn't undone
    const yC = t.scrollY;
    t.win.scrollTo(0, yC + 500);
    await t.settle();
    t.frame(2);
    ok(t.scrollY === yC + 500, 'Instagram scrolls 500 on purpose: left alone');

    // the post drawn again as a new element (same post): still followed
    t.frame();
    const hit = t.doc.elementFromPoint(VW / 2, VH * 0.4).closest('article');
    const id = hit.querySelector('a[href^="/p/"]').getAttribute('href').split('/')[2];
    const topD = t.topOf(id), row = hit.parentElement;
    const fresh = t.makeRow({ id: id });
    t.feed.replaceChild(fresh, row);
    t.feed.insertBefore(t.makeRow({ id: 'NEW4', h: 500 }), t.feed.children[0]);
    await t.settle();
    ok(Math.abs(t.topOf(id) - topD) < 1, 'the post redrawn as a new element while 500 px go in above: it stays (' + (t.topOf(id) - topD) + ')');

    // the app's own hiding above the screen (keep in place) isn't corrected twice
    t.frame();
    const hit2 = t.doc.elementFromPoint(VW / 2, VH * 0.4).closest('article');
    const id2 = hit2.querySelector('a[href^="/p/"]').getAttribute('href').split('/')[2];
    const topE = t.topOf(id2), yE = t.scrollY;
    const above = t.feed.children[0], hAbove = t.rectOf(above).height;
    // what keepInPlace does: collapse, then scroll by however far it moved the post
    above.setAttribute('data-detox-hidden', 'item');
    t.win.scrollBy(0, -hAbove);   // stands in for keepInPlace's own scrollBy (counted the same way)
    await t.settle();
    ok(Math.abs(t.topOf(id2) - topE) < 1 && Math.abs(t.scrollY - (yE - hAbove)) < 1, 'a row above collapsed and made up for: moved once (' + (t.scrollY - yE) + ' for ' + hAbove + ')');

    const d = t.diagnose();
    ok(/post held in place: on, \d+ times/.test(d), 'diagnostics: "post held in place: on, n times"');
    ok(/held in place \(latest/.test(d) && /\+1112 \(page/.test(d), 'diagnostics list the 1112 px hold');
    const moving = d.split('\n').filter((l) => /a post on screen moved/.test(l));
    ok(!moving.some((l) => /seen moving/.test(l)), 'the diagnostics see no post moving on screen');
  }

  console.log('not at the very top, not with the filters off, not while being put back');
  {
    const t = setup();
    for (let i = 0; i < 6; i++) t.feed.appendChild(t.makeRow({ id: 'T' + i }));
    await t.settle();
    t.frame();
    t.feed.insertBefore(t.makeRow({ id: 'TOPNEW' }), t.feed.children[0]);
    await t.settle();
    ok(t.scrollY === 0, 'at the top: a new post above pushes the feed down as usual');

    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.instagram.holdPost;
    const u = setup({ filters: f2 });
    for (let i = 0; i < 8; i++) u.feed.appendChild(u.makeRow({ id: 'U' + i }));
    await u.settle();
    u.userScroll(2000);
    await u.settle();
    u.frame();
    u.feed.insertBefore(u.makeRow({ id: 'UNEW' }), u.feed.children[0]);
    await u.settle();
    u.frame();
    ok(u.scrollY === 2000, 'no "holdPost" in the filters: nothing moves the page');
    ok(/post held in place: off/.test(u.diagnose()), 'diagnostics: "post held in place: off"');
  }

  console.log('with the guard and back to where you were');
  {
    const t = setup();
    for (let i = 0; i < 14; i++) t.feed.appendChild(t.makeRow({ id: 'G' + i }));
    await t.settle();
    t.userScroll(411 + 4 * 700 - 300);       // G4 at 300
    await sleep(3100);                        // past the first 3 s on the page
    t.frame();
    const y = t.scrollY;
    t.win.scrollTo(0, y + 3000);              // Instagram throws the page far down
    await t.settle();
    ok(t.scrollY === y, 'the guard still drops a far scroll by the page');
    ok(/BLOCKED/.test(t.diagnose()), 'and logs it');
    ok(!/kept the post in place/.test(t.diagnose().split('script scrolls')[1] || ''), 'the hold\'s own scrolls stay out of "script scrolls"');

    // to a profile and back: the feed comes back at the top, then the post goes back where it was
    await sleep(300);                         // the spot is noted every 250 ms
    const spotTop = t.topOf('G4');
    t.win.history.pushState({}, '', '/someone/');
    t.userScroll(0);
    await sleep(50);
    t.win.history.pushState({}, '', '/');
    t.feed.insertBefore(t.makeRow({ id: 'LATE', h: 700 }), t.feed.children[0]);   // the feed fills in again above
    for (let i = 0; i < 8; i++) { await sleep(110); t.frame(); }
    ok(Math.abs(t.topOf('G4') - spotTop) < 3, 'back from a profile: G4 where it was (' + Math.round(t.topOf('G4')) + ' vs ' + Math.round(spotTop) + ')');
    await sleep(1700);
    t.frame(2);
    const yb = t.scrollY;
    t.feed.insertBefore(t.makeRow({ id: 'LATE2', h: 640 }), t.feed.children[0]);
    await t.settle();
    ok(Math.abs(t.topOf('G4') - spotTop) < 3 && t.scrollY - yb === 640, 'after that the hold carries on (640 above, page moved 640)');
  }

  console.log('a feed that never stops changing');
  {
    const t = setup();
    for (let i = 0; i < 40; i++) t.feed.appendChild(t.makeRow({ id: 'C' + i, h: 400 }));
    await t.settle();
    t.userScroll(3000);
    await t.settle();
    t.frame();
    for (let i = 0; i < 13; i++) { t.feed.insertBefore(t.makeRow({ id: 'X' + i, h: 300 }), t.feed.children[0]); await t.settle(); }
    const d = t.diagnose();
    ok(/paused for 5 s/.test(d), '12 holds in 3 s: paused for 5 s, logged');
    const y = t.scrollY;
    t.feed.insertBefore(t.makeRow({ id: 'XX', h: 300 }), t.feed.children[0]);
    await t.settle();
    ok(t.scrollY === y, 'while paused it leaves the page alone');
  }

  // ------------------------------------------------------------ sound
  console.log('sound you chose carries over');
  {
    const t = setup();
    const rowA = t.makeRow({ id: 'VA', video: {} });
    const rowB = t.makeRow({ id: 'VB', video: {} });
    const rowC = t.makeRow({ id: 'VC', video: { button: false } });
    const rowD = t.makeRow({ id: 'VD', video: {} });
    const rowH = t.makeRow({ id: 'VH', video: {} });
    [rowA, t.makeRow({ id: 'S1' }), rowB, t.makeRow({ id: 'S2' }), rowC, t.makeRow({ id: 'S3' }), rowD, rowH].forEach((r) => t.feed.appendChild(r));
    await t.settle();
    const A = rowA._video, B = rowB._video, C = rowC._video, D = rowD._video, H = rowH._video;
    t.userScroll(411 - 100);   // A in view
    A._play();
    await sleep(150);
    ok(A.muted, 'nothing chosen yet: Instagram\'s muted start is left alone');

    t.tap(A._btn);                           // you turn A's sound on
    await sleep(60);
    ok(!A.muted && t.win.localStorage.getItem('detox-ig-sound') === '1', 'a tap on A\'s sound button: noted as on, kept');

    A._pause();
    t.userScroll(411 + 2 * 700 - 100);       // B in view, starts muted
    B._play();
    await sleep(500);
    ok(!B.muted, 'B starts playing: its sound goes on');
    ok(B._btn._clicks === 1 && B._btn._state === false, 'through Instagram\'s own button (its icon agrees)');
    ok(t.win.localStorage.getItem('detox-ig-sound') === '1', 'the app\'s own change isn\'t taken for yours');

    B._pause();
    t.userScroll(411 + 4 * 700 - 100);       // C: no sound button
    C._play();
    await sleep(500);
    ok(!C.muted, 'C has no button: the video itself gets its sound');

    // Instagram mutes C again by itself (no tap)
    C.muted = true;
    await sleep(1900);
    ok(!C.muted, 'Instagram mutes it without a tap: put back on');
    ok(t.win.localStorage.getItem('detox-ig-sound') === '1', 'and still noted as on');

    // keeps undoing it: the app stops after three goes
    for (let i = 0; i < 4; i++) { C.muted = true; await sleep(1700); }
    C.muted = true;
    await sleep(1700);
    ok(C.muted, 'Instagram keeps undoing it on C: the app gives up on C');
    ok(/gave up on 1/.test(t.diagnose()), 'diagnostics: "gave up on 1"');

    // you turn the sound off on D
    C._pause();
    t.userScroll(411 + 6 * 700 - 100);
    D._play();
    await sleep(400);
    ok(!D.muted, 'D starts with sound (still on)');
    t.tap(D._btn);
    await sleep(60);
    ok(D.muted && t.win.localStorage.getItem('detox-ig-sound') === '0', 'a tap on D: sound off, noted');

    // a hidden post's video never gets sound; nor does an unmuted video stay unmuted when off
    D._pause();
    rowH.setAttribute('data-detox-hidden', 'item');
    H.muted = false;
    H._play();
    await sleep(400);
    ok(!H.muted, 'a hidden post\'s video is left alone');
    rowH.removeAttribute('data-detox-hidden');
    t.userScroll(411 + 7 * 700 - 100);
    H._play();
    await sleep(500);
    ok(H.muted, 'sound off: a video Instagram started with sound is muted');
    ok(/sound: off \(a tap at/.test(t.diagnose()), 'diagnostics: "sound: off (a tap at …)"');

    // a change Instagram makes right after a tap somewhere else isn't your choice
    const t2 = setup({ storage: '1' });
    const r1 = t2.makeRow({ id: 'W1', video: {} }), r2 = t2.makeRow({ id: 'W2' });
    t2.feed.appendChild(r2); t2.feed.appendChild(r1);
    await t2.settle();
    t2.userScroll(411 + 700 - 150);
    const W = r1._video;
    W._play();
    await sleep(500);
    ok(!W.muted, 'chosen before (stored on): the next page load starts with sound');
    t2.tap(r2.querySelector('article'));     // a tap on another post
    W.muted = true;                          // Instagram mutes W by itself just after
    await sleep(50);
    ok(t2.win.localStorage.getItem('detox-ig-sound') === '1', 'a tap elsewhere, then Instagram mutes: not taken as your choice');
  }

  console.log('Instagram while you\'re on another site');
  {
    const t = setup({ storage: '1' });
    const r = t.makeRow({ id: 'AW', video: {} });
    t.feed.appendChild(t.makeRow({ id: 'AW0' }));
    t.feed.appendChild(r);
    await t.settle();
    const V = r._video;
    V.pause = function () { V._pause(); };
    t.userScroll(411 + 700 - 150);
    V._play();
    await sleep(400);
    ok(!V.paused && !V.muted, 'on Instagram: the video plays with your sound');
    t.win.__detox.leave(false);              // you switch to YouTube
    ok(V.paused, 'switching away pauses it');
    V._play();                               // Instagram's autoplay starts it again in the hidden page
    await sleep(50);
    ok(V.paused, 'Instagram starting it again while you\'re away: paused at once');
    V.muted = true;
    await sleep(1600);
    ok(V.muted, 'and the app doesn\'t give it sound while you\'re away');
    t.win.__detox.cameBack();                // back on Instagram
    V._play();
    await sleep(1600);
    ok(!V.paused && !V.muted, 'back on Instagram: it plays, with your sound again');
    t.win.__detox.leave(false);
    const ev = new t.win.Event('touchstart', { bubbles: true });
    ev.touches = [{ clientX: 10, clientY: 10 }];
    t.win.dispatchEvent(ev);                 // a finger on the page: it's the one on screen
    V._play();
    await sleep(50);
    ok(!V.paused, 'a touch on the page lifts it (never stuck)');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
