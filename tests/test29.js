// Build 391: suggested posts, suggested-accounts cards and ads are taken out of Instagram's home
// feed data before Instagram's code sees it (feedData), and the feed stops loading once only
// suggestions are left. Shapes from public reports of Instagram's 2026 web feed:
// data.xdt_api__v1__feed__timeline__connection.edges[].node with media (followed),
// explore_story (not followed), suggested_users, ad, end_of_feed_demarcator.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test29.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM } = require('jsdom');

const ENGINE = fs.readFileSync(process.argv[2] || 'SocialsDetox/Web/detox.js', 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(process.argv[3] || 'filters/filters.json', 'utf8'));
const KEY = 'xdt_api__v1__feed__timeline__connection';

let failed = 0, passed = 0;
function ok(cond, what) {
  if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); }
}

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><main></main></body></html>',
    { url: 'https://www.instagram.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window;
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.requestAnimationFrame = () => 0;
  win.Response = global.Response;
  // a stand-in XMLHttpRequest whose json response the engine can watch
  function FakeXHR() { this.responseType = ''; this._r = null; }
  Object.defineProperty(FakeXHR.prototype, 'response', { configurable: true, enumerable: true, get() { return this._r; } });
  win.XMLHttpRequest = FakeXHR;
  win.__detoxConfig = { site: 'instagram', rules: opts.filters || FILTERS, prefs: Object.assign({ blockAds: true, followedReels: true }, opts.prefs || {}) };
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.eval(ENGINE);
  return { win, parse: (o) => win.JSON.parse(JSON.stringify(o)), diag: () => win.__detox.diagnose() };
}

// a node with every field present, most of them null (as GraphQL sends them)
function node(extra) {
  return Object.assign({ media: null, explore_story: null, suggested_users: null, ad: null, end_of_feed_demarcator: null }, extra);
}
let n = 0;
const NOW = Math.floor(Date.now() / 1000), DAY = 86400;
const media = (o) => Object.assign({ pk: String(++n), code: 'C' + n, taken_at: NOW - 3600, user: { username: 'friend' + n }, ad_id: null, is_sponsored: false, product_type: 'feed' }, o || {});
const oldPost = (d) => ({ cursor: 'c' + n, node: node({ media: media({ taken_at: NOW - (d || 10) * DAY }) }) });
const post = () => ({ cursor: 'c' + n, node: node({ media: media() }) });
const suggested = () => ({ cursor: 'c' + n, node: node({ explore_story: { media: media({ user: { username: 'stranger' + n } }) } }) });
const users = () => ({ cursor: 'c' + n, node: node({ suggested_users: { suggestions: [{ user: { username: 'who' } }] } }) });
const ad = () => ({ cursor: 'c' + n, node: node({ ad: { ad_id: 'a' + n }, media: media({ ad_id: 'a' + n }) }) });
const sponsored = () => ({ cursor: 'c' + n, node: node({ media: media({ is_sponsored: true }) }) });
const caughtUp = () => ({ cursor: 'c' + n, node: node({ end_of_feed_demarcator: { title: 'x', group_set: { groups: [{ id: 'past', feed_items: [{ media: media() }, { explore_story: { media: media() } }] }] } } }) });
const page = (edges, more) => ({ data: { [KEY]: { edges, page_info: { end_cursor: 'e' + n, has_next_page: more !== false } } }, extensions: { is_final: true } });
const kinds = (conn) => conn.edges.map((e) => e.node.end_of_feed_demarcator ? 'E' : e.node.media ? 'P' : '?').join('');

console.log('a feed page from /graphql/query');
{
  const t = setup();
  const out = t.parse(page([post(), suggested(), suggested(), users(), post(), ad(), sponsored(), post(), suggested()]));
  const conn = out.data[KEY];
  ok(kinds(conn) === 'PPP', 'only the 3 posts you follow are left (' + kinds(conn) + ')');
  ok(conn.page_info.has_next_page === true, 'the feed may load more');
  ok(out.extensions.is_final === true, 'the rest of the response untouched');
  const d = t.diag();
  ok(/feed data: on, 1 pages, 3 posts kept \(3 different\); taken out: 3 suggested, 1 suggested-accounts cards, 2 ads/.test(d), 'diagnostics count what went (' + (d.match(/feed data: .*/) || [''])[0] + ')');
  ok(/9 items: 3 kept, 6 taken out/.test(d), 'and log the page');
}

