// Build 541: Instagram's comments in a sheet over the feed (the video keeps playing), the sheet
// page's back button, and a tap on a cut caption's text opens it.
// Build 551: a video post's audio link (/reels/audio/…) isn't the post; "more" found further away.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test34.js <detox.js> <filters.json>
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

// a home feed post as Instagram's mobile site draws it: a fixed logo bar (50 px), an article with
// its video, the like/comment/share row, the caption (cut, with "… more") and "View all 3 comments"
function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head><style>span,a{display:inline}#bar{position:fixed}</style></head><body>' +
    '<div id="bar">Instagram</div><main>' +
    '<article id="art"><header><a href="/eretznehederet/">eretznehederet</a></header>' +
    '<div id="media"><video id="v"></video></div>' +
    '<a id="audio" href="/reels/audio/1234567890/">Original audio</a>' +
    '<section><div role="button" id="like"><svg aria-label="Like"></svg></div>' +
    '<div role="button" id="cbtn"><svg id="cicon" aria-label="Comment"><path id="cpath"></path></svg><span id="ccount">3</span></div></section>' +
    '<div id="cap"><div id="name"><a href="/eretznehederet/">eretznehederet</a></div> ' +
    '<span id="txt" class="_ap3a _aaco" dir="auto">בנט מסביר <a id="tag" href="/explore/tags/x/">#x</a>' +
    '<span id="inner"> ו</span>… <span id="more">more</span></span></div>' +
    '<a id="all" href="/p/ABC123/comments/">View all 3 comments</a>' +
    '<a id="time" href="/reel/ABC123/"><time>10 minutes ago</time></a></article>' +
    // a cut caption whose "more" sits a few boxes away, written "…more"
    '<article id="art3"><div><div><div id="cap3"><span id="txt3" class="_ap3a" dir="auto">טקסט ארוך שנחתך</span></div></div>' +
    '<div><div><div role="button" id="more3"><span>…more</span></div></div></div></div></article>' +
    '<article id="art2"><div id="cap2"><span id="txt2" class="_ap3a" dir="auto">כיתוב מלא בלי עוד</span></div>' +
    '<div id="cm2"><span class="_ap3a" dir="auto">תגובה ארוכה</span>… <div role="button" id="more2"><span>more</span></div></div>' +
    '<div role="button" id="cbtn2"><svg aria-label="Comment"></svg></div></article>' +
    '</main></body></html>',
    { url: opts.url || 'https://www.instagram.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  // the page scrolls: rects follow scrollY
  let scrollY = 0;
  Object.defineProperty(win, 'scrollY', { get: () => scrollY, configurable: true });
  Object.defineProperty(win, 'pageYOffset', { get: () => scrollY, configurable: true });
  const scrolls = [];
  win.scrollBy = function (x, y) { if (typeof x === 'object') y = x.top; scrolls.push(y); scrollY += y; };
  win.scrollTo = function (x, y) { if (typeof x === 'object') y = x.top; scrollY = y; };
  const at = { bar: rect(0, 50, 0, VW), v: rect(300, 491, 0, VW), media: rect(300, 491, 0, VW), art: rect(250, 800, 0, VW) };
  win.Element.prototype.getBoundingClientRect = function () {
    if (this.id === 'bar') return at.bar;   // fixed: doesn't scroll
    const r = at[this.id];
    if (!r) return rect(0, 0, 0, 0);
    return rect(r.top - scrollY, r.height, r.left, r.width);
  };
  doc.elementFromPoint = (x, y) => (y < 50 ? doc.getElementById('bar') : doc.body);
  // Instagram's own handlers (registered before the app's, like a page script)
  const ig = [];
  doc.getElementById('cbtn').addEventListener('click', () => ig.push('comment button'));
  doc.getElementById('all').addEventListener('click', (e) => { e.preventDefault(); ig.push('all comments link'); });
  doc.getElementById('more').addEventListener('click', () => ig.push('more'));
  doc.getElementById('tag').addEventListener('click', (e) => { e.preventDefault(); ig.push('tag'); });
  doc.getElementById('like').addEventListener('click', () => ig.push('like'));
  doc.getElementById('more3').addEventListener('click', () => ig.push('more3'));
  doc.getElementById('more2').addEventListener('click', () => ig.push('more2'));
  win.__detoxConfig = Object.assign({ site: 'instagram', rules: opts.filters || FILTERS, prefs: {} }, opts.extra || {});
  win.eval(ENGINE);
  const $ = (id) => doc.getElementById(id);
  function click(el) {
    const ev = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev;
  }
  return { win, doc, $, posts, ig, scrolls, click, opened: () => posts.filter((m) => m && m.type === 'openComments') };
}

