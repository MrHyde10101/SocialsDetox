// Build 581: a post's share button opens Instagram's share window in the same sheet as the
// comments (the video stays above it). The feed catches the tap; the sheet's page (the post's own
// page) taps its share button by itself and shows only the share window.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test36.js <detox.js> <filters.json>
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
      return rect(t, h, 0, VW);
    }
    const r = at[this.id];
    if (!r) return rect(0, 0, 0, 0);
    return rect(r.top - scrollY, r.height, r.left, r.width);
  };
  doc.elementFromPoint = (x, y) => (y < 50 && doc.getElementById('bar') ? doc.getElementById('bar') : doc.body);
  const ig = [];
  if (opts.before) opts.before(win, ig);
  win.__detoxConfig = Object.assign({ site: 'instagram', rules: opts.filters || FILTERS, prefs: {} }, opts.extra || {});
  win.eval(ENGINE);
  const $ = (id) => doc.getElementById(id);
  function click(el) {
    const ev = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev;
  }
  function touch() {
    const ev = new win.Event('touchstart', { bubbles: true });
    ev.touches = [{ clientX: 200, clientY: 200 }];
    ev.changedTouches = ev.touches;
    doc.body.dispatchEvent(ev);
  }
  async function scrollTo(y) { scrollY = y; win.dispatchEvent(new win.Event('scroll')); await sleep(60); }
  const of = (type) => posts.filter((m) => m && m.type === type);
  return { win, doc, $, posts, ig, scrolls, click, touch, scrollTo, of };
}

const FEED = '<div id="bar">Instagram</div><main>' +
  '<article id="art"><header><a href="/someone/">someone</a></header>' +
  '<div id="media"><video id="v"></video></div>' +
  '<section><div role="button" id="like"><svg aria-label="Like"></svg></div>' +
  '<div role="button" id="cbtn"><svg aria-label="Comment"></svg></div>' +
  '<div role="button" id="sbtn"><svg id="sicon" aria-label="Share"><path id="spath"></path></svg></div></section>' +
  '<a id="time" href="/p/ABC123/"><time>10 minutes ago</time></a></article>' +
  '</main>';
const FEED_AT = { v: rect(300, 491, 0, VW), media: rect(300, 491, 0, VW), art: rect(250, 800, 0, VW) };

// the post's own page in the sheet: its share button opens a window (role="dialog") 60 ms later
const POST = '<main><article id="art"><div id="media"><video id="v"></video></div>' +
  '<section><div role="button" id="like"><svg aria-label="Like"></svg></div>' +
  '<div role="button" id="sbtn" data-r="500,24"><svg aria-label="Share" data-r="500,24"></svg></div></section></article></main>';
function opener(win, ig) {
  win.document.addEventListener('DOMContentLoaded', () => {
    const b = win.document.getElementById('sbtn');
    if (!b) return;
    b.addEventListener('click', () => {
      ig.push('share window');
      setTimeout(() => {
        const d = win.document.createElement('div');
        d.setAttribute('role', 'dialog');
        d.setAttribute('aria-label', 'Share');
        d.setAttribute('data-r', '200,500');
        d.id = 'dlg';
        d.innerHTML = '<div data-r="200,500"><div data-r="200,60">Share</div></div>';
        win.document.body.appendChild(d);
      }, 60);
    });
  });
}

