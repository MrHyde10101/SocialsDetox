// The main filters are watched: each site's "health" checks in the filters say what a page that is up
// always has; the engine tells the app ok, miss or leak, and nothing when the page can't tell.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test54.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');
const ENGINE = fs.readFileSync(process.argv[2] || 'SocialsDetox/Web/detox.js', 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(process.argv[3] || 'filters/filters.json', 'utf8'));
let failed = 0, passed = 0;
function ok(cond, what) { if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); } }
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const URLS = { instagram: 'https://www.instagram.com/', youtube: 'https://m.youtube.com/', facebook: 'https://m.facebook.com/' };
const buttons = (n) => Array.from({ length: n }, () => '<button>x</button>').join('');

function page(site, body, opt) {
  opt = opt || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + body + '</body></html>',
    { url: opt.url || URLS[site], runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window, said = [];
  w.webkit = { messageHandlers: { detox: { postMessage(m) { if (m && m.type === 'health') said.push(m.id + ' ' + m.state); } } } };
  w.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  w.scrollTo = () => {};
  w.document.elementFromPoint = () => w.document.body;
  // an element has a size unless it, or something around it, isn't displayed
  w.Element.prototype.getBoundingClientRect = function () {
    for (let a = this; a && a.nodeType === 1; a = a.parentElement) {
      if (w.getComputedStyle(a).display === 'none') return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 };
    }
    return { top: 100, bottom: 150, left: 10, right: 110, width: 100, height: 50, x: 10, y: 100 };
  };
  // the looks (every 4 s) come every 60 ms here
  const every = w.setInterval.bind(w);
  w.setInterval = (fn, ms) => every(fn, ms === 4000 ? 60 : ms);
  const rules = JSON.parse(JSON.stringify(FILTERS));
  Object.keys(URLS).forEach((s) => { if (rules[s].health) rules[s].health.wait = 0.5; });
  if (opt.change) opt.change(rules);
  w.__detoxConfig = Object.assign({ site, rules, prefs: Object.assign({ blockAds: true, followedReels: true, subscriptionShorts: true }, opt.prefs) }, opt.cfg);
  w.eval(ENGINE);
  return { w, said, rules, doc: w.document, api: () => w.__detox };
}
const has = (p, what) => p.said.indexOf(what) >= 0;
const count = (p, what) => p.said.filter((x) => x === what).length;
const pushFeed = (w) => w.eval('JSON.parse(' + JSON.stringify(JSON.stringify({ pad: 'x'.repeat(200), data: { xdt_api__v1__feed__timeline__connection: {
  edges: [{ node: { media: { pk: '1', code: 'AAAAA', user: { username: 'a' } } } }, { node: { explore_story: { media: { pk: '2' } } } }], page_info: {} } } })) + ')');
const bar = (reels) => '<nav><a href="/">h</a><a href="/direct/inbox/">d</a>' + reels + '</nav>';

