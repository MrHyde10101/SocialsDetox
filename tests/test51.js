// Build 721 (Yali, Dec 26: Instagram should open muted, stay as you set it until the app is closed
// completely; "Facebook is much worse experience than Instagram. If there are stuff you've learned
// along the way ... please do the same in Facebook"):
//  - the sound choice lasts as long as the app's launch (cfg.launch), on Instagram and Facebook;
//  - Facebook: a hidden post is closed to zero height in Facebook's own list, with the gap above it,
//    stays closed, opens when Facebook puts another post there; whole posts only, never a part of a
//    friend's; "Ad" labels with Facebook's icon letters; the post on screen held in place, back to
//    where you were, double tap to like.
// The Facebook page here is shaped like m.facebook.com's feed (rows with style="height:…px" and
// data-actual-height in [data-pull-to-refresh-action-id], items with data-tracking-duration-id).
// Its layout model: rows are as tall as the height written on them (0 when closed or not displayed);
// other elements have data-r="left,top in the row,width,height".
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test51.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ENGINE = fs.readFileSync(process.argv[2] || 'SocialsDetox/Web/detox.js', 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(process.argv[3] || 'filters/filters.json', 'utf8'));
let failed = 0, passed = 0;
function ok(cond, what) { if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const VW = 393, VH = 760, GLOBE = '\u{F078B}';

function setup(o) {
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + o.body + '</body></html>',
    { url: o.url, runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  let SY = o.scroll || 0, frames = [], scrolls = 0;
  const list = () => doc.getElementById('list');
  const none = (el) => { for (let a = el; a && a.nodeType === 1; a = a.parentElement) if (win.getComputedStyle(a).display === 'none') return true; return false; };
  const rowH = (row) => none(row) || row.hasAttribute('data-detox-shut') ? 0 : parseFloat(row.style.height) || +(row.dataset.h || 0);
  const HEAD = 100;
  function rowTop(row) { let y = HEAD; for (const c of list().children) { if (c === row) break; y += rowH(c); } return y; }
  function rowOf(el) { for (let a = el; a; a = a.parentElement) if (a.parentElement && a.parentElement === list()) return a; return null; }
  function box(el) {
    const row = list() && rowOf(el), R = el.getAttribute && el.getAttribute('data-r');
    if (row) {
      const h = rowH(row), t = rowTop(row) - SY;
      if (!h || none(el)) return [0, t, h ? 0 : VW, 0];
      if (el === row) return [0, t, VW, h];
      if (R) { const r = R.split(',').map(Number); return [r[0], t + r[1], r[2], r[3]]; }
      return el.children.length ? [0, t, VW, h] : [0, t, 0, 0];
    }
    if (R) { const r = R.split(',').map(Number); return [r[0], r[1] - SY, r[2], r[3]]; }
    return [0, -SY, VW, pageH()];
  }
  function pageH() { let y = HEAD; if (list()) for (const c of list().children) y += rowH(c); return Math.max(y, o.tall || 3000); }
  win.Element.prototype.getBoundingClientRect = function () {
    const b = box(this); return { left: b[0], top: b[1], width: b[2], height: b[3], right: b[0] + b[2], bottom: b[1] + b[3], x: b[0], y: b[1] };
  };
  win.Element.prototype.getClientRects = function () { const r = this.getBoundingClientRect(); return r.height ? [r] : []; };
  doc.elementFromPoint = (x, y) => {
    let best = null, area = Infinity;
    doc.body.querySelectorAll('[data-r], #list > *').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width && r.height && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && r.width * r.height <= area) { best = el; area = r.width * r.height; }
    });
    return best || doc.body;
  };
  doc.elementsFromPoint = (x, y) => [doc.elementFromPoint(x, y)];
  Object.defineProperty(doc, 'scrollingElement', { configurable: true, get: () => doc.documentElement });
  Object.defineProperty(doc.documentElement, 'scrollHeight', { configurable: true, get: () => pageH() });
  Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => VH });
  Object.defineProperty(win, 'innerWidth', { configurable: true, get: () => VW });
  Object.defineProperty(win, 'scrollY', { configurable: true, get: () => SY });
  const go = (y) => { y = Math.max(0, y); if (y === SY) return; SY = y; win.dispatchEvent(new win.Event('scroll')); };
  win.scrollTo = (a, b) => go(a && typeof a === 'object' ? a.top : b);
  win.scrollBy = (a, b) => go(SY + (a && typeof a === 'object' ? a.top : b));
  win.addEventListener('scroll', () => { scrolls++; });
  win.requestAnimationFrame = (f) => { frames.push(f); return frames.length; };
  win.cancelAnimationFrame = () => {};
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  win.HTMLMediaElement.prototype.pause = function () {};
  const err = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String((m && m.message) || m))) err.apply(win.console, arguments); };
  doc.querySelectorAll('video').forEach((v) => fake(v));
  function fake(v) {
    let muted = v.dataset.muted !== '0', paused = true;
    Object.defineProperty(v, 'muted', { configurable: true, get: () => muted, set: (x) => { x = !!x; if (x === muted) return; muted = x; setTimeout(() => v.dispatchEvent(new win.Event('volumechange')), 0); } });
    Object.defineProperty(v, 'paused', { configurable: true, get: () => paused });
    Object.defineProperty(v, 'duration', { configurable: true, get: () => 30 });
    v._play = () => { paused = false; v.dispatchEvent(new win.Event('play')); v.dispatchEvent(new win.Event('playing')); };
    v._pause = () => { paused = true; v.dispatchEvent(new win.Event('pause')); };
  }
  if (o.storage) Object.keys(o.storage).forEach((k) => win.localStorage.setItem(k, o.storage[k]));
  const filters = JSON.parse(JSON.stringify(FILTERS));
  if (o.change) o.change(filters);
  const prefs = Object.assign({ blockAds: true, followedReels: true }, o.prefs || {});
  win.__detoxConfig = { site: o.site, rules: filters, prefs, launch: o.launch };
  win.eval(ENGINE);
  const t = {
    win, doc, $: (id) => doc.getElementById(id), fake, filters, prefs,
    scrolls: () => scrolls, y: () => SY, go,
    frame() { const f = frames.splice(0); f.forEach((fn) => { try { fn(Date.now()); } catch (e) { console.log(e); } }); },
    top: (id) => doc.getElementById(id).getBoundingClientRect().top,
    stored: (k) => win.localStorage.getItem(k),
    diag: () => win.__detox.diagnose(),
    rowH: (id) => rowH(doc.getElementById(id)),
    // a finger: touchstart, touchend, and the click iOS sends unless the touchend was prevented
    async tapAt(x, y, ms) {
      const target = doc.elementFromPoint(x, y);
      const T = { identifier: 1, target, clientX: x, clientY: y, screenX: x, screenY: y };
      const ev = (type, touches) => { const e = new win.Event(type, { bubbles: true, cancelable: true }); e.touches = touches; e.targetTouches = touches; e.changedTouches = [T]; target.dispatchEvent(e); return e; };
      ev('touchstart', [T]);
      await sleep(ms || 30);
      const end = ev('touchend', []);
      if (!end.defaultPrevented && target.isConnected) target.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y, view: win }));
      return target;
    },
    async tap(el) { const r = el.getBoundingClientRect(); return t.tapAt(r.left + r.width / 2, r.top + r.height / 2); }
  };
  return t;
}

