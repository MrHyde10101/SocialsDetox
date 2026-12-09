// Build 451: "Translate to English" under YouTube comments in another language, and the app's own
// work on Instagram resting while nothing happens (the frame loop for the post held in place).
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test31.js <detox.js> <filters.json>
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

// ------------------------------------------------------------ YouTube watch page with comments
function comment(text, opts) {
  // YouTube's shape: the comment's text sits inside the button that opens its replies
  const extra = opts && opts.link ? ' <a href="/watch?v=zz&t=10">0:10</a>' : '';
  return '<ytm-comment-renderer><button class="YtmCommentRendererButton">' +
    '<div class="YtmCommentRendererContent"><span class="author">@someone</span>' +
    '<p class="YtmCommentRendererText">' + text + extra + '</p></div></button>' +
    '<div class="YtmCommentRendererDetails"><button class="like">like</button></div></ytm-comment-renderer>';
}

function setupYouTube(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' +
    '<div id="player-container-id"><div id="player" class="html5-video-player"><video></video></div></div>' +
    '<ytm-engagement-panel-section-list-renderer id="panel">' +
    comment('Great video, thanks for sharing') +
    comment('この動画は本当に素晴らしいです', { link: true }) +
    comment('Me encantó este video, muchas gracias') +
    '</ytm-engagement-panel-section-list-renderer></body></html>',
    { url: 'https://m.youtube.com/watch?v=abc123', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  const v = doc.querySelector('video');
  Object.defineProperty(v, 'paused', { get: () => true });
  v.play = () => Promise.resolve();
  v.pause = () => {};
  // the comments panel covers the screen below the player (nothing of the player under a comment)
  const rect = (top, h, left, w) => ({ top, bottom: top + h, left: left || 0, right: (left || 0) + (w || VW), width: w || VW, height: h, x: left || 0, y: top });
  win.Element.prototype.getBoundingClientRect = function () {
    if (this.closest('#player-container-id') || this === v) return rect(48, 221);
    const c = this.closest('ytm-comment-renderer');
    if (c) {
      const i = Array.prototype.indexOf.call(doc.querySelectorAll('ytm-comment-renderer'), c);
      return rect(300 + i * 120, this.classList.contains('detox-tr') ? 20 : 100, 60, 300);
    }
    return rect(0, 0);
  };
  doc.elementFromPoint = (x, y) => {
    if (y >= 48 && y < 269) return v;
    const cs = doc.querySelectorAll('ytm-comment-renderer');
    for (let i = 0; i < cs.length; i++) if (y >= 300 + i * 120 && y < 400 + i * 120) return cs[i].querySelector('.YtmCommentRendererText');
    return doc.body;
  };
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  win.__detoxConfig = { site: 'youtube', rules: opts.filters || FILTERS, prefs: { miniPlayer: true, pip: true, blockAds: false } };
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  // YouTube's own handlers on the button around the text (registered before the app's, like a page script)
  const opened = [];
  doc.querySelectorAll('.YtmCommentRendererButton').forEach((b, i) => {
    b.addEventListener('click', () => opened.push(i));
    b.addEventListener('touchend', () => opened.push('touch' + i));
  });
  win.eval(ENGINE);
  function touch(type, el, x, y) {
    const ev = new win.Event(type, { bubbles: true, cancelable: true });
    const t = { clientX: x, clientY: y, target: el };
    ev.touches = type === 'touchend' || type === 'touchcancel' ? [] : [t];
    ev.changedTouches = [t];
    el.dispatchEvent(ev);
    return ev;
  }
  // a tap as the phone does it: touchstart, touchend, then a click unless the touchend was prevented
  function tap(el, move) {
    touch('touchstart', el, 100, 300);
    const end = touch('touchend', el, 100 + (move || 0), 300 + (move || 0));
    if (!end.defaultPrevented && !move) el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true, clientX: 100, clientY: 300 }));
    return end;
  }
  const texts = () => doc.querySelectorAll('.YtmCommentRendererText');
  const btnOf = (i) => { const n = texts()[i].nextElementSibling; return n && n.classList.contains('detox-tr') ? n : null; };
  return { win, doc, posts, opened, tap, touch, texts, btnOf, last: (type) => posts.filter((m) => m && m.type === type).pop() };
}