(async () => {
  console.log('Instagram');
  let p = page('instagram', bar('<a href="/reels/">r</a>') + buttons(12));
  pushFeed(p.w);
  await wait(1200);
  ok(has(p, 'tab ok') && has(p, 'feed ok') && p.said.length === 2, 'tab found and hidden, feed data seen: ok, each said once (' + p.said.join(', ') + ')');
  ok(/main filters: Reels tab ok \(now ok\), Suggested posts and ads ok \(now ok\); page up true/.test(p.api().diagnose()), '… in the diagnostics');

  p = page('instagram', bar('<a href="/clips/">r</a>') + buttons(12));
  await wait(300);
  ok(p.said.length === 0, 'nothing found: not said at once');
  await wait(900);
  ok(count(p, 'tab miss') === 1 && count(p, 'feed miss') === 1, 'after the wait: miss, once each (' + p.said.join(', ') + ')');
  pushFeed(p.w);
  await wait(300);
  ok(has(p, 'feed ok') && !has(p, 'tab ok'), 'found after all: ok');

  p = page('instagram', '<form><input type="password"></form>' + buttons(12));
  await wait(900);
  ok(p.said.length === 0, 'signed out: says nothing');
  p = page('instagram', '<p>loading</p>');
  await wait(900);
  ok(p.said.length === 0, 'a page with nothing on it (no connection): says nothing');
  p = page('instagram', buttons(12), { url: 'https://www.instagram.com/someone/' });
  await wait(900);
  ok(p.said.length === 0, 'another page than home: says nothing');
  p = page('instagram', buttons(12), { cfg: { sheet: true } });
  await wait(900);
  ok(p.said.length === 0, 'the comments sheet: not watched');
  p = page('instagram', buttons(12), { change: (r) => { delete r.instagram.health; } });
  await wait(900);
  ok(p.said.length === 0 && /main filters: not watched/.test(p.api().diagnose()), 'no "health" in the filters: not watched');

  p = page('instagram', buttons(12));
  p.api().leave(false);
  await wait(900);
  ok(p.said.length === 0, 'another site is open: says nothing');

  console.log('YouTube');
  const tab = (cls, text) => '<ytm-pivot-bar-item-renderer><div class="' + cls + '"><span>' + text + '</span></div></ytm-pivot-bar-item-renderer>';
  p = page('youtube', tab('pivot-w2w', 'Home') + tab('pivot-new-name', 'Shorts') + buttons(12));
  await wait(1200);
  ok(has(p, 'tab ok') && !has(p, 'tab leak') && !p.said.some((x) => /^shorts/.test(x)), 'the Shorts tab hidden by its text: ok; no Shorts on the page: nothing said (' + p.said.join(', ') + ')');
  ok(has(p, 'slop miss'), 'no channels seen in the data: miss');
  p.w.eval('JSON.parse(' + JSON.stringify(JSON.stringify({ pad: 'x'.repeat(3000), contents: [{ videoWithContextRenderer: { videoId: 'abcdefghijk',
    shortBylineText: { runs: [{ navigationEndpoint: { browseEndpoint: { browseId: 'UCabcdefghijklmnop', canonicalBaseUrl: '/@someone' } } }] } } }] })) + ')');
  await wait(300);
  ok(has(p, 'slop ok'), '… and once they are: ok');

  p = page('youtube', tab('pivot-shorts', 'Shorts') + '<new-shelf><a href="/shorts/abc">s</a></new-shelf>' + buttons(12));
  await wait(1500);
  ok(count(p, 'shorts leak') === 1, 'Shorts in something the filters don\'t know: leak, once (' + p.said.join(', ') + ')');
  p = page('youtube', '<ytm-reel-shelf-renderer><a href="/shorts/abc">s</a></ytm-reel-shelf-renderer>' + buttons(12));
  await wait(1200);
  ok(has(p, 'shorts ok') && !has(p, 'shorts leak'), 'Shorts in a shelf the filters hide: ok');
  p = page('youtube', '<new-shelf><a href="/shorts/abc">s</a></new-shelf>' + buttons(12), { url: 'https://m.youtube.com/feed/subscriptions' });
  await wait(900);
  ok(p.said.length === 0, 'Shorts in Subscriptions are wanted: says nothing');

  // shown for a moment only
  const sel1 = "a[href^='/shorts/'][data-t]";
  p = page('youtube', buttons(12), { change: (r) => { r.youtube.health.checks[1].find = [sel1]; } });
  await wait(400);
  const a = p.doc.createElement('new-shelf');
  a.innerHTML = '<a href="/shorts/abc" data-t="1">s</a>';
  let looks = 0;
  const real = p.doc.querySelectorAll.bind(p.doc);
  p.doc.querySelectorAll = (sel) => { const r = real(sel); if (sel === sel1 && r.length && ++looks === 1) setTimeout(() => a.remove(), 5); return r; };
  p.doc.body.appendChild(a);
  await wait(600);
  ok(looks === 1 && !has(p, 'shorts leak'), 'seen at one look only: no leak');

  console.log('Facebook');
  const fbTabs = (label) => '<div role="tablist"><div role="tab" aria-label="feed, tab 1 of 6">a</div><div role="tab" aria-label="' + label + '" id="v">b</div></div>';
  p = page('facebook', fbTabs('video, tab 3 of 6') + '<div data-tracking-duration-id="1">post</div>' + buttons(12));
  p.doc.getElementById('v').style.display = 'none';
  await wait(1200);
  ok(has(p, 'tab ok') && has(p, 'posts ok') && !has(p, 'tab leak'), 'video tab gone and posts found: ok (' + p.said.join(', ') + ')');
  p = page('facebook', fbTabs('new thing') + buttons(12));
  await wait(1200);
  ok(has(p, 'tab miss') && has(p, 'posts miss'), 'neither: miss');

  console.log('New filters');
  p = page('instagram', bar('<a href="/clips/">r</a>') + buttons(12));
  await wait(1000);
  const next = JSON.parse(JSON.stringify(p.rules));
  next.instagram.health.checks[0].find = ["a[href='/clips/']"];
  next.instagram.hide[0].selectors.push("a[href='/clips/']");
  p.api().update(next, null);
  await wait(500);
  ok(has(p, 'tab miss') && has(p, 'tab ok'), 'a fix in the filters: looked at again at once, ok (' + p.said.join(', ') + ')');
  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
