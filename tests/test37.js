// Build 591: (1) a tap on the page above an open comments/share sheet closes it and does nothing
// else; (2) the sheets open on a post's own page too (Instagram's post addresses carry the
// username: /name/p/CODE/, which the "post" page didn't match, and the post there may not be drawn
// in an article).
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test37.js <detox.js> <filters.json>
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

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head><style>span,a{display:inline}#bar{position:fixed}</style></head><body>' +
    opts.body + '</body></html>', { url: opts.url || 'https://www.instagram.com/', runScripts: 'outside-only', pretendToBeVisual: true });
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
    if (this.getAttribute && this.getAttribute('data-r')) {
      const [t, h] = this.getAttribute('data-r').split(',').map(Number);
      return rect(t - scrollY, h, 0, VW);
    }
    const r = at[this.id];
    if (!r) return rect(0, 0, 0, 0);
    return rect(r.top - scrollY, r.height, r.left, r.width);
  };
  // what's under a point: the bar at the top, the video where it is on the screen, else the body
  doc.elementFromPoint = (x, y) => {
    if (y < 50 && doc.getElementById('bar')) return doc.getElementById('bar');
    const v = doc.getElementById('v');
    if (v) { const r = v.getBoundingClientRect(); if (y >= r.top && y <= r.bottom) return v; }
    return doc.body;
  };
  const ig = [];
  if (opts.before) opts.before(win, ig);
  win.__detoxConfig = Object.assign({ site: 'instagram', rules: opts.filters || FILTERS, prefs: {} }, opts.extra || {});
  win.eval(ENGINE);
  const $ = (id) => doc.getElementById(id);
  function click(el, x, y) {
    const ev = new win.MouseEvent('click', { bubbles: true, cancelable: true, clientX: x || 0, clientY: y || 0 });
    (el || doc.body).dispatchEvent(ev);
    return ev;
  }
  function touchEv(type, x, y, el, ended) {
    const ev = new win.Event(type, { bubbles: true, cancelable: true });
    const p = { clientX: x, clientY: y, target: el };
    ev.touches = ended ? [] : [p];
    ev.changedTouches = [p];
    (el || doc.body).dispatchEvent(ev);
    return ev;
  }
  const down = (x, y, el) => touchEv('touchstart', x, y, el);
  const move = (x, y, el) => touchEv('touchmove', x, y, el);
  const up = (x, y, el) => touchEv('touchend', x, y, el, true);
  // a tap as iOS sends it: touchstart, touchend, then a click unless the touchend was prevented
  async function tap(x, y, el, hold) {
    down(x, y, el);
    await sleep(hold || 40);
    const end = up(x, y, el);
    const c = end.defaultPrevented ? null : click(el, x, y);
    return { end, click: c };
  }
  async function scrollTo(y) { scrollY = y; win.dispatchEvent(new win.Event('scroll')); await sleep(60); }
  const of = (type) => posts.filter((m) => m && m.type === type);
  return { win, doc, $, posts, ig, scrolls, click, down, move, up, tap, scrollTo, of };
}

const FEED = '<div id="bar">Instagram</div><main>' +
  '<article id="art"><header><a href="/someone/">someone</a></header>' +
  '<div id="media"><video id="v"></video></div>' +
  '<section><div role="button" id="like"><svg aria-label="Like" data-r="800,24"></svg></div>' +
  '<div role="button" id="cbtn"><svg aria-label="Comment"></svg></div>' +
  '<div role="button" id="sbtn"><svg aria-label="Share"><path id="spath"></path></svg></div></section>' +
  '<a id="time" href="/someone/p/ABC123/"><time>10 minutes ago</time></a></article>' +
  '</main>';
const FEED_AT = { v: rect(300, 491, 0, VW), media: rect(300, 491, 0, VW), art: rect(250, 800, 0, VW) };
// Instagram's own handlers: a tap on the video (sound on/off), the like button, the share button
function igHandlers(win, ig) {
  win.document.addEventListener('DOMContentLoaded', () => {
    const d = win.document;
    if (d.getElementById('v')) d.getElementById('v').addEventListener('click', () => ig.push('video tap'));
    if (d.getElementById('like')) d.getElementById('like').addEventListener('click', () => ig.push('like'));
    if (d.getElementById('cbtn')) d.getElementById('cbtn').addEventListener('click', () => ig.push('instagram comments'));
    if (d.getElementById('sbtn')) d.getElementById('sbtn').addEventListener('click', () => ig.push('instagram share'));
  });
}