console.log('ads only with "block ads" on');
{
  const t = setup({ prefs: { blockAds: false } });
  const conn = t.parse(page([post(), ad(), suggested()])).data[KEY];
  ok(conn.edges.length === 2 && conn.edges[1].node.ad, 'block ads off: the ad stays, the suggestion goes');
}

console.log('the first page, inside the HTML');
{
  const t = setup();
  const pre = { require: [['ScheduledServerJS', 'handle', null, [{ __bbox: { require: [['RelayPrefetchedStreamCache', 'next', [],
    ['adp_PolarisFeedRootQueryRelayPreloader_1', { __bbox: { complete: true, result: page([suggested(), post(), suggested(), post()]) } }]]] } }]]] };
  const out = t.parse(pre);
  const conn = out.require[0][3][0].__bbox.require[0][3][1].__bbox.result.data[KEY];
  ok(kinds(conn) === 'PP', 'the preloaded page deep inside ServerJS data is filtered too (' + kinds(conn) + ')');
}

console.log('no endless loading of suggestions');
{
  const t = setup();
  let c = t.parse(page([post(), suggested()])).data[KEY];
  ok(c.page_info.has_next_page === true, 'a page with a post: more may load');
  c = t.parse(page([suggested(), suggested(), users()])).data[KEY];
  ok(c.edges.length === 0 && c.page_info.has_next_page === true, 'one page with nothing you follow: still loads on');
  c = t.parse(page([post(), suggested()])).data[KEY];
  c = t.parse(page([suggested(), suggested()])).data[KEY];
  ok(c.page_info.has_next_page === true, 'a post in between starts the count again');
  c = t.parse(page([suggested(), ad(), suggested()])).data[KEY];
  ok(c.edges.length === 0 && c.page_info.has_next_page === false, 'two pages in a row with nothing you follow: no more loading');
  ok(/stopped loading 1x \(2 pages in a row with nothing you follow\)/.test(t.diag()), 'diagnostics say why it stopped');

  const u = setup();
  c = u.parse(page([post(), post(), caughtUp(), suggested(), suggested()])).data[KEY];
  ok(kinds(c) === 'PPE', 'Instagram\'s caught-up item stays, the suggestions after it go');
  ok(c.page_info.has_next_page === false, 'and nothing more loads after it');
  const items = c.edges[2].node.end_of_feed_demarcator.group_set.groups[0].feed_items;
  ok(items.length === 1 && items[0].media, 'its own group keeps posts you follow, not suggestions');

  const f2 = JSON.parse(JSON.stringify(FILTERS));
  f2.instagram.feedData = { stop: false };
  const w = setup({ filters: f2 });
  w.parse(page([suggested()]));
  c = w.parse(page([suggested()])).data[KEY];
  ok(c.page_info.has_next_page === true, '"stop": false keeps loading');
}

console.log('other ways the data arrives');
{
  const t = setup();
  const res = new t.win.Response(JSON.stringify(page([suggested(), post()])));
  res.json().then((out) => {
    ok(kinds(out.data[KEY]) === 'P', 'fetch\'s response.json(): filtered');
    const x = new t.win.XMLHttpRequest();
    x.responseType = 'json';
    x._r = page([users(), post(), suggested()]);
    ok(kinds(x.response[KEY] || x.response.data[KEY]) === 'P', 'XMLHttpRequest with a json response: filtered');
    const again = x.response;
    ok(again.data[KEY].edges.length === 1, 'read twice: still right');
    rest();
  }).catch((e) => { console.log(e); failed++; rest(); });
}

