// Build 651: replying to a story on Instagram: the bar with the message sits just above the
// keyboard and the story stays where it is (no scrolling down to see the message and Send).
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test42.js <detox.js> <filters.json>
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
const VW = 393, VH = 793, KB = 336;
const clone = (o) => JSON.parse(JSON.stringify(o));

// A story: the picture, the two halves that go back and on, the quick reactions (shown while the
// field is in use), and the reply bar at the bottom. Rects: data-r="top,height,left,width", moved
// by the `translate` of the element and of what it's in, cut by data-cut boxes for what's under a point.
const bar = (id) => '<div id="' + id + '" class="bar" data-r="711,82,0,393"><div id="' + id + '-pill" style="border:1px solid white;border-radius:22px" data-r="723,44,12,308">' +
  '<textarea id="' + id + '-field" data-r="735,20,29,274"></textarea></div><div role="button" id="' + id + '-send" data-r="731,29,332,49">Send</div></div>';
const STORY = (inner) => '<section id="viewer" data-r="0,793,0,393"><div id="media" data-r="0,793,0,393"><img id="pic" data-r="0,793,0,393"></div>' +
  '<button id="prev" data-r="70,643,0,196"></button><button id="next" data-r="70,643,196,197"></button>' +
  '<div id="dim" data-r="0,793,0,393"><div id="reactions" data-r="328,137,40,313"><div>Quick reactions</div>' +
  ['😂', '😮', '😍', '😢', '👏', '🔥', '❤️', '💯'].map((e, i) => '<button id="e' + i + '" data-r="' + (345 + 60 * (i >> 2)) + ',60,' + (40 + 78 * (i % 4)) + ',78"><span>' + e + '</span></button>').join('') +
  '</div></div>' + (inner || bar('bar')) + '</section>';

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><body>' + (opts.body || STORY()) + '</body></html>',
    { url: opts.url || 'https://www.instagram.com/stories/someone/3456789/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  Object.defineProperty(win.HTMLElement.prototype, 'clientHeight', { configurable: true, get() { return this === doc.documentElement ? VH : 0; } });
  let y = 0;
  Object.defineProperty(win, 'scrollY', { get: () => y });
  const scrolls = [];
  win.scrollTo = (a, b) => { y = typeof a === 'object' ? a.top : b; scrolls.push(y); };
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage(m) { posts.push(m); } } } };
  // jsdom doesn't know `translate`: kept beside the element's style
  const proto = win.CSSStyleDeclaration.prototype, kept = new WeakMap();
  const set = proto.setProperty, get = proto.getPropertyValue, del = proto.removeProperty;
  proto.setProperty = function (n, v, p) { if (n === 'translate') kept.set(this, v); else set.call(this, n, v, p); };
  proto.getPropertyValue = function (n) { return n === 'translate' ? kept.get(this) || '' : get.call(this, n); };
  proto.removeProperty = function (n) { if (n === 'translate') { const o = kept.get(this) || ''; kept.delete(this); return o; } return del.call(this, n); };
  const shift = (el) => {
    let s = 0;
    for (let a = el; a && a.style; a = a.parentElement) { const m = /\s(-?[\d.]+)px/.exec(a.style.getPropertyValue('translate')); if (m) s += parseFloat(m[1]); }
    return s;
  };
  const rectOf = (el) => {
    const a = el.getAttribute && el.getAttribute('data-r');
    const [t, h, l, w] = a ? a.split(',').map(Number) : [0, 0, 0, 0], top = t + (a ? shift(el) : 0) - y;
    return { top, bottom: top + h, left: l, right: l + w, width: w, height: h, x: l, y: top };
  };
  win.Element.prototype.getBoundingClientRect = function () { return rectOf(this); };
  const z = (el) => { for (let a = el; a && a.style; a = a.parentElement) { const v = +(a.getAttribute('data-z') || a.style.getPropertyValue('z-index') || 0); if (v) return v; } return 0; };
  doc.elementFromPoint = (px, py) => {
    let hit = doc.body, at = -1;
    doc.querySelectorAll('[data-r]').forEach((el) => {
      const r = rectOf(el);
      if (px < r.left || px > r.right || py < r.top || py > r.bottom || z(el) < at) return;
      hit = el; at = z(el);
    });
    return hit;
  };
  const rules = clone(FILTERS);
  if (opts.rules) opts.rules(rules);
  if (opts.before) opts.before(win);
  win.__detoxConfig = { site: 'instagram', rules, prefs: { blockAds: true, miniPlayer: true }, insetBottom: 34, sheet: !!opts.sheet };
  win.eval(ENGINE);
  const $ = (id) => doc.getElementById(id);
  const up = (id) => Math.round(-shift($(id)));
  const keyboard = (kb) => win.__detox.keyboard ? win.__detox.keyboard(kb, VH) : 'none';
  const touch = (type, el, x, py) => {
    const e = new win.Event(type, { bubbles: true, cancelable: true });
    const t = { clientX: x, clientY: py, target: el };
    e.touches = type === 'touchend' ? [] : [t];
    e.changedTouches = [t];
    el.dispatchEvent(e);
  };
  return { win, doc, $, up, keyboard, posts, scrolls, touch, scrolledTo(v) { y = v; win.dispatchEvent(new win.Event('scroll')); },
    y: () => y, attr: () => doc.documentElement.hasAttribute('data-detox-story-reply'), close() { win.close(); } };
}

