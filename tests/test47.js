// Build 691: AI slop (Yali, Dec 21: "I want to filter out everything that is AI slob").
// YouTube: channels on the community list or your own list, and AI-labelled videos, come out of
// YouTube's data (not in Subscriptions, where AI-labelled ones stay and get a cover); a video's own
// page is covered when its data has the label or its channel is on a list. Instagram: your list's
// posts come out of the feed data; posts whose data or page carries the AI label get a cover with
// "Show anyway". Facebook: posts from Pages and groups you don't follow go (Follow / Join);
// AI-labelled ones get a cover. Holding an account's name asks whether to block it; a blocked
// account's page has a bar to unblock it.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test47.js <detox.js> <filters.json>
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
const clone = (o) => JSON.parse(JSON.stringify(o));
const VW = 393, VH = 793;
const PAD = 'x'.repeat(3200);

function filters(edit) {
  const f = clone(FILTERS);
  f.youtube.slop.community.list += ' slopfarm';
  if (edit) edit(f);
  return f;
}

function setup(url, body, opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + body + '</body></html>',
    { url, runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  win.scrollTo = () => {};
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  // boxes from data-r="left,top,width,height"
  win.Element.prototype.getBoundingClientRect = function () {
    const r = this.getAttribute && this.getAttribute('data-r');
    const [l, t, w, h] = r ? r.split(',').map(Number) : [0, 0, 0, 0];
    return { left: l, top: t, width: w, height: h, right: l + w, bottom: t + h, x: l, y: t };
  };
  // media that plays and pauses
  const MP = win.HTMLMediaElement.prototype;
  Object.defineProperty(MP, 'paused', { configurable: true, get() { return this.__p !== false; } });
  MP.play = function () { this.__p = false; this.dispatchEvent(new win.Event('play')); return Promise.resolve(); };
  MP.pause = function () { this.__p = true; this.dispatchEvent(new win.Event('pause')); };
  let hit = null;
  doc.elementFromPoint = () => hit || doc.body;
  if (opts.store) win.localStorage.setItem('detox-slop', JSON.stringify(opts.store));
  win.__detoxConfig = { site: opts.site, rules: opts.filters || filters(), prefs: opts.prefs || {} };
  win.eval(ENGINE);
  const $ = (id) => doc.getElementById(id);
  function ev(type, el, x, y, ended) {
    const e = new win.Event(type, { bubbles: true, cancelable: true });
    const p = { clientX: x || 100, clientY: y || 100, target: el };
    e.touches = ended ? [] : [p];
    e.changedTouches = [p];
    el.dispatchEvent(e);
    return e;
  }
  async function finger(el, hold) {
    ev('touchstart', el);
    await sleep(hold || 40);
    const end = ev('touchend', el, 100, 100, true);
    let click = null;
    if (!end.defaultPrevented) {
      click = new win.MouseEvent('click', { bubbles: true, cancelable: true });
      el.dispatchEvent(click);
    }
    return { end, click };
  }
  async function tapAt(el) {   // a tap where what's under the finger is el (the app's dialog)
    hit = el;
    ev('touchstart', el);
    await sleep(30);
    const end = ev('touchend', el, 100, 100, true);
    hit = null;
    return end;
  }
  const store = () => JSON.parse(win.localStorage.getItem('detox-slop') || '{}');
  return { win, doc, $, posts, finger, tapAt, store, diag: () => win.__detox.diagnose() };
}

// ---- YouTube's data
function ytTile(id, handle, cid, extra) {
  return { richItemRenderer: { content: { videoWithContextRenderer: Object.assign({
    videoId: id,
    headline: { runs: [{ text: 'video ' + id }] },
    shortBylineText: { runs: [{ text: handle, navigationEndpoint: { browseEndpoint: { browseId: cid, canonicalBaseUrl: '/@' + handle } } }] },
    navigationEndpoint: { watchEndpoint: { videoId: id } }
  }, extra || {}) } } };
}
function ytHome(items, browseId) {
  return JSON.stringify({
    responseContext: { serviceTrackingParams: [{ service: 'GFEEDBACK', params: [{ key: 'browse_id', value: browseId || 'FEwhat_to_watch' }] }] },
    contents: { singleColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { selected: true, endpoint: { browseEndpoint: { browseId: browseId || 'FEwhat_to_watch' } },
      content: { richGridRenderer: { contents: items } } } }] } },
    pad: PAD
  });
}
const AI_BADGE = { badges: [{ metadataBadgeRenderer: { label: 'Altered or synthetic content' } }] };
const ids = (o) => o.contents.singleColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.richGridRenderer.contents
  .map((x) => x.richItemRenderer.content.videoWithContextRenderer.videoId);