// ------------------------------------------------------------ Instagram feed (frame loop)
function setupInstagram() {
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><header id="hdr"></header><main><div id="feed"></div></main></body></html>',
    { url: 'https://www.instagram.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document, feed = doc.getElementById('feed');
  const HEADER = 400;
  let SY = 0, rafs = 0;
  const frames = [];
  const rowH = (r) => (r.hasAttribute('data-detox-hidden') ? 0 : +(r.dataset.h || 700));
  const rows = () => Array.prototype.slice.call(feed.children);
  const padTop = () => parseFloat(feed.style.paddingTop) || 0;
  const pageH = () => HEADER + padTop() + rows().reduce((s, r) => s + rowH(r), 0) + 300;
  const rowTop = (row) => { let y = HEADER + padTop(); for (const r of rows()) { if (r === row) return y; y += rowH(r); } return 0; };
  const rect = (top, h) => ({ top, bottom: top + h, left: 0, right: VW, width: VW, height: h, x: 0, y: top });
  function rectOf(el) {
    if (el === doc.documentElement || el === doc.body) return rect(-SY, pageH());
    const row = el.closest('#feed > *');
    if (!row) return rect(0, 0);
    return rect(rowTop(row) - SY, rowH(row));
  }
  win.Element.prototype.getBoundingClientRect = function () { return rectOf(this); };
  win.Element.prototype.getClientRects = function () { const r = rectOf(this); return r.height ? [r] : []; };
  doc.elementFromPoint = (x, y) => {
    for (const r of rows()) { const b = rectOf(r); if (b.height && y >= b.top && y < b.bottom) return r.querySelector('article') || r; }
    return doc.body;
  };
  Object.defineProperty(doc, 'scrollingElement', { configurable: true, get: () => doc.documentElement });
  Object.defineProperty(doc.documentElement, 'scrollHeight', { configurable: true, get: () => pageH() });
  Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => VH });
  Object.defineProperty(win, 'innerWidth', { configurable: true, get: () => VW });
  Object.defineProperty(win, 'scrollY', { configurable: true, get: () => SY });
  Object.defineProperty(win, 'pageYOffset', { configurable: true, get: () => SY });
  const setScroll = (y) => { const ny = Math.max(0, Math.min(pageH() - VH, Math.round(y))); if (ny !== SY) { SY = ny; setTimeout(() => win.dispatchEvent(new win.Event('scroll')), 0); } };
  win.scrollTo = function (a, b) { const y = a && typeof a === 'object' ? a.top : b; if (y != null) setScroll(+y); };
  win.scrollBy = function (a, b) { const dy = a && typeof a === 'object' ? a.top : b; if (dy != null) setScroll(SY + (+dy)); };
  win.requestAnimationFrame = (f) => { rafs++; frames.push(f); return frames.length; };
  win.cancelAnimationFrame = () => {};
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
  win.HTMLMediaElement.prototype.pause = function () {};
  win.webkit = { messageHandlers: { detox: { postMessage: () => {} } } };
  win.__detoxConfig = { site: 'instagram', rules: FILTERS, prefs: { blockAds: true, followedReels: true } };
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  let n = 0;
  function makeRow(id, h) {
    const row = doc.createElement('div');
    row.dataset.h = String(h || 700);
    const art = doc.createElement('article');
    const a = doc.createElement('a'); a.setAttribute('href', '/p/' + (id || 'P' + (++n)) + '/'); a.textContent = 'post';
    const img = doc.createElement('img');
    art.appendChild(a); art.appendChild(img); row.appendChild(art);
    return row;
  }
  for (let i = 0; i < 10; i++) feed.appendChild(makeRow('A' + i));
  win.eval(ENGINE);
  function frame(k) { for (let i = 0; i < (k || 1); i++) frames.splice(0).forEach((fn) => { try { fn(Date.now()); } catch (e) { console.log('frame error', e); } }); }
  const topOf = (id) => rectOf(doc.querySelector('a[href="/p/' + id + '/"]').closest('article')).top;
  return {
    win, doc, feed, makeRow, frame, topOf, pending: () => frames.length, rafs: () => rafs,
    get scrollY() { return SY; },
    userScroll(y) { SY = y; win.dispatchEvent(new win.Event('scroll')); }
  };
}