(async () => {
  console.log('the first time: the bar follows the keyboard');
  let p = setup();
  await sleep(60);
  p.$('bar-field').focus();
  ok(p.up('bar') === 0, 'nothing moves inside the tap (its click would land on the story)');
  await sleep(60);
  ok(p.up('bar') === 0 && !p.attr(), 'nothing moves before the keyboard comes up (its height isn\'t known yet)');
  p.keyboard(KB);
  const top = VH - KB;
  ok(p.$('bar-pill').getBoundingClientRect().bottom === top - 8, 'the message sits 8 px above the keyboard');
  ok(p.$('bar-send').getBoundingClientRect().bottom <= top, 'so does Send');
  ok(p.up('pic') === 0 && p.up('viewer') === 0 && p.y() === 0, 'the story hasn\'t moved');
  ok(p.$('reactions').getBoundingClientRect().bottom <= p.$('bar-pill').getBoundingClientRect().top, 'the quick reactions are above the bar, not under it');
  ok(p.attr(), 'the page can\'t be dragged meanwhile');
  p.scrolledTo(290);
  ok(p.y() === 0, 'iOS scrolls the page to the field: it\'s put back');

  console.log('while writing');
  p.$('bar').setAttribute('data-r', '691,102,0,393');
  p.$('bar-pill').setAttribute('data-r', '703,64,12,308');
  p.$('bar-field').setAttribute('data-r', '715,40,29,274');
  p.$('bar-field').dispatchEvent(new p.win.Event('input', { bubbles: true }));
  ok(p.$('bar-pill').getBoundingClientRect().bottom === top - 8, 'a second line: still just above the keyboard');
  p.keyboard(380);
  ok(p.$('bar-pill').getBoundingClientRect().bottom === VH - 380 - 8, 'a taller keyboard (emoji): the bar goes up with it');
  p.keyboard(KB);
  ok(p.$('bar-pill').getBoundingClientRect().bottom === top - 8, 'and back down');
  p.$('bar').style.removeProperty('translate');
  await sleep(220);
  ok(p.$('bar-pill').getBoundingClientRect().bottom === top - 8, 'Instagram draws the bar\'s style again: put back above the keyboard');

  console.log('sending');
  p.$('bar-field').blur();
  ok(p.up('bar') > 0, 'the bar stays for the tap on Send that took the focus away');
  p.keyboard(0);
  ok(p.up('bar') > 0, 'also when the keyboard has started to go');
  await sleep(200);
  ok(p.up('bar') === 0 && p.up('reactions') === 0 && !p.attr(), 'then everything is back in its place');
  ok(p.$('bar').style.getPropertyValue('z-index') === '' && p.$('bar').style.getPropertyValue('position') === '', 'with no style left on the bar');

  console.log('the next time');
  p.$('bar-field').focus();
  ok(p.up('bar') === 0, 'again nothing inside the tap');
  await sleep(50);
  ok(p.$('bar-pill').getBoundingClientRect().bottom === top - 8, 'in place before the keyboard is (as tall as last time)');
  p.keyboard(KB);
  await sleep(400);
  ok(p.up('bar') > 0 && !p.posts.some((m) => m && m.type === 'revealField'), 'seen and tappable: no scrolling');
  const d = p.win.__detox.diagnose();
  ok(/story reply: on, bar moved above the keyboard 2x, scrolled instead 0x/.test(d), 'the diagnostics count it');
  ok(/\* div#bar/.test(d) && !/Quick reactions|someone's/.test(d.slice(d.indexOf('story reply'), d.indexOf('caption tap'))), 'and describe the boxes, without texts');
  ok(!/engine errors/.test(d), 'no engine errors');

  console.log('a swipe down on the story');
  p.touch('touchstart', p.$('pic'), 200, 150);
  p.touch('touchmove', p.$('pic'), 205, 190);
  ok(p.doc.activeElement === p.$('bar-field'), 'a short one does nothing');
  p.touch('touchmove', p.$('pic'), 205, 230);
  ok(p.doc.activeElement !== p.$('bar-field'), 'a longer one puts the keyboard away');
  await sleep(200);
  ok(p.up('bar') === 0, 'and the bar goes back');
  p.close();

  console.log('leaving the app and coming back with the field still in use');
  p = setup();
  await sleep(60);
  p.$('bar-field').focus();
  p.keyboard(KB);
  p.keyboard(0);
  await sleep(200);
  ok(p.up('bar') === 0, 'keyboard away: the bar is at the bottom');
  p.keyboard(KB);
  await sleep(60);
  ok(p.up('bar') === 318, 'keyboard back: the bar is above it again');
  p.close();

  console.log('a keyboard that never comes (a Bluetooth one)');
  p = setup({ before: (w) => w.localStorage.setItem('detox-keyboard', JSON.stringify({ kb: KB, h: VH, page: VH })) });
  await sleep(60);
  p.$('bar-field').focus();
  await sleep(60);
  ok(p.up('bar') === 318, 'the bar goes up as if it would');
  await sleep(1150);
  ok(p.up('bar') === 0 && !p.attr(), 'and back down after a second');
  p.close();

  console.log('Instagram puts a new bar in as the field is tapped');
  p = setup();
  await sleep(60);
  p.$('bar-field').focus();
  p.keyboard(KB);
  p.$('bar').remove();
  p.$('viewer').insertAdjacentHTML('beforeend', bar('new'));
  p.$('new-field').focus();
  await sleep(60);
  ok(p.$('new-pill').getBoundingClientRect().bottom === top - 8, 'the new bar goes above the keyboard');
  p.close();

  console.log('a box around the bar that would cut it off');
  p = setup({ body: STORY('<div id="foot" style="overflow:hidden" data-r="553,240,0,393">' + bar('bar') + '</div>') });
  await sleep(60);
  p.$('bar-field').focus();
  p.keyboard(KB);
  ok(p.up('foot') === 318 && p.up('bar') === 318, 'moves with it');
  p.close();

  console.log('something of the story\'s over the bar where it goes');
  p = setup();
  p.$('next').setAttribute('data-z', '5');
  p.$('prev').setAttribute('data-z', '5');
  await sleep(60);
  p.$('bar-field').focus();
  p.keyboard(KB);
  await sleep(450);
  ok(+p.$('bar').style.getPropertyValue('z-index') > 5 && p.up('bar') === 318, 'the bar is put on top');
  p.$('bar-field').blur();
  await sleep(200);
  ok(p.$('bar').style.getPropertyValue('z-index') === '' && p.$('bar').style.getPropertyValue('position') === '', 'and taken off again afterwards');
  p.close();

  console.log('the bar can\'t be shown there at all');
  p = setup();
  p.doc.body.insertAdjacentHTML('beforeend', '<div id="cover" data-z="2147483647" data-r="0,600,0,393"></div>');
  await sleep(60);
  p.$('bar-field').focus();
  p.keyboard(KB);
  await sleep(450);
  ok(p.posts.filter((m) => m && m.type === 'revealField').length === 1, 'the app is asked to scroll to it instead, once');
  ok(p.up('bar') === 0 && !p.attr(), 'with the bar in its own place, and the page free to move');
  p.scrolledTo(336);
  ok(p.y() === 336, 'that scroll isn\'t undone');
  p.close();

  console.log('left alone');
  p = setup({ body: STORY('<div id="sheet" role="dialog" data-r="60,700,0,393"><input id="q" type="text" data-r="90,40,20,350"></div>') });
  await sleep(60);
  p.$('q').focus();
  p.keyboard(KB);
  await sleep(60);
  ok(p.up('q') === 0 && !p.attr(), 'a field the keyboard doesn\'t cover (search in the share window)');
  p.close();
  p = setup({ url: 'https://www.instagram.com/someone/p/ABCDEF/' });
  await sleep(60);
  p.$('bar-field').focus();
  p.keyboard(KB);
  await sleep(60);
  ok(p.up('bar') === 0 && !p.attr(), 'a comment box on a post');
  p.close();
  p = setup({ rules: (r) => { delete r.instagram.storyReply; } });
  await sleep(60);
  p.$('bar-field').focus();
  p.keyboard(KB);
  await sleep(60);
  ok(p.up('bar') === 0 && /story reply: off/.test(p.win.__detox.diagnose()), 'everything, with the filter gone');
  p.close();

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