const ig = (o) => Object.assign({ url: 'https://www.instagram.com/', site: 'instagram',
  body: '<main><article data-r="0,100,393,700"><a href="/friend/" data-r="0,100,200,40">friend</a><a href="/p/AAAAAA/"></a><div data-r="0,150,393,500"><video id="v" data-r="0,150,393,500"></video>' +
    '<button id="snd" aria-label="Toggle audio" data-r="340,600,40,40"><span aria-label="Audio is muted"></span></button></div></article></main>' }, o);

// one row of Facebook's list: a header with a name and a label, a text, media, three buttons
let n = 0;
function row(id, o) {
  o = o || {};
  const h = o.h || 529;
  const hdr = '<div data-r="0,0,393,60"' + (o.nested ? ' data-tracking-duration-id="p' + ++n + '"' : '') + '><img data-r="8,8,40,40"><span data-r="56,10,100,18">' + (o.name || 'Friend ' + id) + '</span>' +
    (o.label ? '<span data-r="160,10,60,18">' + o.label + '</span>' : '') + '<span data-r="56,32,60,16">7h</span></div>';
  const media = o.video ? '<div data-type="video" data-action-id="1" data-r="0,100,393,360"><div class="inline-video-container" data-r="0,100,393,360"><video id="' + id + '-v" data-r="0,100,393,360"></video>' +
      '<div class="inline-video-icon sound sound-off" id="' + id + '-i" data-r="345,412,48,48"></div></div></div>'
    : '<div data-action-id="1" data-r="0,100,393,360"><img id="' + id + '-m" data-r="0,100,393,360"></div>';
  const c = o.liked ? 'rgb(8, 102, 255)' : 'rgb(75, 76, 79)';
  const bar = '<div data-r="0,480,393,43">' +
    '<div id="' + id + '-like" data-action-id="2" data-long-click-action-id="3" data-r="2,481,116,41"><span style="color:' + c + '">\u{F0925} 67</span></div>' +
    '<div id="' + id + '-cmt" data-action-id="4" data-r="122,481,116,41"><span style="color:rgb(75, 76, 79)">\u{F0926} 5</span></div>' +
    '<div id="' + id + '-shr" data-action-id="5" data-r="242,481,116,41"><span style="color:rgb(75, 76, 79)">\u{F0927} 2</span></div></div>';
  return '<div id="' + id + '" data-tracking-duration-id="' + (100 + ++n) + '" data-actual-height="' + h + '" class="m displayed" style="height:' + h + 'px; margin-top:0px">' + hdr +
    '<div data-r="0,64,393,30"><span data-r="8,66,300,20">' + (o.text || 'hello from ' + id) + '</span></div>' + (o.shared || '') + media + bar + '</div>';
}
const gap = (id) => '<div id="' + id + '" data-actual-height="8" class="m bg-s11" style="height:8px"></div>';
const fb = (rows, o) => Object.assign({ url: 'https://m.facebook.com/', site: 'facebook', tall: 0,
  body: '<div id="screen-root"><div data-screen-id="1"><div id="list" data-pull-to-refresh-action-id="9">' + rows + '</div></div></div>' }, o);

