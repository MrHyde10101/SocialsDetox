// Build 471: what Facebook keeps under its feed box (a grey strip, room at the bottom of its
// screen) goes too once the feed has ended, things it adds there later are hidden before they're
// drawn, and the notice never sits under anything of Facebook's (Yali's 22:14 screenshot).
// Build 461: at most n posts on Facebook's home feed (Settings → Facebook → "Home: at most",
// prefs.fbFeedMax; filters "feedLimit"). A page shaped like m.facebook.com's home: the feed box
// [data-pull-to-refresh-action-id] holding items with data-tracking-duration-id (the composer,
// the stories strip, posts, separators, Facebook's loader). Its own block layout model: every
// box is as tall as its data-h or its children, hidden ones (display:none, by attribute or by
// the engine's style sheet) take no room; the app's notice is absolute on <body>.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test32.js <detox.js> <filters.json>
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
const VW = 390, VH = 760, NOTICE_H = 260;

let uid = 0;
const post = (h, extra) => `<div data-tracking-duration-id="t${++uid}" class="post" data-h="${h || 400}">${extra || 'a friend posted'}</div><div class="sep" data-h="8"></div>`;
const composer = () => `<div data-tracking-duration-id="t${++uid}" class="composer" data-h="70">What's on your mind?</div>`;
const stories = () => `<div data-tracking-duration-id="t${++uid}" class="stories"><div class="hs" style="overflow-x:auto" data-h="200">stories</div><div data-h="20"></div></div>`;
const loader = () => `<div class="loader" data-h="60">loading</div>`;