function ytNext(vid, owner, ownerId, label, relatedLabel) {
  const panel = label ? [{ engagementPanelSectionListRenderer: { content: { structuredDescriptionContentRenderer: { items: [
    { howThisWasMadeSectionViewModel: { sectionTitle: { content: 'How this content was made' }, items: [{ label: { content: label } }] } }] } } } }] : [];
  const related = ytTile('RRRRRRRRRRR', 'other', 'UCother000000000000000000', relatedLabel ? AI_BADGE : null).richItemRenderer.content;
  return JSON.stringify({
    currentVideoEndpoint: { watchEndpoint: { videoId: vid } },
    contents: { singleColumnWatchNextResults: { results: { results: { contents: [
      { slimVideoMetadataSectionRenderer: { contents: [{ slimOwnerRenderer: { title: { runs: [{ text: owner }] },
        navigationEndpoint: { browseEndpoint: { browseId: ownerId, canonicalBaseUrl: '/@' + owner } } } }] } },
      { itemSectionRenderer: { contents: [related] } }] } } } },
    engagementPanels: panel,
    pad: PAD
  });
}
const PLAYER = '<div id="player-container-id" data-r="0,48,393,221"><div id="player"><video id="v" data-r="0,48,393,221"></video></div></div>' +
  '<ytm-slim-owner-renderer><a href="/@maker">Maker</a></ytm-slim-owner-renderer>';

// ---- Instagram
function igPost(code, user, extra) {
  return { node: { media: Object.assign({ pk: code + 'pk', code, user: { username: user, friendship_status: { following: true } } }, extra || {}) } };
}
function igFeed(edges) {
  return JSON.stringify({ data: { xdt_api__v1__feed__timeline__connection: { edges, page_info: { has_next_page: true } } }, pad: PAD });
}
function igArticle(id, user, code, label) {
  return '<article id="' + id + '" data-r="0,' + (id === 'a1' ? 900 : 1600) + ',393,600"><header><a id="' + id + '-u" href="/' + user + '/">' + user + '</a>' +
    (label ? '<span>' + label + '</span>' : '') + '</header><div id="' + id + '-m" data-r="0,950,393,393"><img id="' + id + '-i" data-r="0,950,393,393"></div>' +
    '<a href="/' + user + '/p/' + code + '/">1h</a></article>';
}