(async function () {
  console.log('Instagram opens muted; your choice lasts until the app is closed completely');
  {
    let t = setup(ig({ launch: 'A', storage: { 'detox-ig-sound': '1' } }));   // on, from an earlier launch (and an older build)
    const v = t.$('v');
    v.muted = false; v._play();                      // even if Instagram starts it with sound
    await sleep(600);
    ok(v.muted, 'sound was on in an earlier launch: this one starts muted');
    ok(/sound: off \(muted: the app was just opened\)/.test(t.diag()), 'the diagnostics say why');
    let state = true;
    const btn = t.$('snd');
    btn.addEventListener('click', () => { state = !state; v.muted = state; });
    await sleep(1600);
    state = v.muted;
    await t.tap(btn);
    await sleep(60);
    ok(!v.muted && t.stored('detox-ig-sound') === '1 A', 'a tap on the sound button: on, kept for this launch');
    t.win.__detox.leave(false);                      // to YouTube …
    await sleep(100);
    v._pause();
    t.win.__detox.cameBack();                        // … and back
    v._play();
    await sleep(1300);
    ok(!v.muted, 'to YouTube and back: still on');
    const kept = t.stored('detox-ig-sound');

    t = setup(ig({ launch: 'A', storage: { 'detox-ig-sound': kept } }));       // the page loaded again
    t.$('v')._play();
    await sleep(1300);
    ok(!t.$('v').muted, 'the page loads again in the same launch: still on');

    t = setup(ig({ launch: 'B', storage: { 'detox-ig-sound': kept } }));       // the app closed and opened
    t.$('v')._play();
    await sleep(1300);
    ok(t.$('v').muted, 'the app was closed completely: muted again');
    t = setup(ig({ launch: 'B' }));
    t.$('v')._play();
    await sleep(300);
    ok(t.$('v').muted, 'never chosen anything: muted');
  }

  console.log('Instagram stories: the sound button isn\'t on the video');
  {
    const t = setup(ig({ url: 'https://www.instagram.com/stories/friend/1/', launch: 'A',
      body: '<div><div data-r="0,0,393,60"><div role="button" id="snd" data-r="300,10,40,40"><span aria-label="Toggle audio"></span></div></div><video id="v" data-r="0,80,393,600"></video></div>' }));
    const v = t.$('v');
    v._play();
    await sleep(100);
    t.$('snd').addEventListener('click', (e) => { if (e.isTrusted || true) v.muted = !v.muted; });
    await t.tap(t.$('snd'));
    await sleep(1800);
    ok(!v.muted && t.stored('detox-ig-sound') === '1 A', 'turned on there: it stays on');
  }

  console.log('Facebook: sound the same way, through its icon, never by tapping it');
  {
    const t = setup(fb(row('a', { video: 1 }) + gap('g1') + row('b', { video: 1 }), { launch: 'A' }));
    const a = t.$('a-v'), b = t.$('b-v'), ia = t.$('a-i'), ib = t.$('b-i');
    let clicks = 0, opened = 0;
    ia.addEventListener('click', (e) => { clicks++; e.stopPropagation(); a.muted = !a.muted; ia.classList.toggle('sound-on', !a.muted); ia.classList.toggle('sound-off', a.muted); });
    ib.addEventListener('click', () => { clicks++; });
    t.doc.querySelectorAll('[data-type="video"]').forEach((d) => d.addEventListener('click', () => { opened++; }));
    a._play();
    await sleep(400);
    ok(a.muted, 'starts muted');
    await t.tap(ia);
    await sleep(500);
    ok(!a.muted && clicks === 1 && t.stored('detox-fb-sound') === '1 A', 'a tap on its icon: on (one tap reached Facebook, at once), kept for this launch');
    a._pause();
    t.go(400);
    b._play();
    await sleep(500);
    ok(!b.muted, 'the next video starts with sound');
    ok(ib.classList.contains('sound-on') && !ib.classList.contains('sound-off'), 'its icon agrees');
    ok(clicks === 1 && opened === 0, 'the app tapped nothing of Facebook\'s');
    await t.tap(ib);                                   // this one's icon does nothing by itself
    await sleep(600);
    ok(b.muted && t.stored('detox-fb-sound') === '0 A' && ib.classList.contains('sound-off'), 'a tap on an icon Facebook ignores: the app does it');
    // a video you open with sound keeps it; the feed stays muted
    await t.tapAt(100, t.top('b') + 250);
    b.muted = false;
    await sleep(1600);
    ok(!b.muted && t.stored('detox-fb-sound') === '0 A', 'a video Facebook opens with sound on your tap keeps it, the feed\'s choice stays off');
    const t2 = setup(fb(row('a', { video: 1 }), { launch: 'B', storage: { 'detox-fb-sound': '1 A' } }));
    t2.$('a-v')._play();
    await sleep(1300);
    ok(t2.$('a-v').muted, 'a new launch: muted again');
  }

  console.log('Facebook: a hidden post is closed in Facebook\'s own list');
  {
    const t = setup(fb(row('p1') + gap('g2') + row('p2', { label: 'Follow', name: 'Shrimp Page' }) + gap('g3') + row('p3') + gap('g4') + row('p4', { label: 'Ad ' + GLOBE, name: 'Brand' }) +
      gap('g5') + row('p5', { label: '· Add friend', name: 'Stranger' }) + gap('g6') + row('p6', { shared: '<span data-r="8,300,60,18">Ad</span><span data-r="8,320,60,18">Follow</span>' }) + gap('g7') + row('p7', { nested: 1, label: 'Follow', name: 'Old Page' })));
    const s0 = t.scrolls();
    for (let i = 0; i < 40 && t.scrolls() === s0; i++) await sleep(100);   // (the layout model is slow)
    const p2 = t.$('p2');
    ok(p2.hasAttribute('data-detox-shut') && p2.style.height === '0px' && p2.getAttribute('data-actual-height') === '0', 'a Page you don\'t follow: height 0 written on it');
    ok(t.win.getComputedStyle(p2).display !== 'none' && t.win.getComputedStyle(p2).visibility === 'hidden', 'still in the list (not display:none), nothing to see or tap');
    ok(t.$('g2').style.height === '0px' && t.$('g3').style.height === '8px', 'the gap above it goes with it, the one below stays');
    ok(t.$('p4').hasAttribute('data-detox-shut'), 'an ad labelled "Ad" with an icon letter: closed');
    ok(t.$('p5').hasAttribute('data-detox-shut'), 'a stranger\'s post ("Add friend"): closed');
    ok(!t.$('p6').hasAttribute('data-detox-hidden'), 'the same words further down in a post mean nothing');
    ok(t.$('p7').hasAttribute('data-detox-shut') && !t.$('p7').querySelector('[data-detox-hidden]'), 'a post whose header is an item of its own: the whole post, not just its header');
    ok(!t.$('p1').hasAttribute('data-detox-hidden') && !t.$('p3').hasAttribute('data-detox-hidden'), 'friends\' posts stay');
    ok(t.scrolls() > s0, 'Facebook\'s list is asked to look again');
    // Facebook writes its height again
    p2.style.height = '529px';
    await sleep(30);
    ok(p2.style.height === '0px' && t.rowH('p2') === 0, 'Facebook writes the height again: closed again');
    // more of the same post arrives: stays closed
    p2.querySelector('span').insertAdjacentHTML('afterend', '<span>more</span>');
    await sleep(30);
    ok(p2.hasAttribute('data-detox-shut'), 'more of the same post arrives: still closed');
    // another post in its place
    p2.innerHTML = t.$('p3').innerHTML.replace(/Friend p3/g, 'Dana').replace(/id="p3-/g, 'id="x-');
    await sleep(30);
    ok(!p2.hasAttribute('data-detox-shut') && p2.style.height === '529px' && p2.getAttribute('data-actual-height') === '529' && t.$('g2').style.height === '8px', 'a friend\'s post put in that place: open, at its own height, with its gap');
    p2.innerHTML = t.$('p3').innerHTML.replace(/Friend p3/g, 'Another Page').replace('<span data-r="56,32', '<span data-r="160,10,60,18">Join</span><span data-r="56,32').replace(/id="p3-/g, 'id="y-');
    await sleep(700);
    ok(p2.hasAttribute('data-detox-shut') || p2.hasAttribute('data-detox-veil'), 'a group\'s post put there: goes again');
    ok(/hidden posts: closed in Facebook's list, \d+ now/.test(t.diag()), 'diagnostics: "hidden posts: closed in Facebook\'s list, …"');
    ok(!/STILL TAKING ROOM/.test(t.diag()), 'and none of them takes room');
    ok(/feed list: .*rows/.test(t.diag()) && /like button of the post on screen/.test(t.diag()), 'diagnostics: Facebook\'s markup for the next fix');
    t.win.__detox.unhideAll();
    ok(t.$('p4').style.height === '529px' && t.$('g4').style.height === '8px', 'unhide everything: every height as it was');
  }

  console.log('Facebook: a post shared inside a friend\'s post is judged by the friend\'s header');
  {
    const inner = '<div id="in" data-tracking-duration-id="77" data-r="0,100,393,200"><span data-r="56,115,100,18">Some Page</span><span data-r="160,115,60,18">Follow</span></div>';
    const t = setup(fb(row('s1', { name: 'Dana', shared: inner }) + gap('g1') + row('s2', { label: 'Follow', name: 'Page', shared: inner.replace('id="in"', 'id="in2"') })));
    await sleep(1300);
    ok(!t.$('s1').hasAttribute('data-detox-hidden') && !t.$('in').hasAttribute('data-detox-hidden'), 'a friend shares a Page\'s post: all of it stays');
    ok(t.$('s2').hasAttribute('data-detox-shut'), 'a Page shares another\'s: closed whole');
  }

  console.log('Facebook: a post found out only later, on the screen');
  {
    const t = setup(fb(row('l1') + gap('g1') + row('l2') + gap('g2') + row('l3') + row('l4') + row('l5'), { scroll: 300 }));
    await sleep(2600);
    t.win.dispatchEvent(new t.win.Event('scroll'));   // still moving
    t.$('l2').querySelector('span').insertAdjacentHTML('afterend', '<span data-r="160,10,60,18">Sponsored</span>');
    await sleep(20);
    ok(t.$('l2').hasAttribute('data-detox-veil') && t.$('l2').style.height === '529px', 'made invisible first, nothing moves under your thumb');
    for (let i = 0; i < 20 && !t.$('l2').hasAttribute('data-detox-shut'); i++) await sleep(100);
    ok(t.$('l2').hasAttribute('data-detox-shut') && !t.$('l2').hasAttribute('data-detox-veil'), 'closed once the page is still');
  }

  console.log('Facebook: the post on screen stays put, and you come back to it');
  {
    const t = setup(fb(row('h1') + row('h2') + row('h3') + row('h4') + row('h5'), { scroll: 900 }));
    await sleep(500);
    t.frame(); t.frame();
    const before = t.top('h3');
    t.$('h1').style.height = '700px';                 // a post above grows
    await sleep(20);
    t.frame();
    ok(t.y() === 900 + 171 && t.top('h3') === before, 'a post above grows by 171: the page moves with it (' + t.y() + ')');
    ok(/post held in place: on, 1 times/.test(t.diag()), 'diagnostics: held 1 time');
    await sleep(300);
    t.win.history.pushState({}, '', '/story.php?id=1');
    await sleep(50);
    t.go(0);
    t.win.history.pushState({}, '', '/');
    await sleep(400);
    ok(Math.abs(t.top('h3') - before) <= 2, 'back from a post: the feed is where you left it');
  }

  console.log('Facebook: double tap to like');
  {
    const t = setup(fb(row('d1') + gap('g1') + row('d2', { liked: 1 }) + gap('g2') + row('d3')));
    await sleep(300);
    let photo = 0, like = 0, like2 = 0;
    t.$('d1-m').parentElement.addEventListener('click', () => { photo++; });
    t.$('d1-like').addEventListener('click', () => { like++; });
    t.$('d2-like').addEventListener('click', () => { like2++; });
    await t.tap(t.$('d1-m'));
    ok(photo === 0, 'one tap on a photo waits a moment');
    await sleep(350);
    ok(photo === 1 && like === 0, 'then opens it');
    await t.tap(t.$('d1-m'));
    await sleep(60);
    await t.tap(t.$('d1-m'));
    await sleep(500);
    ok(like === 1 && photo === 1, 'two taps: liked, the photo doesn\'t open');
    t.go(500);
    await t.tapAt(200, t.top('d2') + 250); await sleep(60); await t.tapAt(200, t.top('d2') + 250);
    await sleep(500);
    ok(like2 === 0, 'already liked: never taken back');
    ok(/taps on photos and videos wait 250 ms/.test(t.diag()) && /already liked/.test(t.diag()), 'the diagnostics say so');
  }

  console.log('Facebook: the post limit still counts right; without "closeItems" posts are taken out as before');
  {
    const rows = row('c1') + row('c2', { label: 'Follow', name: 'Page' }) + row('c3') + row('c4') + row('c5');
    const t = setup(fb(rows, { prefs: { fbFeedMax: 2 } }));
    await sleep(900);
    ok(t.rowH('c1') && !t.rowH('c2') && t.rowH('c3') && !t.rowH('c4') && !t.rowH('c5'), 'a limit of 2: the closed post doesn\'t count');
    const t2 = setup(fb(rows, { change: (f) => { delete f.facebook.closeItems; } }));
    await sleep(700);
    ok(t2.win.getComputedStyle(t2.$('c2')).display === 'none' && t2.$('c2').style.height === '529px', 'no "closeItems": display:none');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