function setup(opts) {
  opts = opts || {};
  // the home screen keeps 30 px of room at its bottom; after the feed box, a grey strip (Facebook's
  // loader, 67 px), a fixed layer (sheets) and a hidden thing; an earlier screen, hidden, next to it
  const band = opts.band === undefined ? '<div class="band" data-h="67">loading</div>' : opts.band;
  const body = `<style>.scr{padding-bottom:30px}</style><div id="screen-root"><div data-screen-id="1" class="scr"><div id="top" data-h="56">facebook</div>` +
    `<div id="wrap"><div id="box" data-pull-to-refresh-action-id="9">${opts.feed || ''}</div>${band}</div>` +
    `<div class="layer" style="position:fixed;bottom:0" data-h="50">sheet</div><div class="ghost" style="display:none" data-h="300">hidden</div></div>` +
    `<div data-screen-id="0" class="old" style="display:none" data-h="900">an earlier screen</div></div>`;
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + body + '</body></html>',
    { url: opts.url || 'https://m.facebook.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  let SY = 0;
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.requestAnimationFrame = () => 0;
  win.scrollTo = () => {};   // jsdom has none; the engine wraps whatever is there
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };

  function gone(el) {
    for (let a = el; a && a.nodeType === 1; a = a.parentElement) {
      if (a.hasAttribute('data-detox-shut') && win.getComputedStyle(a).height === '0px') return true;   // closed in Facebook's list (since 721)
      if (a.style && a.style.display === 'none') return true;
      if (win.getComputedStyle(a).display === 'none') return true;
    }
    return false;
  }
  const flowKids = (el) => Array.prototype.filter.call(el.children, (c) => !/^(SCRIPT|STYLE)$/.test(c.tagName) && !/^(absolute|fixed)$/.test(win.getComputedStyle(c).position));
  function height(el) {
    if (gone(el)) return 0;
    if (el.id === 'detox-fb-end') return NOTICE_H;
    if (el.dataset && el.dataset.h) return +el.dataset.h;
    return flowKids(el).reduce((s, c) => s + height(c), 0) + (parseFloat(win.getComputedStyle(el).paddingBottom) || 0);
  }
  function pageTop(el) {
    if (el === doc.body || el === doc.documentElement) return 0;
    if (win.getComputedStyle(el).position === 'absolute') return parseFloat(el.style.top) || 0;
    const p = el.parentElement;
    let y = pageTop(p);
    for (const c of flowKids(p)) { if (c === el) break; y += height(c); }
    return y;
  }
  function pageH() {
    let h = height(doc.body);
    const n = doc.getElementById('detox-fb-end');
    if (n && !gone(n)) h = Math.max(h, pageTop(n) + NOTICE_H);
    return h;
  }
  const rect = (top, h) => ({ top, bottom: top + h, left: 0, right: VW, width: h ? VW : 0, height: h, x: 0, y: top });
  win.Element.prototype.getBoundingClientRect = function () {
    if (gone(this)) return rect(0, 0);
    return rect(pageTop(this) - SY, height(this));
  };
  win.Element.prototype.getClientRects = function () { const r = this.getBoundingClientRect(); return r.height ? [r] : []; };
  Object.defineProperty(win.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return gone(this) ? 0 : VW; } });
  Object.defineProperty(win.HTMLElement.prototype, 'scrollWidth', { configurable: true, get() { return gone(this) ? 0 : (this.classList.contains('hs') ? 1600 : VW); } });
  doc.elementFromPoint = () => doc.body;
  Object.defineProperty(doc, 'scrollingElement', { configurable: true, get: () => doc.documentElement });
  Object.defineProperty(doc.documentElement, 'scrollHeight', { configurable: true, get: () => pageH() });
  Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => VH });
  Object.defineProperty(win, 'innerWidth', { configurable: true, get: () => VW });
  Object.defineProperty(win, 'scrollY', { configurable: true, get: () => SY });

  const filters = opts.filters || FILTERS;
  const prefs = Object.assign({ blockAds: true, edgeToEdge: true }, opts.prefs || {});
  win.__detoxConfig = { site: 'facebook', rules: filters, prefs: prefs };
  win.eval(ENGINE);
  const box = doc.getElementById('box');
  const t = {
    win, doc, box,
    add(html) { box.insertAdjacentHTML('beforeend', html); },
    posts: () => Array.from(box.querySelectorAll(':scope > .post')),
    shows: (el) => !gone(el),
    shown: () => Array.from(box.querySelectorAll(':scope > .post')).filter((p) => !gone(p)),
    notice: () => doc.getElementById('detox-fb-end'),
    noticeTop: () => { const n = doc.getElementById('detox-fb-end'); return n ? pageTop(n) : null; },
    bottomOf: (el) => pageTop(el) + height(el),
    scrollTo(y) { SY = y; win.dispatchEvent(new win.Event('scroll')); },
    diag: () => win.__detox.diagnose(),
    update(p) { Object.assign(prefs, p); win.__detox.update(filters, prefs); },
    pageH
  };
  return t;
}