function rest() {
  console.log('everything else left alone');
  {
    const t = setup();
    const big = { data: { user: { edge_owner_to_timeline_media: { edges: [{ node: { explore_story: 1 } }] } } }, pad: 'x'.repeat(300) };
    const out = t.parse(big);
    ok(out.data.user.edge_owner_to_timeline_media.edges.length === 1, 'JSON without the feed key: untouched');
    ok(t.win.JSON.parse('{"a":1,"b":[1,2]}', (k, v) => (typeof v === 'number' ? v * 10 : v)).a === 10, 'JSON.parse with a reviver still works');
    let threw = false;
    try { t.win.JSON.parse('{bad'); } catch (e) { threw = e instanceof t.win.SyntaxError || /JSON|Unexpected|token/i.test(e.message); }
    ok(threw, 'bad JSON still throws');
    const odd = t.parse({ data: { [KEY]: null }, pad: 'y'.repeat(300) });
    ok(odd.data[KEY] === null, 'the key with no connection: no fault');
    const weird = t.parse(page([{ cursor: 'w', node: node({ netego: { kind: 'reels_tray' } }) }, post()]));
    ok(weird.data[KEY].edges.length === 2, 'an item it doesn\'t know is kept');
    ok(/other items: netego x1/.test(t.diag()), 'and named in the diagnostics');

    const f2 = JSON.parse(JSON.stringify(FILTERS));
    delete f2.instagram.feedData;
    const u = setup({ filters: f2 });
    ok(u.parse(page([suggested(), post()])).data[KEY].edges.length === 2, 'no "feedData" in the filters: nothing taken out');
    ok(/feed data: off/.test(u.diag()), 'diagnostics: "feed data: off"');
    const v = setup();
    ok(/feed data: on, no feed data seen yet/.test(v.diag()), 'before any feed: "no feed data seen yet"');
  }
  limits();
}

function limits() {
  console.log('your limit on the home feed');
  // (401's "last n days" is gone: the feed isn't in date order, Yali's 5-days-then-yesterday case)
  const o = setup({ prefs: { feedDays: 3 } });
  const co = o.parse(page([oldPost(5), post(), oldPost(9)])).data[KEY];
  ok(kinds(co) === 'PPP', 'a post from 5 days ago, then yesterday\'s: both stay (no day limit any more)');

  const t = setup({ prefs: { feedMax: 4 } });
  const p1 = page([post(), suggested(), post(), post()]);
  let c = t.parse(p1).data[KEY];
  ok(kinds(c) === 'PPP' && c.page_info.has_next_page === true, 'at most 4: the first 3 stay, more may load');
  c = t.parse(page([post(), post(), post(), suggested()])).data[KEY];
  ok(kinds(c) === 'P' && c.page_info.has_next_page === false, 'the next page: 1 more, then no more loading');
  const again = t.parse(p1).data[KEY];
  ok(kinds(again) === 'PPP', 'the feed asking again for posts already shown: they stay');
  ok(/stopped loading 1x \(the most posts you chose \(4\)\)/.test(t.diag()), 'diagnostics say why');
  setTimeout(() => {
    const d = t.win.document, end = d.getElementById('detox-feed-end');
    ok(end && end.parentNode === d.body && d.body.lastElementChild === end, 'the end notice sits at the very end of the page, outside Instagram\'s app');
    ok(end && /You're all caught up/.test(end.textContent) && /That's the 4 posts you chose/.test(end.textContent), 'it says "You\'re all caught up … That\'s the 4 posts you chose"');
    // (jsdom doesn't let an !important rule beat an inline style; WebKit does, as CSS says)
    const css = (d.getElementById('detox-style') || {}).textContent || '';
    ok(css.indexOf('html:not([data-detox-page="home"]) #detox-feed-end{display:none!important}') >= 0 && !/important/.test(end.getAttribute('style')),
      'hidden on other pages (an !important rule over its plain inline style)');
    end.remove();
    setTimeout(() => {
      ok(!!d.getElementById('detox-feed-end'), 'taken away (a settings change clears the page): put back');
      ok(/at most 4/.test(t.diag()) && /2 over the limit/.test(t.diag()) && /end notice on the page/.test(t.diag()), 'diagnostics: the limit, how many went over, the notice');
      placed(t);
    }, 1100);
  }, 20);
}