(async function main() {
  console.log('Instagram: comments in a sheet');
  {
    const t = setup();
    await sleep(400);
    const ev = t.click(t.$('cpath'));
    const o = t.opened();
    ok(o.length === 1 && o[0].url === 'https://www.instagram.com/p/ABC123/comments/', "the comment icon on a video post: the post's comments, not its audio link (" + (o[0] && o[0].url) + ')');
    ok(ev.defaultPrevented && t.ig.indexOf('comment button') < 0, "… and Instagram's own comments page never opens (the video stays)");
    ok(t.scrolls.length === 1 && t.scrolls[0] === 250, 'the video is scrolled up to just under the top bar (by ' + t.scrolls[0] + ')');
    ok(o[0] && o[0].mediaBottom === 541, '… and the sheet starts where it ends (' + (o[0] && o[0].mediaBottom) + ')');
    t.click(t.$('ccount'));
    ok(t.opened().length === 2, 'the count beside the icon opens them too');
    t.click(t.$('all'));
    ok(t.opened().length === 3 && t.ig.indexOf('all comments link') < 0, '"View all 3 comments" opens the sheet');
    t.click(t.$('like'));
    ok(t.opened().length === 3 && t.ig.indexOf('like') >= 0, 'other buttons left alone (like)');
    t.click(t.$('cbtn2'));
    ok(t.opened().length === 3 && t.ig.length >= 1, 'a post with no link to itself: left to Instagram');
    const d = t.win.__detox.diagnose();
    ok(/comments sheet: on: opened 3 \(last \/p\/ABC123\/comments\/\), comment icons on the page now 2/.test(d), 'diagnostics: ' + (d.match(/comments sheet:[^\n]*/) || [''])[0].slice(0, 110));
    // a story: nothing caught
    t.win.history.pushState({}, '', '/stories/someone/1/');
    await sleep(100);
    t.click(t.$('cpath'));
    ok(t.opened().length === 3, 'on a story page nothing is caught');
  }
  {
    const t = setup({ url: 'https://www.instagram.com/p/ABC123/' });
    await sleep(300);
    t.click(t.$('cpath'));
    ok(t.opened().length === 1 && t.opened()[0].url === 'https://www.instagram.com/p/ABC123/comments/', "on a post's page too");
  }
  {
    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.instagram.commentsSheet;
    const t = setup({ filters: f2 });
    await sleep(300);
    const ev = t.click(t.$('cpath'));
    ok(t.opened().length === 0 && !ev.defaultPrevented && t.ig.indexOf('comment button') >= 0, 'no "commentsSheet" in the filters: Instagram as before');
  }

  console.log("The sheet's own page");
  {
    const t = setup({ url: 'https://www.instagram.com/p/ABC123/comments/', extra: { sheet: true } });
    // the comments page's header: a back link
    const back = t.doc.createElement('a');
    back.href = '/p/ABC123/';
    back.id = 'back';
    back.innerHTML = '<svg aria-label="Back"><path id="bpath"></path></svg>';
    t.doc.body.insertBefore(back, t.doc.body.firstChild);
    // after everyone else: note whether the app took the tap, then keep jsdom from navigating
    let taken = null;
    t.win.addEventListener('click', (e) => { taken = e.defaultPrevented; e.preventDefault(); });
    await sleep(300);
    t.click(t.$('cpath'));
    ok(t.opened().length === 0, 'in the sheet, comment buttons are left to Instagram (no sheet in a sheet)');
    const ev = t.click(t.$('bpath'));
    ok(ev.defaultPrevented && t.posts.some((m) => m && m.type === 'sheetClose'), 'the back button on the first page closes the sheet');
    t.win.history.pushState({}, '', '/someone/');
    await sleep(100);
    const n = t.posts.filter((m) => m && m.type === 'sheetClose').length;
    t.click(t.$('bpath'));
    ok(taken === false && t.posts.filter((m) => m && m.type === 'sheetClose').length === n, '… after going to a profile in the sheet, back goes back there');
    const d = t.win.__detox.diagnose();
    ok(/\[this is the sheet\]/.test(d), 'diagnostics say it is the sheet');
  }

  console.log('A tap on a cut caption');
  {
    const t = setup();
    await sleep(400);
    const ev = t.click(t.$('inner'));
    ok(t.ig.filter((x) => x === 'more').length === 1 && ev.defaultPrevented, 'a tap on the caption text: "more" is tapped for you (once)');
    t.click(t.$('txt'));
    ok(t.ig.filter((x) => x === 'more').length === 2, '… anywhere on the text');
    t.click(t.$('tag'));
    ok(t.ig.indexOf('tag') >= 0 && t.ig.filter((x) => x === 'more').length === 2, 'a #tag in it keeps its own tap');
    t.click(t.$('more'));
    ok(t.ig.filter((x) => x === 'more').length === 3, '"more" itself: once, as before');
    t.click(t.$('txt2'));
    ok(t.ig.filter((x) => x === 'more').length === 3 && t.ig.indexOf('more2') < 0, "a full caption: nothing (another post's \"more\", or a cut comment's under it, isn't used)");
    t.click(t.$('txt3'));
    ok(t.ig.filter((x) => x === 'more3').length === 1, '"…more" a few boxes away from the text: found and tapped');
    const dd = t.win.__detox.diagnose();
    ok(/caption tap: on, opened 3, no "more" found 1; latest: .*no "more" found \(/.test(dd), 'diagnostics: caption tap, with what was around a caption with no "more" (' + (dd.match(/caption tap:[^\n]*/) || [''])[0].slice(0, 140) + ')');
  }
  {
    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.instagram.expandCaption;
    const t = setup({ filters: f2 });
    await sleep(300);
    t.click(t.$('inner'));
    ok(t.ig.indexOf('more') < 0, 'no "expandCaption" in the filters: a tap on the text does nothing, as before');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