(async function main() {
  console.log('The feed: a post\'s share button opens the sheet');
  {
    const t = setup({ body: FEED, at: FEED_AT, before: (win, ig) => {
      win.document.addEventListener('DOMContentLoaded', () => win.document.getElementById('sbtn').addEventListener('click', () => ig.push('instagram share')));
    } });
    await sleep(300);
    const ev = t.click(t.$('spath'));
    const o = t.of('openComments');
    ok(o.length === 1 && o[0].kind === 'share' && o[0].url === 'https://www.instagram.com/p/ABC123/', 'the share icon: a share sheet with the post\'s own page (' + (o[0] && o[0].url) + ', ' + (o[0] && o[0].kind) + ')');
    ok(ev.defaultPrevented && t.ig.indexOf('instagram share') < 0, '… and Instagram\'s own share window doesn\'t open over the video');
    ok(t.scrolls[0] === 250 && o[0].mediaBottom === 541, 'the video goes up under the top bar, the sheet starts where it ends (' + (o[0] && o[0].mediaBottom) + ')');
    const d = t.win.__detox.diagnose();
    ok(/share sheet: on: opened 1, share icons in posts now 1; icons in the post on the screen: Like, Comment, Share/.test(d), 'diagnostics: ' + (d.match(/share sheet:[^\n]*/) || [''])[0]);
    // scrolling past the post closes it like the comments
    t.win.__detox.csSheet(541);
    await sleep(450);
    t.touch();
    await t.scrollTo(250 + 400);
    ok(t.of('closeComments').length === 1, 'scrolled past the post: the share sheet closes too');
    t.click(t.$('like'));
    ok(t.of('openComments').length === 1, 'the like button is left alone');
  }
  {
    const f2 = clone(FILTERS);
    delete f2.instagram.shareSheet;
    const t = setup({ body: FEED, at: FEED_AT, filters: f2, before: (win, ig) => {
      win.document.addEventListener('DOMContentLoaded', () => win.document.getElementById('sbtn').addEventListener('click', () => ig.push('instagram share')));
    } });
    await sleep(300);
    t.click(t.$('spath'));
    ok(t.of('openComments').length === 0 && t.ig.indexOf('instagram share') >= 0, 'no "shareSheet" in the filters: Instagram\'s own share window, as before');
  }

  console.log('The sheet\'s page: Instagram\'s share window alone');
  {
    const t = setup({ body: POST, url: 'https://www.instagram.com/p/ABC123/', extra: { sheet: true, share: true }, before: opener });
    const de = t.doc.documentElement;
    ok(de.getAttribute('data-detox-share') === 'wait' && t.$('detox-share-wait') && t.$('detox-share-css'), 'while it loads: the page hidden, a spinner instead');
    ok(/html\[data-detox-share="wait"\] body\{visibility:hidden!important\}/.test(t.$('detox-share-css').textContent), '… (the page under it hidden by a style rule)');
    await sleep(250);
    ok(t.ig.filter((x) => x === 'share window').length === 1, 'the post\'s share button is tapped by the app, once');
    const infos = () => t.of('sheetInfo').map((m) => m.text).join(' | ');
    ok(/tapped div\[button\] "Share"/.test(infos()), 'the app is told (' + infos().slice(0, 90) + ')');
    await sleep(250);
    ok(de.getAttribute('data-detox-share') === 'open', 'the share window came: only it is shown');
    ok(/share window open after \d+ ms: window 393x500 at 0,200 "Share" > div 393x500/.test(infos()), '… its shape goes to the diagnostics');
    ok(/\[role="dialog"\]\{position:fixed!important;inset:0!important/.test(t.$('detox-share-css').textContent), '… made to fill the sheet ("fill")');
    await sleep(400);
    ok(t.of('sheetClose').length === 0, 'while it stays, the sheet stays');
    t.$('dlg').remove();
    await sleep(250);
    ok(t.of('sheetClose').length === 0, 'the window gone for a moment: not yet (Instagram may draw it again)');
    await sleep(500);
    ok(t.of('sheetClose').length === 1 && /share window closed/.test(infos()), 'gone for good (sent, copied, closed): the sheet closes');
  }
  {
    // a window already on the page (not the share one) and a button that opens nothing
    const f2 = clone(FILTERS);
    f2.instagram.shareSheet.wait = 700;
    const body = POST + '<div role="dialog" id="old" data-r="0,200">Turn on notifications</div>';
    const t = setup({ body, filters: f2, url: 'https://www.instagram.com/p/ABC123/', extra: { sheet: true, share: true } });
    await sleep(1000);
    const de = t.doc.documentElement;
    const infos = t.of('sheetInfo').map((m) => m.text).join(' | ');
    ok(!de.hasAttribute('data-detox-share') && /no share window after \d+ ms \(tapped 1x/.test(infos), 'a window that was there before isn\'t taken for it; none came: the post page is shown as it is (' + infos.slice(-80) + ')');
  }
  {
    const f2 = clone(FILTERS);
    f2.instagram.shareSheet.wait = 500;
    const body = '<main><article><div role="button"><svg aria-label="Like" data-r="500,24"></svg></div><div role="button"><svg aria-label="Paper plane" data-r="500,24"></svg></div></article></main>';
    const t = setup({ body, filters: f2, url: 'https://www.instagram.com/p/ABC123/', extra: { sheet: true, share: true } });
    await sleep(800);
    const infos = t.of('sheetInfo').map((m) => m.text).join(' | ');
    ok(/no share button found; icons on the page: Like, Paper plane\)/.test(infos), 'no share button: the diagnostics list the icons there are (' + infos.slice(-70) + ')');
  }
  {
    const f2 = clone(FILTERS);
    delete f2.instagram.shareSheet;
    const t = setup({ body: POST, filters: f2, url: 'https://www.instagram.com/p/ABC123/', extra: { sheet: true, share: true }, before: opener });
    await sleep(300);
    ok(!t.doc.documentElement.hasAttribute('data-detox-share') && t.ig.length === 0, 'no "shareSheet" in the filters: the sheet page is left alone');
  }
  {
    const t = setup({ body: POST, url: 'https://www.instagram.com/p/ABC123/comments/', extra: { sheet: true }, before: opener });
    await sleep(300);
    ok(!t.doc.documentElement.hasAttribute('data-detox-share') && t.ig.length === 0, 'the comments sheet: no share tapping there');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
