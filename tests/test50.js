// Build 711: two fingers on an Instagram photo zoom a copy of it: when it starts and when it
// doesn't, the app's hold on the page's scrolling, and never being left half done. (What it looks
// like, with real touches: tests/chrome_zoom.py.)
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test50.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ENGINE = fs.readFileSync(process.argv[2] || 'SocialsDetox/Web/detox.js', 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(process.argv[3] || 'filters/filters.json', 'utf8'));
let failed = 0, passed = 0;
function ck(cond, what) { if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup(o) {
  o = o || {};
  const rules = JSON.parse(JSON.stringify(FILTERS));
  if (o.rules) o.rules(rules);
  const dom = new JSDOM('<!DOCTYPE html><html><body><main><article id="art" data-r="50,600,0,393"><div id="box" data-r="100,400,0,393">' +
    '<img id="pic" src="https://x.test/a.jpg" data-r="100,400,0,393"><div id="layer" data-r="100,400,0,393"></div>' + (o.extra || '') + '</div>' +
    '<a href="/someone/p/ABCDE1/">1h</a></article><img id="small" data-r="700,130,0,130"></main></body></html>',
    { url: o.url || 'https://www.instagram.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document, posts = [], heard = [];
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.scrollTo = () => {}; win.scrollBy = () => {};
  Object.defineProperty(win, 'innerHeight', { get: () => 793 });
  Object.defineProperty(win, 'innerWidth', { get: () => 393 });
  Object.defineProperty(win.HTMLImageElement.prototype, 'naturalWidth', { get: () => 640 });
  Object.defineProperty(win.HTMLImageElement.prototype, 'complete', { get: () => true });
  win.webkit = { messageHandlers: { detox: { postMessage(m) { posts.push(m); } } } };
  const R = (el) => { const a = (el.getAttribute && el.getAttribute('data-r') || '0,0,0,0').split(',').map(Number);
    return { top: a[0], height: a[1], left: a[2], width: a[3], bottom: a[0] + a[1], right: a[2] + a[3], x: a[2], y: a[0] }; };
  win.Element.prototype.getBoundingClientRect = function () { return R(this); };
  doc.elementFromPoint = (x, y) => { let hit = doc.body; doc.querySelectorAll('[data-r]').forEach((el) => {
    const r = R(el); if (r.width && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) hit = el; }); return hit; };
  win.__detoxConfig = { site: 'instagram', rules, prefs: {}, sheet: !!o.sheet };
  win.eval(ENGINE);
  const $ = (id) => doc.getElementById(id);
  // the site's own ears, on the photo
  ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach((t) => $('box').addEventListener(t, (e) => heard.push(t + e.touches.length)));
  const send = (type, pts, on) => {
    const e = new win.Event(type, { bubbles: true, cancelable: true }), el = on || $('layer');
    e.touches = pts.map(([id, x, y]) => ({ identifier: id, clientX: x, clientY: y, target: el }));
    e.changedTouches = e.touches; el.dispatchEvent(e); return e;
  };
  win.TouchEvent = function (t, i) { const e = new win.Event(t, i); e.touches = i.touches; e.changedTouches = i.changedTouches; return e; };
  const t = { win, doc, $, send, posts, heard,
    copy: () => $('detox-iz') && $('detox-iz').lastElementChild,
    holds: () => posts.filter((m) => m.type === 'holdScroll').map((m) => m.on),
    down(on, y) { y = y || 300; send('touchstart', [[1, 160, y]], on); send('touchstart', [[1, 160, y], [2, 240, y]], on); },
    spread(on) { for (let k = 0; k <= 5; k++) send('touchmove', [[1, 160 - 8 * k, 300], [2, 240 + 8 * k, 300]], on); },
    close() { win.close(); } };
  return t;
}
const run = async (name, fn) => { console.log(name); try { await fn(); } catch (e) { ck(false, 'threw ' + e.stack); } };

(async () => {
  await run('a pinch', async () => {
    const t = setup(); await sleep(30); t.down();
    ck(t.holds().join() === 'true' && !t.copy(), 'two fingers down: the app holds the scrolling, nothing lifts yet');
    t.spread();
    const c = t.copy(), s = c && /scale\(([\d.]+)\)/.exec(c.style.transform);
    ck(c && c.tagName === 'IMG' && +s[1] > 1.5, 'fingers apart: the copy grows (' + (s && s[1]) + 'x)');
    ck(t.$('pic').hasAttribute('data-detox-iz'), 'the photo in the post is see-through');
    const n = t.heard.length;
    ck(t.heard[n - 1] === 'touchcancel0', 'Instagram is told the touch is over: ' + t.heard.join(' '));
    t.send('touchmove', [[1, 100, 300], [2, 300, 300]]);
    await sleep(1100);
    ck(t.holds().join() === 'true,true', 'the hold is repeated while it lasts');
    t.send('touchend', [[2, 300, 300]]); t.send('touchmove', [[2, 300, 200]]);
    ck(t.heard.length === n, 'and hears nothing more of these fingers');
    ck(t.holds().slice(-1)[0] === true, 'still held with one finger left');
    t.send('touchend', []); await sleep(450);
    ck(t.holds().slice(-1)[0] === false, 'let go after the last one');
    ck(!t.doc.querySelector('[id^="detox-iz"], [data-detox-iz]'), 'nothing left behind');
    t.send('touchstart', [[3, 200, 300]]); ck(t.heard.length === n + 1, 'the next touch reaches Instagram again');
    ck(/photo zoom: on, photos 1x, videos 0x \(most [\d.]+x\)/.test(t.win.__detox.diagnose()), 'in the diagnostics');
    t.close();
  });
  await run('when nothing should lift', async () => {
    let t = setup(); await sleep(30); t.down();
    for (let k = 0; k < 6; k++) t.send('touchmove', [[1, 160 + 5 * k, 300 - 20 * k], [2, 240 - 5 * k, 300 - 20 * k]]);
    ck(!t.copy(), 'fingers coming together or moving side by side');
    t.send('touchend', [[1, 180, 200]]); ck(t.holds().join() === 'true,false', 'and the scrolling is let go at once');
    t.close();
    t = setup(); await sleep(30); t.down(t.$('small'), 750); ck(!t.holds().length, 'a small picture'); t.close();
    t = setup({ extra: '<div class="detox-slop-cover" data-r="100,400,0,393"><b id="c">AI</b></div>' }); await sleep(30);
    t.down(t.$('c')); t.spread(t.$('c')); ck(!t.holds().length && !t.copy(), 'a covered post (AI slop)'); t.close();
    t = setup({ url: 'https://www.instagram.com/stories/someone/123/' }); await sleep(30); t.down(); ck(!t.holds().length, 'stories'); t.close();
    t = setup({ rules: (r) => { delete r.instagram.photoZoom; } }); await sleep(30); t.down(); ck(!t.holds().length, 'off in the filters'); t.close();
    t = setup({ sheet: true }); await sleep(30); t.down(); ck(!t.holds().length, 'the comments sheet'); t.close();
  });
  await run('never left half done', async () => {
    let t = setup(); await sleep(30); t.down(); t.spread(); ck(!!t.copy(), 'zoomed');
    t.send('touchcancel', []); await sleep(450);
    ck(!t.doc.querySelector('[id^="detox-iz"], [data-detox-iz]') && t.holds().slice(-1)[0] === false, 'iOS takes the touches away: back');
    t.close();
    t = setup(); await sleep(30); t.down(); t.spread();
    t.send('touchstart', [[9, 200, 600]], t.$('art')); await sleep(60);   // the end never came
    ck(!t.doc.querySelector('[id^="detox-iz"], [data-detox-iz]') && t.holds().slice(-1)[0] === false, 'its end was lost: the next touch clears it');
    t.close();
    t = setup(); await sleep(30); t.down(); t.spread(); t.$('pic').remove(); t.spread();
    t.send('touchend', []); await sleep(450);
    ck(!t.doc.querySelector('[id^="detox-iz"]') && t.holds().slice(-1)[0] === false, 'the post went away meanwhile');
    t.down(); t.close();
  });
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