(async function main() {
  console.log('YouTube: the community list, your list and AI labels come out of the home feed\'s data');
  {
    const t = setup('https://m.youtube.com/', '', { site: 'youtube', store: { b: { '@myblocked': { n: 'My Blocked', t: 1 } }, a: {} } });
    const out = t.win.JSON.parse(ytHome([ytTile('AAAAAAAAAA1', 'slopfarm', 'UCslop0000000000000000000'), ytTile('AAAAAAAAAA2', 'MyBlocked', 'UCmine0000000000000000000'),
      ytTile('AAAAAAAAAA3', 'labeller', 'UClab00000000000000000000', AI_BADGE), ytTile('AAAAAAAAAA4', 'human', 'UChuman000000000000000000')]));
    ok(JSON.stringify(ids(out)) === '["AAAAAAAAAA4"]', 'only the ordinary video is left (' + ids(out).join(',') + ')');
    const d = t.diag();
    ok(/out of the data: 1 yours, 1 community, 1 AI-labelled/.test(d), 'the diagnostics count each kind');
    ok(/community list \d{4,} channels/.test(d), 'the community list is loaded (thousands of channels)');
  }

  console.log('YouTube: in Subscriptions the community list doesn\'t apply and AI-labelled videos stay (covered)');
  {
    const t = setup('https://m.youtube.com/feed/subscriptions',
      '<ytm-rich-item-renderer id="tile" data-r="0,100,393,300"><a href="/watch?v=AAAAAAAAAA3"><div id="th" data-r="0,100,393,220"><img data-r="0,100,393,220"></div></a>' +
      '<a href="/@labeller">labeller</a></ytm-rich-item-renderer>',
      { site: 'youtube', store: { b: { '@myblocked': { n: 'x', t: 1 } }, a: {} } });
    const out = t.win.JSON.parse(ytHome([ytTile('AAAAAAAAAA1', 'slopfarm', 'UCslop0000000000000000000'), ytTile('AAAAAAAAAA2', 'myblocked', 'UCmine0000000000000000000'),
      ytTile('AAAAAAAAAA3', 'labeller', 'UClab00000000000000000000', AI_BADGE)], 'FEsubscriptions'));
    ok(JSON.stringify(ids(out)) === '["AAAAAAAAAA1","AAAAAAAAAA3"]', 'your own list still applies, the community list and the AI label don\'t (' + ids(out).join(',') + ')');
    await sleep(450);
    ok(!!t.doc.querySelector('#th > .detox-slop-cover'), 'the AI-labelled video gets a cover over its picture');
  }

  console.log('YouTube: a blocked channel\'s other name (its id) is known from the data');
  {
    const t = setup('https://m.youtube.com/', '', { site: 'youtube', store: { b: { '@paired': { n: 'P', t: 1 } }, a: {} } });
    t.win.JSON.parse(ytHome([ytTile('BBBBBBBBBB1', 'paired', 'UCpaired00000000000000000')]));
    const tile = ytTile('BBBBBBBBBB2', 'x', 'UCpaired00000000000000000');
    delete tile.richItemRenderer.content.videoWithContextRenderer.shortBylineText.runs[0].navigationEndpoint.browseEndpoint.canonicalBaseUrl;
    const out = t.win.JSON.parse(ytHome([tile, ytTile('BBBBBBBBBB3', 'fine', 'UCfine0000000000000000000')]));
    ok(JSON.stringify(ids(out)) === '["BBBBBBBBBB3"]', 'a video naming only the channel id goes too');
  }

  console.log('YouTube: a video\'s own page with the AI label in its data is covered and paused');
  {
    const t = setup('https://m.youtube.com/watch?v=WWWWWWWWWW1', PLAYER, { site: 'youtube' });
    t.win.JSON.parse(ytNext('WWWWWWWWWW1', 'maker', 'UCmaker000000000000000000', 'Altered or synthetic content'));
    t.$('v').play();
    await sleep(450);
    const c = t.doc.querySelector('#player-container-id > .detox-slop-cover');
    ok(!!c, 'the player is covered');
    ok(t.$('v').paused, 'its video is paused');
    t.$('v').play();
    await sleep(20);
    ok(t.$('v').paused, 'and stays paused when the site starts it');
    ok(/this video: label Altered or synthetic content, channel @maker/.test(t.diag()), 'the diagnostics name the label and the channel');
    const watch = c && c.querySelector('[data-act="show"]');
    ok(watch && /Watch anyway/.test(watch.textContent), 'it has "Watch anyway"');
    await t.finger(watch, 30);
    ok(!t.doc.querySelector('.detox-slop-cover'), '"Watch anyway" lifts it');
    ok(!t.$('v').paused, 'and plays the video');
    await sleep(450);
    ok(!t.doc.querySelector('.detox-slop-cover'), 'it doesn\'t come back');
  }

  console.log('YouTube: the label on a video next to it doesn\'t count for the video you opened');
  {
    const t = setup('https://m.youtube.com/watch?v=WWWWWWWWWW2', PLAYER, { site: 'youtube' });
    const out = t.win.JSON.parse(ytNext('WWWWWWWWWW2', 'maker', 'UCmaker000000000000000000', '', true));
    await sleep(450);
    ok(!t.doc.querySelector('.detox-slop-cover'), 'no cover');
    const related = out.contents.singleColumnWatchNextResults.results.results.contents[1].itemSectionRenderer.contents;
    ok(related.length === 0, 'the labelled video next to it is taken out');
  }

  console.log('YouTube: a video from a channel on the community list: covered, with Allow');
  {
    const t = setup('https://m.youtube.com/watch?v=WWWWWWWWWW3', PLAYER.replace('/@maker', '/@slopfarm'), { site: 'youtube' });
    t.win.JSON.parse(ytNext('WWWWWWWWWW3', 'slopfarm', 'UCslop0000000000000000000', ''));
    await sleep(450);
    const c = t.doc.querySelector('.detox-slop-cover');
    ok(c && /community AI-slop list/.test(c.textContent), 'covered: on the community list');
    const allow = c && c.querySelector('[data-act="allow"]');
    ok(!!allow, 'with Allow');
    await t.finger(allow, 30);
    ok(!!t.store().a['@slopfarm'] && !!t.store().a['ucslop0000000000000000000'], 'Allow keeps both its names as allowed');
    ok(!t.doc.querySelector('.detox-slop-cover'), 'and lifts the cover');
  }

  console.log('YouTube: holding a channel\'s name asks, Block puts it on your list; its page has Unblock');
  {
    const t = setup('https://m.youtube.com/', '<ytm-video-with-context-renderer id="tile" data-r="0,300,393,300"><a href="/watch?v=CCCCCCCCCC1">video</a>' +
      '<a id="ch" href="/@somechannel" aria-label="Go to channel Some Channel"></a></ytm-video-with-context-renderer>', { site: 'youtube' });
    await sleep(100);
    const r = await t.finger(t.$('ch'), 700);
    ok(r.end.defaultPrevented && !r.click, 'the held finger opens nothing');
    const dlg = t.$('detox-slop-dlg');
    ok(dlg && /Some Channel/.test(dlg.textContent) && /AI slop/.test(dlg.textContent), 'the question names the channel');
    ok(t.posts.some((m) => m && m.type === 'haptic'), 'with a haptic');
    const blockBtn = dlg && [...dlg.querySelectorAll('[role="button"]')].find((b) => b.textContent === 'Block');
    await t.tapAt(blockBtn);
    ok(!!t.store().b['@somechannel'], 'Block keeps it on your list');
    await sleep(450);
    const tile = t.$('tile');
    ok(tile.getAttribute('data-detox-hidden') === 'slop' || tile.getAttribute('data-detox-veil') === 'slop', 'its video on the page goes');
    // holding it again offers to unblock
    const t2 = setup('https://m.youtube.com/@somechannel', '<a id="ch2" href="/@somechannel">Some Channel</a>',
      { site: 'youtube', store: t.store() });
    await sleep(450);
    const bar = t2.$('detox-slop-bar');
    ok(bar && /On your AI-slop list/.test(bar.textContent), 'its own page has the bar');
    await t2.finger(bar.querySelector('[role="button"]'), 30);
    ok(!t2.store().b['@somechannel'], 'Unblock takes it off');
    ok(!t2.$('detox-slop-bar'), 'and the bar goes');
  }

  console.log('Instagram: your list\'s posts come out of the feed data; AI-labelled ones get a cover');
  {
    const body = igArticle('a1', 'friend', 'AIPOST1') + igArticle('a2', 'other', 'TXTPOST', 'AI info') + igArticle('a3', 'normal', 'PLAIN01');
    const t = setup('https://www.instagram.com/', body, { site: 'instagram', store: { b: { blockeduser: { n: 'blockeduser', t: 1 } }, a: {} } });
    const out = t.win.JSON.parse(igFeed([igPost('BLOCKD1', 'blockeduser'),
      igPost('AIPOST1', 'friend', { gen_ai_detection_method: { detection_method: 'SELF_DISCLOSURE_FLOW' } }),
      igPost('PLAIN01', 'normal', { gen_ai_detection_method: { detection_method: 'NONE' } })]));
    const codes = out.data.xdt_api__v1__feed__timeline__connection.edges.map((e) => e.node.media.code);
    ok(JSON.stringify(codes) === '["AIPOST1","PLAIN01"]', 'the blocked account\'s post is taken out (' + codes.join(',') + ')');
    await sleep(1200);
    ok(!!t.doc.querySelector('#a1-m > .detox-slop-cover'), 'the post whose data marks it as AI is covered');
    ok(!!t.doc.querySelector('#a2-m > .detox-slop-cover'), 'the post showing "AI info" is covered');
    ok(!t.doc.querySelector('#a3 .detox-slop-cover'), 'the ordinary post isn\'t');
    const d = t.diag();
    ok(/AI fields in the feed data: gen_ai_detection_method=\{"detection_method":"SELF_DISCLOSURE_FLOW"\} x1/.test(d), 'the diagnostics show the AI fields the data holds');
    const show = t.doc.querySelector('#a1-m .detox-slop-cover [data-act="show"]');
    const r = await t.finger(show, 30);
    ok(r.end.defaultPrevented && !r.click, 'the tap on the cover reaches nothing under it');
    ok(!t.doc.querySelector('#a1-m > .detox-slop-cover'), '"Show anyway" lifts it');
    await sleep(1200);
    ok(!t.doc.querySelector('#a1-m > .detox-slop-cover'), 'and it stays lifted');
  }

  console.log('Instagram: holding a username blocks it (not its picture)');
  {
    const t = setup('https://www.instagram.com/', igArticle('a1', 'someone', 'SOMEONE1'), { site: 'instagram' });
    await sleep(100);
    await t.finger(t.$('a1-i'), 700);
    ok(!t.$('detox-slop-dlg'), 'a held picture asks nothing (it\'s the big profile picture\'s)');
    const r = await t.finger(t.$('a1-u'), 700);
    ok(r.end.defaultPrevented && !r.click, 'a held name opens nothing');
    const dlg = t.$('detox-slop-dlg');
    ok(dlg && /someone/.test(dlg.textContent), 'and asks about that account');
    const cancel = dlg && [...dlg.querySelectorAll('[role="button"]')].find((b) => b.textContent === 'Cancel');
    await t.tapAt(cancel);
    ok(!t.$('detox-slop-dlg') && !t.store().b, 'Cancel keeps nothing');
    await t.finger(t.$('a1-u'), 700);
    const block = [...t.$('detox-slop-dlg').querySelectorAll('[role="button"]')].find((b) => b.textContent === 'Block');
    await t.tapAt(block);
    ok(!!t.store().b.someone, 'Block keeps it');
    await sleep(450);
    const a = t.$('a1');
    ok(a.getAttribute('data-detox-hidden') === 'slop' || a.getAttribute('data-detox-veil') === 'slop', 'its post on the feed goes');
    const t2 = setup('https://www.instagram.com/someone/', '<main></main>', { site: 'instagram', store: t.store() });
    await sleep(450);
    ok(!!t2.$('detox-slop-bar'), 'its profile has the bar');
  }

  console.log('a finger that stops the page scrolling asks nothing; a scroll during a hold cancels it');
  {
    const t = setup('https://www.instagram.com/', igArticle('a1', 'someone', 'SOMEONE1'), { site: 'instagram' });
    await sleep(100);
    t.win.dispatchEvent(new t.win.Event('scroll'));
    await t.finger(t.$('a1-u'), 700);
    ok(!t.$('detox-slop-dlg'), 'a hold right after the page moved: no question');
    await sleep(350);
    const p = t.finger(t.$('a1-u'), 700);
    await sleep(200);
    t.win.dispatchEvent(new t.win.Event('scroll'));
    await p;
    ok(!t.$('detox-slop-dlg'), 'the page moving during the hold: no question');
    await sleep(350);
    await t.finger(t.$('a1-u'), 700);
    ok(!!t.$('detox-slop-dlg'), 'a hold on a still page asks');
  }

  console.log('Facebook: posts from Pages and groups you don\'t follow go; AI-labelled ones are covered; a name held blocks it');
  {
    const item = (id, top, inner) => '<div id="' + id + '" data-tracking-duration-id="' + id + '" data-r="0,' + top + ',393,500">' + inner + '</div>';
    const body = '<div data-pull-to-refresh-action-id="x">' +
      item('f1', 900, '<div><span>Shrimp Lovers</span><span>Follow</span></div><img data-r="0,960,393,300">') +
      item('f2', 1500, '<div><span>Cooking group</span><span>Join</span></div>') +
      item('f3', 2100, '<div><span>Dana</span><span>AI info</span></div><div id="f3-m" data-r="0,2160,393,300"><img data-r="0,2160,393,300"></div>') +
      item('f4', 2700, '<div><span id="name4">Spammy Page</span></div><p>text</p>') +
      item('f5', 3300, '<div><span>Friend</span></div><p>hello</p>') + '</div>';
    const t = setup('https://m.facebook.com/', body, { site: 'facebook' });
    await sleep(1300);
    ok(t.$('f1').getAttribute('data-detox-hidden') === 'item', 'a Page you don\'t follow: hidden');
    ok(t.$('f2').getAttribute('data-detox-hidden') === 'item', 'a group you\'re not in: hidden');
    ok(!!t.doc.querySelector('#f3-m > .detox-slop-cover'), 'an AI-labelled post: covered');
    ok(!t.$('f5').hasAttribute('data-detox-hidden') && !t.$('f5').querySelector('.detox-slop-cover'), 'a friend\'s post: untouched');
    await t.finger(t.$('name4'), 700);
    const dlg = t.$('detox-slop-dlg');
    ok(dlg && /Spammy Page/.test(dlg.textContent), 'holding a post\'s name asks about it');
    await t.tapAt([...dlg.querySelectorAll('[role="button"]')].find((b) => b.textContent === 'Block'));
    ok(!!t.store().b['name:spammy page'], 'Block keeps the name');
    await sleep(1300);
    const f4 = t.$('f4');
    ok(f4.getAttribute('data-detox-hidden') === 'slop' || f4.getAttribute('data-detox-veil') === 'slop', 'its post goes');
    ok(!t.$('f5').hasAttribute('data-detox-hidden'), 'the friend\'s post stays');
  }

  console.log('without "slop" in the filters nothing changes');
  {
    const f = filters((x) => { delete x.youtube.slop; delete x.instagram.slop; });
    const t = setup('https://m.youtube.com/', '', { site: 'youtube', filters: f, store: { b: { '@myblocked': { n: 'x', t: 1 } }, a: {} } });
    const out = t.win.JSON.parse(ytHome([ytTile('AAAAAAAAAA1', 'slopfarm', 'UCslop0000000000000000000'), ytTile('AAAAAAAAAA2', 'myblocked', 'UCmine0000000000000000000')]));
    ok(ids(out).length === 2, 'YouTube\'s data is left as it is');
    ok(/AI slop: off/.test(t.diag()), 'the diagnostics say so');
    const t2 = setup('https://www.instagram.com/', igArticle('a1', 'someone', 'X1', 'AI info'), { site: 'instagram', filters: f });
    await sleep(1200);
    await t2.finger(t2.$('a1-u'), 700);
    ok(!t2.doc.querySelector('.detox-slop-cover') && !t2.$('detox-slop-dlg'), 'Instagram: no cover, no holding');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
