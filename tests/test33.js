// Build 481: Hebrew and Arabic text lined up on the right (Instagram, Facebook), press and hold an
// Instagram profile picture to see it big, and no playback in YouTube's feeds.
// Build 491: two fingers zoom into the big picture; it springs back when you let go.
// Build 501: a username before a Hebrew caption on the same line is set apart; the Hebrew decides.
// Build 511: that username stays on the left (floated), only the Hebrew lines up on the right.
// Build 521: no float: a Hebrew text after a name starts on its own line under it.
// Build 531: Instagram's real caption shape (21:03 diagnostics): the name floats left in a box made
// right to left and as wide as its block; only caption texts (._ap3a) are matched.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test33.js <detox.js> <filters.json>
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

function quiet(win) {
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
}

// ------------------------------------------------------------ Hebrew text on Instagram
// Lines: an element's first and last line come from data-lines="a-b" (20 px a line); a range's
// rects are those of the elements it holds whole.
// the engine's behaviour on generic texts: every [dir="auto"] (the real filters match Instagram's
// caption texts only, checked separately)
const GENERIC = JSON.parse(JSON.stringify(FILTERS));
GENERIC.instagram.rtlText = { selectors: ['[dir="auto"]'] };
function setupRtl(filters) {
  // (jsdom has no default display for inline elements: given here as WebKit has it)
  const dom = new JSDOM('<!DOCTYPE html><html><head><style>span,a,br{display:inline}.ib{display:inline-block}</style></head><body><main>' +
    // username on its own line, then the caption (Yali's screenshot)
    '<div id="c1"><a id="u1" href="/hebrew_academy/" data-lines="0-0">hebrew_academy</a><br>' +
    '<span id="t1" dir="auto" data-lines="1-6">חג אורים שמח! 🕎\nהערב כבר נר שביעי של חנוכה\nאנחנו מתייצבים לשירות הציבור.</span></div>' +
    // a cut caption: "… more" after the text on its last line
    '<div id="c2"><span id="t2" dir="auto" data-lines="8-9">שלום לכולם, מה שלומכם היום</span><span id="more" data-lines="9-9"> … more</span></div>' +
    // the username (and its badge) first on the same line as a Hebrew caption (Yali's 19:07 screenshot)
    '<div id="c3"><span id="w3"><a id="u3" href="/stavachai/" data-lines="11-11">stavachai</a><svg id="b3"></svg></span>&nbsp;<span id="t3" dir="auto" data-lines="11-12">הופעת להקה אחרונה!\nמגיעים לפסטיבל</span></div>' +
    // loose English text before a Hebrew word on its line
    '<div id="c8" data-textline="21">by someone <span id="t8" dir="auto" data-lines="21-21">שלום</span></div>' +
    // the username inside the text that holds the caption
    '<div id="c9"><span id="t9" dir="auto" data-lines="23-24"><a id="u9" href="/stav/">stav</a> הופעה ראשונה</span></div>' +
    // a badge as the name's sibling
    '<div id="c11"><a id="u11" href="/n/" data-lines="29-29">name</a><span id="g11" class="badge" data-lines="29-29"></span> <span id="t11" dir="auto" data-lines="29-29">שלום</span></div>' +
    // Instagram's shape: the name, then an outer text holding the caption and "… more"
    '<div id="c12"><span id="w12"><a id="u12" href="/byorcohen/" data-lines="31-31">byorcohen</a></span>&nbsp;' +
    '<span id="o12" dir="auto" data-lines="31-32"><span id="i12" dir="auto" data-lines="31-31">עוגת שוקולד ללא קמח 🍫✨</span>… <span id="m12" role="button" data-lines="32-32">more</span></span></div>' +
    // Instagram's caption as the 21:03 diagnostics show it: a block > an inline-block box that shrinks
    // to fit > [the username's inline-block] [space] [the text]
    '<div id="b13"><div id="p13" class="ib" data-lines="33-35"><div id="w13" class="ib" data-lines="33-33">eretznehederet</div> ' +
    '<span id="t13" class="_ap3a _aaco" dir="auto" data-lines="33-35">בנט מסביר\nבנט לא כועס\nבנט מצביע נגד הממשלה</span></div></div>' +
    // a Hebrew caption starting with an @mention
    '<div id="c15"><a id="u15" href="/me/" data-lines="39-39">me</a> <span id="t15" dir="auto" data-lines="39-39"><a id="m15" href="/dana/">@dana</a> תודה רבה!</span></div>' +
    // a post header's second line (a location): not a caption text
    '<div id="h14" style="display:flex"><span id="t14" class="x1lliihq" dir="auto" style="display:block" data-lines="37-37">ארץ ישראל השלמה</span></div>' +
    // an English sentence then Hebrew, in one text: its own choice
    '<div id="c10"><a id="u10" href="/x/" data-lines="26-26">x</a> <span id="t10" dir="auto" data-lines="26-27">Hello there\nשלום</span></div>' +
    // English
    '<div id="c4"><span id="t4" dir="auto" data-lines="13-13">Hello everyone</span></div>' +
    // a centred name (a suggestion card)
    '<div id="c5" style="text-align:center"><span id="t5" dir="auto" data-lines="15-15">יעל כהן</span></div>' +
    // a block text a column flex shrinks to its words
    '<div id="c6" style="display:flex;flex-direction:column;align-items:flex-start"><div id="t6" dir="auto" data-lines="17-17">טקסט בעברית</div></div>' +
    // not drawn yet
    '<div id="c7"><span id="t7" dir="auto">עוד לא</span></div>' +
    // a Hebrew comment you're typing
    '<textarea id="ta" dir="auto">כותב תגובה</textarea>' +
    '</main></body></html>',
    { url: 'https://www.instagram.com/p/abc/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  quiet(win);
  win.webkit = { messageHandlers: { detox: { postMessage: () => {} } } };
  win.scrollTo = () => {};
  const lineRects = (el) => {
    const d = el.getAttribute && el.getAttribute('data-lines');
    if (!d) return [];
    const [a, b] = d.split('-').map(Number);
    const out = [];
    for (let i = a; i <= b; i++) out.push(rect(i * 20, 18, 16, 300));
    return out;
  };
  win.Element.prototype.getClientRects = function () { return lineRects(this); };
  win.Element.prototype.getBoundingClientRect = function () {
    const rs = lineRects(this);
    if (!rs.length) return rect(0, 0, 0, 0);
    return rect(rs[0].top, rs[rs.length - 1].bottom - rs[0].top, 16, 300);
  };
  win.Range.prototype.getClientRects = function () {
    const out = [];
    const root = this.commonAncestorContainer.nodeType === 1 ? this.commonAncestorContainer : this.commonAncestorContainer.parentNode;
    root.querySelectorAll('[data-lines]').forEach((el) => {
      const r2 = doc.createRange();
      r2.selectNode(el);
      if (this.compareBoundaryPoints(win.Range.START_TO_START, r2) <= 0 && this.compareBoundaryPoints(win.Range.END_TO_END, r2) >= 0) out.push(...lineRects(el));
    });
    // loose text in a block with data-textline sits on that line
    [root, ...root.querySelectorAll('[data-textline]')].filter((el) => el.hasAttribute('data-textline')).forEach((el) => {
      el.childNodes.forEach((n) => {
        if (n.nodeType !== 3 || !n.nodeValue.trim()) return;
        const r2 = doc.createRange();
        r2.selectNode(n);
        if (this.compareBoundaryPoints(win.Range.START_TO_START, r2) <= 0 && this.compareBoundaryPoints(win.Range.END_TO_END, r2) >= 0) {
          const l = +el.getAttribute('data-textline');
          out.push(rect(l * 20, 18, 16, 80));
        }
      });
    });
    return out;
  };
  win.__detoxConfig = { site: 'instagram', rules: filters || GENERIC, prefs: {} };
  win.eval(ENGINE);
  return { win, doc, $: (id) => doc.getElementById(id) };
}

// ------------------------------------------------------------ Instagram profile pictures
function setupPics(opts) {
  opts = opts || {};
  // (jsdom doesn't expand the border-radius shorthand: the corner is given as WebKit computes it)
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><main>' +
    '<header><div id="ring" role="button"><canvas></canvas>' +
    '<img id="hp" alt="someone\'s profile picture" src="https://cdn.example/s150.jpg" srcset="https://cdn.example/s150.jpg 150w, https://cdn.example/s320.jpg 320w"></div></header>' +
    '<a id="hll" href="/stories/highlights/123/"><img id="hl" style="border-top-left-radius:50%" src="https://cdn.example/h.jpg"></a>' +
    '<article><a id="avl" href="/friend/"><img id="av" alt="" style="border-top-left-radius:50%" src="https://cdn.example/f.jpg"></a>' +
    '<img id="photo" alt="Photo by friend" src="https://cdn.example/post.jpg"></article>' +
    '</main></body></html>',
    { url: 'https://www.instagram.com/someone/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  quiet(win);
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.scrollTo = () => {};
  const R = { hp: rect(100, 150, 20, 150), ring: rect(96, 158, 16, 158), hl: rect(300, 64, 20, 64), hll: rect(300, 64, 20, 64),
    av: rect(400, 32, 10, 32), avl: rect(400, 32, 10, 32), photo: rect(440, 393, 0, 393) };
  win.Element.prototype.getBoundingClientRect = function () {
    if (R[this.id]) return R[this.id];
    if (this.id === 'detox-pp') return rect(0, VH, 0, VW);
    if (this.parentElement && this.parentElement.id === 'detox-pp' && this.tagName === 'IMG') return rect(200, 322, 35, 322);
    return rect(0, 0, 0, 0);
  };
  // pictures "load" at once
  win.Image = function () {
    const im = {};
    let src = '';
    Object.defineProperty(im, 'src', { get: () => src, set: (v) => { src = v; setTimeout(() => im.onload && im.onload(), 5); } });
    return im;
  };
  const fetched = [];
  win.fetch = (url, init) => {
    fetched.push({ url: String(url), headers: (init && init.headers) || {} });
    const body = (status, obj) => sleep(60).then(() => ({ ok: status === 200, status, text: () => Promise.resolve(JSON.stringify(obj)) }));
    if (/web_profile_info\/\?username=someone$/.test(url)) return body(200, { data: { user: { id: '42', username: 'someone', profile_pic_url: 'https://cdn.example/p150.jpg', profile_pic_url_hd: 'https://cdn.example/hd320.jpg' } } });
    if (/web_profile_info\/\?username=friend$/.test(url)) return body(200, { data: { user: { id: '77', username: 'friend', profile_pic_url_hd: 'https://cdn.example/f320.jpg' } } });
    if (/\/api\/v1\/users\/42\/info\/$/.test(url)) return body(200, { user: { hd_profile_pic_url_info: { url: 'https://cdn.example/hd1080.jpg', width: 1080, height: 1080 } } });
    if (/\/api\/v1\/users\/77\/info\/$/.test(url)) return body(400, { message: 'useragent mismatch' });
    return body(404, {});
  };
  // Instagram's own taps: the header picture opens the story, the author link opens the profile
  const taps = [];
  doc.getElementById('ring').addEventListener('click', () => taps.push('story'));
  doc.getElementById('avl').addEventListener('click', (e) => { e.preventDefault(); taps.push('profile'); });
  win.__detoxConfig = { site: 'instagram', rules: opts.filters || FILTERS, prefs: {} };
  win.eval(ENGINE);
  function touch(type, el, x, y) {
    const ev = new win.Event(type, { bubbles: true, cancelable: true });
    const t = { clientX: x, clientY: y, target: el };
    ev.touches = type === 'touchend' || type === 'touchcancel' ? [] : [t];
    ev.changedTouches = [t];
    el.dispatchEvent(ev);
    return ev;
  }
  // a finger as the phone does it: the click only follows when the touchend wasn't prevented
  async function press(el, x, y, ms, move) {
    touch('touchstart', el, x, y);
    if (move) { await sleep(100); touch('touchmove', el, x, y + move); }
    await sleep(ms);
    const end = touch('touchend', el, x, y + (move || 0));
    if (!end.defaultPrevented) el.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
    return end;
  }
  return { win, doc, posts, fetched, taps, touch, press, $: (id) => doc.getElementById(id), pp: () => doc.getElementById('detox-pp') };
}

// ------------------------------------------------------------ YouTube home with a feed preview
function setupYouTube(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' +
    '<ytm-rich-item-renderer><div class="inline-player"><video id="v"></video></div></ytm-rich-item-renderer></body></html>',
    { url: 'https://m.youtube.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  quiet(win);
  win.webkit = { messageHandlers: { detox: { postMessage: () => {} } } };
  win.scrollTo = () => {};
  // the browser's own play/pause (set before the engine, as WebKit's are)
  win.HTMLMediaElement.prototype.play = function () { this._plays = (this._plays || 0) + 1; this._paused = false; return Promise.resolve(); };
  win.HTMLMediaElement.prototype.pause = function () { this._pauses = (this._pauses || 0) + 1; this._paused = true; };
  Object.defineProperty(win.HTMLMediaElement.prototype, 'paused', { get() { return this._paused !== false; }, configurable: true });
  win.Element.prototype.getBoundingClientRect = function () { return this.tagName === 'VIDEO' ? rect(100, 220, 0, VW) : rect(0, 0, 0, 0); };
  win.__detoxConfig = { site: 'youtube', rules: opts.filters || FILTERS, prefs: { miniPlayer: true, pip: true, blockAds: false } };
  win.eval(ENGINE);
  const v = doc.getElementById('v');
  async function tryPlay() {
    try { await v.play(); return 'played'; } catch (e) { return 'refused: ' + (e && e.name); }
  }
  return { win, doc, v, tryPlay };
}

(async function main() {
  console.log('Hebrew and Arabic text on the right (Instagram)');
  {
    const t = setupRtl();
    await sleep(700);
    const $ = t.$;
    ok($('t1').getAttribute('data-detox-rtl') === 'block', 'a caption alone on its lines becomes its own block (got ' + $('t1').getAttribute('data-detox-rtl') + ')');
    ok(t.win.getComputedStyle($('t1')).display === 'block', '… shown as a block');
    ok(!$('u1').hasAttribute('data-detox-rtl') && !$('c1').hasAttribute('data-detox-rtlbox'), '… the username above it is left as it is');
    ok($('t2').getAttribute('data-detox-rtl') === 'inline' && $('c2').getAttribute('data-detox-rtlbox') === '1',
      'a cut caption sharing its line with "… more": the text joins its block, the block lines up per line');
    ok($('t3').getAttribute('data-detox-rtl') === 'inline' && $('c3').getAttribute('data-detox-rtlcap') === '1' && $('w3').hasAttribute('data-detox-rtlname'),
      'a Hebrew caption after the username on its line: the name floats left, the block goes right to left');
    ok(t.win.getComputedStyle($('w3')).cssFloat === 'left' && t.win.getComputedStyle($('w3')).direction === 'ltr', '… the name floated left, reading left to right');
    ok(t.win.getComputedStyle($('c3')).direction === 'rtl', '… its block right to left');
    ok($('u11').hasAttribute('data-detox-rtlname') && $('g11').hasAttribute('data-detox-rtlname') && !$('t11').hasAttribute('data-detox-rtlname'),
      'a badge beside the name (its sibling) goes left with it');
    ok($('o12').getAttribute('data-detox-rtl') === 'inline' && $('i12').getAttribute('data-detox-rtl') === 'inline' &&
      $('w12').hasAttribute('data-detox-rtlname') && $('c12').getAttribute('data-detox-rtlcap') === '1',
      "an outer text holding the caption and \"… more\": both texts in the line, the name left, the block right to left");
    ok($('u15').hasAttribute('data-detox-rtlname') && $('m15').hasAttribute('data-detox-rtliso') && $('c15').hasAttribute('data-detox-rtlcap'),
      'a Hebrew caption opening with an @mention: still Hebrew first (the mention set apart), the name left');
    ok($('t13').getAttribute('data-detox-rtl') === 'inline' && $('w13').hasAttribute('data-detox-rtlname') &&
      $('p13').getAttribute('data-detox-rtlcap') === '1' && $('p13').hasAttribute('data-detox-rtlwide'),
      "Instagram's caption box (inline-block): name left, box right to left and widened");
    ok(t.win.getComputedStyle($('p13')).display === 'block', '… as wide as its block (display: block)');
    ok(!$('b13').hasAttribute('data-detox-rtlbox') && !$('b13').hasAttribute('data-detox-rtlcap'), '… the block around it untouched');
    ok(!$('t8').hasAttribute('data-detox-rtl') && !$('c8').hasAttribute('data-detox-rtlbox'), 'loose English text before it on its line: left as it was');
    ok($('t9').getAttribute('data-detox-rtl') === 'block' && $('u9').hasAttribute('data-detox-rtliso') && !$('u9').hasAttribute('data-detox-rtlname'),
      'a name or @mention starting the text itself: set apart at the start of the line (not floated)');
    ok($('t10').getAttribute('data-detox-rtl') === 'inline' && $('c10').getAttribute('data-detox-rtlbox') === '1' && !$('u10').hasAttribute('data-detox-rtlname') && !$('c10').hasAttribute('data-detox-rtlcap'),
      'a text starting in English after a name: the name stays in the line, each line by its own first letter (the English first line stays left)');
    ok(!$('t4').hasAttribute('data-detox-rtl'), 'English text untouched');
    ok($('t5').getAttribute('data-detox-rtl') === 'block-keep', 'a centred Hebrew name keeps its centring (got ' + $('t5').getAttribute('data-detox-rtl') + ')');
    ok($('t6').getAttribute('data-detox-rtl') === 'box' && $('t6').getAttribute('data-detox-rtlfill') === 'col', 'a block text shrunk by a column flex: lined up and stretched to the width');
    ok(!$('t7').hasAttribute('data-detox-rtl'), 'a text not drawn yet waits');
    ok(!$('ta').hasAttribute('data-detox-rtl'), 'a box you type in is left alone');
    const css = t.doc.getElementById('detox-style').textContent;
    ok(/\[data-detox-rtl\^="block"\]:not\(#detox-x\),\[data-detox-rtlwide\]:not\(#detox-x\)\{display:block!important\}/.test(css),
      "style: every rule weighs as much as an id (Instagram's own rules for its text won over 521's)");
    ok(/\[data-detox-rtlcap\]:not\(#detox-x\)\{direction:rtl!important\}/.test(css) &&
      /\[data-detox-rtlname\]:not\(#detox-x\)\{float:left!important;direction:ltr!important;unicode-bidi:isolate!important/.test(css),
      'style: the caption box right to left, the name floated left reading left to right');
    ok(/\[data-detox-rtl="inline"\]:not\(#detox-x\)\{unicode-bidi:normal!important\}/.test(css) && !/\[data-detox-rtl="block-keep"\][^{]*\{text-align/.test(css),
      'style: texts in a line lose their isolation; "-keep" texts get no alignment');
    // drawn later: picked up on a later scan
    t.$('t7').setAttribute('data-lines', '19-19');
    t.doc.querySelector('main').appendChild(t.doc.createElement('i'));   // the page changes
    await sleep(800);
    ok(t.$('t7').getAttribute('data-detox-rtl') === 'block', 'once drawn, it lines up too');
    // reused for English text
    t.$('t1').textContent = 'Now in English';
    t.doc.querySelector('main').appendChild(t.doc.createElement('i'));
    await sleep(800);
    ok(!t.$('t1').hasAttribute('data-detox-rtl'), 'a text reused for English loses its mark');
    const d = t.win.__detox.diagnose();
    ok(/\n  text: span\[rtl=block\]\[dir=auto\] \{\w* plaintext start\} block /.test(d) && /\n    - \w+\[rtlname\] \{ltr isolate/.test(d),
      'diagnostics: the markup around lined-up texts, with the properties that took');
    ok(/captions beside a name \(\d+ names on the left\), \d+ widened/.test(d), 'diagnostics: captions beside a name, widened boxes');
    ok(/Hebrew\/Arabic text on the right: on: \d+ texts matched, \d+ with Hebrew\/Arabic/.test(d), 'diagnostics: ' + (d.match(/Hebrew\/Arabic text on the right:[^\n]*/) || [''])[0].slice(0, 160));
    // filters without it: nothing
    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.instagram.rtlText;
    t.win.__detox.update(f2, {});
    await sleep(700);
    ok(!t.doc.querySelector('[data-detox-rtl], [data-detox-rtlbox], [data-detox-rtliso], [data-detox-rtlname], [data-detox-rtlcap], [data-detox-rtlwide]'), 'no "rtlText" in the filters: every mark gone');
  }
  {
    const t = setupRtl(FILTERS);
    await sleep(700);
    ok(t.$('t13').getAttribute('data-detox-rtl') === 'inline' && t.$('p13').hasAttribute('data-detox-rtlcap'), "the real filters: Instagram's caption text lined up");
    ok(!t.$('t14').hasAttribute('data-detox-rtl') && !t.$('t1').hasAttribute('data-detox-rtl'), '… other texts (a post header\'s location) left alone');
  }
  {
    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.instagram.rtlText;
    const t = setupRtl(f2);
    await sleep(700);
    ok(!t.doc.querySelector('[data-detox-rtl]'), 'off from the start without the key');
    t.win.__detox.update(GENERIC, {});
    await sleep(700);
    ok(t.$('t1').getAttribute('data-detox-rtl') === 'block', 'filters that turn it on: lined up after the update');
  }

  console.log('Instagram: hold a profile picture');
  {
    const t = setupPics();
    await sleep(400);
    // a tap opens the story as before
    await t.press(t.$('hp'), 90, 170, 80);
    ok(!t.pp() && t.taps.join() === 'story', 'a tap on the header picture still opens the story');
    t.taps.length = 0;
    // a hold opens it big
    t.touch('touchstart', t.$('hp'), 90, 170);
    await sleep(520);
    const pp = t.pp();
    ok(!!pp, 'held 0.45 s: the picture opens big');
    const big = pp && pp.querySelector('img');
    ok(big && big.getAttribute('src') === 'https://cdn.example/s320.jpg', 'first from the largest picture the page has (' + (big && big.getAttribute('src')) + ')');
    ok(pp && /someone/.test(pp.textContent), '… with the username under it');
    ok(t.posts.some((m) => m && m.type === 'haptic'), 'a haptic tap from the app');
    const end = t.touch('touchend', t.$('hp'), 90, 170);
    ok(end.defaultPrevented, 'lifting the finger is no tap (touchend prevented)');
    t.$('hp').dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, cancelable: true }));
    ok(t.taps.length === 0, '… and a click anyway never reaches Instagram (no story opened)');
    await sleep(300);
    ok(t.fetched.length === 2 && /web_profile_info\/\?username=someone$/.test(t.fetched[0].url) && /\/users\/42\/info\/$/.test(t.fetched[1].url),
      'asks Instagram for the full size (' + t.fetched.map((f) => f.url.replace(/^.*\/api\/v1/, '')).join(', ') + ')');
    ok(t.fetched[0].headers['X-IG-App-ID'] === '936619743392459', '… as the site itself asks (app id header)');
    ok(big.getAttribute('src') === 'https://cdn.example/hd1080.jpg', 'then shows the full-size picture (' + big.getAttribute('src') + ')');
    // a tap closes it, and its click goes nowhere
    const ov = t.pp();
    t.touch('touchstart', ov, 200, 700);
    const e2 = t.touch('touchend', ov, 200, 700);
    ok(e2.defaultPrevented && !t.pp(), 'a tap anywhere closes it');
    t.$('hp').dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, cancelable: true }));
    ok(t.taps.length === 0, '… and that tap reaches nothing under it');
    await sleep(700);
    // again: from the cache, no new request
    t.touch('touchstart', t.$('hp'), 90, 170);
    await sleep(520);
    t.touch('touchend', t.$('hp'), 90, 170);
    await sleep(60);
    ok(t.pp() && t.pp().querySelector('img').getAttribute('src') === 'https://cdn.example/hd1080.jpg' && t.fetched.length === 2, 'held again: full size at once, nothing asked again');
    t.win.history.pushState({}, '', '/someone/followers/');
    ok(!t.pp(), 'another page closes it');
    await sleep(700);
    // moving the finger is a scroll, not a hold
    await t.press(t.$('hp'), 90, 170, 500, 30);
    ok(!t.pp(), 'a finger that moves (scrolling) opens nothing');
    t.taps.length = 0;
    await sleep(700);
    // a post's author (round picture in a profile link, no alt text)
    t.touch('touchstart', t.$('av'), 20, 410);
    await sleep(520);
    ok(!!t.pp() && /friend/.test(t.pp().textContent), "a post author's round picture opens too, named from its link");
    const e3 = t.touch('touchend', t.$('av'), 20, 410);
    t.$('av').dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, cancelable: true }));
    ok(e3.defaultPrevented && t.taps.length === 0, '… without opening the profile');
    await sleep(300);
    ok(t.pp() && t.pp().querySelector('img').getAttribute('src') === 'https://cdn.example/f320.jpg', 'full size not given on the web: the 320 px one stays');
    t.win.__detox.leave();
    ok(!t.pp(), 'switching to another site closes it');
    await sleep(700);
    // a post's photo isn't a profile picture
    t.touch('touchstart', t.$('photo'), 200, 600);
    await sleep(520);
    t.touch('touchend', t.$('photo'), 200, 600);
    ok(!t.pp(), "a held post photo opens nothing (it isn't a profile picture)");
    await sleep(700);
    // a highlight: shown big from the page, nobody asked for
    const before = t.fetched.length;
    t.touch('touchstart', t.$('hl'), 50, 330);
    await sleep(520);
    t.touch('touchend', t.$('hl'), 50, 330);
    await sleep(60);
    ok(t.pp() && t.pp().querySelector('img').getAttribute('src') === 'https://cdn.example/h.jpg' && t.fetched.length === before && !/\w/.test(t.pp().textContent),
      'a highlight cover opens from the page, no request (its link names nobody)');
    const d = t.win.__detox.diagnose();
    ok(/hold to see it big: opened 4, bigger picture 2, failed 0/.test(d) && /@someone: full size, 1080 px/.test(d) && /full size: HTTP 400/.test(d),
      'diagnostics: ' + (d.match(/hold to see it big:[^\n]*/) || [''])[0]);
    ok(/profile pictures on the screen now: \d/.test(d), 'diagnostics: profile pictures on the screen counted');
    t.touch('touchstart', t.pp(), 10, 10); t.touch('touchend', t.pp(), 10, 10);
    await sleep(700);
    // stories: holding pauses the story there, nothing opens
    t.win.history.pushState({}, '', '/stories/someone/123/');
    await sleep(500);
    t.touch('touchstart', t.$('hp'), 90, 170);
    await sleep(520);
    t.touch('touchend', t.$('hp'), 90, 170);
    ok(!t.pp(), 'on a story nothing opens (a hold pauses the story)');
  }
  console.log('Instagram: pinch the big picture');
  {
    const t = setupPics();
    await sleep(400);
    // several fingers at once: touches lists given by hand
    function multi(type, target, pts) {
      const ev = new t.win.Event(type, { bubbles: true, cancelable: true });
      ev.touches = pts.map((p) => ({ clientX: p[0], clientY: p[1], target }));
      ev.changedTouches = ev.touches.length ? [ev.touches[ev.touches.length - 1]] : [{ clientX: 0, clientY: 0, target }];
      target.dispatchEvent(ev);
      return ev;
    }
    t.touch('touchstart', t.$('hp'), 90, 170);
    await sleep(520);
    t.touch('touchend', t.$('hp'), 90, 170);
    const ov = t.pp(), pic = ov && ov.querySelector('img'), name = pic && pic.nextElementSibling;
    ok(!!ov, 'open');
    // big picture at 35,200, 322 px: fingers 100 px apart around 200,350, then 200 px apart
    multi('touchstart', ov, [[150, 350]]);
    const s2 = multi('touchstart', ov, [[150, 350], [250, 350]]);
    ok(s2.defaultPrevented, 'touches on it are kept from the page');
    multi('touchmove', ov, [[100, 350], [300, 350]]);
    ok(pic.style.transform === 'translate(-165.0px,-150.0px) scale(2.0000)', 'fingers twice as far apart: twice the size, the point between them stays put (' + pic.style.transform + ')');
    ok(pic.style.transformOrigin === '0 0' || pic.style.transformOrigin === '0px 0px', '… scaled from its corner (the maths assumes it)');
    ok(name.style.opacity === '0', '… the username fades while zoomed');
    multi('touchmove', ov, [[150, 350], [350, 350]]);
    ok(/^translate\(-115\.0px,-150\.0px\) scale\(2\.0000\)$/.test(pic.style.transform), 'both fingers moving right: the picture moves with them (' + pic.style.transform + ')');
    multi('touchmove', ov, [[0, 350], [1000, 350]]);
    ok(/scale\(6\.0000\)$/.test(pic.style.transform), 'at most 6x');
    multi('touchmove', ov, [[175, 350], [225, 350]]);
    ok(/scale\(0\.8250\)$/.test(pic.style.transform), 'smaller than the circle only a little (half the distance → 0.825)');
    multi('touchmove', ov, [[100, 350], [300, 350]]);
    multi('touchend', ov, [[300, 350]]);
    ok(pic.style.transform === '' && !!t.pp(), 'a finger lifts: it springs back to the big circle, still open');
    ok(name.style.opacity === '', '… the username back');
    multi('touchmove', ov, [[320, 360]]);
    const e0 = multi('touchend', ov, []);
    ok(!!t.pp() && e0.defaultPrevented, 'the last finger of a pinch lifting is no tap: still open');
    // pinch again, then a tap closes it
    multi('touchstart', ov, [[150, 350]]);
    multi('touchstart', ov, [[150, 350], [250, 350]]);
    multi('touchmove', ov, [[120, 350], [280, 350]]);
    ok(/scale\(1\.6000\)$/.test(pic.style.transform), 'a second pinch starts from the circle again');
    multi('touchend', ov, [[280, 350]]);
    multi('touchend', ov, []);
    ok(!!t.pp(), 'still open after it');
    multi('touchstart', ov, [[200, 400]]);
    multi('touchend', ov, []);
    ok(!t.pp(), 'a tap closes it');
    const after = new t.win.Event('touchmove', { bubbles: true, cancelable: true });
    after.touches = [{ clientX: 10, clientY: 10 }];
    t.doc.body.dispatchEvent(after);
    ok(!after.defaultPrevented, 'closed: touches on the page are its own again (no listener left holding scrolls)');
    // a pinch with the finger still holding the picture
    t.touch('touchstart', t.$('hp'), 90, 170);
    await sleep(520);
    const ov2 = t.pp(), pic2 = ov2 && ov2.querySelector('img');
    multi('touchstart', ov2, [[90, 170], [300, 500]]);   // the holding finger and a new one
    multi('touchmove', ov2, [[40, 120], [350, 550]]);
    ok(pic2 && /scale\(1\.\d+\)$/.test(pic2.style.transform) && !/scale\(1\.0000\)/.test(pic2.style.transform), 'the finger that opened it plus a second one: that pinch zooms too (' + (pic2 && pic2.style.transform) + ')');
    multi('touchend', ov2, [[350, 550]]);
    multi('touchend', ov2, []);
    ok(!!t.pp() && pic2.style.transform === '', '… springs back when they lift, still open');
    const d = t.win.__detox.diagnose();
    ok(/pinched 3x \(most 6\.0x\)/.test(d), 'diagnostics: ' + (d.match(/pinched[^,\n]*/) || [''])[0]);
  }
  {
    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.instagram.profilePhoto;
    const t = setupPics({ filters: f2 });
    await sleep(300);
    t.touch('touchstart', t.$('hp'), 90, 170);
    await sleep(520);
    const end = t.touch('touchend', t.$('hp'), 90, 170);
    ok(!t.pp() && !end.defaultPrevented, 'no "profilePhoto" in the filters: nothing happens');
  }

  console.log('YouTube: no playback in feeds');
  {
    const t = setupYouTube();
    await sleep(300);
    ok(await t.tryPlay() === 'refused: NotAllowedError', "the feed's own play() is turned down on home (as autoplay is)");
    ok(!t.v._plays, '… the video never starts');
    t.v._paused = false;
    t.v.dispatchEvent(new t.win.Event('playing'));
    ok(t.v._pauses === 1, 'a video that starts by itself on home is paused at once');
    // a tap on a video: YouTube starts it a moment before the page becomes the video page
    await t.tryPlay();
    t.win.history.pushState({}, '', '/watch?v=abc');
    ok(t.v._plays === 1, 'opened a video right after a play() was turned down: it plays');
    t.v.pause();
    ok(await t.tryPlay() === 'played', 'on a video page videos play as usual');
    t.v.pause();
    t.win.history.pushState({}, '', '/results?search_query=x');
    ok(await t.tryPlay() === 'refused: NotAllowedError', 'search results: still');
    await sleep(1700);
    t.win.history.pushState({}, '', '/watch?v=def');
    ok(t.v._plays === 2, 'a play() turned down long before a video opens is not played later');
    const d = t.win.__detox.diagnose();
    ok(/playback in feeds: off: 3 play\(\) held back, 1 paused/.test(d), 'diagnostics: ' + (d.match(/playback in feeds:[^\n]*/) || [''])[0].slice(0, 140));
  }
  {
    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.youtube.noFeedPlayback;
    const t = setupYouTube({ filters: f2 });
    await sleep(300);
    ok(await t.tryPlay() === 'played', 'no "noFeedPlayback" in the filters: the feed plays as before');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