(async function main() {
  console.log('YouTube comments: which get the button');
  {
    const t = setupYouTube();
    await sleep(500);
    const ask = t.last('commentLangs');
    ok(ask && ask.items.length === 3, 'the three comments\' texts go to the app (' + (ask && ask.items.length) + ')');
    ok(ask && /素晴らしい/.test(ask.items[1].text) && !/detox/.test(JSON.stringify(ask.items)), 'with their own text');
    ok(t.posts.filter((m) => m && m.type === 'commentLangs').length === 1, 'once (no second scan sends them again)');
    const ids = ask.items.map((x) => x.id);
    t.win.__detox.trOffer({ [ids[0]]: '', [ids[1]]: 'ja', [ids[2]]: 'es' });
    ok(!t.btnOf(0), 'English: no button');
    ok(t.btnOf(1) && t.btnOf(1).textContent === 'Translate to English', 'Japanese: "Translate to English" right under the text');
    ok(t.btnOf(2) && t.btnOf(2).getAttribute('role') === 'button', 'Spanish: a button too');
    await sleep(500);
    ok(t.posts.filter((m) => m && m.type === 'commentLangs').length === 1, 'the app\'s buttons going in don\'t send anything again');

    console.log('a tap translates, in place');
    t.opened.length = 0;
    const end = t.tap(t.btnOf(1));
    const req = t.last('translateComment');
    ok(req && req.id === ids[1] && req.lang === 'ja' && /素晴らしい/.test(req.text), 'the app is asked for the Japanese comment');
    ok(t.btnOf(1).textContent === 'Translating…', 'the button says "Translating…"');
    ok(end.defaultPrevented, 'the touch ends there (no click follows)');
    ok(t.opened.length === 0, 'YouTube\'s button around it never hears of it (no replies opened)');
    t.btnOf(1).dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, cancelable: true }));
    ok(t.opened.length === 0 && t.posts.filter((m) => m && m.type === 'translateComment').length === 1,
      'a stray click right after: not YouTube\'s, and not a second request');
    t.win.__detox.trDone(ids[1], 'This video is really wonderful');
    ok(t.texts()[1].textContent === 'This video is really wonderful', 'the translation shows in place of the text');
    ok(t.btnOf(1).textContent === 'See original', 'the button says "See original"');
    await sleep(500);
    ok(t.posts.filter((m) => m && m.type === 'commentLangs').length === 1, 'the translated text isn\'t taken for a new comment');

    console.log('"See original" and back');
    await sleep(800);
    t.tap(t.btnOf(1));
    ok(/素晴らしい/.test(t.texts()[1].textContent) && t.texts()[1].querySelector('a[href*="t=10"]'), 'YouTube\'s own text is back, its link too');
    ok(t.btnOf(1).textContent === 'Translate to English', 'the button says "Translate to English" again');
    await sleep(800);
    const before = t.posts.filter((m) => m && m.type === 'translateComment').length;
    t.tap(t.btnOf(1));
    ok(t.texts()[1].textContent === 'This video is really wonderful' && t.posts.filter((m) => m && m.type === 'translateComment').length === before,
      'again: the same translation, without asking the app again');
    ok(t.opened.length === 0, 'and YouTube\'s button still never heard of any of it');

    console.log('when it fails');
    await sleep(800);
    t.tap(t.btnOf(2));
    t.win.__detox.trDone(ids[2], null);
    ok(t.btnOf(2).textContent === 'Couldn’t translate · Try again', 'no translation: "Couldn\'t translate · Try again"');
    await sleep(800);
    t.tap(t.btnOf(2));
    ok(t.posts.filter((m) => m && m.type === 'translateComment' && m.id === ids[2]).length === 2, 'a tap tries again');

    console.log('the rest of the comment is still YouTube\'s');
    t.opened.length = 0;
    const txt = t.texts()[0];
    t.touch('touchstart', txt, 100, 300);
    t.touch('touchend', txt, 100, 300);
    txt.dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, cancelable: true }));
    ok(t.opened.length === 2, 'a tap on a comment\'s text opens its replies as before (' + t.opened.join(',') + ')');
    t.opened.length = 0;
    const dragEnd = t.tap(t.btnOf(0) || t.btnOf(2), 30);
    ok(t.opened.length === 0 && dragEnd.defaultPrevented && t.btnOf(2).textContent === 'Translating…',
      'a scroll that starts on the button: no toggle, not YouTube\'s either');

    console.log('YouTube redrawing its comments');
    const b2 = t.btnOf(2);
    b2.remove();
    t.doc.body.appendChild(t.doc.createElement('div'));   // any change to the page
    await sleep(500);
    ok(t.btnOf(2) === b2, 'its button taken away by a redraw: put back under the text');
    t.texts()[0].textContent = 'Un commentaire complètement différent ici';   // the element reused for another comment
    await sleep(500);
    const ask2 = t.last('commentLangs');
    ok(ask2 && ask2.items.length === 1 && /complètement/.test(ask2.items[0].text), 'an element reused for another comment: its new text goes to the app');
    t.doc.querySelectorAll('ytm-comment-renderer')[1].remove();
    t.doc.body.appendChild(t.doc.createElement('div'));
    await sleep(500);
    ok(!t.win.__detox.trDone(ids[1], 'late') || t.win.__detox.trDone(ids[1], 'late') === 'gone', 'a comment YouTube took away is forgotten');
    const d = t.win.__detox.diagnose();
    ok(/comment translation: on, 2 comments and 2 comment texts/.test(d), 'diagnostics: ' + (d.match(/comment translation: .*/) || ['none'])[0]);
  }
  {
    const filters = JSON.parse(JSON.stringify(FILTERS));
    delete filters.youtube.commentTranslate;
    const t = setupYouTube({ filters });
    await sleep(500);
    ok(!t.last('commentLangs') && !t.doc.querySelector('.detox-tr'), 'no "commentTranslate" in the filters: nothing');
    t.win.__detox.update(FILTERS, null);
    await sleep(500);
    ok(t.last('commentLangs'), 'filters that turn it on later: it starts');
  }

  console.log('Instagram: the post held in place, only while something happens');
  {
    const t = setupInstagram();
    await sleep(20);
    t.userScroll(400 + 3 * 700 - 200);   // A3 200 px down the screen
    await sleep(10);
    t.frame(3);
    ok(t.pending() > 0, 'scrolling: frames are being checked');
    await sleep(1650);
    t.frame(); t.frame();
    ok(t.pending() === 0, 'nothing happening for 1.5 s: no more frames asked for');
    await sleep(500);   // (the video bar looks for 2 s after the last thing that happened)
    t.frame();
    const rafs0 = t.rafs();
    await sleep(1300);
    ok(t.rafs() === rafs0, 'and none while it stays quiet (a check a second, no frames, nothing from the video bar)');

    const top0 = t.topOf('A3');
    t.feed.insertBefore(t.makeRow('NEW1', 650), t.feed.children[0]);
    await sleep(10);
    ok(Math.abs(t.topOf('A3') - top0) < 1, 'resting, and Instagram puts a post in above: A3 still stays put (' + t.topOf('A3') + ')');
    ok(t.pending() > 0, 'that woke the frames');
    t.frame(2);
    await sleep(1650);
    t.frame(); t.frame();
    ok(t.pending() === 0, 'asleep again');
    const y1 = t.scrollY;
    t.feed.style.paddingTop = '900px';   // its list's spacer grows (no element added)
    await sleep(10);
    ok(t.pending() > 0, 'a spacer growing (a style change only) wakes them');
    t.frame();
    ok(Math.abs(t.topOf('A3') - top0) < 1 && Math.abs(t.scrollY - y1 - 900) < 1, 'and A3 stays where it was (page moved ' + (t.scrollY - y1) + ')');

    console.log('Instagram while you\'re on another site');
    await sleep(1650);
    t.frame(); t.frame();
    t.win.__detox.leave(false);
    t.userScroll(t.scrollY + 50);
    t.feed.appendChild(t.makeRow('B1'));
    await sleep(20);
    t.frame();
    ok(t.pending() === 0, 'away: no frames, whatever happens on the page');
    t.win.__detox.cameBack();
    ok(t.pending() > 0, 'back: frames again at once');
    const d = t.win.__detox.diagnose();
    ok(/checked in \d+ frames, (awake|resting)/.test(d), 'diagnostics: ' + (d.match(/checked in .*/) || ['none'])[0]);
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