(async function main() {
  console.log('A tap above an open sheet closes it');
  {
    const t = setup({ body: FEED, at: FEED_AT, before: igHandlers });
    await sleep(300);
    t.click(t.$('cbtn'));
    ok(t.of('openComments').length === 1, 'the comment button opens the sheet');
    t.win.__detox.csSheet(541);
    await sleep(100);
    // the video is now at 50–541 (scrolled up under the bar)
    const r = await t.tap(200, 300, t.$('v'));
    ok(t.of('closeComments').length === 1, 'a tap on the video above it: the sheet closes');
    ok(r.end.defaultPrevented && t.ig.indexOf('video tap') < 0, '… and the tap does nothing else (no click: the video\'s sound isn\'t toggled)');
    t.click(t.$('v'), 200, 300);
    ok(t.ig.indexOf('video tap') < 0, '… a click arriving anyway right after is swallowed too');
    const d = t.win.__detox.diagnose();
    ok(/closed by scrolling 0 \(under 35% of the post showing\), by a tap outside 1, page "home"/.test(d), 'diagnostics: ' + (d.match(/closed by scrolling[^;]*/) || [''])[0]);
    await sleep(750);
    await t.tap(200, 300, t.$('v'));
    await sleep(350);   // (since 631 a tap on a video waits to see whether a second one follows)
    ok(t.ig.indexOf('video tap') >= 0 && t.of('closeComments').length === 1, 'with no sheet open, a tap on the video is Instagram\'s again');
  }
  {
    const t = setup({ body: FEED, at: FEED_AT, before: igHandlers });
    await sleep(300);
    t.click(t.$('cbtn'));
    t.win.__detox.csSheet(541);
    await sleep(450);
    // a drag: the feed scrolls, the sheet stays (closing by scrolling is csPast's, 35%)
    t.down(200, 300, t.$('v'));
    t.move(200, 280, t.$('v'));
    t.move(200, 250, t.$('v'));
    const e1 = t.up(200, 250, t.$('v'));
    ok(t.of('closeComments').length === 0 && !e1.defaultPrevented, 'a drag on the feed: not a tap, the sheet stays');
    // a long press (a held profile picture opens at 450 ms)
    await t.tap(200, 300, t.$('v'), 480);
    ok(t.of('closeComments').length === 0, 'a finger held 480 ms: not a tap, the sheet stays');
    // two fingers
    const ev = new t.win.Event('touchstart', { bubbles: true, cancelable: true });
    ev.touches = [{ clientX: 100, clientY: 300 }, { clientX: 250, clientY: 300 }];
    ev.changedTouches = ev.touches;
    t.$('v').dispatchEvent(ev);
    t.up(100, 300, t.$('v'));
    ok(t.of('closeComments').length === 0, 'two fingers: not a tap');
    // the page scrolled during the touch (a tap that stops a fling counts only if nothing moved)
    t.down(200, 300, t.$('v'));
    await t.scrollTo(30);
    t.up(200, 300, t.$('v'));
    ok(t.of('closeComments').length === 0, 'the page moved under the finger: not a tap');
  }
  {
    // the finger that opens the sheet doesn't close it
    const t = setup({ body: FEED, at: FEED_AT, before: igHandlers });
    await sleep(300);
    t.down(200, 600, t.$('cbtn'));
    t.click(t.$('cbtn'));
    const e = t.up(200, 600, t.$('cbtn'));
    ok(t.of('openComments').length === 1 && t.of('closeComments').length === 0 && !e.defaultPrevented, 'a touch that began before the sheet opened: the sheet stays');
  }
  {
    const f2 = clone(FILTERS);
    f2.instagram.commentsSheet.tapOutside = false;
    const t = setup({ body: FEED, at: FEED_AT, filters: f2, before: igHandlers });
    await sleep(300);
    t.click(t.$('cbtn'));
    await sleep(50);
    await t.tap(200, 300, t.$('v'));
    await sleep(350);   // (since 631 a tap on a video waits to see whether a second one follows)
    ok(t.of('closeComments').length === 0 && t.ig.indexOf('video tap') >= 0, '"tapOutside": false: the tap is the page\'s, the sheet stays');
  }
  {
    // the share sheet closes the same way
    const t = setup({ body: FEED, at: FEED_AT, before: igHandlers });
    await sleep(300);
    t.click(t.$('spath'));
    const o = t.of('openComments');
    ok(o.length === 1 && o[0].kind === 'share', 'the share button opens the share sheet');
    await sleep(50);
    await t.tap(150, 20, t.$('bar'));
    ok(t.of('closeComments').length === 1, 'a tap on the top bar: the share sheet closes');
  }
  {
    // the closing tap and one right after on the photo don't make a double-tap like
    const t = setup({ body: FEED, at: FEED_AT, before: igHandlers });
    await sleep(300);
    await t.tap(200, 500, t.$('v'));
    await sleep(60);
    await t.tap(200, 500, t.$('v'));
    await sleep(400);
    ok(t.ig.filter((x) => x === 'like').length === 1, 'no sheet: a double tap on the video likes the post (as before)');
    await sleep(500);
    t.click(t.$('cbtn'));
    t.win.__detox.csSheet(541);
    await sleep(60);
    await t.tap(200, 300, t.$('v'));
    await sleep(60);
    await t.tap(200, 300, t.$('v'));
    await sleep(400);
    ok(t.of('closeComments').length === 1 && t.ig.filter((x) => x === 'like').length === 1, 'the tap that closed the sheet and one right after: no like');
  }

  console.log('The sheets on a post\'s own page');
  {
    const pages = FILTERS.instagram.pages.map((p) => [p.name, new RegExp(p.match)]);
    const pg = (path) => (pages.find((p) => p[1].test(path)) || ['other'])[0];
    ok(pg('/natgeo/p/ABC123/') === 'post' && pg('/p/ABC123/') === 'post' && pg('/natgeo/reel/ABC123/') === 'reel', 'the filters: /name/p/CODE/ is a post page, /name/reel/CODE/ a reel page');
    ok(pg('/natgeo/') === 'other' && pg('/natgeo/reels/') === 'other' && pg('/reels/') === 'reels' && pg('/stories/natgeo/1/') === 'stories' && pg('/direct/t/1/') === 'direct',
      '… a profile, its reels tab, the reels page, stories and messages stay what they were');
  }
  {
    // v31's pages: the post page opened from the feed wasn't a "post" page (the cause)
    const f2 = clone(FILTERS);
    f2.instagram.pages.find((p) => p.name === 'post').match = '^/p/';
    const t = setup({ body: FEED, at: FEED_AT, filters: f2, url: 'https://www.instagram.com/someone/p/ABC123/', before: igHandlers });
    await sleep(300);
    t.click(t.$('cbtn'));
    const d = t.win.__detox.diagnose();
    ok(t.of('openComments').length === 0 && t.ig.indexOf('instagram comments') >= 0 && /comment button on page "other" \(\/someone\/p\/ABC123\/\): left to Instagram/.test(d),
      'with v31\'s "post" page (^/p/), /someone/p/ABC123/ was "other": Instagram\'s own comments page (and the diagnostics now say so)');
  }
  {
    const t = setup({ body: FEED, at: FEED_AT, url: 'https://www.instagram.com/someone/p/ABC123/', before: igHandlers });
    await sleep(300);
    t.click(t.$('cbtn'));
    const o = t.of('openComments');
    ok(o.length === 1 && o[0].url === 'https://www.instagram.com/p/ABC123/comments/' && t.ig.indexOf('instagram comments') < 0, 'now on /someone/p/ABC123/: the comments sheet (' + (o[0] && o[0].url) + ')');
    await sleep(50);
    await t.tap(200, 300, t.$('v'));
    ok(t.of('closeComments').length === 1, '… and a tap above closes it there too');
    await sleep(750);
    t.click(t.$('spath'));
    const s = t.of('openComments');
    ok(s.length === 2 && s[1].kind === 'share' && s[1].url === 'https://www.instagram.com/p/ABC123/', '… the share sheet opens there too');
  }
  {
    // a post page that doesn't draw the post in an article
    const POST = '<div id="bar">Post</div><main><div id="post"><div><a href="/someone/">someone</a></div>' +
      '<div id="media"><video id="v"></video></div>' +
      '<section><div role="button" id="like"><svg aria-label="Like"></svg></div>' +
      '<div role="button" id="cbtn"><svg aria-label="Comment"></svg></div>' +
      '<div role="button" id="sbtn"><svg aria-label="Share"><path id="spath"></path></svg></div></section></div></main>';
    const t = setup({ body: POST, at: FEED_AT, url: 'https://www.instagram.com/someone/p/ABC123/', before: igHandlers });
    await sleep(300);
    t.click(t.$('cbtn'));
    const o = t.of('openComments');
    ok(o.length === 1 && o[0].url === 'https://www.instagram.com/p/ABC123/comments/', 'no article on the page: the comments sheet opens');
    ok(t.scrolls[0] === 250 && o[0].mediaBottom === 541, '… the video goes up under the top bar, the sheet starts where it ends (' + (o[0] && o[0].mediaBottom) + ')');
    t.win.__detox.csSheet(541);
    await sleep(450);
    t.down(200, 300, t.$('v'));
    t.move(200, 260, t.$('v'));
    t.up(200, 260, t.$('v'));
    await t.scrollTo(250 + 40);
    ok(t.of('closeComments').length === 0, '… a small scroll: it stays (the post is found without an article)');
    await t.scrollTo(250 + 400);
    const d = t.win.__detox.diagnose();
    ok(t.of('closeComments').length === 1 && /closed: scrolled past the post/.test(d), '… scrolled past the post: it closes');
    await t.scrollTo(0);
    await sleep(50);
    t.click(t.$('spath'));
    const s = t.of('openComments');
    ok(s.length === 2 && s[1].kind === 'share' && s[1].url === 'https://www.instagram.com/p/ABC123/', 'no article: the share sheet opens too');
  }
  {
    // a profile page: left to Instagram
    const t = setup({ body: FEED, at: FEED_AT, url: 'https://www.instagram.com/someone/', before: igHandlers });
    await sleep(300);
    t.click(t.$('cbtn'));
    ok(t.of('openComments').length === 0 && t.ig.indexOf('instagram comments') >= 0, 'a profile page ("other"): Instagram\'s own comments, as before');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
