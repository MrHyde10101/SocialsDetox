// Build 731: a YouTube video opens over the page it was tapped on (Yali, Dec 27: "I click on a
// video and then immediately throw it back to the mini player, the home screen reloads and I get
// new recommendations ... I would like it to be over the home screen").
// The page's part: a tap on a video on any page that isn't a video's goes to the app and leaves the
// page alone; the video's own page starts it with sound; into the mini player while still loading;
// back from it closes it.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test52.js <detox.js> <filters.json>
'use strict';
const fs = require('fs');
const { JSDOM, VirtualConsole } = require('jsdom');

const ENGINE = fs.readFileSync(process.argv[2] || 'SocialsDetox/Web/detox.js', 'utf8');
const FILTERS = JSON.parse(fs.readFileSync(process.argv[3] || 'filters/filters.json', 'utf8'));

let failed = 0, passed = 0;
function ok(cond, what) {
  if (cond) { passed++; console.log('  ok   ' + what); } else { failed++; console.log('  FAIL ' + what); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// m.youtube.com's own tile (seen on the real site, Dec 27): two links, the picture's and the title's
const tile = (id, title, extra) => `<ytm-rich-item-renderer><div class="tile">
  <a class="pic" href="/watch?v=${id}${extra || ''}"><img src="https://i.ytimg.com/vi/${id}/hq720.jpg"><span>10:24</span></a>
  <a class="face" href="/@chan"><img src="https://yt3.ggpht.com/face.jpg"></a>
  <a class="text" href="/watch?v=${id}${extra || ''}"><h3>${title}</h3><span>801K views</span></a>
  <button class="menu">Action menu</button></div></ytm-rich-item-renderer>`;

const HOME = '<div id="feed">' + tile('aaaaaaaaaa1', 'The first  video') + tile('bbbbbbbbbb2', 'סרטון שני', '&amp;pp=0gcJ') +
  '<div class="short"><a href="/shorts/ccccccccc3"><h3>A short one</h3></a></div>' +
  '<a class="list" href="/watch?v=dddddddddd4&amp;list=PL123"><h3>From a playlist</h3></a>' +
  '<a class="channel" href="/@someone">Someone</a><a class="odd" href="/watch">no video</a></div>';

function setup(url, body, opts) {
  opts = opts || {};
  const went = [], vc = new VirtualConsole();   // (jsdom loads no pages: it says so instead)
  vc.on('jsdomError', (e) => { if (/navigation/.test(e.message)) went.push(e.message); else if (!/Not implemented/.test(e.message)) console.error(e); });
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + body + '</body></html>',
    { url: 'https://m.youtube.com' + url, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const win = dom.window, doc = win.document, posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.scrollTo = () => {};
  win.Element.prototype.getBoundingClientRect = function () {
    const top = this.tagName === 'H2' ? 300 : 48, h = this.tagName === 'H2' ? 24 : 221;
    return { top, bottom: top + h, left: 0, right: 393, width: 393, height: h, x: 0, y: top };
  };
  win.Element.prototype.getClientRects = function () { return [this.getBoundingClientRect()]; };
  doc.elementFromPoint = () => doc.body;
  // one stand-in for every video: state shared on the prototype
  const MP = win.HTMLMediaElement.prototype;
  const st = Object.assign({ paused: true, muted: false, ready: 4, time: 0, plays: 0, refuse: false }, opts.video);
  const fire = (n) => { const v = doc.querySelector('video'); if (v) v.dispatchEvent(new win.Event(n)); };
  MP.play = function () {
    st.plays++;
    if (st.refuse) return Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    if (st.paused) { st.paused = false; st.time = 0.4; fire('play'); fire('playing'); }
    return Promise.resolve();
  };
  MP.pause = function () { if (!st.paused) { st.paused = true; fire('pause'); } };
  const prop = (n, get, set) => Object.defineProperty(MP, n, { configurable: true, get, set: set || (() => {}) });
  prop('paused', () => st.paused); prop('ended', () => false); prop('readyState', () => st.ready); prop('duration', () => 300);
  prop('currentTime', () => st.time, (x) => { st.time = x; }); prop('muted', () => st.muted, (x) => { st.muted = !!x; });
  if (opts.nav) win.performance.getEntriesByType = (t) => (t === 'navigation' ? [{ type: opts.nav }] : []);
  if (opts.before) opts.before(win, st);
  const filters = opts.filters || FILTERS;
  win.__detoxConfig = Object.assign({ site: 'youtube', rules: filters, openOver: true,
    prefs: Object.assign({ miniPlayer: true, pip: true, blockAds: false, autoplayNext: false }, opts.prefs) }, opts.cfg);
  win.eval(ENGINE);
  // what YouTube's own router does with a tap
  let routed = 0;
  doc.body.addEventListener('click', (e) => { const a = e.target.closest('a[href]'); if (a) { e.preventDefault(); routed++; } });
  const click = (sel) => {
    const e = new win.MouseEvent('click', { bubbles: true, cancelable: true });
    doc.querySelector(sel).dispatchEvent(e);
    return e;
  };
  const of = (type) => posts.filter((m) => m && m.type === type);
  return { win, doc, st, posts, of, click, fire, went, routed: () => routed, api: win.__detox };
}
const PLAYER = '<div id="player-container-id"><div id="movie_player" class="html5-video-player"><video></video></div></div><h2>A title</h2>';
const noLoop = JSON.parse(JSON.stringify(FILTERS)); delete noLoop.youtube.openOver;

(async function main() {
  console.log('a tap on a video');
  {
    const t = setup('/', HOME); await sleep(20);
    const before = t.doc.getElementById('feed').innerHTML;
    const e = t.click('.tile .pic img');
    const m = t.of('openVideo')[0];
    ok(m && m.id === 'aaaaaaaaaa1' && m.url === 'https://m.youtube.com/watch?v=aaaaaaaaaa1', 'on its picture: the app gets the video');
    ok(m && m.title === 'The first video', 'with its title');
    ok(m && m.image === 'https://i.ytimg.com/vi/aaaaaaaaaa1/hq720.jpg', 'and its picture (not the channel\'s)');
    ok(e.defaultPrevented && t.routed() === 0, 'YouTube doesn\'t hear of it');
    ok(t.win.location.pathname === '/' && t.doc.getElementById('feed').innerHTML === before, 'home stays as it is');
    t.click('.tile .pic img');
    ok(t.of('openVideo').length === 1 && t.routed() === 0, 'a second tap right after: nothing more');
    await sleep(720);
    t.click('ytm-rich-item-renderer:nth-of-type(2) .text h3');
    const m2 = t.of('openVideo')[1];
    ok(m2 && m2.id === 'bbbbbbbbbb2' && /&pp=0gcJ$/.test(m2.url) && m2.title === 'סרטון שני', 'on a title: that video, its whole address, a Hebrew title');
    ok(m2 && m2.image === 'https://i.ytimg.com/vi/bbbbbbbbbb2/hq720.jpg', 'its own picture, not the first one\'s');
  }
  {
    const t = setup('/', HOME); await sleep(20);
    t.click('.short h3');
    ok(t.of('openVideo')[0] && t.of('openVideo')[0].url === 'https://m.youtube.com/watch?v=ccccccccc3', 'a Short: as a normal video, over the page');
    await sleep(720);
    t.click('.list h3');
    ok(t.of('openVideo')[1] && /list=PL123/.test(t.of('openVideo')[1].url), 'a playlist\'s video keeps its playlist');
    t.click('.channel');
    ok(t.of('openVideo').length === 2 && t.routed() === 1, 'a channel: YouTube\'s, as before');
    t.click('.odd');
    ok(t.of('openVideo').length === 2 && t.routed() === 2, 'a link with no video in it: YouTube\'s');
    t.click('.menu');
    ok(t.of('openVideo').length === 2, 'the menu button: nothing');
  }
  for (const url of ['/@BBC/videos', '/results?search_query=x', '/feed/subscriptions']) {
    const t = setup(url, HOME); await sleep(20);
    t.click('.tile .text');
    ok(t.of('openVideo').length === 1, 'the same on ' + url);
  }
  {
    const t = setup('/', HOME); await sleep(20);
    t.api.setMiniVideo('aaaaaaaaaa1');
    t.click('.tile .pic');
    ok(t.of('expandMini').length === 1 && t.of('openVideo').length === 0, 'the video in the mini player: made big, as before');
  }

  console.log('where it stays as it was');
  {
    const t = setup('/watch?v=zzzzzzzzzz9', PLAYER + HOME, { video: { paused: false, time: 5 } }); await sleep(20);
    t.click('.tile .pic');
    ok(t.of('openVideo').length === 0 && t.routed() === 1, 'a video under a video: in place, YouTube\'s own way');
  }
  {
    const t = setup('/', HOME, { cfg: { openOver: undefined } }); await sleep(20);
    t.click('.tile .pic');
    ok(t.of('openVideo').length === 0 && t.routed() === 1, 'an app that can\'t: YouTube\'s own way');
    const u = setup('/', HOME, { filters: noLoop }); await sleep(20);
    u.click('.tile .pic');
    ok(u.of('openVideo').length === 0 && u.routed() === 1, 'turned off in the filters: YouTube\'s own way');
  }
  {
    const t = setup('/', HOME); await sleep(20);
    t.win.history.pushState({}, '', '/watch?v=eeeeeeeeee5');
    ok(/inside it \(not a link the app caught\) 1x/.test(t.api.diagnose()), 'a video YouTube opens some other way: in the diagnostics');
  }
  {
    const t = setup('/detox-spare', ''); await sleep(20);
    ok(!t.api && t.posts.length === 0, 'the app\'s empty page in waiting: nothing runs there');
  }

  console.log('the video\'s own page');
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { video: { muted: true } });
    await sleep(120);
    ok(t.st.paused, 'YouTube gets a moment to start it itself');
    await sleep(600);
    ok(!t.st.paused && !t.st.muted, 'it didn\'t: started, with sound');
    ok(t.of('videoUp').length === 1, 'the app is told: the page can show');
    await sleep(1300);
    t.st.paused = true; t.st.plays = 0;
    await sleep(1300);
    ok(t.st.paused && t.st.plays === 0, 'once it has played, a pause stays a pause');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { video: { muted: true, paused: false, time: 1 } });
    let un = 0; t.doc.getElementById('movie_player').unMute = () => { un++; };
    await sleep(400);
    ok(!t.st.muted && un >= 1 && t.st.plays === 0, 'YouTube started it silently: the sound comes on (YouTube\'s player told too)');
    ok(t.of('videoUp').length === 1, 'and it shows at once');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { video: { ready: 0 } });
    let asked = 0; t.doc.getElementById('movie_player').playVideo = () => { asked++; t.st.ready = 4; t.st.paused = false; t.st.time = 0.5; };
    await sleep(1100);
    ok(asked === 1 && !t.st.paused, 'nothing loaded yet: YouTube\'s player is asked to play');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER.replace('<video>', '<button class="ytp-large-play-button">Play</button><video>'), { video: { ready: 0 } });
    let tapped = 0; t.doc.querySelector('.ytp-large-play-button').addEventListener('click', () => { tapped++; t.st.ready = 4; t.st.paused = false; t.st.time = 0.5; });
    await sleep(1100);
    ok(tapped === 1 && !t.st.paused, 'no such player: its big play button is pressed');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { video: { refuse: true } });
    await sleep(1000);
    ok(t.of('videoUp').length === 0, 'not playing yet: the picture stays a little');
    await sleep(1100);
    ok(t.of('videoUp').length === 1, 'the page has been there a while: it shows anyway');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { video: { paused: false, time: 1 } });
    await sleep(250);
    const e = new t.win.Event('touchend', { bubbles: true }); e.touches = []; e.changedTouches = [];
    t.doc.querySelector('video').dispatchEvent(e);
    t.st.paused = true; t.st.plays = 0; t.fire('pause');
    await sleep(1200);
    ok(t.st.paused && t.st.plays === 0, 'you pause it in its first second: it stays paused');
  }
  for (const nav of ['back_forward', 'reload']) {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { nav });
    await sleep(1200);
    ok(t.st.paused && t.st.plays === 0, 'come to by ' + nav + ': not started by the app');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { prefs: { pip: false } }); await sleep(100);
    t.api.leave(false); await sleep(1300);
    ok(t.st.paused, 'you went to another site meanwhile (sound off elsewhere): it doesn\'t start');
    const u = setup('/watch?v=aaaaaaaaaa1', PLAYER); await sleep(100);
    u.api.enteredBackground(); await sleep(1300);
    ok(u.st.paused, 'you left the app meanwhile: it waits');
    u.api.foregrounded(); await sleep(1100);
    ok(!u.st.paused, 'and starts when you\'re back');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { cfg: { openOver: undefined } });
    await sleep(1200);
    ok(t.st.paused && t.of('videoUp').length === 0, 'an app that can\'t: nothing of this');
  }

  console.log('into the mini player, and back');
  {
    const t = setup('/watch?v=aaaaaaaaaa1', '<div id="app"></div>');
    ok(t.api.enterMini() === 'ok', 'thrown into the mini player before its player is there');
    ok(!!t.doc.getElementById('detox-mini-mode'), 'nothing but black shows meanwhile');
    await sleep(100);
    t.doc.getElementById('app').innerHTML = PLAYER;
    await sleep(1700);
    ok(t.doc.querySelector('video').hasAttribute('data-detox-mini'), 'its player comes: the video fills the mini player');
    ok(!t.st.paused && !t.st.muted, 'and plays, with sound');
    await sleep(300);
    ok(t.of('miniPlaying').length === 1, 'the app takes its spinner away');
    t.api.miniToggle(); t.st.plays = 0; await sleep(1200);
    ok(t.st.paused && t.st.plays === 0, 'its pause button holds');
    t.api.exitMini();
    ok(!t.doc.getElementById('detox-mini-mode') && !t.doc.querySelector('video').hasAttribute('data-detox-mini'), 'big again: as it was');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { video: { refuse: true } }); await sleep(100);
    const drag = (type, y) => { const e = new t.win.Event(type, { bubbles: true, cancelable: true }); const p = { clientX: 200, clientY: y, target: t.doc.querySelector('video') };
      e.touches = type === 'touchend' ? [] : [p]; e.changedTouches = [p]; t.doc.querySelector('video').dispatchEvent(e); };
    t.doc.elementFromPoint = () => t.doc.querySelector('video');
    drag('touchstart', 100); [120, 150, 190].forEach((y) => drag('touchmove', y)); drag('touchend', 190);
    const m = t.of('minimize')[0];
    ok(m && m.swap && m.loading === true && m.paused === false, 'pulled down before it plays: goes to the mini player as "starting", not as paused');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { nav: 'reload' }); await sleep(20);
    ok(t.api.minimize(false) === 'close' && t.of('closeVideo').length === 1, 'back from a paused video, nothing before it: closes over the page underneath');
    ok(t.went.length === 0, 'and nothing loads');
    t.win.history.pushState({}, '', '/watch?v=fffffffff6'); await sleep(20);
    ok(t.api.minimize(true) === 'back' && t.of('closeVideo').length === 1, 'with a video before it: back to that one');
    t.st.paused = false; t.st.time = 3;
    ok(t.api.minimize(false) === 'mini' && t.of('minimize').length === 1, 'playing: into the mini player');
  }
  {
    const t = setup('/watch?v=aaaaaaaaaa1', PLAYER, { cfg: { openOver: undefined } }); await sleep(20);
    t.api.minimize(false);
    ok(t.of('closeVideo').length === 0 && t.went.length === 1, 'an app that can\'t: loads YouTube\'s home, as before');
    ok(/videos open over the page: off \(not in this app\)/.test(t.api.diagnose()), 'the diagnostics say so');
  }

  console.log((failed ? 'FAILED ' + failed + ', ' : '') + 'passed ' + passed);
  process.exit(failed ? 1 : 0);
})();