(async function () {
  console.log('a limit of 3: the composer and stories don\'t count, a suggested post doesn\'t either');
  {
    const t = setup({ prefs: { fbFeedMax: 3 }, feed: composer() + stories() + post() + post() + post(400, '<span>Suggested for you</span>') + post() + post() + post() + loader() });
    await sleep(700);
    const posts = t.posts();
    ok(t.shows(posts[0]) && t.shows(posts[1]) && t.shows(posts[3]), 'posts 1, 2 and 4 show (3 is suggested)');
    ok(!t.shows(posts[2]), 'the suggested post is hidden by the app');
    ok(!t.shows(posts[4]) && !t.shows(posts[5]), 'the posts after the third one you see are hidden');
    ok(t.shows(t.box.querySelector('.composer')) && t.shows(t.box.querySelector('.stories')), 'the composer and stories stay');
    ok(!t.shows(t.box.querySelector('.loader')), 'Facebook\'s loader after them is hidden');
    const seps = Array.from(t.box.querySelectorAll('.sep'));
    ok(t.shows(seps[0]) && !t.shows(seps[4]), 'separators before the end stay, after it go');
    const n = t.notice();
    ok(n && n.parentNode === t.doc.body, 'the end notice is on <body>, outside Facebook\'s page');
    ok(n && /You're all caught up/.test(n.textContent) && /That's the 3 posts you chose\./.test(n.textContent), 'it says so: "That\'s the 3 posts you chose." (' + (n && n.textContent) + ')');
    ok(n && Math.abs(t.noticeTop() - t.bottomOf(posts[3])) < 1, 'it sits right under the last post (' + t.noticeTop() + ' / ' + t.bottomOf(posts[3]) + ')');
    ok(n && n.style.position === 'absolute' && n.style.pointerEvents === 'none' && n.style.zIndex === '-1', 'out of the flow, under everything of Facebook\'s, touches go through');
    ok(t.pageH() === t.noticeTop() + NOTICE_H, 'the page ends with the notice');
    ok(!t.shows(t.doc.querySelector('.band')), 'Facebook\'s grey strip after the feed box is hidden');
    ok(t.win.getComputedStyle(t.doc.querySelector('.scr')).paddingBottom === '0px', 'the room at the bottom of its screen is taken out');
    ok(!t.doc.querySelector('.layer').hasAttribute('data-detox-flcut') && !t.doc.querySelector('.ghost').hasAttribute('data-detox-flcut') &&
      !t.doc.querySelector('.old').hasAttribute('data-detox-flcut') && !t.doc.querySelector('.old').hasAttribute('data-detox-flpad'),
      'never a fixed layer, a hidden thing, nor an earlier screen');
    const d = t.diag();
    ok(/Facebook's page ends there/.test(d) && !/under the last post: div\.band/.test(d), 'diagnostics: Facebook\'s page ends at the last post, the strip isn\'t there');
    ok(/post limit: at most 3: 8 items in the feed, 3 posts counted, 3 not counted; limit reached, 2 items after the last post hidden/.test(d),
      'diagnostics: ' + (d.match(/post limit: .*/) || [''])[0]);
    ok(/0 small, 70 px/.test(d) && /1 carousel, 220 px/.test(d) && /4 hidden by the app/.test(d) && /5 post 3, 400 px \(last shown\)/.test(d) &&
      /6 post 4 \(past the limit\), 0 px/.test(d), 'and what each item counted as');

    // Facebook adds more as the loader would: hidden at once by the style sheet, nothing to wait for
    t.add(post() + post());
    const fresh = t.posts().slice(-2);
    ok(!t.shows(fresh[0]) && !t.shows(fresh[1]), 'posts Facebook adds after the end are hidden the moment they come');
    t.doc.getElementById('wrap').insertAdjacentHTML('beforeend', '<div class="band2" data-h="80">loading again</div>');
    t.box.insertAdjacentHTML('beforeend', '<div class="spin" data-h="40">spinner</div>');
    await sleep(0);
    ok(!t.shows(t.doc.querySelector('.band2')) && !t.shows(t.box.querySelector('.spin')), 'so are a new loader after the feed box and one inside it, before any scan');
    await sleep(500);
    ok(Math.abs(t.noticeTop() - t.bottomOf(posts[3])) < 1, 'the notice stays under the last post');

    // a shared post inside a post you see is never hidden
    posts[3].insertAdjacentHTML('beforeend', '<div data-tracking-duration-id="inner" class="inner" data-h="150">shared</div>');
    posts[3].removeAttribute('data-h');
    await sleep(500);
    ok(t.shows(posts[3].querySelector('.inner')), 'a post shared inside one you see still shows');
    ok(Math.abs(t.noticeTop() - t.bottomOf(posts[3])) < 1, 'the notice follows the post as it changes size (' + t.noticeTop() + ' / ' + t.bottomOf(posts[3]) + ')');

    // the app hides a post you already saw (a "Sponsored" label loads late): the next one comes in
    posts[1].insertAdjacentHTML('beforeend', '<span>Sponsored</span>');
    posts[1].setAttribute('data-h', '400');
    await sleep(1600);
    ok(!t.shows(posts[1]), 'a post found to be sponsored later is hidden');
    ok(t.shows(posts[4]) && !t.shows(posts[5]), 'and the next post takes its place in your 3');
    ok(Math.abs(t.noticeTop() - t.bottomOf(posts[4])) < 1, 'the notice moves under it');
  }

  console.log('something under the feed that can\'t be hidden: the notice goes under it');
  {
    const t = setup({ prefs: { fbFeedMax: 2 }, band: '<div class="band" data-h="67"><div style="position:sticky;top:0" data-h="10">bar</div></div>', feed: post() + post() + post() });
    await sleep(700);
    const posts = t.posts();
    ok(t.shows(t.doc.querySelector('.band')), 'a strip holding a sticky bar is left alone');
    ok(Math.abs(t.noticeTop() - t.bottomOf(t.doc.querySelector('.band'))) < 1, 'the notice sits under it, not under the strip (' + t.noticeTop() + ' / ' + t.bottomOf(posts[1]) + ')');
    ok(/Facebook's page 67 px further/.test(t.diag()), 'diagnostics give the gap');
    ok(/under the last post: div\.band 0\.\.67 px/.test(t.diag()), 'and name what\'s there: ' + (t.diag().match(/under the last post: .*/) || [''])[0]);
  }

  console.log('Facebook: scroll anchoring off, who scrolls the page is logged');
  {
    const t = setup({ prefs: { fbFeedMax: 0 }, feed: post() + post() });
    await sleep(500);
    const css = Array.from(t.doc.querySelectorAll('style')).map((x) => x.textContent).join('\n');
    ok(/overflow-anchor:none!important/.test(css), 'overflow-anchor:none on the page (filters v26)');
    t.win.scrollTo(0, 900);
    ok(/scroll anchoring: off/.test(t.diag()) && /script scrolls \(latest\):\n  \S+ page scrollTo 0 -> 900/.test(t.diag()), 'diagnostics: anchoring off, Facebook\'s own scroll logged');
  }

  console.log('fewer posts than the limit: nothing changes');
  {
    const t = setup({ prefs: { fbFeedMax: 20 }, feed: composer() + post() + post() + post() + loader() });
    await sleep(700);
    ok(t.posts().every((p) => t.shows(p)) && t.shows(t.box.querySelector('.loader')), 'every post and the loader show');
    ok(!t.notice() && !t.box.hasAttribute('data-detox-flend'), 'no end, no hiding');
    ok(/post limit: at most 20: 4 items in the feed, 3 posts counted, 1 not counted; limit not reached yet/.test(t.diag()), 'diagnostics say so');
  }

  console.log('no limit, or no "feedLimit" in the filters: off');
  {
    const t = setup({ prefs: { fbFeedMax: 0 }, feed: post() + post() + post() + loader() });
    await sleep(600);
    ok(t.posts().every((p) => t.shows(p)) && !t.notice() && !t.box.hasAttribute('data-detox-flbox'), 'no limit: nothing touched');
    ok(/post limit: no limit/.test(t.diag()), 'diagnostics: no limit');
    const f = JSON.parse(JSON.stringify(FILTERS));
    delete f.facebook.feedLimit;
    const u = setup({ filters: f, prefs: { fbFeedMax: 2 }, feed: post() + post() + post() + loader() });
    await sleep(600);
    ok(u.posts().every((p) => u.shows(p)) && !u.notice(), 'older filters (no feedLimit): nothing touched');
    ok(/post limit: off \(not in the filters\)/.test(u.diag()), 'diagnostics: off');
  }

  console.log('changing the setting');
  {
    const t = setup({ prefs: { fbFeedMax: 2 }, feed: post() + post() + post() + post() + post() + loader() });
    await sleep(700);
    ok(t.shown().length === 2 && t.notice(), '2 posts, then the end');
    t.update({ fbFeedMax: 4 });
    await sleep(700);
    ok(t.shown().length === 4 && /That's the 4 posts you chose\./.test(t.notice().textContent), 'raised to 4: two more show, the notice says 4');
    ok(Math.abs(t.noticeTop() - t.bottomOf(t.posts()[3])) < 1, 'and sits under the fourth');
    t.update({ fbFeedMax: 0 });
    await sleep(700);
    ok(t.shown().length === 5 && t.shows(t.box.querySelector('.loader')) && !t.notice(), 'no limit: everything back, the loader too, no notice');
    ok(!t.doc.querySelector('[data-detox-fl], [data-detox-flcut], [data-detox-flend], [data-detox-flbox], [data-detox-flpad]'), 'and none of the limit\'s marks left');
    ok(t.shows(t.doc.querySelector('.band')) && t.win.getComputedStyle(t.doc.querySelector('.scr')).paddingBottom === '30px', 'Facebook\'s strip and room back too');
  }

  console.log('pull to refresh: counted again from the top');
  {
    const t = setup({ prefs: { fbFeedMax: 2 }, feed: post() + post() + post() + loader() });
    await sleep(700);
    ok(t.shown().length === 2, '2 posts');
    t.box.innerHTML = composer() + post() + post() + post() + post() + loader();
    await sleep(700);
    const posts = t.posts();
    ok(t.shows(posts[0]) && t.shows(posts[1]) && !t.shows(posts[2]), 'the new feed shows its first 2 posts');
    ok(Math.abs(t.noticeTop() - t.bottomOf(posts[1])) < 1, 'the notice under the second of them');
    ok(/feed refreshed: counting again/.test(t.diag()), 'logged');
  }

  console.log('a post taken off the page above still counts, unless it comes back');
  {
    const t = setup({ prefs: { fbFeedMax: 3 }, feed: post() + post() + post() + post() + post() });
    await sleep(700);
    let posts = t.posts();
    ok(t.shown().length === 3, '3 posts');
    const first = posts[0], id = first.getAttribute('data-tracking-duration-id');
    first.nextElementSibling.remove();
    first.remove();
    await sleep(700);
    ok(t.shows(posts[1]) && t.shows(posts[2]) && !t.shows(posts[3]), 'Facebook takes the first post away: still posts 2 and 3, the 4th stays hidden');
    t.box.insertAdjacentHTML('afterbegin', `<div data-tracking-duration-id="${id}" class="post" data-h="400">again</div>`);
    await sleep(700);
    posts = t.posts();
    ok(t.shows(posts[0]) && t.shows(posts[2]) && !t.shows(posts[3]), 'drawn again (same id): counted once, the end where it was');
  }

  console.log('another screen');
  {
    const t = setup({ prefs: { fbFeedMax: 2 }, feed: post() + post() + post() });
    await sleep(700);
    ok(t.notice() && t.shows(t.notice()), 'the notice on home');
    t.win.history.pushState({}, '', '/groups/123/');
    await sleep(1100);
    ok(!t.shows(t.notice()), 'hidden on another page');
    ok(!t.shows(t.posts()[2]), 'home\'s feed left as it was');
    t.win.history.pushState({}, '', '/');
    await sleep(1100);
    ok(t.shows(t.notice()), 'back home: shows again');
    t.doc.querySelector('[data-screen-id]').style.display = 'none';
    await sleep(1200);
    ok(!t.shows(t.notice()), 'home\'s screen hidden (another one drawn over it): the notice goes too');
  }

  console.log('not on home (a group\'s feed): nothing');
  {
    const t = setup({ url: 'https://m.facebook.com/groups/123/', prefs: { fbFeedMax: 2 }, feed: post() + post() + post() + post() });
    await sleep(700);
    ok(t.posts().every((p) => t.shows(p)) && !t.notice(), 'a group\'s feed is left alone');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