// Build 441 (Yali's 18:09 diagnostics: "end notice on the page", yet the page ended 45 px under
// the last post): Instagram's app is a screen tall and its feed spills out of it, so a notice in
// the flow after it took no room. Now it's out of the flow, placed where Instagram's content ends.
// jsdom has no layout: the boxes' sizes are given by hand.
function placed(t) {
  const win = t.win, d = win.document, app = d.querySelector('main');
  let content = 13643;
  const OFF = 100;   // Instagram making <body> the notice's reference box, 100 px down the page
  app.getBoundingClientRect = () => ({ top: 0, bottom: 759, left: 0, right: 393, width: 393, height: 759 });
  Object.defineProperty(app, 'scrollHeight', { configurable: true, get: () => content });
  const end = d.getElementById('detox-feed-end');
  end.getBoundingClientRect = () => {
    const top = (parseFloat(end.style.top) || 0) + OFF;
    return { top, bottom: top + 300, left: 0, right: 393, width: 393, height: 300 };
  };
  const st = end.getAttribute('style');
  ok(/position:\s*absolute/.test(st) && /z-index:\s*-1/.test(st) && /pointer-events:\s*none/.test(st) && /padding-bottom:\s*140px/.test(st),
    'out of the page\'s flow, under Instagram\'s tab bar, touches pass through, room for the tab bar');
  ok(!/important/.test(st), 'still no !important (the off-home rule must win)');
  setTimeout(() => {
    ok(Math.round(end.getBoundingClientRect().top) === 13643,
      'its top is where Instagram\'s content ends (13643), whatever box it\'s placed in (top ' + end.getBoundingClientRect().top + ')');
    ok(d.body.lastElementChild === end, 'still the last thing on <body>');
    content = 14000;   // a picture loaded, the feed grew
    setTimeout(() => {
      ok(Math.round(end.getBoundingClientRect().top) === 14000, 'Instagram\'s content grows: the end follows (top ' + end.getBoundingClientRect().top + ')');
      ok(/end notice on the page \(top 14000, 300 tall; Instagram ends at 14000/.test(t.diag()), 'diagnostics say where it is (' + (t.diag().match(/end notice [^;]*/) || [''])[0] + ')');
      d.documentElement.setAttribute('data-detox-page', 'post');
      content = 20000;
      setTimeout(() => {
        ok(Math.round(end.getBoundingClientRect().top) === 14000, 'off the home feed (hidden there): left alone');
        d.documentElement.setAttribute('data-detox-page', 'home');
        edges();
      }, 1100);
    }, 1100);
  }, 1100);
}

// Build 441 (Yali's 18:05 recording): pulled past the last post, the strip over the page turned
// black: under the top line there was the video below Instagram's header. Edges seen while the
// page is pulled past its end aren't reported; once it's back they are.
function edges() {
  const t = setup();
  const win = t.win, d = win.document, posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  const black = d.createElement('div');
  black.style.backgroundColor = 'rgb(0, 0, 0)';
  d.body.appendChild(black);
  d.elementFromPoint = () => black;
  Object.defineProperty(d.documentElement, 'scrollHeight', { configurable: true, get: () => 13643 });
  Object.defineProperty(win, 'innerHeight', { configurable: true, get: () => 759 });
  let y = 12884 + 200;   // 200 px past the end
  Object.defineProperty(win, 'scrollY', { configurable: true, get: () => y });
  const edgeMsgs = () => posts.filter((m) => m.type === 'edges');
  setTimeout(() => {
    posts.length = 0;
    win.__detox.edgesAgain();
    setTimeout(() => {
      ok(edgeMsgs().length === 0, 'pulled past the end: no edge colours reported');
      y = 12884;   // settled back at the end
      setTimeout(() => {
        const m = edgeMsgs();
        ok(m.length === 1 && m[0].top === 'rgb(0, 0, 0)', 'back at the end: reported again by itself (' + JSON.stringify(m) + ')');
        y = -80;   // pulled down at the top
        posts.length = 0;
        win.__detox.edgesAgain();
        setTimeout(() => {
          ok(edgeMsgs().length === 0, 'pulled down past the top: not reported either');
          limits2();
        }, 400);
      }, 400);
    }, 400);
  }, 500);
}

function limits2() {
  const u = setup();
  u.parse(page([post(), caughtUp()]));
  const v = setup();
  v.parse(page([suggested()]));
  v.parse(page([users(), suggested()]));
  setTimeout(() => {
    ok(!u.win.document.getElementById('detox-feed-end'), 'Instagram\'s own caught-up item: no second notice from the app');
    const e2 = v.win.document.getElementById('detox-feed-end');
    ok(e2 && /seen the posts from accounts you follow/.test(e2.textContent), 'no limit, nothing you follow left: the plain notice');
    console.log('\n' + passed + ' passed, ' + failed + ' failed');
    process.exit(failed ? 1 : 0);
  }, 20);
}
