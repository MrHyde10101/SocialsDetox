/*
 * Socials Detox filter engine.
 * Injected at document start into instagram.com, m.youtube.com and facebook.com (main frame only).
 * All filtering comes from filters.json (data only: selectors, URL patterns, texts).
 * window.__detoxConfig = { site, rules, prefs, mini } is set just before this script runs.
 */
(function () {
  'use strict';
  if (window.__detox) return;
  if (location.pathname === '/detox-spare') return;   // the app's empty page, waiting for the next video

  var cfg = window.__detoxConfig || {};
  var HIDDEN = 'data-detox-hidden';
  var S = {
    site: cfg.site || '',
    rules: cfg.rules || {},
    prefs: cfg.prefs || {},
    style: null,
    path: null,
    timer: null,
    markers: {},
    markerAt: {},
    checks: new WeakMap(),
    hiddenKeys: {},
    edgeBars: {},
    freshUntil: Date.now() + 2000
  };
  // Height of the home-indicator area in CSS pixels (from the app; WebKit reports 0 to most pages).
  var INSET_BOTTOM = +cfg.insetBottom || 0;
  // Set while the app itself pauses a video (and while the lock screen's buttons act).
  var own = { mode: false, pause: false };
  function asApp(kind, fn) {
    own[kind] = true;
    try { return fn(); } finally { own[kind] = false; }
  }
  // errors the engine caught (it never lets one break the page), for the diagnostics
  var errLog = [];
  function noteError(where, e) {
    var line = where + ': ' + (e && e.message ? e.message : String(e));
    if (errLog.length && errLog[errLog.length - 1].indexOf(line) >= 0) return;
    errLog.push(new Date().toISOString().slice(11, 19) + ' ' + line);
    if (errLog.length > 20) errLog.shift();
  }
  // A short log of what YouTube's video did (Settings → Copy YouTube video log), for fixing
  // playback without a phone to test on.
  var vlog = [];
  // Video fullscreen, as last told to the app (see "video fullscreen" below). Declared here because
  // foregrounded() reads it in the separate mini page too, which never gets that far.
  var FS = { on: false, at: 0, seen: false, video: null, resetAt: 0, tries: 0, own: false, timer: null, wait: null, log: [] };
  // A YouTube video opening over the page it was tapped on (see "a video opens over the page").
  var OV = { start: null, opened: 0, inside: 0, last: 0, said: '', log: [] };
  function vl(msg) {
    if (S.site !== 'youtube') return;
    vlog.push(new Date().toISOString().slice(11, 23) + ' ' + msg);
    if (vlog.length > 150) vlog.shift();
  }
  // The real presentation mode (the page is shown "inline" while the video floats, see below).
  var MODE = (function () {
    try { return Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'webkitPresentationMode'); } catch (e) { return null; }
  })();
  function modeOf(v) {
    try { return MODE && MODE.get ? MODE.get.call(v) : v.webkitPresentationMode; } catch (e) { return 'inline'; }
  }
  // Whether the page is really out of sight (the app in the background): YouTube's page is told it
  // never is (keepPlayingInBackground), so the real answer is kept here first.
  var REAL_HIDDEN = (function () {
    try { return Object.getOwnPropertyDescriptor(Document.prototype, 'hidden'); } catch (e) { return null; }
  })();
  function reallyHidden() {
    try { return REAL_HIDDEN && REAL_HIDDEN.get ? !!REAL_HIDDEN.get.call(document) : !!document.hidden; } catch (e) { return false; }
  }

  // Make the page behave like an app instead of a web page:
  // no tap flashes, no long-press link menus, no text-selection loupe (inputs still work),
  // no double-tap zoom (so double taps reach the page: like a post, skip 10 s on a video).
  var APP_CSS = [
    'html{-webkit-tap-highlight-color:rgba(0,0,0,0)!important;-webkit-text-size-adjust:100%;touch-action:manipulation}',
    'a,img,video{-webkit-touch-callout:none!important;-webkit-user-drag:none!important}',
    'body{-webkit-user-select:none;user-select:none}',
    'input,textarea,[contenteditable],[contenteditable] *{-webkit-user-select:text;user-select:text}',
    // a photo being zoomed: its copy is what you see (see "pinch a photo to zoom")
    '[data-detox-iz]{opacity:0!important}',
    // while you write a reply to a story the page stays put (see "replying to a story")
    'html[data-detox-story-reply],html[data-detox-story-reply] *{touch-action:pan-x!important}',
    'html[data-detox-story-reply] textarea,html[data-detox-story-reply] [contenteditable]{touch-action:pan-y!important}'
  ].join('\n');

  // (The browser's zoom is blocked natively by the app; Instagram's photos have their own, see
  // setupPhotoZoom. Rewriting the page's viewport tag fought with Instagram's own code and made the
  // feed jump, so the page's viewport is left alone.)

  function post(msg) {
    try { window.webkit.messageHandlers.detox.postMessage(msg); } catch (e) { /* not in the app */ }
  }

  // ------------------------------------------------------------ helpers
  function R() { return (S.rules && S.rules[S.site]) || {}; }
  function list(x) { return Array.isArray(x) ? x : []; }
  function norm(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
  // a text as a rule sees it. Facebook's icons are letters of a font of its own (private-use
  // characters), often in the same text as a label ("Ad" and the globe), after a "·".
  var ICONS = /[\uE000-\uF8FF]|[\uDB80-\uDBFF][\uDC00-\uDFFF]|[\u200B-\u200F\u2060\uFEFF\u034F]/g;
  function label(s) {
    if (S.site !== 'facebook') return norm(s);
    return norm((s || '').replace(ICONS, ' ')).replace(/^[·•\s]+|[·•\s]+$/g, '');
  }
  function re(src) { try { return new RegExp(src); } catch (e) { return null; } }
  function qsa(sel, root) {
    try { return (root || document).querySelectorAll(sel); } catch (e) { return []; }
  }

  // ------------------------------------------------------------ the post something is in
  // Instagram's posts are <article>s. On Facebook's mobile site a post is an item of the feed's list
  // (FL_POST), and parts of it can be items too: a post shared inside it, and in some versions its
  // header, text, video and buttons each. The post is the outermost one.
  function postOf(el) {
    if (!el || !el.closest) return null;
    if (S.site !== 'facebook') return el.closest('article');
    var sel = flPostSels(R().feedLimit).join(', '), out = null;
    for (var a = el.closest(sel); a; a = a.parentElement && a.parentElement.closest(sel)) out = a;
    return out;
  }
  function postCount() {   // for the logs
    return S.site === 'facebook' ? FBL.items : document.getElementsByTagName('article').length;
  }

  // ------------------------------------------------------------ Instagram: who moves the page
  // Since iOS 27, WebKit moves the page by itself when content above the screen changes size
  // (scroll anchoring, new in Safari 27). The engine makes up for the posts it collapses itself
  // (keepInPlace), so on Instagram the browser's own adjusting is off ("scrollAnchoring": false in
  // the filters gives overflow-anchor:none); since 381 the app keeps the post you're looking at in
  // place for every change above it, Instagram's too (holdCheck). Every script scroll of the page is noted with who
  // asked for it, for the diagnostics. With "scrollGuard" in the filters, a big one from
  // Instagram's own script on the home feed is dropped: more than 1.5 screens away, not to the
  // top, not in the first 3 s on the page, and not making up for the page growing by about as
  // much. (Build 351's diagnostics: the feed thrown from 313 to 2712 while the page grew by one
  // post, with no finger on the screen.)
  var SG = { own: 0, why: '', log: [], last: null, blocked: 0 };
  // the app putting you back where you were on the feed (see backArrive): declared here, the
  // guard and the first page check run before the code further down
  var BACK = { spot: null, run: null, timer: null };
  // the post you're looking at, kept in place (see holdCheck); scripted: how far script scrolls
  // that may have made up for a change already moved the page since the last check
  var HOLD = { el: null, key: '', y: 0, h: 0, n: 0, scripted: 0, raf: 0, count: 0, total: 0, log: [], recent: [], pausedUntil: 0, wakeAt: 0, frames: 0 };
  // when something last happened on the page (a touch, a scroll, the page changing, a video or a
  // picture loading): the app's own checks on Instagram rest while nothing does (see holdWake)
  var ACT = { at: Date.now() };
  function ownScroll(why, fn) {
    var prev = SG.why;
    SG.own++;
    SG.why = why;
    try { return fn(); } finally { SG.own--; SG.why = prev; }
  }

  function sgTime() { return new Date().toTimeString().slice(0, 8); }

  // the first frames of the stack that aren't the engine's (Instagram's file and position)
  function sgCaller() {
    var st = '';
    try { st = String(new Error().stack || ''); } catch (e) { return ''; }
    var out = [], lines = st.split('\n');
    for (var i = 0; i < lines.length && out.length < 2; i++) {
      var l = lines[i].trim();
      if (!l || l === 'Error' || /^(at )?(sgCaller|sgJudge|sgJudgeNow|sgNote|sgWrapped|ownScroll)\b/.test(l)) continue;
      out.push(l.replace(/https?:\/\/[^\s@()]*\/([^\/\s@()]+)/g, '$1').slice(0, 70));
    }
    return out.join(' < ') || 'unknown';
  }

  function sgNote(body) {
    var last = SG.log[SG.log.length - 1];
    if (last && last.body === body) { last.n++; last.t = sgTime(); return; }
    SG.log.push({ t: sgTime(), body: body, n: 1 });
    if (SG.log.length > 14) SG.log.shift();
  }

  // true: let the scroll happen (never throws: an engine fault lets the page scroll as usual)
  function sgJudge(kind, to) {
    try { return sgJudgeNow(kind, to); } catch (e) { return true; }
  }

  function sgJudgeNow(kind, to) {
    if (typeof to !== 'number' || !isFinite(to)) return true;
    var from = window.scrollY || 0;
    to = Math.max(0, to);
    var d = to - from;
    if (Math.abs(d) < 2) return true;
    var block = false, g = R().scrollGuard;
    if (!SG.own && g && S.lastPage === 'home') {
      var vh = window.innerHeight || 800, now = Date.now();
      var se = document.scrollingElement || document.documentElement, h = se ? se.scrollHeight : 0;
      var grew = h - (S.docH || h);
      var far = Math.abs(d) > vh * (+g.screens || 1.5);
      var toTop = to < (+g.topZone || 60);
      var placed = BACK.run && BACK.run.okAt;
      var arriving = !placed && (now - (S.pathAt || 0) < (+g.afterArrival || 3000) || !!BACK.run);
      var makesUp = grew * d > 0 && Math.abs(grew) >= Math.abs(d) * 0.7;
      block = far && !toTop && !arriving && !makesUp;
    }
    var who = SG.own ? 'app (' + (SG.why || '?') + ')' : 'page';
    if (block || (Math.abs(d) >= 300 && SG.why !== 'kept the post in place')) {   // the hold has its own log
      sgNote(who + ' ' + kind + ' ' + Math.round(from) + ' -> ' + Math.round(to) + (block ? ' BLOCKED' : '') +
        (SG.own ? '' : ' [' + sgCaller() + ']'));
    }
    SG.last = { at: Date.now(), kind: kind, who: who, block: block };
    if (block) SG.blocked++;
    return !block;
  }

  // where scrollIntoView / focus would take the page (null: nowhere, it's already in view)
  function intoViewTarget(el, arg) {
    var r;
    try { r = el.getBoundingClientRect(); } catch (e) { return null; }
    if (!r || (!r.width && !r.height)) return null;
    var vh = window.innerHeight || 800, y = window.scrollY || 0;
    var block = arg === false ? 'end' : (arg && typeof arg === 'object' && arg.block) || 'start';
    if (block === 'nearest') {
      if (r.top >= 0 && r.bottom <= vh) return null;
      block = r.top < 0 ? 'start' : 'end';
    }
    if (block === 'end') return y + r.bottom - vh;
    if (block === 'center') return y + r.top + r.height / 2 - vh / 2;
    return y + r.top;
  }

  function guardPageScroll() {
    var W = window, EP = Element.prototype, HP = HTMLElement.prototype;
    function isDoc(el) {
      return el === document.scrollingElement || el === document.documentElement ||
        (el === document.body && document.compatMode === 'BackCompat');
    }
    // scrollTo(x, y) or scrollTo({ top, left, behavior })
    function targetOf(a, b, rel) {
      var y = a && typeof a === 'object' ? a.top : b;
      if (y == null) return null;
      y = +y;
      if (!isFinite(y)) return null;
      return rel ? (W.scrollY || 0) + y : y;
    }
    // runs the real call and notes how far it really moved the page, for holdCheck: Instagram's
    // own scrolls and the app's keep-in-place may be making up for a change above the screen
    // (the app's other scrolls are on purpose: back to where you were, a drag on the video bar)
    function counted(fn, self, args) {
      var y0 = W.scrollY || 0;
      try { return fn.apply(self, args); } finally {
        if (!SG.own || SG.why === 'keep in place') HOLD.scripted += (W.scrollY || 0) - y0;
      }
    }
    ['scrollTo', 'scroll', 'scrollBy'].forEach(function (name) {
      var orig = W[name];
      if (typeof orig !== 'function') return;
      W[name] = function sgWrapped(a, b) {
        var to = targetOf(a, b, name === 'scrollBy');
        if (to !== null && !sgJudge(name, to)) return undefined;
        return counted(orig, this == null ? W : this, arguments);
      };
    });
    ['scrollTo', 'scroll', 'scrollBy'].forEach(function (name) {
      var orig = EP[name];
      if (typeof orig !== 'function') return;
      EP[name] = function sgWrapped(a, b) {
        if (isDoc(this)) {
          var to = targetOf(a, b, name === 'scrollBy');
          if (to !== null && !sgJudge('element.' + name, to)) return undefined;
        }
        return counted(orig, this, arguments);
      };
    });
    var st = Object.getOwnPropertyDescriptor(EP, 'scrollTop');
    if (st && st.set && st.configurable) {
      Object.defineProperty(EP, 'scrollTop', {
        configurable: true,
        enumerable: st.enumerable,
        get: st.get,
        set: function sgWrapped(v) {
          if (isDoc(this) && !sgJudge('scrollTop', +v)) return;
          counted(st.set, this, [v]);
        }
      });
    }
    var siv = EP.scrollIntoView;
    if (typeof siv === 'function') {
      EP.scrollIntoView = function sgWrapped(arg) {
        var to = intoViewTarget(this, arg);
        if (to !== null && !sgJudge('scrollIntoView', to)) return undefined;
        return counted(siv, this, arguments);
      };
    }
    // WebKit's own one (not watched before 381)
    var sivn = EP.scrollIntoViewIfNeeded;
    if (typeof sivn === 'function') {
      EP.scrollIntoViewIfNeeded = function sgWrapped(center) {
        var to = intoViewTarget(this, { block: 'nearest' });   // null: already in view, no scroll
        if (to !== null && center !== false) to = intoViewTarget(this, { block: 'center' });
        if (to !== null && !sgJudge('scrollIntoViewIfNeeded', to)) return undefined;
        return counted(sivn, this, arguments);
      };
    }
    var focus = HP.focus;
    if (typeof focus === 'function') {
      HP.focus = function sgWrapped(opts) {
        if (!(opts && opts.preventScroll)) {
          var to = intoViewTarget(this, { block: 'nearest' });
          if (to !== null && !sgJudge('focus', to)) return focus.call(this, { preventScroll: true });
        }
        return counted(focus, this, arguments);
      };
    }
  }
  // Facebook too since 471, only to log who scrolls the page (no "scrollGuard" in its filters, so
  // nothing is blocked): its feed was jumping
  if ((S.site === 'instagram' || S.site === 'facebook') && !cfg.mini) {
    S.pathAt = Date.now();
    try { guardPageScroll(); } catch (e) { /* the page scrolls as usual */ }
  }

  // ------------------------------------------------------------ Instagram: no live connection while you're elsewhere
  // Instagram's page keeps connections open for new messages. As long as one is open you count as being
  // on Instagram, which is the likely reason that no notifications came while you were on YouTube in the
  // app. So with message notifications on, a few seconds after you've left Instagram for
  // another site or for another app, its connections are closed and new ones held off; back on it,
  // Instagram connects again by itself ("online" makes it hurry). Filters: "offlineAway". Since 771.
  var LIVE = { away: false, open: [], closed: 0, refused: 0, timer: null };
  function liveOn() { return S.site === 'instagram' && !cfg.mini && !cfg.sheet && !!R().offlineAway && !!S.prefs.messageAlerts; }
  function setupLive() {
    var Real = window.WebSocket;
    if (typeof Real !== 'function' || typeof Proxy !== 'function') return;
    var Shell = new Proxy(Real, {
      construct: function (target, args, as) {
        var ws = Reflect.construct(target, args, as === Shell ? target : as);
        if (LIVE.away && liveOn()) {
          LIVE.refused++;
          try { ws.close(); } catch (e) { /* ignore */ }   // fails like one without internet
          return ws;
        }
        LIVE.open.push(ws);
        ws.addEventListener('close', function () { LIVE.open = LIVE.open.filter(function (o) { return o !== ws; }); });
        return ws;
      }
    });
    window.WebSocket = Shell;
  }
  // on: you're on Instagram (true) or away (false)
  function liveSet(on) {
    clearTimeout(LIVE.timer);
    if (S.site !== 'instagram') return 'not here';
    if (on) {
      var was = LIVE.away;
      LIVE.away = false;
      if (was) setTimeout(function () { try { window.dispatchEvent(new Event('online')); } catch (e) { /* ignore */ } }, 50);
      return 'on';
    }
    if (!liveOn()) return 'left alone';
    LIVE.away = true;
    LIVE.open.slice().forEach(function (ws) { try { ws.close(); LIVE.closed++; } catch (e) { /* ignore */ } });
    return 'away';
  }
  // left for another site in the app: a moment for what's still being sent
  function liveLeave() {
    clearTimeout(LIVE.timer);
    if (liveOn()) LIVE.timer = setTimeout(function () { if (S.away) liveSet(false); }, 4000);
  }
  function liveDescribe() {
    return (liveOn() ? 'closed while you are away' : 'left alone') + '; open now ' + LIVE.open.length + ', closed ' + LIVE.closed +
      ', held off ' + LIVE.refused + (LIVE.away ? ', away' : '');
  }
  if (S.site === 'instagram' && !cfg.mini) {
    try { setupLive(); } catch (e) { noteError('live', e); }
    window.addEventListener('touchstart', function () { if (LIVE.away) liveSet(true); }, { passive: true, capture: true });
  }

  // ------------------------------------------------------------ Instagram: suggested posts never reach the page
  // Hiding posts in Instagram's feed is what makes it jump. Its list puts posts in and takes them
  // out around the screen using the heights it measured, and posts the app hid (2 or 3 for every
  // real one) throw those heights off, so the feed moves even with no finger on the screen
  // (build 371's diagnostics; the same is known from ad blockers on instagram.com: "scrolling
  // issues on Instagram ... a side-effect of using most adblockers that filter out sponsored
  // posts", and Firefox users' Facebook feed jumping stopped with uBlock Origin off). The way
  // others solved it, and what the app now does: take them out of the feed's data before
  // Instagram's own code sees it, so its list only ever holds posts you follow. The home feed comes
  // as JSON (POST /graphql/query, and the first page inside the HTML) with the posts at
  // data.xdt_api__v1__feed__timeline__connection.edges[].node: node.media for accounts you follow,
  // node.explore_story for accounts you don't, node.suggested_users for "Suggested for you" cards,
  // node.ad for ads, node.end_of_feed_demarcator for "You're all caught up". JSON.parse, Response's
  // json() and XMLHttpRequest's json response are watched; only text holding that key is looked
  // into. Once you've seen everything you follow (Instagram's caught-up item, or 2 pages in a row
  // with nothing you follow) the feed stops asking for more: no endless loading of suggestions.
  // The hiding further down stays as a backstop for anything this misses ("feedData" in the
  // filters; diagnostics: "feed data").
  var FD_KEY = 'xdt_api__v1__feed__timeline__connection';
  // Since 401 also your own limit on the home feed (Settings): posts past the
  // most you chose (prefs.feedMax, counted once per post) come out too, the feed stops loading,
  // and the app's "You're all caught up" shows after the last post, outside Instagram's list.
  // (401's "last n days" went in 431: the ranked feed isn't in date order, so a post from 5 days
  // ago could come before yesterday's, and the cut-off stopped the feed with newer posts to come.)
  var FD = { responses: 0, kept: 0, drop: { suggested: 0, users: 0, ad: 0, inEnd: 0, over: 0 }, ends: 0, notFollowing: 0,
             unknown: {}, empty: 0, stops: 0, stopWhy: '', storyAds: 0, log: [], seen: null, ids: {}, count: 0, ended: '' };

  function fdRule() {
    var r = R().feedData;
    if (!r) return null;
    r = r === true ? {} : r;
    return active(r) ? r : null;
  }

  function fdIsAd(x) {
    var m = x && x.media;
    return !!(x && (x.ad || x.ad_id || (m && (m.ad_id || m.is_sponsored || m.product_type === 'ad'))));
  }

  function fdKind(node) {
    if (!node || typeof node !== 'object') return 'other';
    if (fdIsAd(node)) return 'ad';
    if (node.explore_story) return 'suggested';
    if (node.suggested_users) return 'users';
    if (node.end_of_feed_demarcator) return 'end';
    if (node.media && typeof node.media === 'object') return 'post';
    return 'other';
  }

  function fdKeys(node) {
    if (!node || typeof node !== 'object') return String(node);
    return Object.keys(node).filter(function (k) { return node[k] != null; }).sort().join('+').slice(0, 80) || '(empty)';
  }

  // "You're all caught up" carries its own groups of posts below it (suggested ones, older ones)
  function fdEnd(d, ads) {
    var groups = d && d.group_set && d.group_set.groups;
    if (!Array.isArray(groups)) return;
    groups.forEach(function (g) {
      if (!g || !Array.isArray(g.feed_items)) return;
      g.feed_items = g.feed_items.filter(function (it) {
        var drop = !!(it && (it.explore_story || it.suggested_users || (ads && fdIsAd(it))));
        if (drop) FD.drop.inEnd++;
        return !drop;
      });
    });
  }

  function fdLog(msg) {
    FD.log.push(sgTime() + ' ' + msg);
    if (FD.log.length > 8) FD.log.shift();
  }

  function fdConnection(conn, rule) {
    if (!conn || typeof conn !== 'object' || !Array.isArray(conn.edges)) return;
    var ads = !!S.prefs.blockAds, before = conn.edges.length, posts = 0, dropped = 0, sawEnd = false, over = false;
    var max = +S.prefs.feedMax || 0;
    conn.edges = conn.edges.filter(function (e) {
      var node = e && e.node, k = fdKind(node);
      if (k === 'post') {
        var m = node.media, id = String(m.pk || m.id || m.code || '');
        // an account on your AI-slop list (see "AI slop"); never counts towards your limit
        var sl = '';
        try { sl = slIgPost(m); } catch (e) { noteError('slop data', e); }
        if (sl === 'drop') { dropped++; return false; }
        if (!id || !FD.ids[id]) {   // a post already shown (the feed asked again) stays
          if (max > 0 && FD.count >= max) { FD.drop.over++; dropped++; over = true; return false; }
          if (id) FD.ids[id] = 1;
          FD.count++;
        }
        posts++;
        var u = node.media.user, fs = u && u.friendship_status;
        if (fs && fs.following === false) FD.notFollowing++;   // for the diagnostics only (your own posts look the same)
        return true;
      }
      if (k === 'end') { sawEnd = true; FD.ends++; fdEnd(node.end_of_feed_demarcator, ads); return true; }
      if (k === 'suggested' || k === 'users' || (k === 'ad' && ads)) { FD.drop[k]++; dropped++; return false; }
      if (k === 'other') { var ks = fdKeys(node); FD.unknown[ks] = (FD.unknown[ks] || 0) + 1; }
      return true;
    });
    FD.responses++;
    FD.kept += posts;
    var stop = '';
    if (sawEnd) stop = 'you\'re all caught up';
    else if (over) stop = 'the most posts you chose (' + max + ')';
    else if (before && !posts && dropped) {
      FD.empty++;
      if (FD.empty >= (+rule.stopAfterEmpty || 2)) stop = FD.empty + ' pages in a row with nothing you follow';
    } else if (posts) FD.empty = 0;
    if (stop && rule.stop !== false) {
      var pi = conn.page_info || conn.pageInfo;
      if (pi && typeof pi === 'object') {
        if ('has_next_page' in pi || !('hasNextPage' in pi)) pi.has_next_page = false;
        if ('hasNextPage' in pi) pi.hasNextPage = false;
        FD.stops++;
        FD.stopWhy = stop;
        // Instagram's own caught-up item shows its own end; otherwise the app's
        if (!sawEnd) fdEndSoon(over ? max : 0);
      } else {
        stop += ' (no page info to stop it)';
        // past your limit every new post is taken out anyway: the feed has ended for you
        if (over && !sawEnd) fdEndSoon(max);
      }
    }
    fdLog(before + ' items: ' + posts + ' kept' + (dropped ? ', ' + dropped + ' taken out' : '') + (sawEnd ? ', caught-up item' : '') +
      (stop ? '; no more loading: ' + stop : ''));
  }

  function fdWalk(o, d, rule) {
    if (!o || typeof o !== 'object' || d > 40) return;
    if (Array.isArray(o)) {
      for (var i = 0; i < o.length; i++) if (o[i] && typeof o[i] === 'object') fdWalk(o[i], d + 1, rule);
      return;
    }
    if (Object.prototype.hasOwnProperty.call(o, FD_KEY)) fdConnection(o[FD_KEY], rule);
    var su = o.xdt_injected_story_units;
    if (su && typeof su === 'object' && S.prefs.blockAds && Array.isArray(su.ad_media_items) && su.ad_media_items.length) {
      FD.storyAds += su.ad_media_items.length;
      su.ad_media_items = [];
    }
    for (var k in o) {
      if (k === FD_KEY) continue;
      var v = o[k];
      if (v && typeof v === 'object') fdWalk(v, d + 1, rule);
    }
  }

  function fdCheck(out, text) {
    if (!out || typeof out !== 'object') return;
    if (typeof text === 'string' && text.indexOf(FD_KEY) < 0 && text.indexOf('xdt_injected_story_units') < 0) return;
    var rule = fdRule();
    if (!rule) return;
    if (FD.seen) {
      if (FD.seen.has(out)) return;
      FD.seen.add(out);
    }
    fdWalk(out, 0, rule);
  }

  function fdInstall() {
    try { FD.seen = new WeakSet(); } catch (e) { FD.seen = null; }
    var parse = JSON.parse;
    JSON.parse = function detoxParse(text) {
      var out = parse.apply(this, arguments);
      if (typeof text === 'string' && text.length > 200) {
        try { fdCheck(out, text); } catch (e) { noteError('feed data', e); }
      }
      return out;
    };
    var RP = window.Response && window.Response.prototype, rj = RP && RP.json;
    if (typeof rj === 'function') {
      RP.json = function () {
        return rj.apply(this, arguments).then(function (out) {
          try {
            if (out && typeof out === 'object' && (out[FD_KEY] || (out.data && out.data[FD_KEY]) || out.xdt_injected_story_units ||
                (out.data && out.data.xdt_injected_story_units))) fdCheck(out, null);
          } catch (e) { noteError('feed data', e); }
          return out;
        });
      };
    }
    var XP = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
    var rd = XP && Object.getOwnPropertyDescriptor(XP, 'response');
    if (rd && rd.get && rd.configurable) {
      Object.defineProperty(XP, 'response', {
        configurable: true,
        enumerable: rd.enumerable,
        get: function () {
          var out = rd.get.call(this);
          try {
            if (this.responseType === 'json' && out && typeof out === 'object' &&
                (out[FD_KEY] || (out.data && out.data[FD_KEY]))) fdCheck(out, null);
          } catch (e) { noteError('feed data', e); }
          return out;
        }
      });
    }
  }
  if (S.site === 'instagram' && !cfg.mini) {
    try { fdInstall(); } catch (e) { noteError('feed data', e); }
  }

  // ------------------------------------------------------------ AI slop: the data part
  // (Build 691; what it's for and the page part are under "AI slop" further down.) Declared up
  // here: YouTube's first page of data is parsed before the rest of the engine has run.
  var SLOP = { store: null, storeAt: 0, raw: null, rev: 0, aiPost: {}, aiVideo: {}, watch: {}, owner: {}, ownerN: 0, alias: {}, aliasN: 0,
               shown: {}, out: { ai: 0, list: 0, own: 0 }, covered: 0, shownN: 0, held: 0, blocked: 0, unblocked: 0, allowed: 0,
               fields: {}, fieldN: 0, data: 0, named: 0, log: [], touch: null, swallowUntil: 0, dlg: null, bar: null, seen: null,
               communityObj: null, community: null, communityN: 0, tileKey: '', tiles: null, aiKey: '', aiSet: null,
               textAt: 0, textHits: [], nameAt: 0, nameHits: [], checked: null, wcover: null };
  var SLOP_KEY = 'detox-slop';

  function slRule() {
    var r = R().slop;
    if (!r) return null;
    r = r === true ? {} : r;
    return active(r) ? r : null;
  }

  function slNote(msg) {
    SLOP.log.push(sgTime() + ' ' + msg);
    if (SLOP.log.length > 10) SLOP.log.shift();
  }

  // Your own list, kept in the site's own storage (so it's per site, as accounts are): b, accounts
  // you blocked; a, channels you allowed although the community list has them. Read again at most
  // every 2 s (another page of the same site may have changed it).
  function slStore() {
    var now = Date.now();
    if (SLOP.store && now - SLOP.storeAt < 2000) return SLOP.store;
    var raw = null, s = null;
    try { raw = window.localStorage.getItem(SLOP_KEY); } catch (e) { raw = null; }
    if (raw !== null && raw !== SLOP.raw) {
      try { s = JSON.parse(raw); } catch (e) { s = null; }
      SLOP.rev++;
    }
    s = s && typeof s === 'object' ? s : (SLOP.store || {});
    if (!s.b || typeof s.b !== 'object') s.b = {};
    if (!s.a || typeof s.a !== 'object') s.a = {};
    if (raw !== null) SLOP.raw = raw;
    SLOP.store = s;
    SLOP.storeAt = now;
    return s;
  }

  function slSave(fn) {
    SLOP.storeAt = 0;
    var s = slStore();
    fn(s);
    SLOP.rev++;
    try {
      SLOP.raw = JSON.stringify(s);
      window.localStorage.setItem(SLOP_KEY, SLOP.raw);
    } catch (e) { /* kept for this page only */ }
    SLOP.storeAt = Date.now();
  }

  // the community's list of YouTube slop channels ("community" in YouTube's filters: list, handles
  // without the @, space-separated; ids, channel ids), or null when off
  function slCommunity(rule) {
    var c = rule && rule.community;
    if (!c || typeof c !== 'object') return null;
    if (SLOP.communityObj === c) return SLOP.community;
    var set = Object.create(null), n = 0;
    String(c.list || '').split(/\s+/).forEach(function (h) { if (h) { set['@' + h.toLowerCase()] = 1; n++; } });
    String(c.ids || '').split(/\s+/).forEach(function (h) { if (h) { set[h.toLowerCase()] = 1; n++; } });
    SLOP.communityObj = c;
    SLOP.community = set;
    SLOP.communityN = n;
    return set;
  }

  // why an account's posts go: 'own' (your list), 'list' (the community's), '' (they stay). Your
  // own word wins: blocked beats everything, allowed beats the community list.
  function slWhy(keys, community) {
    if (!keys || !keys.length) return '';
    var s = slStore(), i;
    for (i = 0; i < keys.length; i++) if (s.b[keys[i]]) return 'own';
    for (i = 0; i < keys.length; i++) if (s.a[keys[i]]) return '';
    if (community) for (i = 0; i < keys.length; i++) if (community[keys[i]]) return 'list';
    return '';
  }

  // The other name of the same YouTube channel (its @handle and its channel id), learnt from
  // YouTube's data: a link on the page may give either.
  function slAlias(a, b) {
    if (!a || !b || SLOP.alias[a] === b) return;
    if (SLOP.aliasN > 6000) { SLOP.alias = {}; SLOP.aliasN = 0; }
    SLOP.alias[a] = b;
    SLOP.alias[b] = a;
    SLOP.aliasN += 2;
  }

  function slExpand(keys) {
    var out = [];
    (keys || []).forEach(function (k) {
      if (k && out.indexOf(k) < 0) out.push(k);
      var a = k && SLOP.alias[k];
      if (a && out.indexOf(a) < 0) out.push(a);
    });
    return out;
  }

  function slHandle(h) {
    try { h = decodeURIComponent(h); } catch (e) { /* as it is */ }
    return String(h).toLowerCase();
  }

  // the account an address names: YouTube '@handle' or the channel id ('uc…'); Instagram the
  // username; Facebook the name in the address, or 'id:' and the number (profile.php?id=…)
  var IG_RESERVED = /^(explore|reels?|direct|accounts|stories|p|tv|about|legal|developer|developers|web|challenge|emails|session|privacy|terms|your_activity|settings|notifications|nametag|create|lite|igtv|static|api|graphql|oauth|press|blog|help|ar|audio|locations|tags|threads|meta_verified)$/i;
  var FB_RESERVED = /^(home\.php|messages|notifications|friends|groups|watch|marketplace|bookmarks|menu|search|settings|reels?|stories|events|pages|gaming|saved|memories|login|logout|help|policies|privacy|hashtag|photo\.php|photos|story\.php|permalink\.php|video\.php|videos|composer|profile\.php|feed|find-friends|buddylist\.php|me|business|ads|places|fundraisers|jobs|weather|offers|games|live|news|lists|latest|creatorstudio|l\.php|sharer|sharer\.php|dialog|plugins|recover|checkpoint|onthisday|privacy_checkup|notes|media|commerce|campaign|reg|r\.php)$/i;
  function slKeysOfHref(href) {
    if (!href || typeof href !== 'string') return null;
    var path, q;
    try {
      var u = new URL(href, location.href);
      if (!/(^|\.)(youtube|instagram|facebook)\.com$/.test(u.hostname)) return null;
      path = u.pathname;
      q = u.search;
    } catch (e) { return null; }
    var m;
    if (S.site === 'youtube') {
      if ((m = /^\/(@[^\/?#]+)/.exec(path))) return [slHandle(m[1])];
      if ((m = /^\/channel\/(UC[\w-]{10,})/.exec(path))) return [m[1].toLowerCase()];
      return null;
    }
    if (S.site === 'instagram') {
      m = /^\/([A-Za-z0-9._]{1,30})\/?$/.exec(path);
      if (!m || IG_RESERVED.test(m[1])) return null;
      return [m[1].toLowerCase()];
    }
    if (S.site === 'facebook') {
      if (/^\/profile\.php/.test(path)) { m = /[?&]id=(\d+)/.exec(q); return m ? ['id:' + m[1]] : null; }
      m = /^\/(?:people\/[^\/]+\/(\d+)|([A-Za-z0-9.]{3,80}))\/?$/.exec(path);
      if (!m) return null;
      if (m[1]) return ['id:' + m[1]];
      if (FB_RESERVED.test(m[2])) return null;
      return [m[2].toLowerCase()];
    }
    return null;
  }

  // ---- YouTube: videos and channels taken out of YouTube's data before its page sees them (the
  // same way the ads and Instagram's suggested posts are). Each video or channel in a feed, a
  // search, or next to a video is one object in a list ("tiles" in the filters: the names YouTube
  // gives them); one from a channel on your list, or the community's, is taken out of its list;
  // one that carries YouTube's AI label ("aiTexts", the label's exact words anywhere in it) too,
  // except where you chose to see channels (Subscriptions, a channel's page): there it stays, and
  // the page covers it. The community list is for recommendations only, never your
  // Subscriptions or a channel's own page.
  var SL_TILES = 'videoWithContextRenderer compactVideoRenderer videoRenderer gridVideoRenderer lockupViewModel reelItemRenderer ' +
    'shortsLockupViewModel channelRenderer compactChannelRenderer gridChannelRenderer videoCardRenderer';
  function slTileSet(rule) {
    var key = Array.isArray(rule.tiles) ? rule.tiles.join(' ') : SL_TILES;
    if (SLOP.tileKey !== key || !SLOP.tiles) {
      SLOP.tileKey = key;
      SLOP.tiles = Object.create(null);
      key.split(/\s+/).forEach(function (k) { if (k) SLOP.tiles[k] = 1; });
    }
    return SLOP.tiles;
  }

  function slAiSet(rule) {
    var t = list(rule.aiTexts);
    if (!t.length) return null;
    var key = t.join('\n');
    if (SLOP.aiKey !== key) {
      SLOP.aiKey = key;
      SLOP.aiSet = Object.create(null);
      t.forEach(function (x) { if (x) SLOP.aiSet[norm(x)] = 1; });
    }
    return SLOP.aiSet;
  }

  // the video or channel object of one item of a list (a feed's item wraps its video in richItemRenderer.content)
  function slTileOf(el, tiles) {
    for (var k in el) {
      var v = el[k];
      if (!v || typeof v !== 'object') continue;
      if (k === 'richItemRenderer') {
        var c = v.content;
        if (c && typeof c === 'object') for (var k2 in c) if (tiles[k2] && c[k2] && typeof c[k2] === 'object') return c[k2];
        continue;
      }
      if (tiles[k]) return v;
    }
    return null;
  }

  // Who made it: the first channel link inside (its byline or its picture); a channel's own item
  // names itself (channelId).
  function slAuthor(o) {
    var out = { id: '', handle: '' }, n = 0;
    if (o && typeof o.channelId === 'string' && /^UC[\w-]{10,}$/.test(o.channelId)) out.id = o.channelId.toLowerCase();
    (function walk(x, d) {
      if (out.handle || !x || typeof x !== 'object' || d > 18 || ++n > 800) return;
      var be = x.browseEndpoint;
      if (be && typeof be.browseId === 'string' && /^UC[\w-]{10,}$/.test(be.browseId) && (!out.id || out.id === be.browseId.toLowerCase())) {
        out.id = be.browseId.toLowerCase();
        var m = typeof be.canonicalBaseUrl === 'string' && /^\/(@[^\/?#]+)/.exec(be.canonicalBaseUrl);
        if (m) { out.handle = slHandle(m[1]); return; }
      }
      for (var k in x) {
        if (k === 'browseEndpoint') continue;
        var v = x[k];
        if (v && typeof v === 'object') walk(v, d + 1);
        if (out.handle) return;
      }
    })(o, 0);
    return out;
  }

  function slKeys(who) {
    var k = [];
    if (who && who.handle) k.push(who.handle);
    if (who && who.id) k.push(who.id);
    return slExpand(k);
  }

  function slVideoId(o) {
    if (!o) return '';
    if (typeof o.videoId === 'string') return o.videoId;
    if (typeof o.contentId === 'string' && /^[\w-]{11}$/.test(o.contentId)) return o.contentId;
    var id = '', n = 0;
    (function walk(x, d) {
      if (id || !x || typeof x !== 'object' || d > 12 || ++n > 400) return;
      var we = x.watchEndpoint || x.reelWatchEndpoint;
      if (we && typeof we.videoId === 'string') { id = we.videoId; return; }
      for (var k in x) { walk(x[k], d + 1); if (id) return; }
    })(o, 0);
    return id;
  }

  // one of the label's exact words anywhere in it (not its title or description)
  var SL_SKIP = /^(title|headline|description|descriptionSnippet|attributedDescription|detailedMetadataSnippets|trackingParams|clickTrackingParams|loggingContext|thumbnail|thumbnails|image|avatar|commandContext)$/;
  function slTextIn(o, set, max) {
    var hit = '', n = 0;
    (function walk(x, d) {
      if (hit || d > 30 || ++n > (max || 3000)) return;
      if (typeof x === 'string') { if (x.length < 80 && set[norm(x)]) hit = norm(x); return; }
      if (!x || typeof x !== 'object') return;
      for (var k in x) {
        if (SL_SKIP.test(k)) continue;
        walk(x[k], d + 1);
        if (hit) return;
      }
    })(o, 0);
    return hit;
  }

  function slOwner(vid, who) {
    if (!vid || SLOP.owner[vid]) return;
    if (SLOP.ownerN > 4000) { SLOP.owner = {}; SLOP.ownerN = 0; }
    SLOP.owner[vid] = { id: who.id, handle: who.handle };
    SLOP.ownerN++;
  }

  // true: take this video or channel out
  function slTile(t, ctx) {
    var who = slAuthor(t), vid = slVideoId(t);
    if (who.id && who.handle) slAlias(who.id, who.handle);
    if (vid && (who.id || who.handle)) slOwner(vid, who);
    if (who.id || who.handle) SLOP.named++;
    var why = slWhy(slKeys(who), ctx.community);
    if (why) { SLOP.out[why]++; return true; }
    if (ctx.ai) {
      var label = slTextIn(t, ctx.ai);
      if (label) {
        if (ctx.keep) { if (vid) SLOP.aiVideo[vid] = label; return false; }
        SLOP.out.ai++;
        return true;
      }
    }
    return false;
  }

  function slWalk(o, d, ctx) {
    if (!o || typeof o !== 'object' || d > 70 || ++ctx.n > 300000) return;
    if (Array.isArray(o)) {
      for (var i = o.length - 1; i >= 0; i--) {
        var el = o[i];
        if (!el || typeof el !== 'object') continue;
        var t = slTileOf(el, ctx.tiles);
        if (t) { if (slTile(t, ctx)) o.splice(i, 1); continue; }
        slWalk(el, d + 1, ctx);
      }
      return;
    }
    for (var k in o) {
      var v = o[k];
      if (v && typeof v === 'object') slWalk(v, d + 1, ctx);
    }
  }

  // The page a browse response is for: YouTube's own name for it (FEsubscriptions, FEwhat_to_watch,
  // a channel's id), from its selected tab or its tracking parameters; '' when it doesn't say
  // (more of a feed as you scroll: then the page you're on).
  function slBrowseId(o) {
    try {
      var tabs = o.contents && (o.contents.singleColumnBrowseResultsRenderer || o.contents.twoColumnBrowseResultsRenderer);
      tabs = tabs && tabs.tabs;
      if (Array.isArray(tabs)) for (var i = 0; i < tabs.length; i++) {
        var tr = tabs[i] && tabs[i].tabRenderer;
        if (tr && tr.selected && tr.endpoint && tr.endpoint.browseEndpoint) return String(tr.endpoint.browseEndpoint.browseId || '');
      }
      var stp = o.responseContext && o.responseContext.serviceTrackingParams;
      if (Array.isArray(stp)) for (var j = 0; j < stp.length; j++) {
        var ps = stp[j] && stp[j].params;
        if (Array.isArray(ps)) for (var k = 0; k < ps.length; k++) if (ps[k] && ps[k].key === 'browse_id') return String(ps[k].value || '');
      }
    } catch (e) { /* not said */ }
    return '';
  }

  // A video's own page (its data: currentVideoEndpoint): whether it carries YouTube's AI label,
  // who made it, and (for the diagnostics, to learn the label's real words) short texts in it that
  // look like a label. Videos next to it and the comments aren't looked into.
  var SL_CAND = /(^|[^A-Za-z])(AI|A\.I\.)([^A-Za-z]|$)|synthetic|altered|generated|סינתטי|בינה מלאכותית/i;
  function slWatchData(root, vid, rule, tiles) {
    var w = SLOP.watch[vid] || (SLOP.watch[vid] = { ai: '', owner: null, cands: [] });
    var set = slAiSet(rule), n = 0;
    (function walk(x, d, path) {
      if (d > 45 || ++n > 60000) return;
      if (typeof x === 'string') {
        if (x.length > 80) return;
        var t = norm(x);
        if (!t) return;
        if (set && set[t] && !w.ai) w.ai = t;
        if (w.cands.length < 8 && SL_CAND.test(t) && !/title|description|headline|comment/i.test(path) && w.cands.indexOf(t) < 0) {
          w.cands.push(path.split('.').slice(-3).join('.') + '="' + t + '"');
        }
        return;
      }
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) {
        for (var i = 0; i < x.length; i++) {
          var el = x[i];
          if (el && typeof el === 'object' && slTileOf(el, tiles)) continue;
          walk(el, d + 1, path);
        }
        return;
      }
      for (var k in x) {
        if (/comment|playlist|secondaryResults|autoplay|^trackingParams$|^clickTrackingParams$|^thumbnails?$/i.test(k)) continue;
        if (!w.owner && /^(slimOwnerRenderer|videoOwnerRenderer|owner)$/.test(k) && x[k] && typeof x[k] === 'object') {
          var who = slAuthor(x[k]);
          if (who.id || who.handle) { w.owner = who; if (who.id && who.handle) slAlias(who.id, who.handle); }
        }
        walk(x[k], d + 1, path + '.' + k);
      }
    })(root, 0, '');
    if (w.owner) slOwner(vid, w.owner);
  }

  function slData(out) {
    var rule = slRule();
    if (!rule || !out || typeof out !== 'object') return;
    if (SLOP.seen) {
      if (SLOP.seen.has(out)) return;
      SLOP.seen.add(out);
    }
    var parts = Array.isArray(out) ? out : [out];   // (YouTube sometimes sends a list of parts)
    for (var i = 0; i < parts.length; i++) {
      var o = parts[i] && typeof parts[i] === 'object' && parts[i].response && typeof parts[i].response === 'object' ? parts[i].response : parts[i];
      if (!o || typeof o !== 'object') continue;
      var tiles = slTileSet(rule), page = pageOf(location.pathname), bid = slBrowseId(o);
      var subs = bid === 'FEsubscriptions' || (!bid && page === 'subscriptions');
      var chan = /^UC/.test(bid) || !!(o.metadata && o.metadata.channelMetadataRenderer) || (!bid && page === 'channel');
      var cv = o.currentVideoEndpoint, vid = cv && cv.watchEndpoint && cv.watchEndpoint.videoId;
      if (vid) slWatchData(o, vid, rule, tiles);
      slWalk(o, 0, { tiles: tiles, ai: slAiSet(rule), community: subs || chan ? null : slCommunity(rule), keep: subs || chan, n: 0 });
      SLOP.data++;
    }
  }

  function slInstall() {
    try { SLOP.seen = new WeakSet(); } catch (e) { SLOP.seen = null; }
    var parse = JSON.parse;
    JSON.parse = function detoxSlop(text) {
      var out = parse.apply(this, arguments);
      if (typeof text === 'string' && text.length > 3000 && out && typeof out === 'object' &&
          (text.indexOf('browseEndpoint') >= 0 || text.indexOf('currentVideoEndpoint') >= 0)) {
        try { slData(out); } catch (e) { noteError('slop data', e); }
      }
      return out;
    };
    var RP = window.Response && window.Response.prototype, rj = RP && RP.json;
    if (typeof rj === 'function') {
      RP.json = function () {
        return rj.apply(this, arguments).then(function (out) {
          try { if (out && typeof out === 'object') slData(out); } catch (e) { noteError('slop data', e); }
          return out;
        });
      };
    }
  }
  if (S.site === 'youtube' && !cfg.mini) {
    try { slInstall(); } catch (e) { noteError('slop data', e); }
  }

  // ---- Instagram: a post in the home feed's data (called from fdConnection). One from an account
  // on your list comes out ('drop'); one whose data marks it as AI ("aiData" in the filters: a
  // field, and the values that mean AI or don't) is noted, and the page covers it. What the data
  // holds about AI is counted for the diagnostics either way (fields whose name has ai, gen_ai,
  // synthetic…): the real field's name isn't known yet.
  var SL_AIKEY = /(^|_)(gen_?ai|genai|aigc|ai|synthetic|imagined?|made_with_ai)(_|$)/i;
  function slPath(o, path) {
    var parts = String(path).split('.');
    for (var i = 0; i < parts.length; i++) {
      if (o == null || typeof o !== 'object') return undefined;
      o = o[parts[i]];
    }
    return o;
  }

  function slIgAI(m, rule) {
    var checks = list(rule.aiData);
    for (var i = 0; i < checks.length; i++) {
      var c = checks[i];
      if (!c || !c.key) continue;
      var v = slPath(m, c.key);
      if (v === undefined || v === null) continue;
      var yes = 'is' in c ? v === c.is : (Array.isArray(c.not) ? c.not.indexOf(v) < 0 && v !== false : !!v);
      if (yes) return c.key + '=' + String(v).slice(0, 30);
    }
    return '';
  }

  function slIgFields(m, u) {
    [[m, ''], [u, 'user.']].forEach(function (p) {
      var o = p[0];
      if (!o || typeof o !== 'object') return;
      for (var k in o) {
        if (!SL_AIKEY.test(k)) continue;
        var v = o[k], s;
        try { s = v && typeof v === 'object' ? JSON.stringify(v).slice(0, 70) : String(v).slice(0, 30); } catch (e) { s = '?'; }
        var key = p[1] + k + '=' + s;
        if (!(key in SLOP.fields)) {
          if (SLOP.fieldN >= 40) continue;
          SLOP.fieldN++;
          SLOP.fields[key] = 0;
        }
        SLOP.fields[key]++;
      }
    });
  }

  function slIgPost(m) {
    var rule = slRule();
    if (!rule || !m || typeof m !== 'object') return '';
    var u = m.user || m.owner, name = u && typeof u.username === 'string' ? u.username.toLowerCase() : '';
    try { slIgFields(m, u); } catch (e) { /* diagnostics only */ }
    if (name && slWhy([name], null) === 'own') { SLOP.out.own++; return 'drop'; }
    var ai = slIgAI(m, rule);
    if (!ai && Array.isArray(m.carousel_media)) {
      for (var i = 0; i < m.carousel_media.length && !ai; i++) ai = slIgAI(m.carousel_media[i] || {}, rule);
    }
    if (ai && m.code) SLOP.aiPost[m.code] = ai;
    return '';
  }

  // the data filter is doing the feed's work on this page: the hidden-post end-of-feed machinery
  // (wall, waiting end, dead end) stands down, there are no hidden posts for it to go by
  function fdActive() {
    return S.site === 'instagram' && FD.responses > 0 && !!fdRule();
  }

  // The app's end of the feed: "You're all caught up" at the very end of the page, after
  // Instagram's whole app (on <body>, never inside its feed list: a node of ours in there threw its
  // list off, build 351). Home only (CSS); put back if something takes it away.
  // Placed by hand (fdPlaceEnd, build 441): in the page's flow after Instagram's app it took no
  // room and never showed ("end notice on the page", yet the page ended
  // 45 px under the last post). Instagram's app doesn't grow with its feed, its feed spills out of
  // it, so whatever comes after the app lands about a screen down, under the feed. Now the notice
  // is taken out of the flow and put where Instagram's content ends; the page grows by its height.
  // It sits under everything of Instagram's (z-index -1: the fixed tab bar stays on top of it) and
  // lets touches through.
  var END_STYLE = ';position:absolute;left:0;right:0;top:0;z-index:-1;pointer-events:none;box-sizing:border-box;' +
    'padding-bottom:140px';   // clear of Instagram's tab bar
  function fdEndSoon(max) {
    FD.ended = max ? 'max' : 'empty';
    FD.endMax = max;
    setTimeout(fdShowEnd, 0);
  }

  function fdShowEnd() {
    if (!FD.ended) return;
    if (!document.body) { setTimeout(fdShowEnd, 200); return; }
    var n = document.getElementById('detox-feed-end');
    if (!n || n.parentNode !== document.body) {
      if (n) n.remove();
      var sub = FD.endMax ? 'That\'s the ' + FD.endMax + ' posts you chose.' : '';
      n = endNotice(sub ? { endText: sub } : {});
      n.id = 'detox-feed-end';
      n.setAttribute('style', n.getAttribute('style') + END_STYLE);
      document.body.appendChild(n);
      fdLog('end shown after the last post');
    }
    fdPlaceEnd(n);
  }
  if (S.site === 'instagram' && !cfg.mini) setInterval(function () {
    if (S.away || document.hidden || !FD.ended) return;
    try { fdShowEnd(); } catch (e) { /* ignore */ }
  }, 1000);

  // Where Instagram's content ends, in page coordinates: the lowest of <body>'s children, counting
  // what spills out of them (scrollHeight takes in a box's overflow), leaving out the app's own
  // things and anything fixed to the screen.
  function fdContentEnd(skip) {
    var sy = window.scrollY || 0, end = 0, kids = document.body ? document.body.children : [];
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (c === skip || /^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE)$/.test(c.tagName) ||
          (c.id && c.id.indexOf('detox-') === 0) || (c.classList && c.classList.contains('detox-notice'))) continue;
      var cs = getComputedStyle(c);
      if (cs.display === 'none' || cs.position === 'fixed') continue;
      var r = c.getBoundingClientRect(), h = Math.max(r.height, c.scrollHeight || 0);
      if (h > 0) end = Math.max(end, r.top + sy + h);
    }
    return Math.round(end);
  }

  // Put the notice's top where Instagram's content ends. Measured against where it really is, so
  // whatever box it's placed in (the page, or <body> if Instagram makes that the reference) works.
  function fdPlaceEnd(n) {
    if (!n || document.documentElement.getAttribute('data-detox-page') !== 'home') return;   // hidden there
    var r = n.getBoundingClientRect();
    if (!r.height) return;   // not drawn (yet)
    var end = fdContentEnd(n);
    if (!(end > 0)) return;
    FD.endAt = end;
    var top = parseFloat(n.style.top) || 0, at = r.top + (window.scrollY || 0);
    var want = Math.round(top + end - at);
    if (Math.abs(want - top) >= 1) n.style.top = want + 'px';
    var bg = pageBackground();
    if (bg && n.style.backgroundColor !== bg) n.style.backgroundColor = bg;
  }

  function fdEndWhere() {
    var n = document.getElementById('detox-feed-end');
    if (!n) return 'missing';
    var r = n.getBoundingClientRect(), se = document.scrollingElement || document.documentElement;
    return 'on the page (' + (document.documentElement.getAttribute('data-detox-page') !== 'home' ? 'hidden off home' :
      'top ' + Math.round(r.top + (window.scrollY || 0)) + ', ' + Math.round(r.height) + ' tall; Instagram ends at ' +
      (FD.endAt || '?') + ', page ' + Math.round(se.scrollHeight || 0)) + ')';
  }

  function fdDescribe() {
    if (!fdRule()) return 'off';
    if (!FD.responses && !FD.storyAds) return 'on, no feed data seen yet';
    var d = FD.drop, u = Object.keys(FD.unknown), max = +S.prefs.feedMax || 0;
    return 'on, ' + FD.responses + ' pages, ' + FD.kept + ' posts kept (' + FD.count + ' different)' +
      (max ? ', at most ' + max : '') + '; taken out: ' + d.suggested + ' suggested, ' + d.users + ' suggested-accounts cards, ' +
      d.ad + ' ads, ' + d.inEnd + ' below caught-up' + (d.over ? ', ' + d.over + ' over the limit' : '') +
      (FD.storyAds ? ', ' + FD.storyAds + ' story ads' : '') +
      (FD.ends ? '; caught-up items ' + FD.ends : '') + (FD.stops ? '; stopped loading ' + FD.stops + 'x (' + FD.stopWhy + ')' : '') +
      (FD.ended ? '; end notice ' + fdEndWhere() : '') +
      (FD.notFollowing ? '; kept posts marked not followed ' + FD.notFollowing : '') +
      (u.length ? '; other items: ' + u.slice(0, 4).map(function (k) { return k + ' x' + FD.unknown[k]; }).join(', ') : '');
  }

  // ------------------------------------------------------------ Facebook: at most n posts on home
  // Settings → Facebook → "Home: at most" (prefs.fbFeedMax). Facebook's mobile feed can't be filtered
  // as data the way
  // Instagram's is, so this works on the page. Each item of the home feed is an element with
  // data-tracking-duration-id in the feed box ([data-pull-to-refresh-action-id]), the selectors
  // other tools for m.facebook.com go by (the "FB Mobile - Clean my feeds" userscript). Posts the
  // app hides (suggested, sponsored, reels) don't count, nor small items or carousels (what's on
  // your mind, stories, people you may know). Once the limit is reached, everything after the
  // last post is hidden: the posts by a style rule the moment Facebook adds them, and the rest of
  // the feed (its loader too, so it can't see the end and ask for more) by attribute. "You're all
  // caught up" goes under the last post, outside Facebook's page (on <body>, placed by hand as on
  // Instagram since 441). Counted again from the top after a pull to refresh.
  // ("feedLimit" in the filters: {box, post, id, minHeight, carousel}; absent = off.)
  var FL_BOX = '[data-pull-to-refresh-action-id]', FL_POST = '[data-tracking-duration-id]';
  var FBL = { box: null, known: [], gone: 0, goneIds: {}, ended: false, last: null, max: 0, items: 0, count: 0, others: 0,
             after: 0, afterMost: 0, cut: [], pads: [], log: [] };

  function flRule() {
    var r = R().feedLimit;
    if (S.site !== 'facebook' || cfg.mini || !r) return null;
    return r === true ? {} : r;
  }

  function flMax() { return Math.max(0, Math.floor(+S.prefs.fbFeedMax || 0)); }

  function flPostSels(rule) {
    var p = rule && rule.post;
    return Array.isArray(p) && p.length ? p : (typeof p === 'string' && p ? [p] : [FL_POST]);
  }

  function flLog(msg) {
    FBL.log.push(sgTime() + ' ' + msg);
    if (FBL.log.length > 8) FBL.log.shift();
  }

  function flShows(el) { return !!(el && el.isConnected && el.getClientRects().length); }

  // the home feed's box: the one showing (Facebook keeps earlier screens, hidden); else the
  // parent holding the most posts on the screen
  function flBox(rule, postSel) {
    var boxes = qsa(trSel(rule.box, FL_BOX));
    for (var i = 0; i < boxes.length; i++) if (flShows(boxes[i]) && boxes[i].querySelector(postSel)) return boxes[i];
    var posts = qsa(postSel), best = null, most = 2, counts = new Map();
    for (var j = 0; j < posts.length; j++) {
      var p = posts[j].parentElement;
      if (!p || (p.closest && p.closest(postSel)) || !flShows(posts[j])) continue;
      var c = (counts.get(p) || 0) + 1;
      counts.set(p, c);
      if (c > most) { most = c; best = p; }
    }
    return best;
  }

  // the feed's items, in page order: not the ones inside another (a shared post, a carousel's cards)
  function flItems(box, postSel) {
    var all = qsa(postSel, box), out = [];
    for (var i = 0; i < all.length; i++) {
      var p = all[i].parentElement, outer = p && p !== box ? p.closest(postSel) : null;
      if (!outer || outer === box || !box.contains(outer)) out.push(all[i]);
    }
    return out;
  }

  // hidden by the app's other rules (suggested, sponsored, reels), whole or in part
  function flHiddenByApp(el, box) {
    for (var a = el; a && a !== box; a = a.parentElement) if (a.hasAttribute(HIDDEN) || a.hasAttribute(VEIL)) return true;
    return !!el.querySelector('[' + HIDDEN + '="item"], [' + HIDDEN + '="text"], [' + HIDDEN + '="link"], [' + VEIL + ']');
  }

  // how much of the item's height a sideways-scrolling strip takes (stories, people you may know)
  function flCarousel(el, h) {
    var best = 0, kids = el.getElementsByTagName('*'), w = el.clientWidth || 1;
    for (var i = 0; i < kids.length && i < 2000; i++) {
      var k = kids[i];
      if (k.scrollWidth <= k.clientWidth + 40 || k.clientWidth < w * 0.6) continue;
      var ox = getComputedStyle(k).overflowX;
      if (ox !== 'auto' && ox !== 'scroll') continue;
      best = Math.max(best, k.getBoundingClientRect().height / h);
    }
    return best;
  }

  // post / small / carousel / empty, measured while it shows (again when its height changes a
  // lot: posts grow as their pictures load); '' = can't tell (hidden past the end, never seen)
  function flKind(el, rule, ended) {
    var h = Math.round(el.getBoundingClientRect().height);
    if (!h) {
      if (el.__detoxFlKind) return el.__detoxFlKind;
      return ended && !el.hasAttribute('data-detox-fl') ? '' : 'empty';
    }
    if (el.__detoxFlKind && Math.abs(h - (el.__detoxFlH || 0)) < 40) return el.__detoxFlKind;
    el.__detoxFlH = h;
    var kind = 'post';
    if (h < (+rule.minHeight || 100)) kind = 'small';
    else if (flCarousel(el, h) >= (+rule.carousel || 0.75)) kind = 'carousel';
    el.__detoxFlKind = kind;
    return kind;
  }

  function flSet(el, attr, v) {
    if (v == null) { if (el.hasAttribute(attr)) el.removeAttribute(attr); }
    else if (el.getAttribute(attr) !== v) el.setAttribute(attr, v);
  }

  function flClear() {
    if (FBL.box) { flSet(FBL.box, 'data-detox-flbox', null); flSet(FBL.box, 'data-detox-flend', null); }
    var els = qsa('[data-detox-fl], [data-detox-flcut], [data-detox-flend], [data-detox-flpad]');
    for (var i = 0; i < els.length; i++) ['data-detox-fl', 'data-detox-flcut', 'data-detox-flend', 'data-detox-flpad'].forEach(function (a) { els[i].removeAttribute(a); });
    var n = document.getElementById('detox-fb-end');
    if (n) n.remove();
    FBL.box = null; FBL.known = []; FBL.gone = 0; FBL.goneIds = {}; FBL.ended = false; FBL.last = null; FBL.cut = []; FBL.pads = [];
    FBL.items = FBL.count = FBL.others = FBL.after = FBL.afterMost = 0;
  }

  // What follows the last post is hidden: at each level from the post up to the feed box, the
  // things after it (later posts, Facebook's loader, separators). Only things in the page's flow:
  // never fixed, sticky or absolute layers (pull to refresh, sheets), nor bars.
  // Since 471 also what follows the feed box itself, up to its screen ([data-screen-id], never
  // that screen's neighbours or anything right on <body>): once Facebook's page was
  // going on 67 px past the last post, a grey strip over the top of the notice, outside the box.
  // Those must be below the last post and hold nothing fixed or sticky (checked once each).
  var FL_BARS = '[role="tablist"], [data-detox-moved], [data-detox-pinbar], [data-detox-proxied], nav, header, [role="dialog"]';
  function flOwnOK(s) {
    if ((s.id && s.id.indexOf('detox-') === 0) || s.matches(FL_BARS) || s.querySelector(FL_BARS)) return false;
    var pos = getComputedStyle(s).position;
    return pos !== 'fixed' && pos !== 'sticky' && pos !== 'absolute';
  }

  function flOutsideOK(s) {
    var all = s.getElementsByTagName('*');
    if (s.__detoxFlOK !== undefined && s.__detoxFlN === all.length) return s.__detoxFlOK;
    s.__detoxFlN = all.length;
    var ok = flOwnOK(s);
    if (ok) {
      if (all.length > 3000) ok = false;
      for (var i = 0; ok && i < all.length; i++) {
        var p = getComputedStyle(all[i]).position;
        if (p === 'fixed' || p === 'sticky') ok = false;
      }
    }
    s.__detoxFlOK = ok;
    return ok;
  }

  // the levels above the feed box that belong to the home screen: the box's ancestors up to its
  // screen (that included), or up to <body>'s child (that left out)
  function flLevels(box) {
    var out = [], screen = box.closest('[data-screen-id]');
    for (var a = box.parentElement; a && a !== document.body && a.parentElement; a = a.parentElement) {
      if (a.parentElement === document.body) break;   // never <body>'s own children (every screen shares them)
      out.push(a);
      if (a === screen) break;
    }
    return out;
  }

  // a thing outside the box that's drawn below the last post (nothing with no size: Facebook's
  // hidden earlier screens must never be marked, it would keep them hidden when they come back)
  function flBelow(t, lastBottom) {
    if (t.hasAttribute('data-detox-flcut')) return true;
    var r = t.getBoundingClientRect();
    return r.height > 0 && r.top >= lastBottom - 2;
  }

  function flCutAfter(last, box) {
    var out = [];
    for (var a = last; a && a !== box && a.parentElement; a = a.parentElement) {
      for (var s = a.nextElementSibling; s; s = s.nextElementSibling) if (flOwnOK(s)) out.push(s);
    }
    var lastBottom = last.getBoundingClientRect().bottom, levels = [box].concat(flLevels(box));
    var screen = box.closest('[data-screen-id]');
    for (var l = 0; l < levels.length; l++) {
      if (levels[l] === screen) break;   // the screen's neighbours are other screens and layers
      for (var t = levels[l].nextElementSibling; t; t = t.nextElementSibling) {
        if (flOutsideOK(t) && flBelow(t, lastBottom)) out.push(t);
      }
    }
    return out;
  }

  // Room Facebook keeps under its feed (padding at the bottom of the box and the boxes around it,
  // up to its screen) goes too while the feed has ended: the app's own tab bar has its room.
  function flPads(box) {
    var out = [], levels = [box].concat(flLevels(box));
    for (var i = 0; i < levels.length; i++) {
      var el = levels[i];
      if (el.hasAttribute('data-detox-flpad') || parseFloat(getComputedStyle(el).paddingBottom) > 0) out.push(el);
    }
    return out;
  }

  // Added after the end: hidden before it's drawn (a later scan would show Facebook's loader for
  // a moment). Posts are hidden by the style rule; this is for the rest.
  function flQuick(records) {
    if (!FBL.ended || !FBL.last || !FBL.box || S.lastPage !== 'home') return;
    var last = FBL.last, box = FBL.box;
    for (var i = 0; i < records.length; i++) {
      var added = records[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        var n = added[j];
        if (n.nodeType !== 1 || !n.isConnected || n.hasAttribute('data-detox-flcut') || last.contains(n)) continue;
        if (!(last.compareDocumentPosition(n) & 4)) continue;   // only after the last post
        var p = n.parentElement;
        if (box.contains(n)) {
          // a direct neighbour after the last post or one of its wrappers
          var ok = false;
          for (var a = last; a && a !== box; a = a.parentElement) if (a.parentElement === p) { ok = true; break; }
          if (ok && flOwnOK(n)) { flSet(n, 'data-detox-flcut', '1'); FBL.cut.push(n); FBL.quick = (FBL.quick || 0) + 1; }
        } else {
          var levels = [box].concat(flLevels(box)), screen = box.closest('[data-screen-id]'), next = false;
          for (var l = 0; l < levels.length && !next; l++) {
            if (levels[l] === screen) break;
            if (levels[l].parentElement === p && (levels[l].compareDocumentPosition(n) & 4)) next = true;
          }
          if (next && flOutsideOK(n) && flBelow(n, last.getBoundingClientRect().bottom)) {
            flSet(n, 'data-detox-flcut', '1'); FBL.cut.push(n); FBL.quick = (FBL.quick || 0) + 1;
          }
        }
      }
    }
  }

  function runFeedLimit(page) {
    var rule = flRule(), max = flMax();
    if (!rule || !max) { if (FBL.box || FBL.ended || document.getElementById('detox-fb-end')) flClear(); return; }
    if (page !== 'home') {   // the home screen stays as it is while another one shows; the notice goes
      var note = document.getElementById('detox-fb-end');
      if (note && note.style.display !== 'none') note.style.display = 'none';
      return;
    }
    var postSel = flPostSels(rule).join(', ');
    var box = flBox(rule, postSel);
    if (!box) return;
    if (box !== FBL.box) {
      if (FBL.box) flLog('another feed box: counting again');
      flClear();
      FBL.box = box;
      flSet(box, 'data-detox-flbox', '1');
    }
    if (max !== FBL.max) { if (FBL.max) flLog('limit now ' + max); FBL.max = max; }
    var idAttr = rule.id || 'data-tracking-duration-id';
    var items = flItems(box, postSel), here = new Set(items), knownEls = new Set();
    // Posts that left the page: all of them = the feed was refreshed, count again from the top;
    // one Facebook took away above (if it ever does) still counts, unless it comes back.
    var left = FBL.known.filter(function (k) { knownEls.add(k.el); return !here.has(k.el); });
    if (left.length && left.length === FBL.known.length && items.length) {
      FBL.gone = 0; FBL.goneIds = {}; FBL.afterMost = 0;
      // the old end's style rule would hide the new feed before it can be measured
      FBL.ended = false;
      flSet(box, 'data-detox-flend', null);
      flLog('feed refreshed: counting again');
    } else {
      left.forEach(function (k) {
        if (!k.counted) return;
        FBL.gone++;
        if (k.id) FBL.goneIds[k.id] = (FBL.goneIds[k.id] || 0) + 1;
      });
    }
    items.forEach(function (el) {
      if (knownEls.has(el)) return;
      var id = el.getAttribute(idAttr);
      if (id && FBL.goneIds[id]) { FBL.goneIds[id]--; FBL.gone--; }   // the same post drawn again
    });

    var n = FBL.gone, lastIdx = -1, others = 0, known = [];
    for (var i = 0; i < items.length; i++) {
      var el = items[i], counted = false;
      if (!flHiddenByApp(el, box)) {
        var kind = flKind(el, rule, FBL.ended);
        counted = kind === 'post' || kind === '';
      }
      if (counted) { n++; if (n <= max) lastIdx = i; } else others++;
      known.push({ el: el, id: el.getAttribute(idAttr) || '', counted: counted });
    }
    FBL.known = known;
    FBL.items = items.length;
    FBL.count = Math.min(n, max);
    FBL.others = others;
    var ended = n >= max && lastIdx >= 0;
    // everything up to the last post stays; after it, the style rule hides the posts
    var marks = 0;
    for (var j = 0; j < items.length; j++) {
      var want = ended && j > lastIdx ? null : (known[j].counted ? 'post' : 'other');
      if (items[j].getAttribute('data-detox-fl') !== want) { marks++; flSet(items[j], 'data-detox-fl', want); }
    }
    flSet(box, 'data-detox-flend', ended ? '1' : null);
    // an item that just came into view can only be measured now (it may be small, a carousel):
    // look again soon, a few times at most (attributes don't wake the page watcher)
    FBL.again = marks ? (FBL.again || 0) + 1 : 0;
    if (marks && FBL.again <= 4) schedule(400);
    var cut = ended ? flCutAfter(items[lastIdx], box) : [];
    FBL.cut.forEach(function (c) { if (cut.indexOf(c) < 0) flSet(c, 'data-detox-flcut', null); });
    cut.forEach(function (c) { flSet(c, 'data-detox-flcut', '1'); });
    FBL.cut = cut;
    var pads = ended ? flPads(box) : [];
    FBL.pads.forEach(function (c) { if (pads.indexOf(c) < 0) flSet(c, 'data-detox-flpad', null); });
    pads.forEach(function (c) { flSet(c, 'data-detox-flpad', '1'); });
    FBL.pads = pads;
    if (ended !== FBL.ended) flLog(ended ? 'limit reached: ' + max + ' posts, the rest hidden' : 'under the limit again: nothing hidden');
    FBL.ended = ended;
    FBL.last = ended ? items[lastIdx] : null;
    FBL.after = ended ? items.length - 1 - lastIdx : 0;
    FBL.afterMost = Math.max(FBL.afterMost, FBL.after);
    flShowEnd();
  }

  // where Facebook's page ends in the flow: the lowest of <body>'s children that take room (the
  // document grows with Facebook's content, unlike Instagram's app box)
  function flFlowEnd(skip) {
    var sy = window.scrollY || 0, end = 0, kids = document.body ? document.body.children : [];
    for (var i = 0; i < kids.length; i++) {
      var c = kids[i];
      if (c === skip || /^(SCRIPT|STYLE|LINK|META|NOSCRIPT|TEMPLATE)$/.test(c.tagName) ||
          (c.id && c.id.indexOf('detox-') === 0) || (c.classList && c.classList.contains('detox-notice'))) continue;
      var cs = getComputedStyle(c);
      if (cs.display === 'none' || cs.position === 'fixed' || cs.position === 'absolute') continue;
      var r = c.getBoundingClientRect();
      if (r.height) end = Math.max(end, r.bottom + sy);
    }
    return Math.round(end);
  }

  // "You're all caught up" right under the last post, out of Facebook's page (on <body>): its top
  // is measured against where it really is, so whatever box it's placed in works. Shows only while
  // the home feed does (Facebook keeps earlier screens, hidden; CSS hides it off home).
  function flShowEnd() {
    var n = document.getElementById('detox-fb-end');
    if (!FBL.ended) { if (n) n.remove(); return; }
    if (!document.body) return;
    var sub = 'That\'s the ' + FBL.max + ' posts you chose.';
    if (!n || n.parentNode !== document.body) {
      if (n) n.remove();
      n = endNotice({ endText: sub });
      n.id = 'detox-fb-end';
      n.setAttribute('style', n.getAttribute('style') + END_STYLE);
      document.body.appendChild(n);
      flLog('end shown after the last post');
    }
    if (n.__parts && n.__parts.sub.textContent !== sub) n.__parts.sub.textContent = sub;
    var last = FBL.last, show = !!(last && last.isConnected && flShows(FBL.box));
    n.style.display = show ? 'flex' : 'none';
    if (!show) return;
    // under the last post, or under whatever of Facebook's page still goes on below it (nothing of
    // Facebook's may sit over it: once a grey strip lay over its top)
    var lastAt = Math.round(last.getBoundingClientRect().bottom + (window.scrollY || 0)), flow = flFlowEnd(n);
    FBL.gap = flow - lastAt;
    var want = FBL.gap > 0 && FBL.gap <= 600 ? flow : lastAt;
    var top = parseFloat(n.style.top) || 0, at = n.getBoundingClientRect().top + (window.scrollY || 0);
    var put = Math.round(top + want - at);
    if (Math.abs(put - top) >= 1) n.style.top = put + 'px';
    FBL.endAt = lastAt;
    var bg = pageBackground();
    if (bg && n.style.backgroundColor !== bg) n.style.backgroundColor = bg;
  }
  // pictures above load and posts grow: the notice follows (resting while nothing changes)
  if (S.site === 'facebook' && !cfg.mini) setInterval(function () {
    if (S.away || document.hidden || !FBL.ended || S.lastPage !== 'home') return;
    try { flShowEnd(); } catch (e) { /* ignore */ }
  }, 1000);

  function flEndWhere() {
    var n = document.getElementById('detox-fb-end');
    if (!n) return 'missing';
    if (n.style.display === 'none') return 'there, hidden (feed not showing)';
    var r = n.getBoundingClientRect(), vh = window.innerHeight || 800, se = document.scrollingElement || document.documentElement;
    return 'top ' + Math.round(r.top + (window.scrollY || 0)) + ', ' + Math.round(r.height) + ' tall; last post ends at ' +
      (FBL.endAt || '?') + ', Facebook\'s page ' + (FBL.gap > 0 ? FBL.gap + ' px further' : 'ends there') + ', page ' +
      Math.round(se.scrollHeight || 0) + (FBL.quick ? '; hidden as they came: ' + FBL.quick : '') +
      (FBL.pads.length ? '; room under the feed taken out of ' + FBL.pads.length : '');
  }

  // What of Facebook's is drawn just under the last post (found by position: elementFromPoint
  // can't see things that let touches through, as the notice does)
  function flUnderLines() {
    var last = FBL.last, out = [];
    if (!last || !last.isConnected || !document.body) return out;
    var y = last.getBoundingClientRect().bottom + 20, x = (window.innerWidth || 390) / 2, hits = [];
    var all = document.body.getElementsByTagName('*');
    for (var i = 0; i < all.length && hits.length < 200; i++) {
      var el = all[i];
      if (el.closest('#detox-fb-end, #detox-tabbar, [data-detox-moved]')) continue;
      var r = el.getBoundingClientRect();
      if (!r.height || r.top > y || r.bottom < y || r.left > x || r.right < x) continue;
      hits.push({ el: el, r: r });
    }
    hits.sort(function (a, b) { return a.r.width * a.r.height - b.r.width * b.r.height; });
    var lb = last.getBoundingClientRect().bottom;
    hits.slice(0, 5).forEach(function (h) {
      var cs = getComputedStyle(h.el);
      out.push('under the last post: ' + sig(h.el).slice(0, 70) + ' ' + Math.round(h.r.top - lb) + '..' + Math.round(h.r.bottom - lb) +
        ' px, ' + cs.position + ', bg ' + cs.backgroundColor + (cs.pointerEvents === 'none' ? ', lets touches through' : '') +
        (parseFloat(cs.paddingBottom) ? ', padding-bottom ' + cs.paddingBottom : ''));
    });
    if (!hits.length) out.push('under the last post: nothing of Facebook\'s');
    return out;
  }

  function flDescribe() {
    var rule = flRule(), max = flMax();
    if (!rule) return 'off (not in the filters)';
    if (!max) return 'no limit';
    if (!FBL.box) return 'at most ' + max + ', no feed found yet' + (S.lastPage !== 'home' ? ' (not on home)' : '');
    return 'at most ' + max + ': ' + FBL.items + ' items in the feed, ' + FBL.count + ' posts counted' +
      (FBL.gone ? ' (' + FBL.gone + ' no longer on the page)' : '') + ', ' + FBL.others + ' not counted' +
      (FBL.ended ? '; limit reached, ' + FBL.after + ' items after the last post hidden (most ' + FBL.afterMost + '), ' +
        FBL.cut.length + ' other things after it hidden; end notice ' + flEndWhere() : '; limit not reached yet');
  }

  // each feed item, for the diagnostics: what it counted as
  function flItemLines() {
    var rule = flRule(), box = FBL.box, out = [];
    if (!rule || !box || !box.isConnected) return out;
    var items = flItems(box, flPostSels(rule).join(', ')), n = FBL.gone;
    out.push('feed box: ' + sig(box).slice(0, 80) + ', scrolled ' + Math.round(window.scrollY || 0) + ' of ' +
      Math.round((document.scrollingElement || document.documentElement).scrollHeight || 0));
    for (var i = 0; i < items.length && out.length < 41; i++) {
      var el = items[i], h = Math.round(el.getBoundingClientRect().height), what;
      if (flHiddenByApp(el, box)) what = 'hidden by the app';
      else if (el.__detoxFlKind && el.__detoxFlKind !== 'post') what = el.__detoxFlKind;
      else { n++; what = 'post ' + n + (FBL.ended && n > FBL.max ? ' (past the limit)' : ''); }
      out.push('  ' + i + ' ' + what + ', ' + h + ' px' + (el === FBL.last ? ' (last shown)' : ''));
    }
    return out;
  }

  // ------------------------------------------------------------ YouTube extras
  if (S.site === 'youtube' && S.prefs.blockAds) youtubeAdShield();
  // S.prefs.pip is the "Keep the sound playing when I leave the app" setting (its old name, so the
  // stored choice carries over). Picture in Picture itself is gone (build 231): the app switches it
  // off in its web views.
  if (S.site === 'youtube' && (S.prefs.pip || S.prefs.miniPlayer || cfg.mini)) keepPlayingInBackground();
  if (S.site === 'youtube' && S.prefs.pip) guardBackgroundSound();

  // ---- Sound and other apps (every page of the app's: Instagram, Facebook, YouTube, the mini
  // player, the comments sheet)
  // Netflix's picture in picture kept pausing while Instagram was open under it, with nothing to be
  // heard in the app. The app's pages share one audio session, which WebKit (in its
  // GPU process) gives the strongest category any of its pages asks for; "playback" stops other
  // apps' sound the moment the session starts. A page asks for it as soon as one of its videos
  // might be heard, and a muted feed video still stopping other apps is an old WebKit complaint
  // (bug 177920; one video on the page started unmuted for a moment is enough). Each page now says
  // what it is through the Audio Session API (navigator.audioSession, iOS 16.4+): "ambient" (mixes
  // with other apps, never stops them) while none of its media plays with sound, "playback" once
  // one does (Netflix stops then, as it does for Instagram's own app). With sound = playing, not
  // muted, volume above 0, for 400 ms once it really plays (`confirm`: the site's own code starting
  // a video unmuted for a moment, or while it loads, doesn't count), or at once right after a tap
  // (not a scroll: a tap on the sound button) and on YouTube. Back to "ambient" 1.5 s after the last sound stops (`after`); YouTube's pages wait
  // while the app is in the background or leaving it (the lock screen's controls need playback).
  // Filters, each site: "audioSession": {"confirm": 400, "after": 1500}; absent = left to WebKit.
  //
  // Back to ambient after sound (build 571; on 561 it was fine until Instagram's sound was turned on
  // once, then Netflix and Instagram kept pausing each other although the page read "ambient"). In
  // WebKit's GPU process the session's category comes from all the app's pages together, with the
  // route policy of any page that reports "long-form audio" (WebKit's own updates always do,
  // MediaSessionManagerCocoa::updateSessionState). iOS refuses "ambient" with a long-form policy
  // (only "playback" may have one), so once the session had been "playback" it stayed "playback":
  // the page's own "ambient" only works while no other page's last report is a long-form one. So a
  // page whose sound stops tells the app (audioQuiet), and the app has every page put its type again
  // (audReassert): "auto", then 40 ms later (after WebKit's own update that "auto" sets off)
  // "ambient", which reports with the default policy. Once every page's last report is that, the
  // session can be ambient again. The app does it 3 times (0.05, 0.7, 2 s) in case a page's own
  // update comes in between.
  var AUD = { type: '', sound: 0, quiet: 0, log: [], soundSince: 0, quietSince: 0, timer: 0, soon: 0,
    tapAt: 0, touch: null, plays: 0, playsWithSound: 0, problem: '', extra: [], reasserts: 0, reTimer: 0, reNoted: 0 };
  function audRule() {
    var r = R().audioSession;
    if (!r || !active(r === true ? {} : r)) return null;
    return r === true ? {} : r;
  }
  function audNote(msg) {
    AUD.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (AUD.log.length > 10) AUD.log.shift();
    vl('sound and other apps: ' + msg);
  }
  function audSet(type, why) {
    if (AUD.type === type) return;
    var as = null;
    try { as = navigator.audioSession; } catch (e) { as = null; }
    if (!as) {
      if (!AUD.problem) { AUD.problem = 'no navigator.audioSession in this WebKit'; audNote(AUD.problem); }
      return;
    }
    try { as.type = type; } catch (e) {
      AUD.problem = 'setting "' + type + '" failed: ' + (e && e.message || e);
      audNote(AUD.problem);
      return;
    }
    var now = '?';
    try { now = as.type; } catch (e) { /* ignore */ }
    var was = AUD.type;
    AUD.type = type;
    if (type === 'playback') AUD.sound++; else if (type === 'ambient') AUD.quiet++;
    AUD.problem = now === type ? '' : 'set to "' + type + '", but it reads "' + now + '" (the page doesn\'t allow it)';
    audNote(type + ': ' + why + (AUD.problem ? ' (' + AUD.problem + ')' : ''));
    // the sound stopped: every page of the app's puts its type again (see above)
    if (type === 'ambient' && was === 'playback') post({ type: 'audioQuiet' });
  }
  // (from the app) put "ambient" again, reported with the default route policy
  function audReassert() {
    if (!audRule() || AUD.type !== 'ambient') return AUD.type || 'none';
    var as = null;
    try { as = navigator.audioSession; } catch (e) { as = null; }
    if (!as) return 'none';
    try { as.type = 'auto'; } catch (e) { return 'failed'; }
    AUD.reasserts++;
    clearTimeout(AUD.reTimer);
    AUD.reTimer = setTimeout(function () {
      AUD.reTimer = 0;
      if (AUD.type !== 'ambient') return;   // sound came meanwhile: "playback" was set
      try { as.type = 'ambient'; } catch (e) { /* ignore */ }
    }, 40);
    if (Date.now() - AUD.reNoted > 5000) { AUD.reNoted = Date.now(); audNote('ambient put again (another page\'s sound stopped)'); }
    return 'ok';
  }
  // with sound; really: also playing already, not still loading
  function audHeard(m, really) {
    try { return !!m && !m.paused && !m.ended && !m.muted && m.volume > 0 && (!really || m.readyState >= 3); } catch (e) { return false; }
  }
  // a video or sound of the page's playing with sound (also one that isn't in the page)
  function audSounding(really) {
    var media = qsa('video, audio'), i;
    for (i = 0; i < media.length; i++) if (audHeard(media[i], really)) return media[i];
    AUD.extra = AUD.extra.filter(function (m) { return !m.isConnected && !m.paused; });
    for (i = 0; i < AUD.extra.length; i++) if (audHeard(AUD.extra[i], really)) return AUD.extra[i];
    return null;
  }
  function audTrusted() {
    return S.site === 'youtube' || !!cfg.mini || Date.now() - AUD.tapAt < 1200;
  }
  function audMayQuiet() {
    if (S.site !== 'youtube' && !cfg.mini) return true;
    var now = Date.now();
    if (reallyHidden() || S.inBackground || now < (S.leavingUntil || 0)) return false;
    return !(bgState && now < bgState.until);
  }
  function audSoon() {
    if (AUD.soon) return;
    AUD.soon = setTimeout(function () { AUD.soon = 0; audCheck(); }, 0);
  }
  function audCheck() {
    clearTimeout(AUD.timer);
    AUD.timer = 0;
    var rule = audRule();
    if (!rule) {
      if (AUD.type && AUD.type !== 'auto') audSet('auto', 'no "audioSession" in the filters');
      return;
    }
    var now = Date.now(), m = audSounding(AUD.type !== 'playback' && !audTrusted());
    if (m) {
      AUD.quietSince = 0;
      if (AUD.type === 'playback') { AUD.timer = setTimeout(audCheck, 2000); return; }
      if (!AUD.soundSince) AUD.soundSince = now;
      var wait = rule.confirm == null ? 400 : +rule.confirm;
      if (audTrusted() || now - AUD.soundSince >= wait) {
        audSet('playback', 'a ' + m.tagName.toLowerCase() + ' playing with sound');
        AUD.timer = setTimeout(audCheck, 2000);
      } else AUD.timer = setTimeout(audCheck, wait - (now - AUD.soundSince) + 20);
      return;
    }
    AUD.soundSince = 0;
    if (AUD.type === 'ambient') return;
    var after = rule.after == null ? 1500 : +rule.after;
    if (!AUD.quietSince) AUD.quietSince = now;
    if (AUD.type && !audMayQuiet()) { AUD.timer = setTimeout(audCheck, 3000); return; }
    if (!AUD.type || AUD.type === 'auto' || now - AUD.quietSince >= after) {
      audSet('ambient', AUD.type === 'playback' ? 'no sound for ' + ((now - AUD.quietSince) / 1000).toFixed(1) + ' s' : 'nothing with sound');
    } else AUD.timer = setTimeout(audCheck, after - (now - AUD.quietSince) + 20);
  }
  function setupAudioSession() {
    try {
      var MP = HTMLMediaElement.prototype, play = MP.play;
      MP.play = function () {
        try {
          if (this && (this.tagName === 'VIDEO' || this.tagName === 'AUDIO') && audRule()) {
            AUD.plays++;
            if (!this.isConnected && AUD.extra.indexOf(this) < 0) { AUD.extra.push(this); if (AUD.extra.length > 20) AUD.extra.shift(); }
            if (!this.muted && this.volume > 0) {
              AUD.playsWithSound++;
              // the category is "playback" before the sound starts, so it never plays as ambient
              if (audTrusted()) audSet('playback', 'a ' + this.tagName.toLowerCase() + ' started with sound');
              else if (AUD.playsWithSound <= 5 || AUD.playsWithSound % 20 === 0) {
                audNote('a ' + this.tagName.toLowerCase() + ' started unmuted without a tap (' + AUD.playsWithSound + '): counted only if it keeps its sound');
              }
            }
            audSoon();
          }
        } catch (e) { noteError('audioSession', e); }
        return play.apply(this, arguments);
      };
      // sound turned on with a tap: "playback" first, then the sound
      ['muted', 'volume'].forEach(function (prop) {
        var d = Object.getOwnPropertyDescriptor(MP, prop);
        if (!d || !d.set || !d.configurable) return;
        Object.defineProperty(MP, prop, {
          configurable: true, enumerable: d.enumerable, get: d.get,
          set: function (v) {
            try {
              var loud = prop === 'muted' ? (!v && this.volume > 0) : (+v > 0 && !this.muted);
              if (loud && !this.paused && audRule() && audTrusted()) audSet('playback', 'sound turned on');
            } catch (e) { /* ignore */ }
            return d.set.call(this, v);
          }
        });
      });
    } catch (e) { noteError('audioSession', e); }
    ['play', 'playing', 'pause', 'ended', 'emptied', 'volumechange'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        var m = e.target;
        if (m && (m.tagName === 'VIDEO' || m.tagName === 'AUDIO')) audSoon();
      }, true);
    });
    // a tap (a finger that didn't move and lifted soon), not a scroll
    window.addEventListener('touchstart', function (e) {
      var p = e.touches && e.touches[0];
      AUD.touch = p && e.touches.length === 1 ? { x: p.clientX, y: p.clientY, at: Date.now() } : null;
    }, { passive: true, capture: true });
    window.addEventListener('touchmove', function (e) {
      var p = e.touches && e.touches[0], t = AUD.touch;
      if (t && (!p || Math.abs(p.clientX - t.x) > 10 || Math.abs(p.clientY - t.y) > 10)) AUD.touch = null;
    }, { passive: true, capture: true });
    window.addEventListener('touchend', function () {
      if (AUD.touch && Date.now() - AUD.touch.at < 600) AUD.tapAt = Date.now();
      AUD.touch = null;
    }, { passive: true, capture: true });
    audCheck();
  }
  function audDescribe() {
    if (!audRule()) return 'left to WebKit (no "audioSession" in the filters)' + (AUD.type ? ', last set "' + AUD.type + '"' : '');
    var as = null, reads = '?';
    try { as = navigator.audioSession; reads = as ? as.type : 'none'; } catch (e) { /* ignore */ }
    var m = audSounding();
    return (as ? 'now "' + AUD.type + '" (reads "' + reads + '")' : 'no navigator.audioSession in this WebKit') +
      ', set to playback ' + AUD.sound + 'x, ambient ' + AUD.quiet + 'x, put again ' + AUD.reasserts + 'x; plays ' + AUD.plays + ' (' + AUD.playsWithSound + ' unmuted at the start)' +
      ', playing with sound now: ' + (m ? 'a ' + m.tagName.toLowerCase() : 'nothing') +
      (AUD.problem ? '; problem: ' + AUD.problem : '') + (AUD.log.length ? '; latest: ' + AUD.log.join(' | ') : '');
  }
  setupAudioSession();

  // ---- Instagram and Facebook: videos off the screen don't play
  // (Before: videos playing muted with none of them on the screen.) A video that starts while
  // it's entirely off the screen, has no size or sits in a post the app hid is paused; so is one
  // still playing once scrolling stops with it off the screen. If the site starts the same video
  // again more than 4 times in 6 s, it's left alone for 30 s (no tug of war). Filters, Instagram
  // and Facebook: "pauseOffscreen": true; absent = off.
  var OFS = { paused: 0, gaveUp: 0, log: [], timer: 0 };
  function ofsOn() {
    var r = R().pauseOffscreen;
    return !!r && (S.site === 'instagram' || S.site === 'facebook') && !cfg.mini && !cfg.sheet && active(r === true ? {} : r);
  }
  function ofsNote(msg) {
    OFS.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (OFS.log.length > 6) OFS.log.shift();
  }
  function ofsShowing(v) {
    if (!v.isConnected) return false;
    if (v.closest('[' + HIDDEN + '], [data-detox-veil]')) return false;
    var r = v.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    var vh = window.innerHeight || 800, vw = window.innerWidth || 400;
    return r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw;
  }
  function ofsPause(v, why) {
    var now = Date.now(), f = v.__detoxOfs || (v.__detoxOfs = { n: 0, since: now, off: 0 });
    if (now < f.off) return;
    if (now - f.since > 6000) { f.n = 0; f.since = now; }
    if (++f.n > 4) {
      f.off = now + 30000;
      OFS.gaveUp++;
      ofsNote('a video kept starting off the screen: left alone for 30 s');
      return;
    }
    OFS.paused++;
    if (OFS.paused <= 5 || OFS.paused % 20 === 0) ofsNote(why + ' (' + OFS.paused + ')');
    asApp('pause', function () { try { v.pause(); } catch (e) { /* ignore */ } });
  }
  function ofsSweep() {
    OFS.timer = 0;
    if (!ofsOn()) return;
    var vids = qsa('video');
    for (var i = 0; i < vids.length; i++) {
      if (!vids[i].paused && !ofsShowing(vids[i])) ofsPause(vids[i], 'still playing off the screen: paused');
    }
  }
  function setupOffscreen() {
    document.addEventListener('playing', function (e) {
      var v = e.target;
      if (!v || v.tagName !== 'VIDEO' || !ofsOn()) return;
      try { if (!ofsShowing(v)) ofsPause(v, 'started off the screen: paused'); } catch (err) { noteError('pauseOffscreen', err); }
    }, true);
    window.addEventListener('scroll', function () {
      if (!ofsOn()) return;
      clearTimeout(OFS.timer);
      OFS.timer = setTimeout(function () { try { ofsSweep(); } catch (err) { noteError('pauseOffscreen', err); } }, 350);
    }, { passive: true });
  }
  function ofsDescribe() {
    if (!ofsOn()) return 'off' + (R().pauseOffscreen ? '' : ' (no "pauseOffscreen" in the filters)');
    var vids = qsa('video'), playing = 0, off = 0;
    for (var i = 0; i < vids.length; i++) {
      if (!vids[i].paused) { playing++; if (!ofsShowing(vids[i])) off++; }
    }
    return 'on: paused ' + OFS.paused + ', left alone ' + OFS.gaveUp + '; videos on the page ' + vids.length +
      ', playing now ' + playing + ' (' + off + ' off the screen)' + (OFS.log.length ? '; latest: ' + OFS.log.join(' | ') : '');
  }
  if ((S.site === 'instagram' || S.site === 'facebook') && !cfg.mini && !cfg.sheet) setupOffscreen();

  // ---- YouTube: no playback in feeds
  // YouTube's home feed plays its first video by itself (muted), also while YouTube sits loaded
  // behind Instagram, and those previews land in the watch history without being watched. Off the
  // video page nothing plays: the page's own play() is turned down the way a
  // browser turns down autoplay (NotAllowedError, which YouTube's player expects), and a video
  // that starts anyway (the autoplay attribute) is paused at once by the app. Home, search,
  // subscriptions, channel trailers: all still. A video you open plays as usual (the watch page,
  // the mini player, its sound outside the app). A play() turned down just before the page became
  // a video page (a tap on a video, YouTube starting it a moment early) is let through then.
  // Filters: "youtube": {"noFeedPlayback": true}; absent = off.
  var NFP = { held: 0, paused: 0, last: null, log: [] };
  function nfpNote(msg) {
    NFP.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (NFP.log.length > 6) NFP.log.shift();
    vl('playback in feeds: ' + msg);
  }
  function nfpOn() {
    var rule = R().noFeedPlayback;
    if (!rule || !active(rule === true ? {} : rule) || cfg.mini || miniMode) return false;
    return !/^\/watch/.test(location.pathname);
  }
  function setupNoFeedPlayback() {
    try {
      var MP = HTMLMediaElement.prototype, play = MP.play;
      NFP.play = play;
      MP.play = function () {
        if (this && this.tagName === 'VIDEO' && nfpOn()) {
          NFP.held++;
          NFP.last = { el: this, at: Date.now() };
          if (NFP.held <= 3 || NFP.held % 20 === 0) nfpNote('play held back on ' + pageOf(location.pathname) + ' (' + NFP.held + ')');
          var err;
          try { err = new DOMException('Playback in feeds is off', 'NotAllowedError'); } catch (e) { err = new Error('NotAllowedError'); }
          return Promise.reject(err);
        }
        return play.apply(this, arguments);
      };
    } catch (e) { noteError('noFeedPlayback', e); }
    ['play', 'playing'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        var v = e.target;
        if (!v || v.tagName !== 'VIDEO' || !nfpOn()) return;
        NFP.paused++;
        nfpNote('started by itself on ' + pageOf(location.pathname) + ': paused');
        asApp('pause', function () { try { v.pause(); } catch (err) { /* ignore */ } });
      }, true);
    });
  }
  // the page became a video page right after a play() was turned down: that one plays now
  function nfpArrived() {
    var last = NFP.last;
    NFP.last = null;
    if (!last || Date.now() - last.at > 1500 || !/^\/watch/.test(location.pathname)) return;
    var v = last.el;
    if (!v || !v.isConnected || !v.paused || !NFP.play) return;
    nfpNote('opened a video: playing the one held back a moment ago');
    try { var p = NFP.play.call(v); if (p && p.catch) p.catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
  }
  function nfpDescribe() {
    if (!R().noFeedPlayback) return 'on (no "noFeedPlayback" in the filters)';
    return 'off: ' + NFP.held + ' play() held back, ' + NFP.paused + ' paused after starting by themselves' +
      (nfpOn() ? ' (nothing plays on this page)' : ' (videos play on this page)') +
      (NFP.log.length ? '; latest: ' + NFP.log.join(' | ') : '');
  }
  if (S.site === 'youtube' && !cfg.mini) setupNoFeedPlayback();

  // ---- YouTube: autoplay next video, on or off (Settings; off unless you turn it on)
  // Off: the video
  // stops at its end and the page stays as it is, with YouTube's own list of other videos. On:
  // YouTube carries on with the next video by itself, as it does everywhere else. Four layers:
  //  1. YouTube's data for a video page says whether its own autoplay switch starts on ("enabled"):
  //     it's set to match Settings before YouTube reads it.
  //  2. The switch in YouTube's player, if it still stands the other way, is tapped (YouTube is known
  //     to turn it back on by itself). If you tap it yourself, Settings follows.
  //  3. A countdown to the next video that appears anyway is cancelled.
  //  4. Whatever YouTube does, a video that comes up by itself after one has ended doesn't play until
  //     you tap it. This is the one that doesn't depend on YouTube's markup. It's also what stops
  //     a playlist, which YouTube moves along whatever its switch says: the next one opens, paused.
  // In fullscreen the video leaves it at the end, so the list can be seen.
  // Filters: "youtube": {"autoplayNext": {"toggle": [selectors], "cancel": [texts]}}; absent = the
  // ones below, false = left to YouTube.
  var AP = { id: null, src: '', endedAt: 0, tapUntil: 0, pickAt: 0, pickOn: null, touch: null, touchAt: 0, own: false, timer: 0,
             taps: 0, tappedAt: 0, tapFor: '', userAt: 0, ends: 0, held: 0, cancelled: 0, seen: 0, set: 0, log: [] };
  var AP_TOGGLE = ['.ytm-autonav-toggle-button-container', '[class*="autonav-toggle"]', '[class*="autonav"][aria-pressed]', '[class*="autonav"][aria-checked]'];
  var AP_CANCEL = ['Cancel', 'ביטול', 'בטל'];
  var AP_PLAYER = '#player-container-id, .player-container, ytm-player, #player, .html5-video-player';
  function apNote(msg) {
    AP.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (AP.log.length > 8) AP.log.shift();
    vl('autoplay next: ' + msg);
  }
  function apRule() {
    var rule = R().autoplayNext;
    return rule === false ? null : (rule && typeof rule === 'object' ? rule : {});
  }
  // true: on, false: off, null: not the app's business
  function apWant() {
    return typeof S.prefs.autoplayNext === 'boolean' && apRule() ? S.prefs.autoplayNext : null;
  }
  function apDisarm() { AP.id = null; clearInterval(AP.timer); }
  function apBox(v) { return ((v && v.closest(AP_PLAYER)) || v); }
  function apInside(el, box, slack) {
    if (!el || !box) return false;
    var r = el.getBoundingClientRect(), b = box.getBoundingClientRect(), y = r.top + r.height / 2;
    return r.width > 0 && r.height > 0 && y >= b.top - slack && y <= b.bottom + slack;
  }

  // a video ended and YouTube brought up another one, with nothing from you in between
  function apHolds() {
    if (!AP.id || apWant() !== false) return false;
    var id = watchId();
    if (!id || id === AP.id) return false;
    // a tap since the end (YouTube's "next" button), or the lock screen's
    if (Date.now() < AP.tapUntil || (S.remoteAt || 0) > AP.endedAt) { apDisarm(); return false; }
    return true;
  }
  function apHold(v, how) {
    if (++AP.held <= 3 || AP.held % 20 === 0) apNote('next video ' + how + ' by itself: held (' + AP.held + ')');
    if (v && !v.paused) asApp('pause', function () { try { v.pause(); } catch (e) { /* ignore */ } });
  }

  // YouTube's own switch: the element that carries its state, and the state (null = can't tell)
  function apToggle() {
    var rule = apRule(), sels = (rule && list(rule.toggle).length) ? rule.toggle : AP_TOGGLE;
    var STATE = '[aria-pressed], [aria-checked]';
    for (var i = 0; i < sels.length; i++) {
      var els = qsa(sels[i]);
      for (var j = 0; j < els.length; j++) {
        var el = els[j], st = el.matches(STATE) ? el : (el.querySelector(STATE) || el.closest(STATE));
        if (!st) continue;
        var a = st.getAttribute('aria-pressed') || st.getAttribute('aria-checked');
        var said = /\bis (on|off)\b/i.exec(st.getAttribute('aria-label') || '');
        return { el: st, on: said ? said[1].toLowerCase() === 'on' : a === 'true' ? true : a === 'false' ? false : null };
      }
    }
    return null;
  }
  function apSync() {
    var want = apWant();
    if (want === null || !/^\/watch/.test(location.pathname)) return;
    var now = Date.now(), t = apToggle(), id = watchId() || '';
    if (!t || t.on === null || t.on === want || now - AP.userAt < 1500) return;
    if (AP.tapFor !== id) { AP.tapFor = id; AP.taps = 0; }
    if (AP.taps >= 4 || now - AP.tappedAt < 1000) return;   // it doesn't listen: no endless tapping
    AP.taps++;
    AP.tappedAt = now;
    apNote('YouTube\'s own switch was ' + (t.on ? 'on' : 'off') + ': turned ' + (want ? 'on' : 'off'));
    AP.own = true;
    try { t.el.click(); } catch (e) { noteError('autoplayNext', e); } finally { AP.own = false; }
  }

  // YouTube's data for a video page: its switch starts the way Settings has it
  function apData(r) {
    var want = apWant();
    if (want === null || !r || typeof r !== 'object') return;
    var parts = Array.isArray(r) ? r.slice(0, 8) : [r];
    for (var i = 0; i < parts.length; i++) {
      var both = [parts[i], parts[i] && parts[i].response];
      for (var j = 0; j < 2; j++) {
        var o = both[j] && both[j].playerOverlays;
        o = o && o.playerOverlayRenderer;
        o = o && o.autonavToggle;
        o = o && o.autoplaySwitchButtonRenderer;
        if (!o || typeof o.enabled !== 'boolean') continue;
        AP.seen++;
        if (o.enabled !== want) { o.enabled = want; AP.set++; }
      }
    }
  }

  function apEnded(e) {
    var v = e.target, id = watchId(), main = mainVideo();
    if (!v || v.tagName !== 'VIDEO' || v.loop || !id || apWant() !== false || !/^\/watch/.test(location.pathname)) return;
    if (main && main !== v && !v.closest(AP_PLAYER)) return;   // not the player's video
    if (document.querySelector('.ad-showing, .ad-interrupting')) return;
    AP.ends++;
    // (still on the page the pick was made on: a picked video can itself be over within seconds)
    if (Date.now() - AP.pickAt < 15000 && id === AP.pickOn) { apNote('video ended, another one already picked'); return; }
    apDisarm();
    AP.id = id;
    AP.src = v.currentSrc || '';
    AP.endedAt = Date.now();
    AP.tapUntil = 0;
    apNote('video ended: stopped there');
    apSync();
    if (miniMode || cfg.mini) {
      S.miniPaused = true;   // the mini player's button turns to "play" (again)
      post({ type: 'miniState', paused: true });
    }
    setTimeout(function () { if (AP.id === id && exitFullscreen() !== 'none') apNote('left fullscreen'); }, 600);
    var tries = 0;
    AP.timer = setInterval(function () {
      if (AP.id !== id || watchId() !== id || ++tries > 30) { clearInterval(AP.timer); return; }
      var rule = apRule() || {}, texts = list(rule.cancel).length ? rule.cancel : AP_CANCEL, box = apBox(v);
      var bs = qsa('button, [role="button"], a');
      for (var i = 0; i < bs.length; i++) {
        var b = bs[i];
        if (texts.indexOf(norm(b.textContent)) < 0 && texts.indexOf(norm(b.getAttribute('aria-label'))) < 0) continue;
        if (!apInside(b, box, 4)) continue;
        clearInterval(AP.timer);
        AP.cancelled++;
        apNote('countdown to the next video: cancelled');
        AP.own = true;
        try { b.click(); } finally { AP.own = false; }
        return;
      }
    }, 400);
  }

  // Your own taps. A video you pick (its link, anywhere) plays; a tap on the player plays what's in
  // it, or goes on if it was "next" (10 s, for a slow connection); any other tap only counts for a
  // moment, so it doesn't let a countdown through later.
  function apTapped(target) {
    if (!target || !target.closest) return;
    var now = Date.now(), a = target.closest('a[href]'), href = a ? a.getAttribute('href') || '' : '';
    if (/\/watch\?|\/shorts\/|[?&]list=/.test(href) && !sameVideo(href, watchId())) { AP.pickAt = now; AP.pickOn = watchId(); apDisarm(); return; }
    if (!AP.id) return;
    var onPlayer = apInside(target, apBox(mainVideo()), 0);
    if (watchId() !== AP.id) { if (onPlayer) apDisarm(); return; }
    AP.tapUntil = now + (onPlayer ? 10000 : 3000);
  }
  function setupAutoplayNext() {
    try {
      var MP = HTMLMediaElement.prototype, play = MP.play;
      MP.play = function () {
        if (this && this.tagName === 'VIDEO' && apHolds()) {
          apHold(null, 'started');
          var err;
          try { err = new DOMException('Autoplay is off', 'NotAllowedError'); } catch (e) { err = new Error('NotAllowedError'); }
          return Promise.reject(err);
        }
        return play.apply(this, arguments);
      };
    } catch (e) { noteError('autoplayNext', e); }
    ['play', 'playing'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        var v = e.target;
        if (!AP.id || !v || v.tagName !== 'VIDEO') return;
        if (apHolds()) apHold(v, 'started');
        // the same video again (a replay): it has no end to stay at any more. Only with the same
        // source: the next video can start a moment before the page's address changes.
        else if (AP.id && AP.id === watchId() && !v.ended && AP.src && v.currentSrc === AP.src) apDisarm();
      }, true);
    });
    document.addEventListener('ended', function (e) { try { apEnded(e); } catch (err) { noteError('autoplayNext', err); } }, true);
    try {
      var parse = JSON.parse;
      JSON.parse = function () {
        var r = parse.apply(this, arguments);
        try { apData(r); } catch (e) { /* ignore */ }
        return r;
      };
      var rjson = Response.prototype.json;
      Response.prototype.json = function () {
        return rjson.apply(this, arguments).then(function (r) {
          try { apData(r); } catch (e) { /* ignore */ }
          return r;
        });
      };
    } catch (e) { /* ignore */ }
    window.addEventListener('touchstart', function (e) {
      var t = e.touches && e.touches.length === 1 ? e.touches[0] : null;
      AP.touchAt = Date.now();
      AP.touch = t ? { x: t.clientX, y: t.clientY, at: AP.touchAt } : null;
    }, { passive: true, capture: true });
    window.addEventListener('touchend', function (e) {
      var s = AP.touch, t = e.changedTouches && e.changedTouches[0];
      AP.touch = null;
      AP.touchAt = Date.now();
      // a tap, not a scroll; and not one that began before the video ended (a tap on the progress bar)
      if (!s || !t || Date.now() - s.at > 700 || Math.abs(t.clientX - s.x) > 10 || Math.abs(t.clientY - s.y) > 10) return;
      if (AP.id && s.at <= AP.endedAt) return;
      apTapped(e.target);
    }, { passive: true, capture: true });
    window.addEventListener('click', function (e) {
      if (AP.own) return;
      if (Date.now() - AP.touchAt > 1000) apTapped(e.target);   // no finger: VoiceOver, a keyboard
      // YouTube's own switch, tapped by you: Settings follows
      var t = apWant() === null ? null : apToggle();
      if (!t || !e.target || !(t.el.contains(e.target) || e.target.contains(t.el) && e.target.closest('button'))) return;
      AP.userAt = Date.now();
      setTimeout(function () {
        var now = apToggle();
        if (!now || now.on === null || now.on === apWant()) return;
        apNote('you turned YouTube\'s own switch ' + (now.on ? 'on' : 'off') + ': Settings follows');
        S.prefs.autoplayNext = now.on;
        if (now.on) apDisarm();
        post({ type: 'setPref', name: 'autoplayNext', on: now.on });
      }, 400);
    }, true);
    window.addEventListener('popstate', apDisarm);   // back to an earlier video: that one plays
    setInterval(function () { try { apSync(); } catch (e) { noteError('autoplayNext', e); } }, 1500);
  }
  // the page's address changed (called from changed())
  function apMoved() {
    if (!AP.id) return;
    if (!/^\/watch/.test(location.pathname)) { apDisarm(); return; }
    var v = mainVideo();
    if (v && !v.paused && apHolds()) apHold(v, 'started');
  }
  // the settings changed
  function apSettings() {
    AP.taps = 0;
    if (apWant() !== false) apDisarm();
    try { apSync(); } catch (e) { noteError('autoplayNext', e); }
  }
  function apDescribe() {
    var want = apWant(), t = apToggle();
    var near = t ? [] : [].slice.call(qsa('[class*="autonav"], [class*="autoplay"]'), 0, 4).map(function (el) {
      return sig(el).slice(0, 90) + ['aria-pressed', 'aria-checked', 'aria-label'].map(function (a) {
        var v = el.getAttribute(a); return v === null ? '' : ' ' + a + '=' + v.slice(0, 30);
      }).join('');
    });
    return (want === null ? 'left to YouTube' : want ? 'on' : 'off') + '; YouTube\'s switch: ' +
      (t ? sig(t.el).slice(0, 90) + ' ' + (t.on === null ? 'state unknown' : t.on ? 'on' : 'off') : 'not found' + (near.length ? ' (near: ' + near.join(' ; ') + ')' : '')) +
      ', in its data ' + AP.seen + 'x (changed ' + AP.set + 'x); videos ended ' + AP.ends + ', countdowns cancelled ' + AP.cancelled + ', held ' + AP.held +
      (AP.id ? ' (waiting for you now)' : '') + (AP.log.length ? '; latest: ' + AP.log.join(' | ') : '');
  }
  if (S.site === 'youtube') setupAutoplayNext();

  // ---- YouTube: a player whose video has ended goes up with the page
  // YouTube pins its player (position: fixed) and the page scrolls under it. Good while something
  // plays; once the video has ended and stays there (above), it only covers a third of the list you
  // came to choose from. From then
  // on it lies at the top of the page and scrolls away with it, under YouTube's top bar, as YouTube's
  // own page does when it has no video to pin. Playing it again, or another video, pins it again.
  //  - If you had already scrolled when it ended, it slides up out of the way.
  //  - What YouTube holds right under the pinned player (the row "All / From the series / ...") would
  //    stay hanging in the middle of the list: it moves up under the top bar.
  //  - While something tall is open right under the player (the comments, the description), the
  //    player is pinned as before.
  //  - A finger on the player scrolls the page too (it never did: PLAYER_TOUCH_CSS).
  // With "Autoplay next video" on, only if nothing came up within 12 s of the end.
  // Filters: "youtube": {"endedPlayer": {"box": selector, "header": selector}}; absent = off.
  var PE = { id: null, video: null, on: false, top: 48, height: 221, off: 0, z: 0, notBefore: 0, timer: 0, style: null,
             lifted: 0, panels: 0, under: [], log: [] };
  function peNote(msg) {
    PE.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (PE.log.length > 6) PE.log.shift();
    vl('ended player: ' + msg);
  }
  function peRule() {
    var r = R().endedPlayer;
    return r ? (typeof r === 'object' ? r : {}) : null;
  }
  function peSel() { return (peRule() || {}).box || '#player-container-id.sticky-player'; }
  function peHeader() { return (peRule() || {}).header || '#header-bar'; }
  function peCss() {
    var on = 'html[data-detox-ended] ', box = on + ':is(' + peSel() + ')';
    return [
      box + '{position:absolute!important;top:' + (PE.top + PE.off) + 'px!important}',
      box + ',' + box + ' *{touch-action:pan-y!important}',
      on + '[data-detox-ended-under="top"]{top:' + PE.top + 'px!important}',
      on + '[data-detox-ended-under="shift"]{translate:0 -' + PE.height + 'px!important}'
    ].concat(PE.z ? [on + ':is(' + peHeader() + '){z-index:' + PE.z + '!important}'] : []).join('\n');
  }
  function peStyle() {
    var st = PE.style || (PE.style = document.createElement('style'));
    st.id = 'detox-ended-player';
    st.textContent = peCss();
    if (!st.isConnected) document.documentElement.appendChild(st);
  }
  function peMark(el, how) {
    if (el.getAttribute('data-detox-ended-under')) return;
    el.setAttribute('data-detox-ended-under', how);
    PE.under.push(sig(el).slice(0, 80) + (how === 'top' ? '' : ' (' + how + ')'));
    if (PE.under.length > 4) PE.under.shift();
  }
  // the bars held with their top right at the player's bottom edge (one look through the page)
  function peUnders(box, line) {
    var out = [], els = document.body ? document.body.getElementsByTagName('*') : [];
    for (var i = 0; i < els.length; i++) {
      var cs = getComputedStyle(els[i]);
      if (!/sticky|fixed/.test(cs.position) || !(Math.abs(parseFloat(cs.top) - line) <= 3) || box.contains(els[i])) continue;
      var h = els[i].getBoundingClientRect().height;
      if (h > 0 && h <= 120) out.push(els[i]);
    }
    return out;
  }
  // What's right under the player's place now: 'panel' = something tall held there. A bar that came
  // later than the look above is moved up too.
  function peUnderNow() {
    var line = PE.top + PE.height, el = null;
    try { el = document.elementFromPoint((window.innerWidth || 390) / 2, line + 6); } catch (e) { /* ignore */ }
    for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      var cs = getComputedStyle(el);
      if (!/sticky|fixed/.test(cs.position)) continue;
      var r = el.getBoundingClientRect();
      if (Math.abs(r.top - line) > 4) continue;
      if (r.height > 200) return cs.position === 'fixed' ? 'panel' : '';
      if (!PE.on || r.height > 120) continue;
      if (Math.abs(parseFloat(cs.top) - line) <= 4) peMark(el, 'top');
      else if (cs.position === 'fixed') peMark(el, 'shift');
    }
    return '';
  }
  function peSlide(el, from, to) {
    if (!el.animate || Math.abs(from - to) < 2) return;
    try {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      el.animate([{ transform: 'translateY(' + from + 'px)' }, { transform: 'translateY(' + to + 'px)' }], { duration: 260, easing: 'ease-out' });
    } catch (e) { /* it just goes */ }
  }
  function peLift(box, r) {
    var y = window.scrollY || 0, line = PE.top + PE.height, bars = peUnders(box, line);
    var was = bars.map(function (el) { return el.getBoundingClientRect().top; });
    var hd = document.querySelector(peHeader()), bz = parseInt(getComputedStyle(box).zIndex, 10) || 0;
    PE.z = hd && (parseInt(getComputedStyle(hd).zIndex, 10) || 0) <= bz ? bz + 1 : 0;   // it goes under the top bar
    PE.off = 0;
    peStyle();
    document.documentElement.setAttribute('data-detox-ended', '1');
    bars.forEach(function (el) { peMark(el, 'top'); });
    PE.on = true;
    PE.lifted++;
    // at the same spot as before with the page at its top (if something moves it, that's made up for)
    var off = box.getBoundingClientRect().top + y - PE.top;
    if (Math.abs(off) > 1) { PE.off = -Math.round(off); peStyle(); }
    peNote('goes with the page now (page at ' + Math.round(y) + ', ' + bars.length + ' bar(s) under it)');
    if (y > 0) peSlide(box, y, Math.max(0, y - line));
    bars.forEach(function (el, i) { peSlide(el, was[i] - el.getBoundingClientRect().top, 0); });
  }
  function peDrop() {
    if (!PE.on) return;
    PE.on = false;
    document.documentElement.removeAttribute('data-detox-ended');
    [].forEach.call(qsa('[data-detox-ended-under]'), function (el) { el.removeAttribute('data-detox-ended-under'); });
  }
  function peClear(why) {
    if (!PE.id) return;
    if (PE.on) peNote('pinned again: ' + why);
    peDrop();
    clearTimeout(PE.timer);
    PE.timer = 0;
    PE.id = PE.video = null;
  }
  function peAgain(ms) {
    if (!PE.timer) PE.timer = setTimeout(function () { PE.timer = 0; peTick(); }, ms);
  }
  function peTick() {
    try {
      if (!PE.id) return;
      if (!peRule() || !PE.video.isConnected || !/^\/watch/.test(location.pathname) || watchId() !== PE.id) { peClear('another page'); return; }
      // in the mini player or fullscreen the page isn't what's on the screen: after that
      if (miniMode || FS.on || fsElement()) { if (!PE.on) peAgain(miniMode ? 1000 : 250); return; }
      var wait = PE.notBefore - Date.now();
      if (wait > 0) { peAgain(wait + 20); return; }
      var box = PE.video.closest(peSel());
      if (!box) return;                      // YouTube doesn't pin it now: nothing to do
      if (PE.on) {
        if (peUnderNow() === 'panel') { PE.panels++; peNote('pinned while something is open under it'); peDrop(); }
        return;
      }
      if (!PE.video.ended) { peClear('not at its end'); return; }
      var r = box.getBoundingClientRect();
      if (getComputedStyle(box).position !== 'fixed' || r.height < 80 || r.top < 0 || r.top > 120) return;
      PE.top = Math.round(r.top);
      PE.height = Math.round(r.height);
      if (peUnderNow() !== 'panel') peLift(box, r);
    } catch (e) { noteError('endedPlayer', e); }
  }
  function peEnded(e) {
    var v = e.target, id = watchId();
    if (!peRule() || !v || v.tagName !== 'VIDEO' || v.loop || !id || !/^\/watch/.test(location.pathname)) return;
    if (!v.closest(AP_PLAYER) || document.querySelector('.ad-showing, .ad-interrupting')) return;
    peClear('ended again');
    PE.id = id;
    PE.video = v;
    PE.notBefore = apWant() === true ? Date.now() + 12000 : 0;   // YouTube's countdown to the next one
    peTick();
  }
  // A finger on the player while it goes with the page: up and down scrolls the page (YouTube is told
  // the touch is over, so it isn't taken for a tap), except pulling down at the very top, which is
  // still the mini player. Sideways: as before. true = nothing else to do with this move.
  function peTouch(c, e, dx, dy) {
    if (Math.abs(dy) <= Math.abs(dx)) return false;
    if (dy > 0 && (window.scrollY || 0) <= 0) { if (e.cancelable) e.preventDefault(); return false; }
    if (Math.abs(dy) >= 8) { cancelForPage(e); c.passed = true; PG.lastTap = null; }
    e.stopImmediatePropagation();
    return true;
  }
  function peDescribe() {
    if (!peRule()) return 'stays where it is (no "endedPlayer" in the filters)';
    var hd = document.querySelector(peHeader()), cs = hd && getComputedStyle(hd);
    return (PE.on ? 'goes with the page now' : PE.id ? 'ended, still pinned' : 'pinned by YouTube') + ' (top ' + PE.top + ', ' + PE.height + ' high' +
      (PE.off ? ', moved ' + PE.off : '') + '); went up ' + PE.lifted + 'x, pinned for something under it ' + PE.panels + 'x; bars moved up: ' +
      (PE.under.length ? PE.under.join(' ; ') : 'none') + '; top bar: ' +
      (hd ? sig(hd).slice(0, 60) + ' ' + [cs.position, cs.top, 'z ' + cs.zIndex, cs.backgroundColor, 'touches ' + cs.pointerEvents].join(', ') : 'not found') +
      (PE.log.length ? '; latest: ' + PE.log.join(' | ') : '');
  }
  function setupEndedPlayer() {
    document.addEventListener('ended', function (e) { try { peEnded(e); } catch (err) { noteError('endedPlayer', err); } }, true);
    ['play', 'playing'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        var v = e.target;
        if (PE.id && v && v.tagName === 'VIDEO' && (v === PE.video || v.closest(AP_PLAYER))) peClear('playing');
      }, true);
    });
    window.addEventListener('scroll', function () { if (PE.id) peAgain(120); }, { passive: true });
    window.addEventListener('resize', function () { if (PE.id) peAgain(200); });
    // something may have opened or closed under the player (the comments, the description)
    window.addEventListener('click', function () {
      if (PE.id) [350, 900].forEach(function (ms) { setTimeout(peTick, ms); });
    }, true);
  }
  if (S.site === 'youtube' && !cfg.mini) setupEndedPlayer();

  // ---- YouTube: captions iOS draws itself, back in the middle
  // In fullscreen iOS shows the video in its own player and draws the captions too, going by the
  // place written on each one (a VTTCue). They began in the middle of the picture and ran off to the
  // right (the box starts at exactly 50%). Why, from WebKit's source:
  //  - a caption with no position of its own counts as "at 50%", and with its text or its box set to
  //    the start (left) that is where it begins, in the right half only;
  //  - captions that come inside YouTube's stream lose a position of 0% (InbandGenericTextTrack keeps
  //    only those above 0) but keep the box's "line-left": every full-width caption ends up there.
  // So: a caption nobody placed, one as wide as the picture, or one starting at the middle is centred.
  // One really put to a side (two people talking) stays where it is; the height is never touched.
  //  - WebKit gets the stream's captions 2 s early and writes the old place back on the one showing
  //    when the next comes in, with no event: looked at every CT_EVERY ms while captions are showing,
  //    a little ahead of the video, so that none is seen in the wrong place first.
  //  - Once past, a caption gets its own values back: after skipping back WebKit compares the ones it
  //    gets again with those it has, and would show a changed one twice.
  // Filters: "youtube": {"captions": {"center": true}}; absent = off.
  var CT_EVERY = 120, CT_AHEAD = 3;
  var CT = { timer: 0, video: null, done: [], tracks: [], n: 0, again: 0, left: 0, twice: 0, last: '', leftLast: '',
             seenLeft: new WeakSet(), seenTwice: new WeakSet() };
  function ctOn() {
    var r = R().captions;
    return !!(r && (r === true || r.center));
  }
  function ctNum(n) { return typeof n === 'number' ? String(Math.round(n * 10) / 10) : String(n); }
  function ctWhere(c) {
    return 'position ' + ctNum(c.position) + ', box ' + (c.positionAlign || '?') + ', text ' + c.align + ', size ' + ctNum(c.size) +
      ', line ' + ctNum(c.line) + (c.snapToLines ? ' (lines)' : ' (%)');
  }
  // Does this caption belong in the middle but isn't there? (WebKit's own sums: VTTCue.cpp)
  function ctOff(c) {
    if (!('align' in c) || c.vertical || c.region) return false;
    var auto = c.position === 'auto', al = c.align, side = c.positionAlign;
    if (!side || side === 'auto') side = al === 'center' || al === 'middle' ? 'center' : al === 'end' || al === 'right' ? 'line-right' : 'line-left';
    var p = !auto ? c.position : al === 'left' ? 0 : al === 'right' ? 100 : 50;
    if (side === 'center' && (al === 'center' || al === 'middle') && Math.abs(p - 50) <= 1) return false;
    if (auto || Math.abs(p - 50) <= 1) return true;
    var room = side === 'line-left' ? 100 - p : side === 'line-right' ? p : 2 * Math.min(p, 100 - p);
    return Math.min(c.size, room) >= 90;
  }
  function ctDone(c) {
    for (var i = 0; i < CT.done.length; i++) if (CT.done[i].cue === c) return CT.done[i];
    return null;
  }
  function ctCentre(c) {
    var was = ctDone(c), place = ctWhere(c);
    if (was) CT.again++;
    else {
      CT.done.push({ cue: c, position: c.position, positionAlign: c.positionAlign, align: c.align });
      CT.n++;
      if (CT.last !== place) { CT.last = place; vl('captions: centred (' + place + ')'); }
    }
    if (c.position !== 'auto') c.position = 'auto';
    if ('positionAlign' in c && c.positionAlign !== 'center') c.positionAlign = 'center';
    if (c.align !== 'center') c.align = 'center';
  }
  // back to its own values: those that are past (or all of them)
  function ctRestore(now) {
    CT.done = CT.done.filter(function (d) {
      var c = d.cue;
      if (now != null && c.track && c.endTime > now - 0.3 && c.startTime < now + CT_AHEAD + 2) return true;
      try {
        if (c.align !== d.align) c.align = d.align;
        if ('positionAlign' in c && c.positionAlign !== d.positionAlign) c.positionAlign = d.positionAlign;
        if (c.position !== d.position) c.position = d.position;
      } catch (e) { noteError('captions', e); }
      return false;
    });
  }
  function ctShowing(v) {
    var out = [], tt = v && v.textTracks;
    for (var i = 0; tt && i < tt.length; i++) {
      var t = tt[i];
      if (t.mode === 'showing' && (t.kind === 'subtitles' || t.kind === 'captions' || t.kind === 'forced')) out.push(t);
    }
    return out;
  }
  // the captions on the screen and the next few (the list is in order of time, and can be long)
  function ctNear(t, now) {
    var out = [], act = t.activeCues, all = t.cues, i;
    for (i = 0; act && i < act.length; i++) out.push(act[i]);
    if (!all) return out;
    var lo = 0, hi = all.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (all[mid].startTime <= now + CT_AHEAD) lo = mid + 1; else hi = mid;
    }
    for (i = lo - 1; i >= 0 && i >= lo - 20; i--) if (all[i].endTime > now && out.indexOf(all[i]) < 0) out.push(all[i]);
    return out;
  }
  function ctLook() {
    var v = CT.video, tracks = ctOn() && !S.closed && v && v.isConnected ? ctShowing(v) : [];
    if (!tracks.length) { ctRestore(null); return false; }
    var now = v.currentTime;
    ctRestore(now);
    tracks.forEach(function (t) {
      if (CT.tracks.indexOf(t) < 0) {
        CT.tracks.push(t);
        if (CT.tracks.length > 8) CT.tracks.shift();
        t.addEventListener('cuechange', ctWake);
      }
      ctNear(t, now).forEach(function (c) {
        if (ctOff(c)) ctCentre(c);
        else if (!ctDone(c) && c.position !== 'auto' && 'align' in c && !CT.seenLeft.has(c)) { CT.seenLeft.add(c); CT.left++; CT.leftLast = ctWhere(c); }
      });
      var act = t.activeCues;
      if (act && act.length > 1 && act[0].text === act[1].text && !CT.seenTwice.has(act[1])) { CT.seenTwice.add(act[1]); CT.twice++; }
    });
    return true;
  }
  function ctTick() {
    var on = false;
    try { on = ctLook(); } catch (e) { noteError('captions', e); }
    var v = CT.video;
    if (!on || v.paused || v.ended || reallyHidden()) { clearInterval(CT.timer); CT.timer = 0; }
    else if (!CT.timer) CT.timer = setInterval(ctTick, CT_EVERY);
  }
  function ctWake() { if (CT.video) ctTick(); }
  function setupCaptions() {
    // (timeupdate comes about four times a second while a video plays: captions turned on, off or
    // changed in iOS's own menu are noticed with it, whatever YouTube does with its tracks)
    ['timeupdate', 'playing', 'seeked', 'webkitbeginfullscreen'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        var v = e.target;
        if (!v || v.tagName !== 'VIDEO') return;
        if (v !== CT.video) {
          if (name === 'timeupdate' && v.paused) return;
          ctRestore(null);
          CT.video = v;
          if (v.textTracks && v.textTracks.addEventListener) v.textTracks.addEventListener('change', ctWake);   // captions turned on while paused
        }
        if (!CT.timer || name !== 'timeupdate') ctTick();
      }, true);
    });
    document.addEventListener('seeking', function (e) {
      if (e.target === CT.video) try { ctRestore(null); } catch (err) { noteError('captions', err); }
    }, true);
  }
  function ctDescribe() {
    if (!ctOn()) return 'off';
    var v = CT.video || document.querySelector('video'), tt = v && v.textTracks, list = [];
    for (var i = 0; tt && i < tt.length && i < 12; i++) {
      var t = tt[i], own = false;
      [].forEach.call(v.querySelectorAll('track'), function (el) { if (el.track === t) own = el.getAttribute('src') ? 'file' : 'empty track'; });
      list.push(t.kind + ' ' + (t.language || '-') + ' ' + t.mode + ' ' + (own || 'from the stream or a script') + ', ' + (t.cues ? t.cues.length : 0) + ' captions');
    }
    return 'on, centred ' + CT.n + ' (put back by iOS and centred again ' + CT.again + 'x), left at a side ' + CT.left + ', shown twice ' + CT.twice + 'x, watching ' +
      (CT.timer ? 'now' : 'no') + (CT.last ? '; last centred: ' + CT.last : '') + (CT.leftLast ? '; last left: ' + CT.leftLast : '') +
      '; tracks: ' + (list.length ? list.join(' ; ') : 'none');
  }
  if (S.site === 'youtube') setupCaptions();

  // Leaving the app with a video playing: iOS and YouTube's page both try to pause it. Pauses from
  // the page are ignored while you're outside the app (and for a moment while leaving), so the
  // sound carries on. The app's own pauses still work, and so do the lock screen's buttons: when
  // YouTube handles those itself (Media Session), its pause counts as the app's.
  function guardBackgroundSound() {
    try {
      var MP = HTMLMediaElement.prototype, pause = MP.pause;
      MP.pause = function () {
        if (!own.pause && (S.inBackground || Date.now() < (S.leavingUntil || 0))) {
          vl('blocked page: pause (outside the app)');
          return;
        }
        if (!own.pause && S.awayVideo && this === S.awayVideo) {
          vl('blocked page: pause (another site in the app)');
          return;
        }
        return pause.apply(this, arguments);
      };
      var play = MP.play;
      MP.play = function () {
        if (tkRefuses()) return Promise.reject(new DOMException('Another app has the sound', 'NotAllowedError'));
        return play.apply(this, arguments);
      };
      var ms = navigator.mediaSession;
      if (ms && ms.setActionHandler) {
        var setHandler = ms.setActionHandler.bind(ms);
        ms.setActionHandler = function (action, handler) {
          if (typeof handler !== 'function') return setHandler(action, handler);
          return setHandler(action, function () {
            var self = this, args = arguments;
            S.remoteAt = Date.now();
            vl('lock screen: ' + action);
            remoteMini(action);
            return asApp('pause', function () { return handler.apply(self, args); });
          });
        };
      }
      ['play', 'pause', 'ended'].forEach(function (name) {
        document.addEventListener(name, function (e) {
          if (e.target && e.target.tagName === 'VIDEO') vl(name + (S.inBackground ? ' (background)' : ''));
        }, true);
      });
    } catch (e) { vl('guard error ' + e); }
  }


  // Video ads: strip ad instructions from YouTube's player data (the same approach ad-block
  // extensions use), and fast-forward/skip any ad that still slips through.
  function youtubeAdShield() {
    var KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
    function prune(o, depth) {
      if (!o || typeof o !== 'object' || depth > 3) return o;
      for (var i = 0; i < KEYS.length; i++) {
        if (Object.prototype.hasOwnProperty.call(o, KEYS[i])) { try { delete o[KEYS[i]]; } catch (e) { /* frozen */ } }
      }
      if (o.playerResponse) prune(o.playerResponse, depth + 1);
      if (Array.isArray(o)) for (var j = 0; j < o.length && j < 8; j++) prune(o[j], depth + 1);
      return o;
    }
    var parse = JSON.parse;
    JSON.parse = function () {
      var r = parse.apply(this, arguments);
      try { prune(r, 0); } catch (e) { /* ignore */ }
      return r;
    };
    try {
      var rjson = Response.prototype.json;
      Response.prototype.json = function () {
        return rjson.apply(this, arguments).then(function (r) {
          try { prune(r, 0); } catch (e) { /* ignore */ }
          return r;
        });
      };
    } catch (e) { /* ignore */ }
    try {
      var held;
      Object.defineProperty(window, 'ytInitialPlayerResponse', {
        configurable: true,
        get: function () { return held; },
        set: function (v) { held = prune(v, 0); }
      });
    } catch (e) { /* ignore */ }
    var adMuted = false;
    setInterval(function () {
      var player = document.querySelector('.html5-video-player.ad-showing, .html5-video-player.ad-interrupting, #movie_player.ad-showing');
      var v = (player && player.querySelector('video')) || null;
      if (player && v) {
        if (!v.muted) { v.muted = true; adMuted = true; }
        if (isFinite(v.duration) && v.duration > 0 && v.currentTime < v.duration - 0.2) {
          try { v.currentTime = v.duration; } catch (e) { /* ignore */ }
        }
        var skip = document.querySelector('.ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-skip-ad-button, button[class*="skip-ad"], button[class*="skip-button"]');
        if (skip) skip.click();
      } else if (adMuted) {
        var main = document.querySelector('video');
        if (main) main.muted = false;
        adMuted = false;
      }
    }, 400);
  }

  // YouTube pauses when its page is hidden; keep it playing for PiP and the mini player.
  function keepPlayingInBackground() {
    try {
      Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: function () { return false; } });
      Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: function () { return 'visible'; } });
      Object.defineProperty(Document.prototype, 'webkitHidden', { configurable: true, get: function () { return false; } });
      Object.defineProperty(Document.prototype, 'webkitVisibilityState', { configurable: true, get: function () { return 'visible'; } });
    } catch (e) { /* ignore */ }
    window.addEventListener('visibilitychange', function (e) { e.stopImmediatePropagation(); }, true);
    window.addEventListener('webkitvisibilitychange', function (e) { e.stopImmediatePropagation(); }, true);
  }

  // Switching to another site in the app pauses the video (its sound would play over that site).
  // Another site in the app: everything pauses, except (keepWatching, with "keep the sound
  // playing" on) a video you're watching, which plays on like it does when you leave the app. A muted
  // preview in a feed pauses.
  function leaveNow(keepWatching) {
    var media = qsa('video,audio'), keep = null;
    if (keepWatching === true && S.prefs.pip) {
      var v = mainVideo(), watching = !!miniMode || !!cfg.mini || /^\/watch/.test(location.pathname);
      if (v && watching && !v.paused && !v.ended) keep = v;
    }
    asApp('pause', function () {
      for (var i = 0; i < media.length; i++) { if (media[i] !== keep) { try { media[i].pause(); } catch (e) { /* ignore */ } } }
    });
    S.awayVideo = keep;
    S.awayAt = Date.now();
    // The mini player starts a paused video again by itself (YouTube pauses it when its page moves):
    // not this pause. Up to build 651 it did, half a second later, with the sound on.
    if ((miniMode || cfg.mini) && !keep && !S.miniPaused) {
      S.miniPaused = true;
      post({ type: 'miniState', paused: true });
    }
    if (S.site === 'instagram') ppClose(true);
    // Instagram and Facebook: nothing plays again until you're back (their own autoplay restarted
    // a paused video in the hidden page, with sound since 381, over YouTube's). The app
    // also holds the whole web view's media natively; this is the page's own backstop.
    if (S.site !== 'youtube' && !cfg.mini) S.away = true;
    if (S.site === 'instagram') liveLeave();
    if (keep) {
      vl('another site in the app: the video plays on');
      clearInterval(S.awayTimer);
      // the page itself may pause it once it's out of sight: start it again (not after the lock
      // screen's pause, and not once it has ended)
      S.awayTimer = setInterval(function () {
        var kv = S.awayVideo;
        if (!kv || !kv.isConnected || kv.ended || (S.remoteAt || 0) > S.awayAt) { clearInterval(S.awayTimer); S.awayVideo = null; return; }
        if (kv.paused) { vl('another site in the app: the video stopped, starting it again'); resume(kv); }
      }, 1000);
    }
    return keep ? 'kept' : 'paused';
  }

  // Paused from the lock screen or Control Center while in the mini player: that counts like its own
  // button (it used to start again half a second later, like any pause that isn't yours).
  function remoteMini(action) {
    var paused = action === 'pause' || action === 'stop';
    if (!(miniMode || cfg.mini) || !(paused || action === 'play')) return;
    S.miniPaused = paused;
    post({ type: 'miniState', paused: paused });
  }

  // The app is done with this page (the mini player was thrown down or closed). It's emptied right
  // after, but nothing may play here in the meantime, or if that doesn't go through: once, a closed
  // mini player's sound went on with nothing left on the screen to stop it. Since 661.
  function closeForGood() {
    S.closed = true;
    if (miniMode) clearInterval(miniMode.timer);
    bgState.video = null;
    leaveNow(false);
    clearInterval(S.awayTimer);
    [].forEach.call(qsa('video,audio'), hush);
    vl('closed for good');
    return 'closed';
  }
  function hush(m) {
    try { m.muted = true; } catch (e) { /* ignore */ }
    asApp('pause', function () { try { m.pause(); } catch (e) { /* ignore */ } });
  }
  ['play', 'playing'].forEach(function (name) {
    document.addEventListener(name, function (e) {
      if (S.closed && e.target && typeof e.target.pause === 'function') hush(e.target);
    }, true);
  });

  // back on this site
  function cameBack() {
    S.awayVideo = null;
    S.away = false;
    clearInterval(S.awayTimer);
    if (S.site === 'instagram') liveSet(true);
    activity();   // the app's checks on Instagram's feed wake up again
    return 'ok';
  }
  if (S.site !== 'youtube' && !cfg.mini) {
    document.addEventListener('play', function (e) {
      var m = e.target;
      if (!S.away || !m || (m.tagName !== 'VIDEO' && m.tagName !== 'AUDIO')) return;
      asApp('pause', function () { try { m.pause(); } catch (err) { /* ignore */ } });
    }, true);
    // a finger on this page means it's the one on screen (in case "back" never reached it)
    window.addEventListener('touchstart', function () { S.away = false; }, { passive: true, capture: true });
  }

  // ---- Background sound
  // Pulling down Notification Center doesn't touch the video. When the app really goes to the
  // background, iOS pauses web video; if a video you were watching was playing, it's started again
  // so the sound carries on (music and the like). A muted preview in a feed is left alone.
  var bgState = { video: null, until: 0 };
  // Build 681. Ways it could stay paused, all covered now: iOS's pause reaching the page before the
  // app's "leaving" call (the video read as paused, so nothing was remembered: a video paused in
  // the last 2 s with no touch in the page just before it and no lock-screen button counts as
  // playing); a pause after the 2.5 s window that followed "in the background" (now 6 s); a play()
  // refused while the app was still on its way out (tried again at 0.12, 0.6, 1.5 s after each
  // pause, and looked at 1, 2.5 and 4.5 s after "in the background"). Refusals go in the video log.
  var BGP = { v: null, at: 0, touchAt: 0, playAt: 0, ran: 0 };   // ran: how long it had played before that pause
  function bgJustPaused(v) {
    var now = Date.now();
    return !!v && v === BGP.v && v.paused && !v.ended && !S.closed && now - BGP.at < 2000 && BGP.at - BGP.touchAt > 800 &&
      now - (S.remoteAt || 0) > 1500 && !((miniMode || cfg.mini) && S.miniPaused);
  }

  // ---- Another app takes the sound: YouTube stops for good
  // (a voice recording started in a messenger while YouTube plays outside the app stopped at once.) A recording, a call or another
  // app's video interrupts the phone's sound, and iOS pauses the video. The app took that for iOS's
  // pause on leaving and played it again (at once in the first 6 s outside, every half second in the
  // mini player, every second with another site open), and a play() makes WebKit take the phone's
  // sound back (MediaSessionManagerInterface::maybeActivateAudioSession): that ended the recording.
  //  - The page can tell the two apart: navigator.audioSession.state is "interrupted" only when
  //    another app has the sound. Then everything here is paused and nothing in the app or on
  //    YouTube's page starts it again. pause() also tells WebKit not to go on by itself once the
  //    other app is done (it would restore "playing": PlatformMediaSession::endInterruption).
  //  - The pause can get here before that word does, so more than 1.2 s after leaving (iOS's own
  //    pause comes earlier) a paused video is started again only after 0.4 s. With no such word to
  //    be had (Android), a pause that late, after playing on outside for 1.5 s, counts as another app.
  //  - It plays again when you press play (lock screen, headphones, mini player, the video itself).
  // Only outside the app: in it, WebKit handles a call by itself, and "interrupted" can also mean
  // another of the app's own sites. Filters: "youtube": {"stopForOthers": false} = off (default on).
  var TK_SETTLE = 1200, TK_WAIT = 400;
  var TOOK = { on: false, id: '', state: '', stateAt: 0, works: false, again: 0, wait: 0, n: 0, held: 0, refused: 0, log: [] };
  function tkNote(msg) {
    TOOK.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (TOOK.log.length > 8) TOOK.log.shift();
    vl('another app\'s sound: ' + msg);
  }
  function tkOn() { return S.site === 'youtube' && R().stopForOthers !== false; }
  function tkOutside() { return !!S.inBackground || Date.now() < (S.leavingUntil || 0); }
  function tkState() {
    var s = '';
    try { s = navigator.audioSession ? String(navigator.audioSession.state || '') : ''; } catch (e) { s = ''; }
    if (s === 'active' || s === 'interrupted') TOOK.works = true;
    return s;
  }
  function tkByYou() { return Date.now() - (S.remoteAt || 0) < 1500 || Date.now() - BGP.touchAt < 1500; }
  function tkStop(why) {
    if (TOOK.on) return;
    TOOK.on = true;
    TOOK.id = watchId() || '';
    TOOK.again = 0;
    TOOK.n++;
    clearTimeout(TOOK.wait);
    TOOK.wait = 0;
    bgState.video = null;
    S.awayVideo = null;
    clearInterval(S.awayTimer);
    if ((miniMode || cfg.mini) && !S.miniPaused) {
      S.miniPaused = true;   // its button turns to "play"
      post({ type: 'miniState', paused: true });
    }
    tkPause();
    tkNote('stopped (' + why + '), until you press play');
  }
  function tkPause() {
    asApp('pause', function () {
      [].forEach.call(qsa('video,audio'), function (m) { try { m.pause(); } catch (e) { /* ignore */ } });
    });
  }
  function tkClear(why) {
    if (!TOOK.on) return;
    TOOK.on = false;
    tkNote('playing again: ' + why);
  }
  // May the app itself start this paused video now? true = no (resume() asks).
  function tkHolds(v, why) {
    if (!tkOn() || !tkOutside()) return false;
    if (TOOK.on) { TOOK.held++; return true; }
    if (tkState() === 'interrupted') { tkStop('it has the sound'); return true; }
    var now = Date.now();
    if (!S.inBackground || now - (S.bgAt || now) < TK_SETTLE || v !== BGP.v || !BGP.at) return false;
    if (now - BGP.at < TK_WAIT) {
      if (!TOOK.wait) TOOK.wait = setTimeout(function () {
        TOOK.wait = 0;
        // (still to be played? not after the lock screen's or the mini player's pause meanwhile)
        if (S.inBackground && (S.remoteAt || 0) < BGP.at && (v === bgState.video || v === S.awayVideo || ((miniMode || cfg.mini) && !S.miniPaused))) resume(v, why);
      }, TK_WAIT + 20 - (now - BGP.at));
      return true;
    }
    if (!TOOK.works && BGP.ran >= 1500) { tkStop('paused well after leaving'); return true; }
    return false;
  }
  function tkChanged() {
    var s = tkState(), was = TOOK.state, now = Date.now();
    if (s === was) return;
    TOOK.state = s;
    TOOK.stateAt = now;
    if (s === 'interrupted' || was === 'interrupted') vl('the phone\'s sound: ' + (was || '?') + ' -> ' + s + (tkOutside() ? ' (outside the app)' : ''));
    if (s !== 'interrupted' || !tkOn() || !tkOutside() || TOOK.on) return;
    var v = bgState.video || S.awayVideo || miniVideo();
    if (v && !v.ended && (!v.paused || (v === BGP.v && now - BGP.at < 3000 && (S.remoteAt || 0) < BGP.at))) tkStop('it took the sound');
  }
  // a video that starts while stopped for another app: by you, or by itself?
  function tkPlayed(e) {
    var v = e.target, now = Date.now();
    if (!TOOK.on || !v || (v.tagName !== 'VIDEO' && v.tagName !== 'AUDIO')) return;
    var soon = tkState() === 'interrupted' || now - TOOK.stateAt < 1000 || now - (S.foreAt || 0) < 1500;
    // (twice at most: a play button this page doesn't hear of must work in the end)
    if (soon && !tkByYou() && TOOK.id === (watchId() || '') && TOOK.again < 2) {
      TOOK.again++;
      tkNote('it started by itself: stopped again');
      tkPause();
      return;
    }
    tkClear(tkByYou() ? 'you pressed play' : 'started');
  }
  // YouTube's own page starting it while another app has the sound
  function tkRefuses() {
    if (!TOOK.on || !tkOn() || !S.inBackground || Date.now() - (S.remoteAt || 0) < 1500) return false;
    if (++TOOK.refused <= 3) tkNote('YouTube\'s page wanted to play: refused');
    return true;
  }
  function setupStopForOthers() {
    try {
      var as = navigator.audioSession;
      if (as && as.addEventListener) as.addEventListener('statechange', function () { try { tkChanged(); } catch (e) { noteError('stopForOthers', e); } });
    } catch (e) { noteError('stopForOthers', e); }
    TOOK.state = tkState();
    document.addEventListener('play', function (e) { try { tkPlayed(e); } catch (err) { noteError('stopForOthers', err); } }, true);
  }
  function tkDescribe() {
    if (!tkOn()) return 'off';
    return 'the phone\'s sound is "' + (tkState() || 'not known') + '"' + (TOOK.works ? '' : ' (never seen active)') + '; stopped for another app ' + TOOK.n + 'x' +
      (TOOK.on ? ', stopped now' : '') + ', kept from starting ' + TOOK.held + 'x, YouTube refused ' + TOOK.refused + 'x' +
      (TOOK.log.length ? '; latest: ' + TOOK.log.join(' | ') : '');
  }
  if (S.site === 'youtube') setupStopForOthers();

  function backgrounding() {
    var v = mainVideo();
    var watching = !!miniMode || !!cfg.mini || /^\/watch/.test(location.pathname);
    var playing = !!v && !v.paused && !v.ended, just = !playing && watching && bgJustPaused(v);
    bgState.video = (playing || just) && watching ? v : null;
    if (bgState.video && S.prefs.pip) {
      S.leavingUntil = Date.now() + 4000;
      // armed already now: iOS pauses the video as the app goes to the background, often before
      // the app's "in the background" call reaches the page; the pause itself restarts it at once
      // (the split-second gap in the sound)
      bgState.until = Date.now() + 6000;
      if (just) { vl('leaving the app: paused just before (by iOS), started again'); resume(v, 'leaving'); }
    }
    if (!just) vl('leaving the app: ' + (bgState.video ? 'video playing' : 'nothing playing'));
    return bgState.video ? 'remembered' : 'idle';
  }

  // (you: your own press; the app's tries wait while another app has the sound)
  function resume(v, why, you) {
    if (!v || !v.paused || S.closed) return;
    if (!you && tkHolds(v, why)) return;
    try {
      var p = v.play();
      if (p && p.catch) p.catch(function (err) { vl('play refused' + (why ? ' (' + why + ')' : '') + ': ' + (err && err.name || err)); });
    } catch (e) { vl('play failed: ' + e); }
  }

  function enteredBackground() {
    S.inBackground = true;
    S.bgAt = Date.now();
    var mv = mainVideo();
    vl('app in background: ' + (mv ? (mv.paused ? 'paused' : 'playing') : 'no video'));
    if (!bgState.video && S.prefs.pip && (!!miniMode || !!cfg.mini || /^\/watch/.test(location.pathname)) && bgJustPaused(mv)) {
      bgState.video = mv;
      vl('it was paused by iOS a moment ago: started again');
    }
    if (!S.prefs.pip) return 'off';
    bgState.until = Math.max(bgState.until, Date.now() + 6000);
    if (bgState.video && !bgState.video.ended) resume(bgState.video, 'in the background');
    var since = Date.now() - 1500;
    [1000, 2500, 4500].forEach(function (ms) {
      setTimeout(function () {
        var v = bgState.video;
        // (not after a pause from the lock screen or headphones since: that one stays)
        if (!S.inBackground || !v || !v.paused || v.ended || Date.now() > bgState.until || (S.remoteAt || 0) > since) return;
        vl('still paused ' + (ms / 1000) + ' s into the background: started again');
        resume(v, ms / 1000 + ' s in');
      }, ms);
    });
    return bgState.video ? 'resumed' : 'none';
  }

  function foregrounded() {
    S.inBackground = false;
    S.foreAt = Date.now();
    S.leavingUntil = 0;
    bgState.video = null;
    bgState.until = 0;
    audSoon();
    refitSoon();
    fsCheck('seen on coming back to the app');
    return 'ok';
  }

  // ---- Keeping the video inside its player
  // After Picture in Picture, fullscreen, the mini player or a trip to the background, YouTube can
  // leave the video sized for where it just was (zoomed in, cut off). Nudge it to re-measure, and if
  // the video still overflows its player, fit it in.
  function fitVideo() {
    if (S.site !== 'youtube' || miniMode || cfg.mini) return;
    var v = mainVideo();
    if (!v || v.webkitDisplayingFullscreen || modeOf(v) === 'picture-in-picture') return;
    var box = v.closest('.html5-video-player, #movie_player, ytm-player, #player-container-id, #player');
    if (!box) return;
    var b = box.getBoundingClientRect(), r = v.getBoundingClientRect();
    if (b.width < 60 || b.height < 40 || r.width < 1) return;
    var off = r.width > b.width + 3 || r.height > b.height + 3 || r.left < b.left - 3 || r.top < b.top - 3 ||
              r.right > b.right + 3 || r.bottom > b.bottom + 3 ||
              (r.width < b.width * 0.75 && r.height < b.height * 0.75);   // left at the mini player's size
    if (!off) return;
    if (!v.__detoxNudged) {
      v.__detoxNudged = true;
      try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
      setTimeout(function () { v.__detoxNudged = false; fitVideo(); }, 350);
      return;
    }
    v.__detoxNudged = false;
    var props = { width: b.width + 'px', height: b.height + 'px', left: '0px', top: '0px', 'object-fit': 'contain' };
    for (var k in props) v.style.setProperty(k, props[k]);
  }

  var refitTimers = [];
  function refitSoon() {
    if (S.site !== 'youtube' || cfg.mini) return;
    refitTimers.forEach(clearTimeout);
    refitTimers = [60, 400, 1200].map(function (ms) { return setTimeout(fitVideo, ms); });
  }

  if (S.site === 'youtube') {
    ['webkitpresentationmodechanged', 'webkitendfullscreen', 'leavepictureinpicture', 'loadedmetadata'].forEach(function (name) {
      document.addEventListener(name, refitSoon, true);
    });
    setInterval(function () { if (/^\/watch/.test(location.pathname) && !document.hidden) fitVideo(); }, 2000);
  }

  document.addEventListener('pause', function (e) {
    if (e.target && e.target.tagName === 'VIDEO') { BGP.v = e.target; BGP.at = Date.now(); BGP.ran = BGP.at - BGP.playAt; }
    // (a video that pauses because it reached its end stays there: playing it would start it over)
    if (e.target === bgState.video && !e.target.ended && Date.now() < bgState.until && Date.now() - (S.remoteAt || 0) > 1500) {
      vl('paused while leaving: started again');
      resume(bgState.video, 'at once');
      // (if iOS refuses while the app is still on its way out, again a moment later)
      [120, 600, 1500].forEach(function (ms) {
        setTimeout(function () {
          var v = bgState.video;
          if (v && v.paused && !v.ended && Date.now() - (S.remoteAt || 0) > 1500) resume(v, ms + ' ms after the pause');
        }, ms);
      });
    }
  }, true);
  document.addEventListener('playing', function (e) { if (e.target && e.target.tagName === 'VIDEO') BGP.playAt = Date.now(); }, true);
  window.addEventListener('touchend', function () { BGP.touchAt = Date.now(); }, { capture: true, passive: true });

  // After the mini player is expanded back to full size, make sure the video isn't left muted.
  function unmuteSoon() {
    var tries = 0;
    var t = setInterval(function () {
      var v = mainVideo();
      if (v && !v.paused && v.currentTime > 0 && !document.querySelector('.ad-showing, .ad-interrupting')) {
        if (v.muted) v.muted = false;
        clearInterval(t);
      }
      if (++tries > 40) clearInterval(t);
    }, 250);
    return 'ok';
  }

  // ---- Mini player (runs inside the second, mini web view)
  function setupMini() {
    var css = [
      'html,body{background:#000!important;overflow:hidden!important}',
      'body *{visibility:hidden!important}',
      MINI_ANCESTORS,
      'video[data-detox-mini]{position:fixed!important;left:0!important;top:0!important;width:100vw!important;height:100vh!important;' +
        'object-fit:cover!important;z-index:2147483647!important;background:#000!important;visibility:visible!important;' +
        'transform:none!important;margin:0!important}'
    ].join('\n');
    var st = document.createElement('style');
    st.textContent = css;
    var reported = false;
    setInterval(function () {
      if (S.closed) return;
      var parent = document.head || document.documentElement;
      if (parent && !st.isConnected) parent.appendChild(st);
      var v = mainVideo();
      if (!v || !document.body) return;
      if (v.parentNode !== document.body) document.body.appendChild(v);
      if (!v.hasAttribute('data-detox-mini')) v.setAttribute('data-detox-mini', '1');
      fitMiniVideo(v);
      if (v.paused && !v.ended && !S.miniPaused && v.readyState >= 2) resume(v);
      // YouTube sometimes autoplays silently; the mini player should have sound (except during an ad)
      if (v.muted && !document.querySelector('.ad-showing, .ad-interrupting')) v.muted = false;
      if (!reported && !v.paused && v.currentTime > 0) { reported = true; post({ type: 'miniPlaying' }); }
    }, 400);
  }

  function miniVideo() { return (miniMode && miniMode.video) || mainVideo(); }

  function miniTime() { var v = miniVideo(); return v ? String(v.currentTime || 0) : '0'; }

  function miniToggle() {
    var v = miniVideo();
    if (!v) return 'none';
    if (v.paused) { S.miniPaused = false; apDisarm(); tkClear('the mini player\'s button'); resume(v, 'the mini player\'s button', true); return 'playing'; }
    S.miniPaused = true;
    asApp('pause', function () { v.pause(); });
    return 'paused';
  }

  function isPlaying() {
    var v = mainVideo();
    return (v && !v.paused && !v.ended) ? 'yes' : 'no';
  }

  function videoLog() {
    var lines = ['page ' + location.pathname + (miniMode ? ' (mini player)' : '') + (cfg.mini ? ' (separate mini page)' : '')];
    var vids = qsa('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      lines.push('video ' + i + ': ' + modeOf(v) + (v.paused ? ' paused' : ' playing') + (v.muted ? ' muted' : '') +
        ' t=' + Math.round(v.currentTime || 0) + ' pip=' + (v.webkitSupportsPresentationMode ? v.webkitSupportsPresentationMode('picture-in-picture') : '?'));
    }
    return lines.concat(vlog).join('\n');
  }


  // ---- Diagnostics (the dock's ladybug): what the page looks like to the engine, as text the
  // user pastes to Claude. Structure, sizes and colours; post texts are left out.
  function diagnose() {
    var out = [], vh = window.innerHeight || 0, vw = window.innerWidth || 0;
    function line(t) { out.push(t); }
    function efp(x, y) { try { return document.elementFromPoint(x, y); } catch (e) { return null; } }
    function safe(fn) { try { return fn(); } catch (e) { return '(' + e.message + ')'; } }
    function part(fn) { try { fn(); } catch (e) { line('(this part failed: ' + e.message + ')'); } }
    function rr(el) {
      try { var r = el.getBoundingClientRect(); return Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height); } catch (e) { return '?'; }
    }
    function nm(el) {
      if (!el || el.nodeType !== 1) return String(el);
      var o = el.tagName.toLowerCase();
      if (el.id) o += '#' + el.id.slice(0, 30);
      var cls = (typeof el.className === 'string' ? el.className : (el.getAttribute('class') || '')).trim().split(/\s+/).filter(Boolean).slice(0, 3);
      if (cls.length) o += '.' + cls.join('.').slice(0, 50);
      ['role', 'aria-label', HIDDEN, 'data-detox-mini', 'data-detox-moved', 'data-detox-nomove', 'data-detox-pending', 'data-detox-endtrim'].forEach(function (a) {
        var v = el.getAttribute(a); if (v !== null) o += '[' + a.replace('data-detox-', '') + (v ? '=' + v.slice(0, 24) : '') + ']';
      });
      return o;
    }
    function css(el, props) {
      try { var cs = getComputedStyle(el); return props.map(function (p) { return p + ':' + cs.getPropertyValue(p); }).join('; '); } catch (e) { return '?'; }
    }
    function chain(el, n) {
      var parts = [];
      for (var a = el, d = 0; a && a.nodeType === 1 && d < (n || 6); a = a.parentElement, d++) parts.push(nm(a));
      return parts.join(' < ');
    }
    try {
      line('page: ' + S.site + ' ' + location.pathname + location.search.slice(0, 60) + ' (' + (S.lastPage || pageOf(location.pathname)) + ')' +
        (cfg.mini ? ' [separate mini page]' : '') + (miniMode ? ' [mini mode]' : ''));
      line('rules v' + (S.rules.version || '?') + ', hidden now: ' + qsa('[' + HIDDEN + ']').length);
      var vv = window.visualViewport;
      line('viewport: inner ' + vw + 'x' + vh + ', visual ' + (vv ? Math.round(vv.width) + 'x' + Math.round(vv.height) + ' scale ' + vv.scale.toFixed(2) +
        ' offset ' + Math.round(vv.offsetLeft) + ',' + Math.round(vv.offsetTop) : 'n/a') + ', client ' + document.documentElement.clientWidth + 'x' +
        document.documentElement.clientHeight + ', dpr ' + window.devicePixelRatio + ', scroll ' + Math.round(window.scrollX) + ',' + Math.round(window.scrollY) +
        ' of ' + (document.scrollingElement ? document.scrollingElement.scrollHeight : '?'));
      var meta = document.querySelector('meta[name="viewport"]'), scheme = document.querySelector('meta[name="color-scheme"]');
      line('meta viewport: ' + (meta ? meta.getAttribute('content') : 'none') + ' | color-scheme: ' + (scheme ? scheme.getAttribute('content') : 'none') +
        ' | dark phone: ' + (window.matchMedia ? matchMedia('(prefers-color-scheme: dark)').matches : '?'));
      if (!cfg.mini) {
        line('colours: html ' + css(document.documentElement, ['background-color', 'color-scheme']) + ' | body ' + (document.body ? css(document.body, ['background-color', 'padding-bottom']) : '-') +
          ' | page ' + safe(pageBackground) + ' | top ' + safe(function () { return bgAt(vw / 2, 1); }) + ' | bottom ' + safe(function () { return bgAt(vw / 2, vh - 1); }) + ' | bar ' + document.documentElement.style.getPropertyValue('--detox-bar-bg'));
      }
      line('at the top: ' + chain(efp(vw / 2, 2), 5));
      line('at the bottom: ' + chain(efp(vw / 2, vh - 2), 5) + ' | ' + rr(efp(vw / 2, vh - 2) || document.body));
      if (errLog.length) { line('engine errors:'); errLog.forEach(function (e) { line('  ' + e); }); }
      line('sound and other apps: ' + safe(audDescribe));
      if (S.site === 'youtube') line('another app\'s sound (recording, call): ' + safe(tkDescribe));
      line('video fullscreen: ' + safe(fsDescribe));
      if ((S.site === 'instagram' || S.site === 'facebook') && !cfg.mini) line('videos off the screen: ' + safe(ofsDescribe));
      if (S.site !== 'youtube' && !cfg.mini) {
        line('Hebrew/Arabic text on the right: ' + safe(rtlDescribe));
        part(function () { rtlStructure().forEach(line); });
      }

      part(function () { slDescribe().forEach(line); });
      if (!cfg.mini) line('main filters: ' + safe(hlDescribe));

      if (S.site === 'youtube') part(function () {
        line('');
        line('== YouTube');
        var st = document.getElementById('detox-mini-mode');
        line('mini mode: ' + (miniMode ? 'on' : 'off') + ', style ' + (st ? (st.isConnected ? 'in page' : 'detached') + ' ' + st.textContent.length + ' chars' : 'none') +
          ', html class "' + (document.documentElement.getAttribute('class') || '').slice(0, 80) + '"');
        var vids = qsa('video');
        for (var i = 0; i < vids.length && i < 4; i++) {
          var v = vids[i];
          line('video ' + i + ': ' + nm(v) + ' ' + rr(v) + ' intrinsic ' + v.videoWidth + 'x' + v.videoHeight + ' ready ' + v.readyState + (v.paused ? ' paused' : ' playing'));
          line('  computed: ' + css(v, ['position', 'top', 'left', 'width', 'height', 'object-fit', 'visibility', 'display', 'transform', 'z-index']));
          line('  inline: ' + (v.getAttribute('style') || '').slice(0, 300));
          for (var a = v.parentElement, d = 0; a && a !== document.documentElement && d < 14; a = a.parentElement, d++) {
            line('  up ' + d + ': ' + nm(a) + ' ' + rr(a) + ' | ' + css(a, ['position', 'transform', 'overflow', 'contain', 'visibility', 'display']));
          }
        }
        // what's on top at points across the screen (in the mini player: is it the video?)
        [[0.5, 0.05], [0.5, 0.25], [0.5, 0.5], [0.5, 0.75], [0.5, 0.95], [0.1, 0.5], [0.9, 0.5]].forEach(function (pt) {
          var el = efp(vw * pt[0], vh * pt[1]);
          line('point ' + pt[0] + ',' + pt[1] + ': ' + (el ? nm(el) + ' ' + rr(el) + ' | ' + css(el, ['visibility', 'background-color']) : 'nothing'));
        });
        if (miniMode || cfg.mini) {
          var seen = [], all = document.body ? document.body.getElementsByTagName('*') : [];
          for (var k = 0; k < all.length && seen.length < 12; k++) {
            var e = all[k];
            if (e.tagName === 'VIDEO' || e.tagName === 'SCRIPT' || e.tagName === 'STYLE') continue;
            var cs = getComputedStyle(e);
            if (cs.visibility !== 'visible' || cs.display === 'none') continue;
            var r = e.getBoundingClientRect();
            if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= vh) continue;
            seen.push(nm(e) + ' ' + rr(e));
          }
          line('still visible besides the video: ' + (seen.length ? seen.join(' ; ') : 'nothing'));
        }
        line('comment translation: ' + trDescribe());
        line('playback in feeds: ' + nfpDescribe());
        line('videos open over the page: ' + safe(ovDescribe));
        line('autoplay next video: ' + safe(apDescribe));
        line('top bar on a video page: ' + (R().topBar ? (TB.on ? 'light' : 'as YouTube draws it') + ', darkened ' + TB.inked + ' parts' : 'left alone') +
          '; in it ' + safe(function () { var b = document.querySelector((R().topBar || {}).box || '#header-bar'); return b ? qsa('svg', b).length + ' svg, ' + qsa('img', b).length + ' img' : 'no bar'; }));
        line('player once its video has ended: ' + safe(peDescribe));
        line('captions drawn by iOS: ' + safe(ctDescribe));
        var sst = document.getElementById('detox-site-style');
        line('site style from the filters: ' + (sst ? (sst.isConnected ? 'in page, ' : 'detached, ') + sst.textContent.length + ' chars' : 'none'));
        line('past searches\' arrow: ' + safe(ysfDescribe));
        ytsDescribe().forEach(line);
        if (vlog.length) { line('page video log (latest):'); vlog.slice(-25).forEach(function (e) { line('  ' + e); }); }
      });

      if (S.site === 'instagram') part(function () {
        line('');
        line('live connection: ' + safe(liveDescribe));
        line('comments sheet: ' + safe(csDescribe) + (cfg.sheet ? ' [this is the sheet]' : ''));
        line('share sheet: ' + safe(shareDescribe));
        line('double tap to like: ' + safe(dtDescribe));
        part(function () { srDescribe().forEach(line); });
        line('caption tap: ' + (R().expandCaption ? 'on, opened ' + EC.opened + ', no "more" found ' + EC.missed +
          (EC.log.length ? '; latest: ' + EC.log.join(' | ') : '') : 'off'));
        line('');
        line('== Instagram profile pictures');
        ppDescribe().forEach(line);
        line('photo zoom: ' + safe(izDescribe));
        line('');
        line('== Instagram feed end');
        var n = S.endNote;
        line('end: ' + (n ? (S.endPending ? 'not on the page (waiting)' : n.isConnected ? 'on page' : 'detached') + (S.endSoft ? ', app\'s own' : ', Instagram\'s') + (S.endFinal ? ', final' : ', waiting') +
          ' at ' + (S.endPending ? 'the bottom of ' + rr(S.endAfter) : rr(n)) + ', after ' + nameOf(S.endAfter) + ', in ' + nameOf(S.endList) : 'none') + ' | marker: ' + (S.markers && Object.keys(S.markers).map(function (k) { return S.markers[k] ? nm(S.markers[k]) : '-'; }).join(',')));
        (S.endEvents || []).forEach(function (e) { line('  ' + e); });
        line('made invisible on screen so far: ' + (S.veilCount || 0) + ', collapsed while still: ' + (S.veilIdle || 0) +
          ', invisible now: ' + qsa('[data-detox-veil]').length + (S.jumps && S.jumps.length ? ' | scroll jumps: ' + S.jumps.join(', ') : ''));
        var anchorCSS = safe(function () { return getComputedStyle(document.body).getPropertyValue('overflow-anchor') || 'not supported'; });
        line('scroll anchoring: ' + (R().scrollAnchoring === false ? 'off' : 'browser default') + ' (body ' + anchorCSS + '), guard ' +
          (R().scrollGuard ? 'on' : 'off') + ', blocked ' + SG.blocked + ', shown again by the app ' + (S.shownAgain || 0) + ', kept in place ' + (S.keptCount || 0));
        holdLines().forEach(line);
        line('sound: ' + sndDescribe());
        line('feed data: ' + fdDescribe());
        FD.log.forEach(function (e) { line('  ' + e); });
        if (SG.log.length) {
          line('script scrolls (latest):');
          SG.log.forEach(function (e) { line('  ' + e.t + ' ' + e.body + (e.n > 1 ? ' (x' + e.n + ')' : '')); });
        }
        shiftLines().forEach(line);
        line('video bar: ' + vbDescribe());
        var rule = deadEndRule(S.lastPage || 'home') || {}, arts = qsa(rule.container || 'article');
        line(arts.length + ' posts on the page:');
        for (var j = 0; j < arts.length && j < 60; j++) {
          var art = arts[j], why = [];
          for (var up = art, dd = 0; up && up !== document.body && dd < 8; up = up.parentElement, dd++) {
            var hv = up.getAttribute(HIDDEN); if (hv) why.push(hv + (dd ? '@' + dd : ''));
          }
          var author = '';
          var links = art.querySelectorAll('a[href]');
          for (var q = 0; q < links.length; q++) {
            var href = links[q].getAttribute('href') || '';
            if (/^\/[A-Za-z0-9._]+\/$/.test(href)) { author = href; break; }
          }
          var txt = art.textContent || '', follow = false, btns = art.querySelectorAll('button, [role="button"]');
          for (var b = 0; b < btns.length; b++) if (/^(Follow|עקוב|עקבי|עקוב\/י)$/.test(norm(btns[b].textContent || ''))) { follow = true; break; }
          var veiledNow = art.closest('[data-detox-veil]');
          line('  ' + j + ' ' + (why.length ? 'HIDDEN(' + why.join(',') + ')' : veiledNow ? 'INVISIBLE' : 'shown') + ' ' + rr(art) + ' ' + author +
            (follow ? ' [Follow button]' : '') + (/Suggested|מוצע/.test(txt) ? ' [Suggested]' : '') + (/Sponsored|ממומן/.test(txt) ? ' [Sponsored]' : '') +
            (art.querySelector('img, video') ? '' : ' [no picture yet]') + (endPresent() && belowEnd(art) ? ' (below the end)' : ''));
        }
      });

      if (S.site === 'facebook') part(function () {
        line('');
        line('== Facebook');
        var tabs = qsa('[role="tablist"]');
        for (var t = 0; t < tabs.length && t < 6; t++) line('tablist ' + t + ': ' + nm(tabs[t]) + ' ' + rr(tabs[t]) + ' tabs ' + tabs[t].querySelectorAll('[role="tab"]').length);
        var bar = document.getElementById('detox-tabbar');
        line('app tab bar: ' + (bar ? rr(bar) + ' ' + css(bar, ['background-color', 'bottom']) : 'none'));
        line('safe bottom: ' + document.documentElement.style.getPropertyValue('--detox-safe-b') + ', app inset ' + INSET_BOTTOM);
        var fixed = [], els = document.body ? document.body.getElementsByTagName('*') : [];
        for (var f = 0; f < els.length && fixed.length < 8; f++) {
          var fe = els[f], fr = fe.getBoundingClientRect();
          if (fr.height < 20 || fr.width < vw * 0.6 || fr.bottom < vh - 4 || fr.top > vh) continue;
          var pos = getComputedStyle(fe).position;
          if (pos !== 'fixed' && pos !== 'sticky') continue;
          fixed.push(nm(fe) + ' ' + rr(fe) + ' ' + css(fe, ['position', 'bottom', 'background-color', 'padding-bottom']));
        }
        line('fixed at the bottom: ' + (fixed.length ? fixed.join(' ; ') : 'nothing'));
        var fAnchor = safe(function () { return getComputedStyle(document.body).getPropertyValue('overflow-anchor') || 'not supported'; });
        line('scroll anchoring: ' + (R().scrollAnchoring === false ? 'off' : 'browser default') + ' (body ' + fAnchor + ')' +
          (S.jumps && S.jumps.length ? ' | scroll jumps: ' + S.jumps.join(', ') : ', no scroll jumps'));
        if (SG.log.length) {
          line('script scrolls (latest):');
          SG.log.forEach(function (e) { line('  ' + e.t + ' ' + e.body + (e.n > 1 ? ' (x' + e.n + ')' : '')); });
        }
        fbShutLines().forEach(line);
        holdLines().forEach(line);
        shiftLines().forEach(line);
        line('sound: ' + safe(sndDescribe));
        line('video bar: ' + safe(vbDescribe));
        line('photo zoom: ' + safe(izDescribe));
        line('double tap to like: ' + safe(dtDescribe));
        part(function () { fbShapeLines().forEach(line); });
        line('post limit: ' + flDescribe());
        FBL.log.forEach(function (e) { line('  ' + e); });
        flUnderLines().forEach(function (e) { line('  ' + e); });
        flItemLines().forEach(function (e) { line('  ' + e); });
      });
    } catch (e) {
      line('diagnostics failed: ' + e);
    }
    return out.join('\n');
  }

  function holdLines() {
    var out = ['post held in place: ' + (R().holdPost ? 'on' : 'off') + ', ' + HOLD.count + ' times, ' + Math.round(HOLD.total) + ' px in all' +
      (HOLD.pausedUntil > Date.now() ? ', paused now' : '') + ' | checked in ' + HOLD.frames + ' frames, ' + (HOLD.raf ? 'awake' : 'resting') +
      ', last activity ' + Math.round((Date.now() - ACT.at) / 1000) + ' s ago' + (S.away ? ', another site is open' : '')];
    if (HOLD.log.length) out.push('held in place (latest, 100 px or more):');
    return out.concat(HOLD.log.map(function (e) { return '  ' + e; }));
  }
  function shiftLines() {
    return SW.log.length ? ['posts moving in the page (latest):'].concat(SW.log.map(function (e) { return '  ' + e; })) : [];
  }

  // Facebook's markup as it is now, for the features that go by it: the rows of its list around the
  // screen, a video's icons and a post's row of buttons (no names or texts of posts)
  function fbShapeLines() {
    var out = [], vh = window.innerHeight || 800, box = null;
    function attrs(el) {
      var names = [];
      for (var i = 0; i < el.attributes.length; i++) {
        var n = el.attributes[i].name;
        if (/^data-(?!detox)/.test(n) && names.length < 9) names.push(n.slice(5));
      }
      return el.tagName.toLowerCase() + '.' + String(el.getAttribute('class') || '').trim().split(/\s+/).slice(0, 5).join('.') +
        (el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : '') + (names.length ? ' {' + names.join(' ') + '}' : '');
    }
    function size(el) { var r = el.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height) + ' at ' + Math.round(r.left) + ',' + Math.round(r.top); }
    var boxes = qsa(trSel((flRule() || {}).box, FL_BOX));
    for (var b = 0; b < boxes.length && !box; b++) if (flShows(boxes[b])) box = boxes[b];
    if (!box) return ['feed list: not found'];
    var list1 = box, first = box.querySelector(FL_POST);
    if (first) { var sl = fbSlot(first) || first; if (sl.parentElement && box.contains(sl.parentElement)) list1 = sl.parentElement; }
    out.push('feed list: ' + attrs(list1) + ', ' + list1.children.length + ' rows; around the screen:');
    for (var i = 0, n = 0; i < list1.children.length && n < 14; i++) {
      var k = list1.children[i], r = k.getBoundingClientRect();
      if (r.bottom < -400 || r.top > vh + 400) continue;
      n++;
      out.push('  ' + i + ' ' + attrs(k) + ' height:' + ((k.style && k.style.height) || '-') + ' ' + size(k) + (k.hasAttribute(HIDDEN) ? ' HIDDEN(' + k.getAttribute(HIDDEN) + ')' : '') +
        (k.children.length ? '' : ' empty') + (k.querySelectorAll(FL_POST).length ? ', items inside ' + k.querySelectorAll(FL_POST).length : ''));
    }
    var vids = document.getElementsByTagName('video');
    for (var v = 0, vn = 0; v < vids.length && vn < 2; v++) {
      if (!sndVisible(vids[v], 0.2)) continue;
      vn++;
      out.push('  video ' + size(vids[v]) + (vids[v].paused ? ' paused' : ' playing') + (vids[v].muted ? ', muted' : ', with sound') + ', length ' + Math.round(vids[v].duration || 0) + ' s');
      for (var a = vids[v].parentElement, d = 0; a && d < 4; a = a.parentElement, d++) {
        out.push('    up ' + d + ' ' + attrs(a) + ' ' + size(a) + ' | ' + [].slice.call(a.children, 0, 7).map(function (c) { return attrs(c); }).join(' ; '));
      }
      var ic = sndIcon(vids[v]);
      out.push('    sound icon: ' + (ic ? attrs(ic) + ' ' + size(ic) : 'not found'));
    }
    var hit = null;
    try { hit = postOf(document.elementFromPoint((window.innerWidth || 390) / 2, vh * 0.4)); } catch (e) { hit = null; }
    if (hit) {
      var like = fbLike(hit);
      out.push('  like button of the post on screen: ' + (like ? attrs(like.btn) + ' ' + size(like.btn) + (like.on ? ', reacted' : ', not reacted') + ', first of ' + like.n : 'not found'));
      var els = hit.querySelectorAll('button, [role="button"], [data-action-id]');
      for (var e = Math.max(0, els.length - 10); e < els.length; e++) {
        var lab = els[e].getAttribute('aria-label');
        out.push('    ' + attrs(els[e]) + ' ' + size(els[e]) + (lab ? ' "' + label(lab).slice(0, 40) + '"' : '') + ' ' + getComputedStyle(els[e]).color);
      }
    }
    return out;
  }

  // new settings for a page in the mini player (it gets no update(): nothing to hide there)
  function setPrefs(prefs) {
    if (prefs) S.prefs = prefs;
    apSettings();
    return 'ok';
  }

  function miniApi() {
    return {
      diagnose: diagnose,
      setPrefs: setPrefs,
      cameBack: cameBack,
      audReassert: audReassert,
      videoLog: videoLog,
      miniTime: miniTime,
      miniToggle: miniToggle,
      isPlaying: isPlaying,
      leave: leaveNow,
      close: closeForGood,
      backgrounding: backgrounding,
      enteredBackground: enteredBackground,
      foregrounded: foregrounded
    };
  }

  // ---- Mini mode (main YouTube page)
  // Pulling a playing video down doesn't reload anything: the app moves this very page into the
  // floating player and it switches to showing only the video, so the sound never stops.
  var miniMode = null;
  // (Build 251's recording: the video sat 48 px down in the mini player, the height of YouTube's top
  // bar: its player box held the video in place through a property not in the first list, such as
  // container queries or the separate translate/scale. Now every one of these goes, and the video is
  // measured and moved into place too: fitMiniVideo.)
  var MINI_PROPS = ['transform', 'translate', 'rotate', 'scale', 'filter', 'perspective', 'contain', 'container-type',
    'content-visibility', 'will-change', 'backdrop-filter', '-webkit-backdrop-filter', 'clip-path'];
  var MINI_NEUTRAL = { 'will-change': 'auto', 'container-type': 'normal', 'content-visibility': 'visible' };

  // The style only exists in mini mode, so it needs no switch on <html>; the video is marked with an
  // attribute. (Up to build 281 both were classes, and YouTube rewrites the classes of <html> and of
  // its video as it updates the page: mini mode went off by itself, and the mini player showed the
  // normal page squeezed small, its dark top bar as a black band above a cut-off video.)
  // Everything around the mini video, by style sheet: nothing that would make a box the video is
  // fixed to, or clip it. In build 301 YouTube had put a transform back on its
  // player box (393 x 125, 48 px down, overflow hidden): the video was fixed to that box and cut
  // to it, a black bar above and below. The inline fixes of build 271 were lost whenever YouTube
  // set its own transform again; a style sheet rule with !important wins over that.
  var MINI_ANCESTORS = 'body *:has(video[data-detox-mini]){transform:none!important;translate:none!important;rotate:none!important;' +
    'scale:none!important;filter:none!important;perspective:none!important;contain:none!important;container-type:normal!important;' +
    'content-visibility:visible!important;will-change:auto!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;' +
    'clip-path:none!important;-webkit-mask:none!important;mask:none!important;overflow:visible!important}';

  function miniModeCSS() {
    return [
      'html,body{background:#000!important;overflow:hidden!important}',
      'body *{visibility:hidden!important}',
      MINI_ANCESTORS,
      'video[data-detox-mini]{visibility:visible!important;position:fixed!important;left:0!important;top:0!important;' +
        'right:auto!important;bottom:auto!important;width:100vw!important;height:100vh!important;max-width:none!important;' +
        'max-height:none!important;object-fit:cover!important;z-index:2147483647!important;background:#000!important;' +
        'transform:none!important;margin:0!important;clip-path:none!important}'
    ].join('\n');
  }

  function restoreAncestors(state) {
    state.saved.forEach(function (entry) {
      entry.props.forEach(function (p) {
        if (p[1]) entry.el.style.setProperty(p[0], p[1], p[2]); else entry.el.style.removeProperty(p[0]);
      });
    });
    state.saved = [];
  }

  function adoptMiniVideo(v) {
    var state = miniMode;
    if (!state) return;
    restoreAncestors(state);
    if (state.video) { state.video.removeAttribute('data-detox-mini'); unfitMiniVideo(state.video); }
    state.video = v;
    v.setAttribute('data-detox-mini', '1');
    // position:fixed only fills the screen if no ancestor creates its own containing block
    for (var a = v.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      var el = a;
      state.saved.push({ el: el, props: MINI_PROPS.map(function (p) {
        return [p, el.style.getPropertyValue(p), el.style.getPropertyPriority(p)];
      }) });
      MINI_PROPS.forEach(function (p) { el.style.setProperty(p, MINI_NEUTRAL[p] || 'none', 'important'); });
    }
    fitMiniVideo(v);
  }

  // The video exactly over the page's visible area: its size from the window, and moved by however
  // far it measures off from the top left corner.
  function fitMiniVideo(v) {
    if (!v || !v.isConnected) return;
    var w = window.innerWidth || document.documentElement.clientWidth || 0;
    var h = window.innerHeight || document.documentElement.clientHeight || 0;
    if (!w || !h) return;
    var st = v.style;
    if (st.getPropertyValue('width') !== w + 'px') st.setProperty('width', w + 'px', 'important');
    if (st.getPropertyValue('height') !== h + 'px') st.setProperty('height', h + 'px', 'important');
    var r = v.getBoundingClientRect();
    if (!r.width && !r.height) return;
    var top = parseFloat(st.getPropertyValue('top')) || 0, left = parseFloat(st.getPropertyValue('left')) || 0;
    if (Math.abs(r.top) > 0.5) st.setProperty('top', Math.round(top - r.top) + 'px', 'important');
    if (Math.abs(r.left) > 0.5) st.setProperty('left', Math.round(left - r.left) + 'px', 'important');
    v.__detoxMiniFit = true;
  }

  function unfitMiniVideo(v) {
    if (!v || !v.__detoxMiniFit) return;
    v.__detoxMiniFit = false;
    ['top', 'left', 'width', 'height'].forEach(function (p) { v.style.removeProperty(p); });
  }

  function enterMini() {
    var v = mainVideo(), starting = !!OV.start;
    if (!v && !starting) return 'none';   // (still loading: its video is taken up below, once it's there)
    exitMini();
    var st = document.createElement('style');
    st.id = 'detox-mini-mode';
    st.textContent = miniModeCSS();
    (document.head || document.documentElement).appendChild(st);
    document.documentElement.classList.add('detox-mini');
    var state = { style: st, video: null, saved: [], timer: null };
    miniMode = state;
    S.miniPaused = !!v && !!v.paused && !starting;   // a paused video stays paused in the mini player
    if (v) adoptMiniVideo(v);
    state.timer = setInterval(function () {
      var cur = mainVideo();
      if (cur && cur !== state.video) adoptMiniVideo(cur);
      // whatever YouTube rewrote in the meantime goes back
      if (!state.style.isConnected) (document.head || document.documentElement).appendChild(state.style);
      var vid = state.video;
      if (!vid) return;
      if (!state.told && !vid.paused && vid.currentTime > 0) { state.told = true; post({ type: 'miniPlaying' }); }
      if (!vid.hasAttribute('data-detox-mini')) vid.setAttribute('data-detox-mini', '1');
      if (!document.documentElement.classList.contains('detox-mini')) document.documentElement.classList.add('detox-mini');
      fitMiniVideo(vid);
      if (vid.paused && !vid.ended && !S.miniPaused && vid.readyState >= 2) resume(vid);
      if (vid.muted && !document.querySelector('.ad-showing, .ad-interrupting')) vid.muted = false;
    }, 500);
    return 'ok';
  }

  function exitMini() {
    var state = miniMode;
    if (!state) return 'none';
    miniMode = null;
    clearInterval(state.timer);
    restoreAncestors(state);
    if (state.video) { state.video.removeAttribute('data-detox-mini'); unfitMiniVideo(state.video); }
    document.documentElement.classList.remove('detox-mini');
    if (state.style.parentNode) state.style.parentNode.removeChild(state.style);
    S.miniPaused = false;
    var v = mainVideo();
    if (v && v.muted && !document.querySelector('.ad-showing, .ad-interrupting')) v.muted = false;
    refitSoon();
    return 'ok';
  }

  // ---- A video opens over the page you tapped it on (since 731)
  // YouTube's site turns the page you're on into the video's page, so home was
  // gone, and minimizing had to load a new one. Now a tap on a video on any page that isn't a video's
  // (home, subscriptions, a channel, search) goes to the app ("openVideo"), which opens it in a page
  // of its own over this one; this one stays as it is underneath. A video tapped on a video's page
  // (the list under it) opens in place, as before.
  // Only where the app says it can (cfg.openOver). Filters: "youtube": {"openOver": true}; absent = off.
  function ovOn() {
    return S.site === 'youtube' && !cfg.mini && !cfg.sheet && cfg.openOver === true && !!R().openOver;
  }
  function ovNote(msg) {
    OV.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (OV.log.length > 8) OV.log.shift();
    vl('video over the page: ' + msg);
  }

  // the video a link opens (a Short: the video page it's redirected to), or null
  function ovTarget(href) {
    var u;
    try { u = new URL(redirectTarget(href) || href, location.href); } catch (e) { return null; }
    if (u.origin !== location.origin || !/^\/watch/.test(u.pathname)) return null;
    var id = u.searchParams.get('v');
    return id && /^[\w-]{5,20}$/.test(id) ? { id: id, url: u.href } : null;
  }

  // The tapped video's title and picture, shown by the app while its page loads: from the biggest
  // box around the link that's still about this video alone.
  function ovTile(a, id) {
    var out = { title: '', image: '' };
    for (var el = a, i = 0; el && el !== document.body && i < 8; el = el.parentElement, i++) {
      var links = qsa('a[href*="/watch?"], a[href*="/shorts/"]', el), other = false;
      for (var k = 0; k < links.length && k < 12 && !other; k++) {
        var t = ovTarget(links[k].getAttribute('href'));
        other = !!t && t.id !== id;
      }
      if (other) break;
      if (!out.title) {
        var h = el.querySelector('h1, h2, h3, h4, [role="heading"]');
        if (h) out.title = norm(h.textContent).slice(0, 200);
      }
      if (!out.image) {
        var pics = qsa('img', el);
        for (var p = 0; p < pics.length && !out.image; p++) {
          var src = pics[p].currentSrc || pics[p].src || '';
          if (/^https:\/\/[\w.-]+\.ytimg\.com\/(vi|vi_webp|an_webp)\//.test(src)) out.image = src;
        }
      }
      if (out.title && out.image) break;
    }
    return out;
  }

  // a tap on a link: true if the app opens it over this page
  function ovTap(href, a) {
    if (!href || !ovOn() || /^\/watch/.test(location.pathname)) return false;
    var t = ovTarget(href);
    if (!t) return false;
    var now = Date.now();
    if (now - OV.last < 700) return true;   // a double tap: once
    OV.last = now;
    OV.opened++;
    var tile = {};
    try { tile = ovTile(a, t.id); } catch (e) { noteError('openOver', e); }
    ovNote(t.id + ' opened from ' + pageOf(location.pathname));
    post({ type: 'openVideo', id: t.id, url: t.url, title: tile.title || '', image: tile.image || '' });
    return true;
  }

  // The new page: its video plays, with sound, as if you had tapped it here. (On a page that has
  // just loaded YouTube may wait for a tap, or play silently: only its own page had your tap.)
  // Until it has played for a second, or you pause it, go elsewhere, or 25 s have passed.
  // Meanwhile the app shows the video's picture and title over the page; "videoUp" takes that away:
  // the video plays, or the page has been up for a while without it.
  var OV_PLAY = '.ytp-large-play-button, .ytp-cued-thumbnail-overlay button, .ytmCuedOverlayPlayButton, button[class*="large-play-button"], button[class*="CuedOverlay"]';
  function ovStart() {
    if (!ovOn() || !/^\/watch/.test(location.pathname) || !watchId()) return;
    var type = '';
    try {
      var nav = performance.getEntriesByType && performance.getEntriesByType('navigation')[0];
      type = nav && nav.type ? nav.type : ['navigate', 'reload', 'back_forward'][performance.navigation.type];
    } catch (e) { /* as a plain load */ }
    if (type === 'back_forward' || type === 'reload') return;
    var st = OV.start = { id: watchId(), at: Date.now(), tries: 0, triedAt: 0, seenAt: 0, playAt: 0, upAt: 0, shown: false, timer: 0 };
    st.timer = setInterval(function () { try { ovTick(st); } catch (e) { noteError('openOver', e); } }, 100);
  }
  function ovUp(st, how) {
    if (st.shown) return;
    st.shown = true;
    OV.said = how + ' after ' + ((Date.now() - st.at) / 1000).toFixed(1) + ' s';
    ovNote('page shown: ' + OV.said);
    post({ type: 'videoUp' });
  }
  function ovDone(how) {
    var st = OV.start;
    if (!st) return;
    OV.start = null;
    clearInterval(st.timer);
    ovUp(st, how);
    ovNote('start over: ' + how + (st.tries ? ', asked to play ' + st.tries + 'x' : ''));
    var v = mainVideo();
    if (miniMode && (!v || v.paused)) {   // the mini player shows it as it is: not playing
      S.miniPaused = true;
      post({ type: 'miniPlaying' });
      post({ type: 'miniState', paused: true });
    }
  }
  function ovTick(st) {
    if (OV.start !== st) { clearInterval(st.timer); return; }
    var now = Date.now(), v = mainVideo();
    if (S.closed) return ovDone('closed');
    if (watchId() !== st.id) return ovDone('another page');
    // another site in the app: it starts there only if videos are to play on there (Settings)
    if ((S.awayAt || 0) >= st.at && !S.prefs.pip) return ovDone('you went to another site');
    if (now - st.at > 25000) return ovDone('gave up');
    if (S.inBackground) return;
    if (SLOP.wcover) return ovDone('covered (AI slop)');
    if (document.querySelector('.ad-showing, .ad-interrupting')) return;   // the ad shield's
    if (v && !v.paused && v.currentTime > 0) {
      if (!st.playAt) st.playAt = now;
      var player = document.getElementById('movie_player');
      if (v.muted) {
        try { if (player && typeof player.unMute === 'function') player.unMute(); } catch (e) { /* ignore */ }
        if (v.muted) v.muted = false;
      }
      ovUp(st, 'playing');
      if (now - st.playAt > 1000 && !v.muted) ovDone('playing');
      return;
    }
    if (v && v.ended) return ovDone('ended');
    // it has played and you paused it (a tap just before), or its button in the mini player or the
    // lock screen's did: it stays paused
    if (st.playAt && v && v.paused && now - (BGP.touchAt || 0) < 1500) return ovDone('you paused it');
    if ((miniMode && S.miniPaused) || (S.remoteAt || 0) > st.at) return ovDone('you paused it');
    if (!st.upAt) {
      var hs = qsa('h1, h2');
      for (var i = 0; i < hs.length && i < 10; i++) {
        var r = hs[i].getBoundingClientRect();
        if (r.height > 0 && r.top > 100 && norm(hs[i].textContent)) { st.upAt = now; break; }
      }
    } else if (now - st.upAt > 1500) ovUp(st, 'page there, video not playing yet');
    if (!v) return;
    if (!st.seenAt) st.seenAt = now;
    // (loaded and waiting: asked to play almost at once; not even loading: YouTube gets a moment more)
    if (now - st.seenAt < (v.readyState >= 2 ? 150 : 600) || now - st.triedAt < 900) return;
    st.triedAt = now;
    st.tries++;
    if (v.readyState >= 2) { resume(v, 'opened'); return; }
    // not even loading: YouTube's player is asked, then its own play button
    var mp = document.getElementById('movie_player');
    if (st.tries % 2 && mp && typeof mp.playVideo === 'function') { mp.playVideo(); return; }
    var b = v.closest('#player-container-id, .html5-video-player') || document;
    b = b.querySelector(OV_PLAY);
    if (b && b.getClientRects().length) b.click(); else resume(v, 'opened');
  }

  function ovDescribe() {
    if (!ovOn()) return 'off' + (cfg.openOver ? ' (filters)' : ' (not in this app)');
    return 'on; opened from this page ' + OV.opened + 'x, inside it (not a link the app caught) ' + OV.inside + 'x' +
      (OV.start ? '; starting now' : '') + (OV.said ? '; this page: ' + OV.said : '') + (OV.log.length ? '; latest: ' + OV.log.join(' | ') : '');
  }

  // ---- Shrinking a playing video into the mini player
  function watchId() {
    try { return new URLSearchParams(location.search).get('v'); } catch (e) { return null; }
  }

  // swap: the app moves this page into the mini player (seamless). Otherwise (the page is already
  // navigating away) the app starts the video again in a separate mini player page.
  function minimizeNow(swap, id) {
    var v = mainVideo();
    id = id || watchId();
    if (!v || !id) return false;
    var time = v.currentTime || 0;
    if (swap) {
      var loading = !!OV.start && !!v.paused;   // opened a moment ago, not playing yet: it will be
      post({ type: 'minimize', id: id, time: time, swap: true, paused: !!v.paused && !loading, loading: loading });
      return true;
    }
    asApp('pause', function () { try { v.pause(); } catch (e) { /* ignore */ } });
    post({ type: 'minimize', id: id, time: time });
    return true;
  }

  // swiping back from a playing video shrinks it instead (from a paused one: plain back; with
  // nothing to go back to in this page, canBack false, it closes over the page it was opened from)
  function minimizeOrBack(canBack) {
    var v = mainVideo();
    if (S.prefs.miniPlayer && /^\/watch/.test(location.pathname) && v && !v.paused && minimizeNow(true)) return 'mini';
    if (canBack === false && cfg.openOver) { ovDone('closed'); post({ type: 'closeVideo' }); return 'close'; }
    if (history.length > 1) history.back(); else location.assign('/');
    return 'back';
  }

  // leaving a watch page while the video plays → keep it going in the mini player
  function leavingWatch(fromPath, newPath, id) {
    if (S.site !== 'youtube' || !S.prefs.miniPlayer || miniMode) return;
    if (!/^\/watch/.test(fromPath || '') || /^\/watch/.test(newPath || '')) return;
    var v = mainVideo();
    if (v && !v.paused) minimizeNow(false, id);
  }

  // pulling down on the player shrinks it, like the YouTube app
  function setupPullDown() {
    var start = null;
    document.addEventListener('touchstart', function (e) {
      start = null;
      if (!S.prefs.miniPlayer || !/^\/watch/.test(location.pathname) || e.touches.length !== 1) return;
      if (PE.on && (window.scrollY || 0) > 0) return;   // the player goes with the page: pulling down scrolls back up
      var v = mainVideo();
      if (!v) return;
      var box = (v.closest('#player-container-id, .player-container, ytm-player, #player') || v).getBoundingClientRect();
      var t = e.touches[0];
      if (t.clientY >= box.top && t.clientY <= box.bottom && playerOnTop(t.clientX, t.clientY, v)) start = { x: t.clientX, y: t.clientY };
    }, { passive: true, capture: true });
    document.addEventListener('touchmove', function (e) {
      if (!start || !e.touches.length) return;
      if (PG.touch && (PG.touch.scrub || PG.touch.mine || PG.touch.bar)) { start = null; return; }
      var t = e.touches[0];
      if (t.clientY - start.y > 70 && Math.abs(t.clientX - start.x) < 50) {
        start = null;
        minimizeNow(true);
      }
    }, { passive: true, capture: true });
  }

  // ---- Double-tap to skip, drag to scrub (the video page's player)
  // YouTube's own double-tap and progress-bar drag don't respond inside the app, so the app does
  // both itself: double-tap the left or right side to go back or forward 10 s (each extra quick tap
  // adds 10 s), and drag sideways across the player to move through the video (the player's width
  // stands for the whole video, the same scale as the progress bar). Only those touches are kept
  // from the page; single taps still reach YouTube (controls, play/pause, its buttons).
  // The listeners can cancel touches, which makes scrolling wait for them, so they're only
  // attached on video pages.
  var PG = { on: false, lastTap: null, run: null, touch: null, ui: null, fade: null, synth: false, style: null };

  // The player never lets the page scroll or rubber-band under a finger (YouTube's player stays
  // at the top anyway). Without this a sideways drag could start a native pan, and WebKit then
  // cancels the page's own drag halfway (why YouTube's progress-bar drag froze).
  var PLAYER_TOUCH_CSS = '#player-container-id, .player-container, ytm-player, #player, .html5-video-player{touch-action:none!important}';

  function syncPlayerGestures() {
    var want = S.site === 'youtube' && !cfg.mini && /^\/watch/.test(location.pathname);
    if (want === PG.on) return;
    PG.on = want;
    var opts = { passive: false, capture: true };
    [['touchstart', pgStart], ['touchmove', pgMove], ['touchend', pgEnd], ['touchcancel', pgCancel]].forEach(function (p) {
      if (want) window.addEventListener(p[0], p[1], opts); else window.removeEventListener(p[0], p[1], opts);
    });
    if (want) {
      if (!PG.style) {
        PG.style = document.createElement('style');
        PG.style.id = 'detox-player-touch';
        PG.style.textContent = PLAYER_TOUCH_CSS;
      }
      if (!PG.style.isConnected) (document.head || document.documentElement).appendChild(PG.style);
    } else if (PG.style && PG.style.parentNode) {
      PG.style.parentNode.removeChild(PG.style);
    }
    if (!want) { PG.touch = null; PG.lastTap = null; PG.run = null; }
  }

  // YouTube's progress bar: its element if it can be found, else where it sits in the player.
  var BAR_SELECTORS = '[role="slider"], ytm-progress-bar, .ytm-progress-bar, [class*="progress-bar"], [class*="ProgressBar"], [class*="progressBar"]';

  function progressBar(box, r) {
    var found = null;
    var els = qsa(BAR_SELECTORS, box);
    for (var i = 0; i < els.length; i++) {
      var b = els[i].getBoundingClientRect();
      if (b.width < r.width * 0.5 || b.height > 50 || b.bottom < r.top + r.height * 0.5 || b.top > r.bottom + 10) continue;
      if (!found || b.width > found.width) found = { left: b.left, right: b.right, y: b.top + b.height / 2, width: b.width, dom: true };
    }
    if (found) return found;
    // measured on build 181: the bar line runs 7.6%–92.4% across, 22 pt above the player's bottom
    return { left: r.left + r.width * 0.076, right: r.right - r.width * 0.076, y: r.bottom - 22, width: r.width * 0.848, dom: false };
  }

  // touching (or right next to) the progress bar line
  function onBar(bar, r, x, y) {
    return y >= bar.y - 20 && y <= Math.min(bar.y + 20, r.bottom + 4) && x >= bar.left - 16 && x <= bar.right + 16;
  }

  // Are YouTube's controls (play button, time, progress bar) showing? null = can't tell.
  function controlsShown(box) {
    var el = box.querySelector('.player-controls-content, #player-control-overlay, .player-controls-bottom, .ytm-time-display, .player-controls-background');
    if (!el) return null;
    for (var a = el; a && a !== box.parentElement; a = a.parentElement) {
      var cs = getComputedStyle(a);
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) return false;
    }
    return true;
  }

  function barTime(c, x) {
    var b = c.bar, f = (x - b.left) / Math.max(1, b.right - b.left);
    f = Math.max(0, Math.min(1, f));
    return Math.min(c.v.duration - 0.5, f * c.v.duration);
  }

  // the video frame follows the finger while the part it's on is already loaded (no network
  // requests per finger movement); everything else waits for the release
  function previewSeek(c, t) {
    var now = Date.now();
    if (now - (c.previewAt || 0) < 280 || Math.abs(t - (c.previewTo == null ? -99 : c.previewTo)) < 0.6) return;
    var v = c.v, buf = v.buffered, ok = false;
    try { for (var i = 0; i < buf.length; i++) if (t >= buf.start(i) && t <= buf.end(i) - 0.3) { ok = true; break; } } catch (e) { ok = false; }
    if (!ok) return;
    c.previewAt = now;
    c.previewTo = t;
    try { if (v.fastSeek) v.fastSeek(t); else v.currentTime = t; } catch (e) { /* ignore */ }
  }

  function playerAt(x, y) {
    if (miniMode || !/^\/watch/.test(location.pathname)) return null;
    var v = mainVideo();
    if (!v || v.webkitDisplayingFullscreen || modeOf(v) === 'picture-in-picture') return null;
    if (!isFinite(v.duration) || v.duration <= 0) return null;          // live streams, not loaded yet
    if (document.querySelector('.ad-showing, .ad-interrupting')) return null;
    var box = v.closest('#player-container-id, .player-container, ytm-player, #player') || v;
    var r = box.getBoundingClientRect();
    if (r.height > r.width) r = v.getBoundingClientRect();
    if (r.width < 120 || r.height < 60) return null;
    if (x < r.left || x > r.right || y < r.top || y > r.bottom + 4) return null;
    if (!playerOnTop(x, y, v)) return null;
    return { v: v, r: r, box: box };
  }

  // The player really is what's under the finger, not something of YouTube's drawn over it there
  // (the search list, a menu, a sheet). Before: with a video playing, the search list opened
  // over the player, and scrolling it pulled the video down into the mini player: the gestures
  // only went by where the player sits on the screen. (The app's own scrub overlay takes no touches,
  // so it never counts as on top.)
  var PLAYER_PARTS = '#player-container-id, .player-container, ytm-player, #player, .html5-video-player, #movie_player, ' +
    'ytm-custom-control, .player-controls-content, #player-control-overlay';
  var PT = { at: 0, what: '' };
  function playerOnTop(x, y, v) {
    var hit = null;
    try { hit = document.elementFromPoint(x, y); } catch (e) { return true; }
    if (!hit || hit === v) return true;   // nothing to go by: as before
    var ok = true;
    try { ok = !!hit.closest(PLAYER_PARTS); } catch (e) { ok = true; }
    if (!ok) {
      var what = hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') + (typeof hit.className === 'string' && hit.className ? '.' + hit.className.trim().split(/\s+/)[0] : '');
      if (what !== PT.what || Date.now() - PT.at > 5000) vl('a touch over the player, but ' + what + ' is on top: left to the page');
      PT.at = Date.now();
      PT.what = what;
    }
    return ok;
  }

  // left or right part of the player, away from the top buttons and the progress bar
  function sideAt(r, x, y) {
    if (y < r.top + r.height * 0.15 || y > r.bottom - 36) return null;
    var f = (x - r.left) / r.width;
    return f < 0.38 ? 'back' : f > 0.62 ? 'fwd' : null;
  }

  function keepTouch(e) {
    if (e.cancelable) e.preventDefault();
    e.stopImmediatePropagation();
  }

  function pgStart(e) {
    PG.touch = null;
    if (e.touches.length !== 1) { PG.lastTap = null; return; }
    var t = e.touches[0], p = playerAt(t.clientX, t.clientY);
    if (!p) return;
    var now = Date.now(), side = sideAt(p.r, t.clientX, t.clientY);
    var c = { x: t.clientX, y: t.clientY, t0: now, v: p.v, r: p.r, side: side, mine: false, scrub: null, dead: false,
              bar: null, ownBar: false, moves: 0 };
    var bar = progressBar(p.box, p.r);
    if (onBar(bar, p.r, t.clientX, t.clientY)) {
      // On the progress bar the finger's spot is the time (like the bar itself). With the controls
      // showing, the app takes the whole touch from the start, so YouTube's own (frozen) drag never
      // begins; with them hidden a tap still goes to YouTube (it shows the controls).
      c.bar = bar;
      c.side = null;
      var shown = controlsShown(p.box);
      if (shown === true) {
        c.ownBar = true;
        keepTouch(e);
      }
      vl('touch on the progress bar (' + (bar.dom ? 'found' : 'estimated') + ', controls ' +
        (shown === null ? 'unknown' : shown ? 'shown' : 'hidden') + ')');
      PG.lastTap = null;
      PG.touch = c;
      return;
    }
    var inRun = PG.run && now < PG.run.until;
    var last = PG.lastTap;
    var second = last && now - last.t < 320 && last.side === side &&
      Math.abs(c.x - last.x) < 70 && Math.abs(c.y - last.y) < 70;
    if (side && (inRun || second)) {
      c.mine = true;            // part of a double tap: the page never sees this touch (and no click)
      keepTouch(e);
    }
    PG.touch = c;
  }

  function startScrub(c, e, x) {
    var from = c.v.currentTime;
    c.scrub = { from: from, to: from, d: c.v.duration, x0: x };
    PG.lastTap = null;
    if (!c.ownBar) cancelForPage(e);
    vl('drag starts on the ' + (c.bar ? 'progress bar' : 'player') + ' at ' + clock(from));
  }

  function pgMove(e) {
    var c = PG.touch;
    if (!c || !e.touches.length) return;
    c.moves++;
    if (c.mine) { keepTouch(e); return; }
    if (c.passed) { e.stopImmediatePropagation(); return; }   // the page is scrolling (peTouch)
    if (c.dead) return;
    var t = e.touches[0], dx = t.clientX - c.x, dy = t.clientY - c.y;
    if (PE.on && !c.scrub && !c.ownBar && peTouch(c, e, dx, dy)) return;
    if (!c.scrub) {
      if (c.ownBar) {
        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) { keepTouch(e); return; }
        startScrub(c, e, t.clientX);
      } else {
        // a wobbly finger on the bar is still a drag along it
        var limit = c.bar ? 40 : 12;
        if (Math.abs(dy) > limit && Math.abs(dy) >= Math.abs(dx)) { c.dead = true; return; }   // scrolling / pull-down
        if (Math.abs(dx) < 10 || Math.abs(dx) < Math.abs(dy) * (c.bar ? 0.8 : 1.4)) return;
        startScrub(c, e, t.clientX);
      }
    }
    keepTouch(e);
    var s = c.scrub;
    if (c.bar) s.to = barTime(c, t.clientX);
    else s.to = Math.max(0, Math.min(s.d - 0.5, s.from + (t.clientX - s.x0) / c.r.width * s.d));
    showScrub(c.r, s.to, s.d);
    previewSeek(c, s.to);
  }

  function pgEnd(e) {
    var c = PG.touch;
    if (!c || e.touches.length) return;
    PG.touch = null;
    var now = Date.now();
    if (c.passed) { e.stopImmediatePropagation(); return; }
    if (c.scrub) {
      keepTouch(e);
      seekVideo(c.v, c.scrub.to);
      vl('drag: ' + clock(c.scrub.from) + ' -> ' + clock(c.scrub.to) + ' (' + c.moves + ' moves)');
      fadeSeekLayer(250);
      return;
    }
    if (c.ownBar) {
      // a tap on the bar: go to that spot
      keepTouch(e);
      var ct0 = e.changedTouches && e.changedTouches[0];
      var to = barTime(c, ct0 ? ct0.clientX : c.x);
      vl('tap on the progress bar: ' + clock(c.v.currentTime) + ' -> ' + clock(to));
      seekVideo(c.v, to);
      showScrub(c.r, to, c.v.duration);
      fadeSeekLayer(500);
      return;
    }
    if (c.mine) {
      keepTouch(e);
      var run = PG.run && now < PG.run.until && PG.run.side === c.side ? PG.run : { side: c.side, total: 0 };
      run.total += 10;
      run.until = now + 700;
      PG.run = run;
      PG.lastTap = null;
      seekVideo(c.v, c.v.currentTime + (c.side === 'fwd' ? 10 : -10));
      vl('double tap: ' + (c.side === 'fwd' ? '+' : '-') + run.total + ' s (now ' + clock(c.v.currentTime) + ')');
      showSkip(c.r, c.side, run.total);
      return;
    }
    // an ordinary tap: it went to YouTube, and may be the first half of a double tap
    var ct = e.changedTouches && e.changedTouches[0];
    var still = ct && Math.abs(ct.clientX - c.x) < 12 && Math.abs(ct.clientY - c.y) < 12 && now - c.t0 < 300;
    var btn = e.target && e.target.closest && e.target.closest('button, a[href], input');
    var onButton = btn && btn.getBoundingClientRect().width < c.r.width * 0.4;   // a real button, not a tap layer
    PG.lastTap = still && c.side && !onButton ? { x: c.x, y: c.y, t: now, side: c.side } : null;
  }

  // YouTube saw this touch begin; tell it the touch is over, so it doesn't act on it later
  function cancelForPage(e) {
    var t = e.changedTouches && e.changedTouches[0], target = e.target;
    if (!t || !target || !target.dispatchEvent) return;
    PG.synth = true;
    try {
      target.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true, cancelable: false, touches: [], targetTouches: [], changedTouches: [t] }));
    } catch (err) { /* no synthetic touches */ }
    PG.synth = false;
  }

  function pgCancel() {
    if (PG.synth) return;
    var c = PG.touch;
    PG.touch = null;
    if (!c) return;
    if (c.scrub || c.ownBar || c.moves) vl('touch cancelled by the browser' + (c.scrub ? ' during a drag' : '') + ' after ' + c.moves + ' moves');
    if (c.scrub) {
      // the finger was still on the screen: keep where it got to rather than losing the drag
      seekVideo(c.v, c.scrub.to);
      fadeSeekLayer(250);
    }
  }

  function seekVideo(v, t) {
    var d = v.duration;
    if (!isFinite(d)) return;
    try { v.currentTime = Math.max(0, Math.min(d - 0.5, t)); } catch (e) { /* ignore */ }
  }

  function clock(s) {
    s = Math.max(0, Math.floor(s || 0));
    var h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), sec = s % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') + m : m) + ':' + (sec < 10 ? '0' : '') + sec;
  }

  // the overlay drawn on top of the player (built with DOM calls: YouTube enforces Trusted Types)
  function seekLayer(r, mode) {
    var L = PG.ui;
    if (!L || !L.isConnected) {
      L = PG.ui = document.createElement('div');
      L.className = 'detox-seek';
      (document.body || document.documentElement).appendChild(L);
    }
    clearTimeout(PG.fade);
    L.style.cssText = 'position:fixed;z-index:2147483600;pointer-events:none;overflow:hidden;opacity:1;' +
      'font:600 15px -apple-system,system-ui,sans-serif;color:#fff;text-shadow:0 1px 4px rgba(0,0,0,0.5);' +
      'left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px';
    if (L.getAttribute('data-mode') !== mode) {
      L.textContent = '';
      L.setAttribute('data-mode', mode);
    }
    return L;
  }

  function fadeSeekLayer(ms) {
    clearTimeout(PG.fade);
    PG.fade = setTimeout(function () {
      var L = PG.ui;
      if (!L) return;
      L.style.transition = 'opacity 0.25s';
      L.style.opacity = '0';
    }, ms);
  }

  function part(parent, css, text) {
    var d = document.createElement('div');
    d.style.cssText = css;
    if (text != null) d.textContent = text;
    parent.appendChild(d);
    return d;
  }

  function showSkip(r, side, total) {
    var L = seekLayer(r, 'skip-' + side), fwd = side === 'fwd';
    if (!L.firstChild) {
      part(L, 'position:absolute;top:-25%;height:150%;width:62%;border-radius:50%;background:rgba(255,255,255,0.16);' +
        (fwd ? 'right:-20%' : 'left:-20%'));
      part(L, 'position:absolute;top:0;bottom:0;width:42%;display:flex;align-items:center;justify-content:center;' +
        (fwd ? 'right:0' : 'left:0'), '');
    }
    L.lastChild.textContent = fwd ? total + ' seconds  »' : '«  ' + total + ' seconds';
    fadeSeekLayer(650);
  }

  function showScrub(r, to, d) {
    var L = seekLayer(r, 'scrub');
    if (!L.firstChild) {
      part(L, 'position:absolute;inset:0;background:rgba(0,0,0,0.25)');
      part(L, 'position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);text-align:center;font-size:20px', '');
      var track = part(L, 'position:absolute;left:0;right:0;bottom:0;height:4px;background:rgba(255,255,255,0.35)');
      part(track, 'position:absolute;left:0;top:0;bottom:0;width:0;background:#f00');
      part(track, 'position:absolute;top:-5px;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:#f00');
    }
    var f = d > 0 ? to / d : 0;
    L.children[1].textContent = clock(to) + ' / ' + clock(d);
    var track2 = L.children[2];
    track2.children[0].style.width = (f * 100) + '%';
    track2.children[1].style.left = (f * 100) + '%';
  }

  if (cfg.mini) {
    // The separate mini player page (used when a video page is already navigating away):
    // a second YouTube page showing only the video.
    setupMini();
    window.__detox = miniApi();
    return;
  }

  function active(rule) {
    if (!rule) return false;
    if (rule.unlessPref && S.prefs[rule.unlessPref]) return false;
    if (rule.ifPref && !S.prefs[rule.ifPref]) return false;
    return true;
  }

  function exceptionsOn(rule) {
    return !!rule.exceptPages && (!rule.exceptPagesPref || !!S.prefs[rule.exceptPagesPref]);
  }

  function onPage(rule, page) {
    if (rule.onlyPages && rule.onlyPages.indexOf(page) < 0) return false;
    if (exceptionsOn(rule) && rule.exceptPages.indexOf(page) >= 0) return false;
    return true;
  }

  function pageOf(path) {
    var pages = list(R().pages);
    for (var i = 0; i < pages.length; i++) {
      var r = re(pages[i].match);
      if (r && r.test(path)) return pages[i].name;
    }
    return 'other';
  }

  // ------------------------------------------------------------ redirects
  // Short-lived switches kept for this tab (e.g. "showing Instagram's stories page").
  function flagOn(name) {
    try { return sessionStorage.getItem('detox-flag-' + name) === '1'; } catch (e) { return false; }
  }
  function setFlag(name, on) {
    try { if (on) sessionStorage.setItem('detox-flag-' + name, '1'); else sessionStorage.removeItem('detox-flag-' + name); } catch (e) { /* ignore */ }
  }

  function redirectTarget(href) {
    var url;
    try { url = new URL(href, location.href); } catch (e) { return null; }
    if (url.origin !== location.origin) return null;
    var rules = list(R().redirects);
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (!active(rule)) continue;
      var r = re(rule.match);
      var m = r && r.exec(url.pathname);
      if (!m) continue;
      if (rule.exceptQuery) { var q = re(rule.exceptQuery); if (q && q.test(url.search)) continue; }
      if (rule.exceptFlag && flagOn(rule.exceptFlag)) continue;
      var to = String(rule.to).replace(/\$(\d)/g, function (_, n) { return m[+n] || ''; });
      if (to === url.pathname || to === url.pathname + url.search) continue;
      return to;
    }
    return null;
  }

  // at most 2 redirects to the same target within 15 s (protects against loops)
  function guardOK(to) {
    try {
      var key = 'detox-redirect:' + to;
      var now = Date.now();
      var hist = JSON.parse(sessionStorage.getItem(key) || '[]').filter(function (t) { return now - t < 15000; });
      if (hist.length >= 2) return false;
      hist.push(now);
      sessionStorage.setItem(key, JSON.stringify(hist));
    } catch (e) { /* storage unavailable: allow */ }
    return true;
  }

  function redirect(href, replace) {
    var to = redirectTarget(href);
    if (!to || !guardOK(to)) return false;
    if (replace) location.replace(to); else location.assign(to);
    return true;
  }

  // block in-page "swipe to the next item" (e.g. /reel/A -> /reel/B)
  function swipeLocked(fromPath, toPath) {
    var pats = list(R().noSwipe);
    for (var i = 0; i < pats.length; i++) {
      var r = re(pats[i]);
      if (!r) continue;
      var a = r.exec(fromPath), b = r.exec(toPath);
      if (a && b && a[1] !== b[1]) return true;
    }
    return false;
  }

  // ------------------------------------------------------------ hiding
  function mark(el, why) {
    if (!el || el.hasAttribute(HIDDEN)) return;
    el.setAttribute(HIDDEN, why || '1');
    // inline style works even where a page's CSP blocks injected <style> tags
    el.style.setProperty('display', 'none', 'important');
  }

  // Feed items are only hidden while they're still below the screen (or right after a page
  // opens), so the feed never shifts under your thumb. Items hidden once stay hidden when the
  // site re-renders them, so the site's own layout maths stays consistent.
  function itemKey(el) {
    var a = el.querySelector('a[href^="/p/"], a[href^="/reel/"], a[href^="/reels/"], a[href*="/posts/"], a[href*="story_fbid"], a[href^="/watch?v="], a[href^="/shorts/"]');
    if (a) return a.getAttribute('href');
    return norm(el.textContent).slice(0, 120);
  }

  // force: hide even if it's on screen (used below the end of the feed, where nothing can shift)
  function hideItem(el, why, force) {
    el = fbSlot(el) || el;   // Facebook: the whole post, with the box its list sizes for it
    if (!el || el.hasAttribute(HIDDEN) || el.hasAttribute(VEIL)) return;
    if (el.__detoxAgain) force = true;   // hidden a moment ago, looked at again: no blank in its place
    var key = itemKey(el);
    if (!force && (!key || !S.hiddenKeys[key]) && Date.now() > S.freshUntil) {
      // Something on the screen, or already scrolled past, never collapses there and then: the
      // feed would move under your thumb. It's made invisible where it is (its space stays, so
      // nothing moves), and collapses later where you can't see it (settleVeils). Build 281
      // collapsed posts in the lower part of the screen at once, and Instagram's feed jumped each
      // time one went (with 2 or 3 suggested posts for every real one, all the time).
      var r = el.getBoundingClientRect();
      if (r.height > 0 && r.top < (window.innerHeight || 800)) { veil(el, why, key); return; }
    }
    hideNow(el, why, key);
  }

  function hideNow(el, why, key) {
    if (key) S.hiddenKeys[key] = true;
    if (!fbShut(el, why)) mark(el, why);
    el.__detoxKey = key;
    collapseRow(el);
  }

  // ---- Facebook: a hidden post keeps its place in Facebook's list, closed to nothing
  // Facebook's mobile feed places its posts itself: it goes by the number of things in its list and
  // the height written on each one (style="height:529px"), takes posts far from the screen off the
  // page and keeps their room. A post taken out of that with display:none still counts with its full
  // height: grey gaps, the feed jumping, posts loading late or not at all. Two others who hide posts
  // there found the same (FB-Mobile-Clean-my-feeds: "display:none causes issues loading newer
  // posts"; webcleaner 8.27, checked on a signed-in phone feed: "closed to zero height, which is a
  // state Facebook's own code uses"). It's what Instagram's feed taught in 391: a list that works
  // with heights must never be told a wrong one. So since 721 a hidden post stays in the list with
  // its height set to 0, the thin line or gap above it too, and Facebook's list is asked to look
  // again (a scroll event). When Facebook writes the height again it's set back to 0; when it puts
  // another post in that place, the place opens and the post is judged afresh.
  // (Past the post limit things are still taken out whole: there the feed is meant to stop.)
  // Filters, Facebook: "closeItems": {"gap": 16}; absent = display:none, as before.
  var SHUT = 'data-detox-shut';
  var FBS = { shut: 0, gaps: 0, kept: 0, opened: 0, shared: 0, timer: 0, nudges: 0, nudging: false };
  function shutRule() {
    var r = R().closeItems;
    if (S.site !== 'facebook' || cfg.mini || !r) return null;
    return r === true ? {} : r;
  }
  function fbSized(el) { return /^\d+(\.\d+)?px$/.test((el.style && el.style.height) || ''); }

  // the place in the list a post takes: the post, or a box around only it that has a height written on it
  // (a row of the list that isn't a post, such as the Reels one, only when a height is written on it)
  function fbSlot(el) {
    if (!el || !shutRule()) return null;
    var post = postOf(el), box = (post || el).closest(trSel((flRule() || {}).box, FL_BOX));
    if (!post && (!box || el === box)) return null;
    var slot = post || el;
    for (var p = slot.parentElement, i = 0; p && p !== box && p !== document.body && i < 3 && p.children.length === 1; p = p.parentElement, i++) {
      if (fbSized(p)) slot = p;
    }
    return post || fbSized(slot) ? slot : null;
  }

  function fbClose(el, why) {
    var st = el.style, ah = el.getAttribute('data-actual-height');
    el.setAttribute(SHUT, [st.height, st.marginTop, ah === null ? '' : ah].join('|'));
    el.setAttribute(HIDDEN, why);
    if (ah !== null) el.setAttribute('data-actual-height', '0');
    st.height = '0px';
    if (st.marginTop) st.marginTop = '0px';
  }

  function fbShut(el, why) {
    if (fbSlot(el) !== el && !(shutRule() && el.querySelector(FL_POST) && fbSized(el))) return false;
    fbClose(el, why);
    FBS.shut++;
    // the line or gap Facebook puts before each post
    var most = +shutRule().gap || 16, gaps = [];
    for (var g = el.previousElementSibling, i = 0; g && i < 4; g = g.previousElementSibling, i++) {
      if (g.hasAttribute(HIDDEN)) break;
      var h = g.getBoundingClientRect().height;
      if (h > most || (!h && !fbSized(g)) || norm(g.textContent) || g.matches(FL_POST) || g.querySelector('img, video, svg, ' + FL_POST) ||
          (g.id && g.id.indexOf('detox-') === 0)) break;
      fbClose(g, 'gap');
      gaps.push(g);
      FBS.gaps++;
    }
    el.__detoxGaps = gaps;
    fbNudge();
    return true;
  }

  function fbOpen(el) {
    var was = (el.getAttribute(SHUT) || '').split('|');
    if (el.getAttribute(HIDDEN) !== 'gap') FBS.opened++;
    el.removeAttribute(SHUT);
    el.removeAttribute(HIDDEN);
    if (el.style.height === '0px') el.style.height = was[0] || '';
    if (el.style.marginTop === '0px') el.style.marginTop = was[1] || '';
    if (was[2] && el.getAttribute('data-actual-height') === '0') el.setAttribute('data-actual-height', was[2]);
    (el.__detoxGaps || []).forEach(function (g) { if (g.hasAttribute(SHUT)) fbOpen(g); });
    el.__detoxGaps = null;
    fbNudge();
  }

  // Facebook wrote a height on a closed place again: kept for when it opens, and closed
  function fbKeepShut(el) {
    var st = el.style;
    if (st.height === '0px' && (!st.marginTop || st.marginTop === '0px')) return;
    var now = Date.now();
    if (now - (el.__detoxShutAt || 0) > 5000) { el.__detoxShutAt = now; el.__detoxShutN = 0; }
    if (++el.__detoxShutN > 40) return;   // never a tug of war (the style rule keeps it closed anyway)
    var was = (el.getAttribute(SHUT) || '||').split('|');
    if (st.height !== '0px') was[0] = st.height;
    if (st.marginTop && st.marginTop !== '0px') { was[1] = st.marginTop; st.marginTop = '0px'; }
    el.setAttribute(SHUT, was.join('|'));
    st.height = '0px';
    FBS.kept++;
    fbNudge();
  }

  // Facebook's list looks at what's around the screen when the page scrolls
  function fbNudge() {
    if (FBS.timer || FBL.ended) return;
    FBS.timer = setTimeout(function () {
      FBS.timer = 0;
      FBS.nudges++;
      FBS.nudging = true;
      try { window.dispatchEvent(new Event('scroll')); } catch (e) { /* ignore */ } finally { FBS.nudging = false; }
    }, 120);
  }

  // another post in a closed place (its text no longer begins the way the hidden one's did)
  function fbReused(el) {
    var old = el.__detoxKey, now = old ? itemKey(el) : '';
    return !!now && now.slice(0, 24) !== old.slice(0, 24) && now.indexOf(old) !== 0 && old.indexOf(now) !== 0;
  }

  // the post a text of a rule stands for (null: leave it alone). A post shared inside a friend's is
  // judged by the friend's header only: "Follow" in the shared part used to blank just that part,
  // and in versions of the site where a post's header is an item of its own, hiding "the item the
  // text is in" took the header away and left the rest of the post. within: only this near the
  // post's top (its header).
  function itemForText(el, rule) {
    if (!rule.container) return feedItemOf(el, rule);
    var inner = null;
    try { inner = el.closest(rule.container); } catch (e) { return null; }
    if (S.site !== 'facebook' || !inner) return inner || feedItemOf(el, rule);
    var post = postOf(el) || inner, r = el.getBoundingClientRect(), pr = post.getBoundingClientRect();
    var at = (r.width || r.height) && pr.height ? r.top - pr.top : 0;
    if (inner !== post && at > 60) { FBS.shared++; return null; }
    if (rule.within && at > +rule.within) return null;
    return post;
  }

  function fbShutLines() {
    if (!shutRule()) return ['hidden posts: taken out (display:none)'];
    var now = qsa('[' + SHUT + ']:not([' + HIDDEN + '="gap"])').length, bad = 0, els = qsa('[' + SHUT + ']');
    for (var i = 0; i < els.length; i++) if (els[i].getBoundingClientRect().height > 1) bad++;
    return ['hidden posts: closed in Facebook\'s list, ' + now + ' now, ' + FBS.shut + ' in all, gaps ' + FBS.gaps + ', height written again by Facebook ' + FBS.kept +
      'x, opened again ' + FBS.opened + 'x, texts in shared posts left alone ' + FBS.shared + (bad ? ', STILL TAKING ROOM: ' + bad : '')];
  }

  var VEIL = 'data-detox-veil';
  function veil(el, why, key) {
    el.setAttribute(VEIL, why || '1');
    el.style.setProperty('visibility', 'hidden', 'important');
    el.__detoxVeilKey = key;
    (S.veiled = S.veiled || []).push(el);
    S.veilCount = (S.veilCount || 0) + 1;
  }

  function unveil(el) {
    el.removeAttribute(VEIL);
    el.style.removeProperty('visibility');
  }

  // Invisible posts collapse: below the screen at once (nothing you see moves); anywhere else as
  // soon as the page is still (finger up, no scrolling for 0.4 s), all together, with the page
  // moved by however far that moved what you're looking at, in the same instant. (Build 311 left
  // the ones on screen until they were above it: blank stretches the height of a post or more.)
  function settleVeils() {
    var list = S.veiled;
    if (!list || !list.length) return;
    var vh = window.innerHeight || 800, idle = !endSettle.touching && Date.now() - (S.scrollAt || 0) > 400, keep = [], now = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (!el.isConnected || !el.hasAttribute(VEIL)) continue;
      var r = el.getBoundingClientRect();
      if (r.top >= vh) { collapseVeil(el); continue; }
      if (idle) { now.push(el); continue; }
      keep.push(el);
    }
    S.veiled = keep;
    if (now.length) {
      keepInPlace(function () { now.forEach(collapseVeil); });
      S.veilIdle = (S.veilIdle || 0) + now.length;
    }
  }

  function collapseVeil(el) {
    var why = el.getAttribute(VEIL) || 'item';
    unveil(el);
    hideNow(el, why, el.__detoxVeilKey);
  }

  // runs fn, then scrolls by however far it moved what you're looking at: a post (or other box
  // smaller than the screen) near the middle, not a container around everything
  function keepInPlace(fn) {
    var a = null, before = 0, vh = window.innerHeight || 800, vw = window.innerWidth || 390;
    var spots = [0.5, 0.35, 0.65, 0.2, 0.8];
    for (var i = 0; i < spots.length && !a; i++) {
      var el = null;
      try { el = document.elementFromPoint(vw / 2, vh * spots[i]); } catch (e) { el = null; }
      for (var b = el, d = 0; b && b !== document.body && d < 12; b = b.parentElement, d++) {
        var br = b.getBoundingClientRect();
        if (br.height >= vh * 0.95) break;   // a container around the whole feed: no good
        if (b.hasAttribute(VEIL) || b.querySelector('[data-detox-veil]')) break;   // it goes itself
        if (b.matches('article, [role="article"]') || !b.parentElement || b.parentElement.getBoundingClientRect().height >= vh * 0.95) { a = b; break; }
      }
    }
    if (a) before = a.getBoundingClientRect().top;
    fn();
    if (!a || !a.isConnected || !a.getBoundingClientRect().height) return;
    var moved = a.getBoundingClientRect().top - before;
    if (Math.abs(moved) > 0.5) {
      S.keptCount = (S.keptCount || 0) + 1;
      try { ownScroll('keep in place', function () { window.scrollBy(0, moved); }); } catch (e) { /* ignore */ }
    }
  }

  // A hidden post can leave its row behind: the wrapper the site keeps around each post, with
  // its height. On Instagram those empty rows were the endless blank stretch at the end of the
  // feed. The row goes with its post ("collapseRows": the post selector).
  function rowOf(el, sel) {
    for (var cur = el, d = 0; cur.parentElement && d < 8; d++) {
      var p = cur.parentElement;
      if (p === document.body || p === document.documentElement || p.matches(STRUCTURE)) return null;
      var items = p.querySelectorAll(sel);
      for (var i = 0; i < items.length; i++) {
        if (!cur.contains(items[i])) return cur === el ? null : cur;   // the parent holds other posts
      }
      cur = p;
    }
    return null;
  }

  function collapseRow(el) {
    var sel = R().collapseRows;
    if (!sel || typeof sel !== 'string') return;
    try { if (!el.matches(sel)) return; } catch (e) { return; }
    var row = rowOf(el, sel);
    if (!row || row.hasAttribute(HIDDEN)) return;
    mark(row, 'row');
    row.__detoxRowOf = el;
    el.__detoxRow = row;
  }

  function unmark(el) {
    if (el.hasAttribute(HIDDEN)) S.shownAgain = (S.shownAgain || 0) + 1;
    if (el.hasAttribute(SHUT)) { fbOpen(el); el.__detoxKey = null; return; }
    el.removeAttribute(HIDDEN);
    el.style.removeProperty('display');
    el.__detoxKey = null;
  }

  function clearMarks() {
    removeEnd();
    var notes = qsa('.detox-notice');
    for (var n = 0; n < notes.length; n++) notes[n].remove();
    var moved = qsa('[data-detox-moved], [data-detox-nomove], [data-detox-tabrow], [data-detox-pinbar], [data-detox-proxied]');
    for (var m = 0; m < moved.length; m++) {
      ['data-detox-moved', 'data-detox-nomove', 'data-detox-tabrow', 'data-detox-pinbar', 'data-detox-proxied'].forEach(function (a) { moved[m].removeAttribute(a); });
    }
    removeProxyBar();
    document.documentElement.removeAttribute('data-detox-bar');
    var els = qsa('[' + HIDDEN + ']');
    for (var i = 0; i < els.length; i++) unmark(els[i]);
    var veiled = qsa('[data-detox-veil]');
    for (var v = 0; v < veiled.length; v++) unveil(veiled[v]);
    S.veiled = [];
  }

  // Also hide wrappers that only existed for a hidden element, so neighbours re-space evenly.
  // Never climbs into page structure: hiding a chain of wrappers once blanked a whole page
  // while it was still loading (its root held nothing but that chain at the time).
  var STRUCTURE = 'main, nav, header, [role="main"], [role="navigation"], [role="tablist"], [role="dialog"]';
  function collapseUp(el) {
    var vw = window.innerWidth || 390;
    var p = el.parentElement;
    for (var depth = 0; p && depth < 3; depth++) {
      if (p === document.body || p === document.documentElement || p.parentElement === document.body) return;
      if (p.children.length !== 1 || p.id) return;
      if (p.matches(STRUCTURE) || p.querySelector(STRUCTURE)) return;
      var r = p.getBoundingClientRect();
      if (r.width >= vw * 0.9 || r.height > 120) return;
      var pos = getComputedStyle(p).position;
      if (pos === 'fixed' || pos === 'sticky') return;
      mark(p, 'css');
      p = p.parentElement;
    }
  }

  function cssText() {
    var out = [APP_CSS, '[' + HIDDEN + ']:not([' + SHUT + ']){display:none!important}',
      // a hidden post on Facebook: in its list still, with no height (fbShut)
      '[' + SHUT + ']{height:0!important;min-height:0!important;max-height:0!important;margin-top:0!important;margin-bottom:0!important;' +
        'padding-top:0!important;padding-bottom:0!important;border-top-width:0!important;border-bottom-width:0!important;' +
        'overflow:hidden!important;visibility:hidden!important;pointer-events:none!important}',
      // the end of the feed: no space reserved for posts that will never show
      '[data-detox-endpad]{padding-bottom:0!important;min-height:0!important}',
      // a notice the app put in a page ("Explore is hidden…") goes while you search: the site draws
      // its results over the page, and the text showed through them
      'html:has(input[placeholder]:focus, input[placeholder]:not(:placeholder-shown), textarea:focus) .detox-notice:not(.detox-end){display:none!important}',
      '[data-detox-endtrim]{padding-bottom:0!important;min-height:0!important;height:auto!important;max-height:none!important}',
      // a navigation bar moved to the bottom (Facebook), sitting above the home indicator
      '[data-detox-moved]{position:fixed!important;top:auto!important;left:0!important;right:0!important;' +
        'bottom:var(--detox-safe-b,0px)!important;width:auto!important;margin:0!important;z-index:2147483000!important;' +
        'background:var(--detox-bar-bg,#fff)!important;border-top:0.5px solid rgba(128,128,128,0.3)!important;' +
        'box-shadow:0 var(--detox-safe-b,0px) 0 0 var(--detox-bar-bg,#fff)!important;transform:none!important}',
      'html[data-detox-bar] body{padding-bottom:var(--detox-bar-space,0px)!important}',
      // the tabs of a tabs + header block: copies in a bar of the app's own (pinTabs); the real
      // tabs leave the block, which shrinks to its header
      '[data-detox-proxied]{display:none!important}',
      '[data-detox-pinbar]{height:auto!important;min-height:0!important}',
      '#detox-tabbar{position:fixed!important;left:0!important;right:0!important;top:auto!important;' +
        'bottom:var(--detox-safe-b,0px)!important;height:var(--detox-pin-h,50px)!important;display:flex!important;' +
        'align-items:stretch!important;margin:0!important;padding:0!important;z-index:2147483000!important;' +
        'background:var(--detox-bar-bg,#fff)!important;border-top:0.5px solid rgba(128,128,128,0.3)!important;' +
        'box-shadow:0 var(--detox-safe-b,0px) 0 0 var(--detox-bar-bg,#fff)!important;-webkit-user-select:none;user-select:none;' +
        'touch-action:manipulation;transform:none!important}',
      '#detox-tabbar .detox-tab{flex:1 1 0!important;display:flex!important;align-items:center!important;' +
        'justify-content:center!important;overflow:hidden!important;cursor:pointer}'];
    // Hebrew and Arabic texts lined up on the right (runRtlText)
    if (R().rtlText) out.push(rtlCss());
    if (S.site === 'youtube' && R().topBar) out.push(tbCss());
    // the app's end of the feed (on <body>) only shows on the home feed
    out.push('html:not([data-detox-page="home"]) #detox-feed-end{display:none!important}');
    // Facebook's home feed past your limit (runFeedLimit): posts after the last one you chose are
    // hidden the moment Facebook adds them (not the ones inside a post you see), and the rest of
    // what follows it
    var flr = flRule();
    if (flr) {
      flPostSels(flr).forEach(function (sel) {
        out.push('[data-detox-flend] ' + sel + ':not([data-detox-fl]):not([data-detox-fl] *){display:none!important}');
      });
      out.push('[data-detox-flcut]{display:none!important}');
      out.push('[data-detox-flpad]{padding-bottom:0!important}');
      out.push('html:not([data-detox-page="home"]) #detox-fb-end{display:none!important}');
    }
    // no scroll anchoring (iOS 27's WebKit): the engine keeps what you're looking at in place itself
    if (R().scrollAnchoring === false) out.push('html,body,body *{overflow-anchor:none!important}');
    list(R().hide).forEach(function (rule) {
      if (!active(rule)) return;
      var prefixes = [''];
      if (rule.onlyPages) {
        prefixes = rule.onlyPages.map(function (p) { return 'html[data-detox-page="' + p + '"] '; });
      } else if (exceptionsOn(rule)) {
        prefixes = ['html' + rule.exceptPages.map(function (p) {
          return ':not([data-detox-page="' + p + '"])';
        }).join('') + ' '];
      }
      list(rule.selectors).forEach(function (sel) {
        prefixes.forEach(function (px) { out.push(px + sel + '{display:none!important}'); });
      });
    });
    return out.join('\n');
  }

  function installStyle() {
    if (!S.style) {
      S.style = document.createElement('style');
      S.style.id = 'detox-style';
    }
    S.style.textContent = cssText();
    var parent = document.head || document.documentElement;
    if (parent && S.style.parentNode !== parent) parent.appendChild(S.style);
  }

  function setPage() {
    var page = pageOf(location.pathname);
    var root = document.documentElement;
    if (root && root.getAttribute('data-detox-page') !== page) root.setAttribute('data-detox-page', page);
    if (page !== S.lastPage) {
      S.lastPage = page;
      post({ type: 'page', page: page });
    }
    return page;
  }

  // ---- YouTube: the top bar of a video's page in the page's own colours
  // YouTube's mobile site draws that bar black on every video page. On a light page, with the phone in
  // light mode, it's made white here, its white letters and icons dark (measured, not by name: every white
  // shape or text in the bar, except one lying on a coloured shape, like the logo's play sign). The strip
  // behind the clock then goes white too, and the clock stays visible. Filters: "topBar" {box}, absent =
  // the bar as YouTube draws it.
  var TB = { on: false, inked: 0, note: '' };
  function tbNumbers(c) {
    var m = (c || '').match(/[\d.]+/g);
    if (!m || m.length < 3) return null;
    var r = +m[0], g = +m[1], b = +m[2], a = m.length > 3 ? parseFloat(m[3]) : 1, top = Math.max(r, g, b);
    return { alpha: a, light: (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255, colour: top ? (top - Math.min(r, g, b)) / top : 0 };
  }
  function tbWhite(c) { var n = tbNumbers(c); return !!n && n.alpha > 0.3 && n.light > 0.75 && n.colour < 0.25; }
  function tbLightPage() {
    if (matchMedia('(prefers-color-scheme: dark)').matches) return false;
    // the page's colour beside its texts (pictures have none of their own)
    var h = window.innerHeight || 800, light = 0, dark = 0;
    [0.4, 0.5, 0.6, 0.75, 0.9].forEach(function (part) {
      var n = tbNumbers(bgAt(4, h * part));
      if (n) { if (n.light > 0.6) light++; else dark++; }
    });
    return light >= dark && light > 0;
  }
  function tbInk(bar) {
    var all = bar.querySelectorAll('*');
    for (var i = 0; i < all.length && i < 400; i++) {
      var el = all[i];
      if (el.hasAttribute('data-detox-ink')) continue;
      var cs = getComputedStyle(el), marks = [];
      if (el.ownerSVGElement) {
        if (typeof el.getBBox !== 'function' || el.tagName === 'g') continue;
        if (tbWhite(cs.fill)) marks.push('fill');
        if (cs.stroke !== 'none' && tbWhite(cs.stroke)) marks.push('stroke');
        if (marks.length && tbOnColour(el)) marks = [];
      } else {
        var words = false;
        for (var c = 0; c < el.childNodes.length; c++) if (el.childNodes[c].nodeType === 3 && norm(el.childNodes[c].nodeValue)) words = true;
        if (words && tbWhite(cs.color)) marks.push('text');
        var mask = cs.webkitMaskImage || cs.maskImage;
        if (mask && mask !== 'none' && tbWhite(cs.backgroundColor)) marks.push('mask');
      }
      if (marks.length) { el.setAttribute('data-detox-ink', marks.join(' ')); TB.inked++; }
    }
  }
  function tbOnColour(el) {
    var r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    var shapes = el.ownerSVGElement.querySelectorAll('path,rect,circle,ellipse,polygon');
    for (var i = 0; i < shapes.length; i++) {
      if (shapes[i] === el) continue;
      var n = tbNumbers(getComputedStyle(shapes[i]).fill), q = shapes[i].getBoundingClientRect();
      if (n && n.alpha > 0.3 && n.colour > 0.4 && x > q.left && x < q.right && y > q.top && y < q.bottom) return true;
    }
    return false;
  }
  function runTopBar(page) {
    var rule = S.site === 'youtube' && !cfg.mini ? R().topBar : null, root = document.documentElement;
    var bar = rule && page === 'watch' && !miniMode ? document.querySelector(rule.box || '#header-bar') : null;
    var on = !!bar && tbLightPage();
    if (on) tbInk(bar);
    if (on !== TB.on || on !== root.hasAttribute('data-detox-topbar')) {
      TB.on = on;
      if (on) root.setAttribute('data-detox-topbar', 'light'); else root.removeAttribute('data-detox-topbar');
      edgesSoon();
    }
  }
  function tbCss() {
    var on = 'html[data-detox-topbar][data-detox-topbar] ', box = on + (R().topBar.box || '#header-bar');
    // (a touch on the bar stays on the bar: YouTube lets it through to the page under it, and the colour
    // at the top is found the way a touch is)
    return box + ',' + box + ' header:not([role="dialog"]){background-color:#fff!important;pointer-events:auto!important}' +
      on + '[data-detox-ink~="fill"]{fill:#0f0f0f!important}' + on + '[data-detox-ink~="stroke"]{stroke:#0f0f0f!important}' +
      on + '[data-detox-ink~="text"]{color:#0f0f0f!important}' + on + '[data-detox-ink~="mask"]{background-color:#0f0f0f!important}';
  }

  function runSelectors(page) {
    list(R().hide).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      list(rule.selectors).forEach(function (sel) {
        var els = qsa(sel);
        for (var i = 0; i < els.length; i++) {
          var fresh = !els[i].hasAttribute(HIDDEN);
          mark(els[i], 'css');
          if (rule.collapse && fresh) collapseUp(els[i]);
        }
      });
    });
  }

  function runContainers(page) {
    list(R().hideContainers).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      var links = qsa(rule.link);
      for (var i = 0; i < links.length; i++) {
        var target = containerOf(links[i], rule);
        if (target) hideItem(target, 'link');
      }
    });
  }

  function containerOf(link, rule) {
    var groups = list(rule.containers), target = null;
    for (var g = 0; g < groups.length && !target; g++) {
      try { target = link.closest(list(groups[g]).join(',')); } catch (e) { target = null; }
    }
    return target;
  }

  function hasChildText(c, rule) {
    var words = list(rule.equals), kids = qsa(rule.child, c);
    for (var k = 0; k < kids.length; k++) if (words.indexOf(norm(kids[k].textContent)) >= 0) return true;
    return false;
  }

  function rulesOn(type, page) {
    return list(R()[type]).filter(function (r) { return active(r) && onPage(r, page); });
  }

  // Feed items are hidden the moment the site adds them, before the screen is redrawn.
  // Hiding them a moment later (on the next scan) made Instagram's feed jump: it lays out
  // posts it re-adds while you scroll using the heights it measured, and a post that
  // showed for a frame and then vanished threw that off.
  function quickScan(records) {
    var page = S.lastPage;
    if (!page || miniMode) return;
    var textRules = rulesOn('hideItemsWithText', page);
    var childRules = rulesOn('hideIfChildText', page);
    var contRules = rulesOn('hideContainers', page);
    var endOn = !!(S.endNote && S.endNote.isConnected);
    if (!textRules.length && !childRules.length && !contRules.length && !endOn) return;

    var roots = [];
    for (var i = 0; i < records.length && roots.length < 400; i++) {
      var added = records[i].addedNodes;
      for (var j = 0; j < added.length; j++) {
        var n = added[j];
        var el = n.nodeType === 1 ? n : (n.nodeType === 3 ? n.parentElement : null);
        if (el && el.isConnected && roots.indexOf(el) < 0) roots.push(el);
      }
    }
    if (!roots.length) return;

    // The site sometimes reuses a hidden post's element for a different post: show it again
    // (it's re-checked just below).
    var reshow = [], afresh = [];
    roots.forEach(function (root) {
      // a row whose hidden post is gone (the site put another post in it)
      var row = root.closest('[' + HIDDEN + '="row"]');
      if (row && !(row.__detoxRowOf && row.contains(row.__detoxRowOf) && row.__detoxRowOf.hasAttribute(HIDDEN))) reshow.push(row);
      // an invisible one too
      var veiled = root.closest('[data-detox-veil]');
      if (veiled && veiled.__detoxVeilKey && veiled.__detoxVeilKey.charAt(0) === '/') {
        var k2 = itemKey(veiled);
        if (k2 && k2.charAt(0) === '/' && k2 !== veiled.__detoxVeilKey) unveil(veiled);
      }
      var shut = root.closest('[' + SHUT + ']');
      if (shut) {
        if (shut.__detoxKey && reshow.indexOf(shut) < 0 && fbReused(shut)) { reshow.push(shut); afresh.push(shut); }
        return;
      }
      var held = root.closest('[' + HIDDEN + '="item"],[' + HIDDEN + '="text"],[' + HIDDEN + '="link"],[' + HIDDEN + '="slop"]');
      if (!held || !held.__detoxKey || held.__detoxKey.charAt(0) !== '/') return;
      var now = itemKey(held);
      if (now && now.charAt(0) === '/' && now !== held.__detoxKey) {
        reshow.push(held);
        if (held.__detoxRow && held.__detoxRow.getAttribute(HIDDEN) === 'row') reshow.push(held.__detoxRow);
      }
    });

    // Shown again first (the checks below skip anything hidden), then re-checked and hidden.
    // A post shown again above the screen pushes everything down: then the page moves with it
    // (since build 361 WebKit's own scroll anchoring is off on Instagram, and nothing else would).
    if (reshow.length) keepInPlace(function () {
      reshow.forEach(function (el) { if (el.hasAttribute(HIDDEN)) unmark(el); });
      afresh.forEach(function (el) { el.__detoxAgain = true; if (roots.indexOf(el) < 0) roots.push(el); });   // the whole post
      try { checkAndHide(roots, textRules, childRules, contRules, endOn); } finally { afresh.forEach(function (el) { el.__detoxAgain = false; }); }
    });
    else checkAndHide(roots, textRules, childRules, contRules, endOn);
  }

  // evenOnScreen "new": a post that only just came onto the page, never drawn yet, goes at once even
  // where you're looking; one found out later is made invisible first, like Instagram's (hideItem)
  function checkAndHide(roots, textRules, childRules, contRules, endOn) {
    var hide = [];
    function justAdded(item) { return roots.some(function (r) { return r.contains(item); }); }
    if (endOn) roots.forEach(function (root) {
      var item = afterEnd(root);
      if (!item) return;
      if (S.endSoft) {
        if (!S.endFinal) return;   // still waiting: Instagram may be loading posts you follow
        var ps = (S.endRule && S.endRule.container) || 'article';
        if (item.matches(ps) || item.querySelector(ps)) return;   // the rules decide; a real one moves the end down
      }
      hide.push([item, 'end', true]);
    });

    if (textRules.length) {
      var byText = {};
      textRules.forEach(function (r) { list(r.texts).forEach(function (t) { if (!byText[t]) byText[t] = r; }); });
      roots.forEach(function (root) {
        if (root.closest('[' + HIDDEN + ']')) return;
        var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), t;
        while ((t = w.nextNode())) {
          var v = t.nodeValue;
          if (!v || v.length >= 60 || !t.parentElement) continue;
          var rule = byText[label(v)];
          if (!rule) continue;
          var item = itemForText(t.parentElement, rule);
          if (item) hide.push([item, 'item', rule.evenOnScreen === 'new' ? justAdded(item) : !!rule.evenOnScreen]);
        }
      });
    }

    roots.forEach(function (root) {
      childRules.forEach(function (rule) {
        var conts = [], up = root.closest(rule.container);
        if (up) conts.push(up);
        var down = qsa(rule.container, root);
        for (var d = 0; d < down.length; d++) if (conts.indexOf(down[d]) < 0) conts.push(down[d]);
        conts.forEach(function (c) { if (!c.hasAttribute(HIDDEN) && hasChildText(c, rule)) hide.push([c, 'text', false]); });
      });
      contRules.forEach(function (rule) {
        var links = [];
        try { if (root.matches(rule.link)) links.push(root); } catch (e) { /* bad selector */ }
        var found = qsa(rule.link, root);
        for (var f = 0; f < found.length; f++) links.push(found[f]);
        links.forEach(function (a) { var target = containerOf(a, rule); if (target) hide.push([target, 'link', false]); });
      });
    });

    hide.forEach(function (h) { hideItem(h[0], h[1], h[2]); });
  }

  function runChildText(page) {
    list(R().hideIfChildText).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      var words = list(rule.equals);
      var conts = qsa(rule.container);
      for (var i = 0; i < conts.length; i++) {
        var c = conts[i];
        if (c.hasAttribute(HIDDEN)) continue;
        // each item is checked a few times while it renders, then left alone (keeps scrolling smooth)
        var n = S.checks.get(c) || 0;
        if (n >= 4) continue;
        S.checks.set(c, n + 1);
        if (words.length && hasChildText(c, rule)) hideItem(c, 'text');
      }
    });
  }

  function addNotice(before, text) {
    if (!before.parentNode || before.parentNode.querySelector(':scope > .detox-notice')) return;
    var n = document.createElement('div');
    n.className = 'detox-notice';
    n.textContent = text;
    n.setAttribute('style', 'display:block;padding:36px 28px;text-align:center;font:15px/1.45 -apple-system,system-ui,sans-serif;' +
      'color:rgb(142,142,142);-webkit-user-select:none;user-select:none');
    before.parentNode.insertBefore(n, before);
  }

  // Move a bar of navigation links from the top of the page to the bottom (e.g. Facebook's tabs).
  // The page's background. With none set on <body> or <html>, what shows is the browser's own page
  // colour: white, unless the page says it does dark mode (color-scheme) and the phone is in it.
  // (Build 281 went by the phone alone: Facebook, which has no dark mode, got a dark bar.)
  function pageBackground() {
    var els = [document.body, document.documentElement];
    for (var i = 0; i < els.length; i++) {
      if (!els[i]) continue;
      var c = getComputedStyle(els[i]).backgroundColor;
      if (opaque(c)) return c;
    }
    return darkCanvas() ? 'rgb(18,18,18)' : 'rgb(255,255,255)';
  }

  function darkCanvas() {
    try {
      var scheme = (getComputedStyle(document.documentElement).colorScheme || '') + ' ';
      var meta = document.querySelector('meta[name="color-scheme"]');
      if (meta) scheme += meta.getAttribute('content') || '';
      if (!/dark/.test(scheme)) return false;
      if (!/light/.test(scheme)) return true;
      return matchMedia('(prefers-color-scheme: dark)').matches;
    } catch (e) { return false; }
  }

  // A tab's colour: its own background, or that of whatever inside it covers it (Facebook paints the
  // white on an inner box). Kept, so it's known while the tab is hidden for the app's bar.
  function cellColour(cell) {
    if (cell.__detoxBg) return cell.__detoxBg;
    var bg = getComputedStyle(cell).backgroundColor;
    if (opaque(bg)) return (cell.__detoxBg = bg);
    var r = cell.getBoundingClientRect();
    if (!r.width || !r.height) return '';
    var kids = cell.querySelectorAll('*');
    for (var i = 0; i < kids.length && i < 40; i++) {
      var kr = kids[i].getBoundingClientRect();
      if (kr.width * kr.height < r.width * r.height * 0.6) continue;
      var kb = getComputedStyle(kids[i]).backgroundColor;
      if (opaque(kb)) return (cell.__detoxBg = kb);
    }
    return '';
  }

  // The colour of a bar moved to the bottom: its tabs' own, else the page's around it. (Facebook
  // sets no colour on its page as a whole: with the phone in dark mode the bar came out black,
  // the white tabs sitting on it like boxes.) The bar itself is skipped: the app's
  // own style paints it.
  function barBackground(bar) {
    if (bar) {
      var cells = tabCells(barRow(bar));
      for (var i = 0; i < cells.length; i++) {
        if (cells[i].hasAttribute(HIDDEN)) continue;
        var cc = cellColour(cells[i]);
        if (cc) return cc;
      }
      for (var a = bar.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        var bg = getComputedStyle(a).backgroundColor;
        if (opaque(bg)) return bg;
      }
    }
    return pageBackground();
  }

  // Height of the home-indicator area: what WebKit reports, or what the app passed in.
  function safeBottom() {
    if (S.safeBottom == null && document.body) {
      var probe = 0;
      try {
        var d = document.createElement('div');
        d.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding-bottom:env(safe-area-inset-bottom)';
        document.body.appendChild(d);
        probe = parseFloat(getComputedStyle(d).paddingBottom) || 0;
        d.remove();
      } catch (e) { /* ignore */ }
      S.safeBottom = Math.max(probe, INSET_BOTTOM);
    }
    return S.safeBottom || INSET_BOTTOM;
  }

  // Facebook draws its tab bar again on each screen (and keeps earlier screens hidden in the page),
  // so every screen's bar that shows up at the top is moved, not just the first one.
  function runMoveToBottom(page) {
    var rules = list(R().moveToBottom);
    if (!rules.length) return;
    var vh = window.innerHeight || 800;
    rules.forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      var need = rule.minLinks || 3, max = rule.maxHeight || 90, links = [];
      // A bar the site reused for another screen (Facebook redraws in place) is judged again: a
      // moved bar that grew a header goes back up, a kept one that lost it can move down.
      var marked = qsa('[data-detox-moved], [data-detox-nomove="mixed"]');
      for (var q = 0; q < marked.length; q++) {
        var mb = marked[q];
        if (!barShown(mb)) continue;   // on a hidden screen
        var mr = mb.getBoundingClientRect();
        // (+2 for rounding only: Facebook's tabs + header block is 94 px against a max of 90)
        if (mb.hasAttribute('data-detox-moved') && (hasHeader(mb) || mr.height > max + 2)) {
          mb.removeAttribute('data-detox-moved');
          if (rule.split && mr.height <= (rule.splitMaxHeight || 130)) markMixed(mb);
        } else if (mb.getAttribute('data-detox-nomove') === 'mixed' && !hasHeader(mb) &&
                   mb.__detoxMixedAt !== location.pathname) {
          // only on another screen: a header that folds away while you scroll on the same screen
          // must not send the bar back and forth
          unpinTabs(mb);
          mb.removeAttribute('data-detox-nomove');
        }
      }
      list(rule.links).forEach(function (sel) {
        var found = qsa(sel);
        for (var i = 0; i < found.length; i++) {
          var f = found[i];
          if (links.indexOf(f) >= 0 || f.closest('[data-detox-moved], #detox-tabbar')) continue;
          var held = f.closest('[data-detox-nomove]');
          if (held && !retryMove(held)) continue;
          var r = f.getBoundingClientRect();
          if (r.height > 0 && r.top < vh * 0.4) links.push(f);
        }
      });
      if (links.length >= need) {
        for (var s = 0; s < links.length; s++) {
          var bar = null;
          for (var el = links[s].parentElement; el && el !== document.body; el = el.parentElement) {
            var n = 0;
            for (var j = 0; j < links.length; j++) if (el.contains(links[j])) n++;
            if (n >= need) { bar = el; break; }
          }
          if (!bar) continue;
          var br = bar.getBoundingClientRect();
          // Facebook's other screens (Marketplace, Groups, Notifications) draw the tabs and the
          // screen's own header (Back, title, Search) in one block: moving it would take the
          // header along. The block stays; its tabs alone go to the bottom (pinTabs below).
          var mixed = hasHeader(bar) || br.height > max;
          if (!mixed && br.height > 0 && br.top < vh / 2) { moveBar(bar); break; }
          if (mixed && rule.split && br.height > 0 && br.height <= (rule.splitMaxHeight || 130) && br.top < vh / 2 &&
              !bar.hasAttribute('data-detox-nomove')) {
            markMixed(bar);
            break;
          }
        }
      }
      if (rule.hideTabs) {
        // also bars that had to stay at the top: their Video tab goes all the same
        var moved = qsa('[data-detox-moved], [data-detox-nomove]');
        for (var m = 0; m < moved.length; m++) {
          if (barShown(moved[m])) hideTabs(moved[m], rule.hideTabs);   // not on hidden screens
        }
      }
      // the tabs of a tabs + header block, each pinned to the bottom (the header stays on top)
      syncProxy();
      var mixedBars = qsa('[data-detox-nomove="mixed"]');
      for (var p = 0; p < mixedBars.length; p++) {
        if (!rule.pinMixed) { unpinTabs(mixedBars[p]); continue; }
        if (barShown(mixedBars[p])) pinTabs(mixedBars[p]);
      }
      if (rule.pinMixed) keepBarWhileScrolling();
    });
    updateBars();
  }

  function markMixed(bar) {
    bar.setAttribute('data-detox-nomove', 'mixed');
    bar.__detoxMixedAt = location.pathname;
  }

  // A bar's row: below wrappers that hold nothing else.
  function barRow(bar) {
    var row = bar;
    while (row.children.length === 1) row = row.children[0];
    return row;
  }

  // Something in the bar besides its tabs (Facebook's screen header: Back, title, Search).
  function hasHeader(bar) {
    var row = barRow(bar), kids = row.children, tabs = 0;
    for (var i = 0; i < kids.length; i++) if (kids[i].getAttribute('role') === 'tab') tabs++;
    if (tabs < 3) return false;   // tabs not marked as such: nothing to tell apart
    for (var k = 0; k < kids.length; k++) {
      var c = kids[k];
      if (c.getAttribute('role') === 'tab' || c.hasAttribute(HIDDEN)) continue;
      if (c.getBoundingClientRect().height >= 20) return true;
    }
    return false;
  }

  // On screen (not on a hidden screen).
  function barShown(bar) {
    return bar.getClientRects().length > 0;
  }

  // The tabs of a tabs + header block get a bar of their own at the bottom, drawn outside the
  // site's page (build 231 fixed the real tabs in place, and on Marketplace and Groups Facebook's
  // own layers covered them: no bar at all). It shows copies of the tabs; a tap goes to the real
  // tab, which stays in the block, hidden. If taps don't reach Facebook (nothing happens, twice),
  // the copies go and the real tabs show at the top again, as in build 221.
  var proxy = { el: null, src: null, sig: '', misses: 0 };
  var PIN_CSS = ['display', 'flex-direction', 'flex-wrap', 'align-items', 'justify-content', 'align-content', 'box-sizing',
    'padding-top', 'padding-right', 'padding-bottom', 'padding-left', 'overflow', 'background-color'];
  // each tab's size and own layout, read while it still shows (a copy has to lay out its insides
  // exactly like the real tab: Facebook places the icon and badge with offsets)
  function measureCells(cells) {
    cells.forEach(function (c) {
      if (c.__detoxPinW) return;
      var r = c.getBoundingClientRect();
      if (!r.width || !r.height) return;
      c.__detoxPinW = Math.round(r.width);
      c.__detoxPinH = Math.round(r.height);
      cellColour(c);
      var cs = getComputedStyle(c);
      c.__detoxPinCSS = PIN_CSS.map(function (p) { return [p, cs.getPropertyValue(p)]; });
    });
  }

  // Facebook hides its whole header, tab bar included, once you've scrolled down a long way, and
  // shows it again only near the top (the bar at the bottom disappeared and switching
  // tabs meant scrolling all the way up). The bar moved to the bottom went with it. While it's
  // hidden on the same screen, the app's own bar stands in: copies of the tabs, taps go to the
  // real ones (as on Marketplace and Groups).
  function keepBarWhileScrolling() {
    var moved = qsa('[data-detox-moved]');
    for (var i = 0; i < moved.length; i++) {
      if (!barShown(moved[i])) continue;
      measureCells(tabCells(barRow(moved[i])).filter(function (c) { return !c.hasAttribute(HIDDEN); }));
      S.barSeen = { bar: moved[i], path: location.pathname };
      return;   // a moved bar shows: nothing to stand in for
    }
    var seen = S.barSeen;
    if (!seen || S.proxyOff || !seen.bar.isConnected || !seen.bar.hasAttribute('data-detox-moved') || seen.path !== location.pathname) return;
    if (proxy.el && proxy.el.isConnected && !proxy.standIn) return;   // a tabs + header block has the app's bar already
    var cells = tabCells(barRow(seen.bar)).filter(function (c) { return !c.hasAttribute(HIDDEN) && c.__detoxPinW; });
    if (cells.length < 2) return;
    buildProxy(seen.bar, cells);
    proxy.standIn = true;
    proxy.path = location.pathname;
    updateBars();
  }

  function pinTabs(bar) {
    if (S.proxyOff) { unpinTabs(bar); return; }
    var cells = tabCells(barRow(bar)).filter(function (c) { return !c.hasAttribute(HIDDEN); });
    if (cells.length < 2) { unpinTabs(bar); return; }
    measureCells(cells);
    proxy.standIn = false;
    buildProxy(bar, cells);
    // the real tabs go from the block (the header stays); hidden, they still take taps from the copies
    cells.forEach(function (c) { if (!c.hasAttribute('data-detox-proxied')) c.setAttribute('data-detox-proxied', '1'); });
    if (!bar.hasAttribute('data-detox-pinbar')) bar.setAttribute('data-detox-pinbar', '1');
    updateBars();
  }

  function buildProxy(bar, cells) {
    var h = 0;
    cells.forEach(function (c) { h = Math.max(h, c.__detoxPinH || 0); });
    h = h || 50;
    var sig = cells.map(function (c) {
      return (c.getAttribute('aria-label') || '') + '|' + c.innerHTML.length + '|' + (c.getAttribute('data-client-focused-component') || '');
    }).join('#') + '|' + h;
    if (!proxy.el || !proxy.el.isConnected) {
      proxy.el = document.createElement('div');
      proxy.el.id = 'detox-tabbar';
      proxy.el.addEventListener('click', onProxyTap, false);
      (document.body || document.documentElement).appendChild(proxy.el);
      proxy.sig = '';
    }
    if (proxy.src !== bar || proxy.sig !== sig) {
      while (proxy.el.firstChild) proxy.el.removeChild(proxy.el.firstChild);
      cells.forEach(function (c) {
        var slot = document.createElement('div');
        slot.className = 'detox-tab';
        slot.setAttribute('role', 'button');   // not a tab: the rules look for tabs
        slot.setAttribute('aria-label', c.getAttribute('aria-label') || '');
        slot.__detoxReal = c;
        var copy = c.cloneNode(true);
        // a copy only shows: the site acts on the real tab
        [copy].concat(Array.prototype.slice.call(copy.querySelectorAll('*'))).forEach(function (el) {
          ['role', 'tabindex', 'data-action-id', 'data-focusable', 'aria-label', 'id', 'data-detox-proxied'].forEach(function (a) {
            if (el.hasAttribute(a)) el.removeAttribute(a);
          });
        });
        // the real tab's own layout; none of what placed it inside Facebook's row
        (c.__detoxPinCSS || []).forEach(function (pv) { if (pv[1]) copy.style.setProperty(pv[0], pv[1], 'important'); });
        var place = { position: 'relative', left: 'auto', top: 'auto', right: 'auto', bottom: 'auto', margin: '0px',
          transform: 'none', translate: 'none', flex: 'none', width: (c.__detoxPinW || 60) + 'px', height: (c.__detoxPinH || h) + 'px',
          'max-width': 'none', 'pointer-events': 'none' };
        for (var k in place) copy.style.setProperty(k, place[k], 'important');
        slot.appendChild(copy);
        proxy.el.appendChild(slot);
      });
      proxy.src = bar;
      proxy.sig = sig;
    }
    proxy.el.style.setProperty('--detox-pin-h', h + 'px');
  }

  function onProxyTap(e) {
    var slot = e.target && e.target.closest && e.target.closest('.detox-tab');
    if (!slot) return;
    e.preventDefault();
    e.stopPropagation();
    var real = slot.__detoxReal;
    if (!real || !real.isConnected) { proxy.sig = ''; schedule(50); return; }
    var before = location.href, current = real.getAttribute('data-client-focused-component') === 'true';
    try { real.click(); } catch (err) { /* ignore */ }
    post('tab');
    if (current) return;   // the tab you're on: nothing is meant to happen
    setTimeout(function () {
      if (location.href !== before || !proxy.el) { proxy.misses = 0; return; }
      proxy.misses++;
      if (proxy.misses < 2) return;
      // taps don't get through: back to the real tabs at the top
      S.proxyOff = true;
      document.documentElement.setAttribute('data-detox-proxyoff', '1');   // shows in the outline
      var bars = qsa('[data-detox-pinbar]');
      for (var i = 0; i < bars.length; i++) unpinTabs(bars[i]);
      updateBars();
    }, 1200);
  }

  function removeProxyBar() {
    if (proxy.el && proxy.el.parentNode) proxy.el.parentNode.removeChild(proxy.el);
    proxy.el = null;
    proxy.src = null;
    proxy.sig = '';
    proxy.standIn = false;
  }

  function unpinTabs(bar) {
    if (bar.hasAttribute('data-detox-pinbar')) bar.removeAttribute('data-detox-pinbar');
    var held = bar.querySelectorAll('[data-detox-proxied]');
    for (var i = 0; i < held.length; i++) held[i].removeAttribute('data-detox-proxied');
    if (proxy.src === bar) removeProxyBar();
  }

  // the bar the copies show: the mixed bar on screen (none → no copies)
  function syncProxy() {
    if (!proxy.el) return;
    if (proxy.standIn) {
      // standing in for a moved bar Facebook hid while you scrolled: until it shows again, or
      // you're on another screen
      if (!proxy.src || !proxy.src.isConnected || barShown(proxy.src) || !proxy.src.hasAttribute('data-detox-moved') ||
          proxy.path !== location.pathname) {
        removeProxyBar();
        updateBars();
      }
      return;
    }
    if (!proxy.src || !proxy.src.isConnected || !barShown(proxy.src) ||
        proxy.src.getAttribute('data-detox-nomove') !== 'mixed') {
      if (proxy.src && proxy.src.isConnected && proxy.src.getAttribute('data-detox-nomove') !== 'mixed') unpinTabs(proxy.src);
      removeProxyBar();
      updateBars();
    }
  }

  // position:fixed only sticks to the screen if no ancestor creates its own containing block.
  // Only no-op compositing hints are removed (real offsets are part of how the site animates).
  function freeFixed(el) {
    var identity = /^(none|matrix\(1, 0, 0, 1, 0, 0\)|matrix3d\(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1\))$/;
    for (var a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      var cs = getComputedStyle(a);
      if (!identity.test(cs.transform)) continue;
      if (cs.transform !== 'none') a.style.setProperty('transform', 'none', 'important');
      if (/transform|filter|perspective/.test(cs.willChange || '')) a.style.setProperty('will-change', 'auto', 'important');
      if (cs.contain && cs.contain !== 'none') a.style.setProperty('contain', 'none', 'important');
    }
  }

  // A bar that couldn't be pinned yet (on Friends and Marketplace the screen slides in, and while
  // it moves the bar can't be fixed to the bottom) is tried again a little later, a few times.
  var moveTries = new WeakMap();
  function retryMove(bar) {
    if (bar.getAttribute('data-detox-nomove') === 'mixed') return false;
    var info = moveTries.get(bar);
    if (!info) return false;
    if (info.n >= 8) return false;
    var since = Date.now() - info.at;
    if (since < 700) { schedule(720 - since); return false; }   // (a sooner scan came first: come back for it)
    bar.removeAttribute('data-detox-nomove');
    return true;
  }

  function moveBar(bar) {
    bar.setAttribute('data-detox-moved', '1');
    updateBars();
    var vh = window.innerHeight || 800, target = vh - safeBottom();
    if (Math.abs(bar.getBoundingClientRect().bottom - target) <= 3) return;
    freeFixed(bar);
    if (Math.abs(bar.getBoundingClientRect().bottom - target) > 3) {
      // can't be pinned here (yet): leave it where the site put it rather than mid-page
      bar.removeAttribute('data-detox-moved');
      var info = moveTries.get(bar) || { n: 0, at: 0 };
      info.n++;
      info.at = Date.now();
      moveTries.set(bar, info);
      bar.setAttribute('data-detox-nomove', String(info.n));
      if (info.n < 8) schedule(800);
      updateBars();
    }
  }

  function setVar(el, name, value) {
    if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value);
  }

  function updateBars() {
    var root = document.documentElement;
    var moved = qsa('[data-detox-moved]'), height = 0, refBar = null;
    for (var i = 0; i < moved.length && !height; i++) {
      if (moved[i].getClientRects().length) { height = Math.ceil(moved[i].getBoundingClientRect().height); refBar = moved[i]; }
    }
    if (!height && proxy.el && proxy.el.isConnected) {
      height = parseFloat(proxy.el.style.getPropertyValue('--detox-pin-h')) || 50;
      refBar = proxy.src;
    }
    if (!height) {
      if (root.hasAttribute('data-detox-bar')) root.removeAttribute('data-detox-bar');
      return;
    }
    var b = safeBottom();
    setVar(root, '--detox-safe-b', b + 'px');
    setVar(root, '--detox-bar-bg', barBackground(refBar));
    setVar(root, '--detox-bar-space', (height + b) + 'px');
    if (!root.hasAttribute('data-detox-bar')) root.setAttribute('data-detox-bar', '1');
  }

  // Hide the tabs in a moved bar whose label, text, links or data mention a pattern (Video, Reels...).
  function hideTabs(bar, pattern) {
    if (!S.tabRx || S.tabRx.src !== pattern) {
      try { S.tabRx = { src: pattern, re: new RegExp(pattern, 'i') }; } catch (e) { return; }
    }
    var row = bar;
    while (row.children.length === 1) row = row.children[0];
    if (row.children.length < 3) return;
    // a tab holding something a rule hid (a Reels icon) goes too, but not one whose thin edge line
    // the app hid itself (respaceTabs below): counting those emptied the whole bar in build 171
    var ruleHidden = '[' + HIDDEN + ']:not([' + HIDDEN + '="line"])';
    var cells = tabCells(row), drop = [], shown = 0, hid = false;
    cells.forEach(function (cell) {
      if (cell.hasAttribute(HIDDEN)) { hid = true; return; }
      shown++;
      // the whole tab goes, not just its icon (an empty button could still be tapped)
      if (S.tabRx.re.test(describe(cell)) || cell.querySelector(ruleHidden)) drop.push(cell);
    });
    // never empty the bar: if nearly every tab matches, the match is wrong, so leave them all
    if (drop.length && shown - drop.length < 2) {
      bar.setAttribute('data-detox-tabguard', drop.length + ' of ' + shown + ' matched');   // shows in the outline
      drop = [];
    }
    drop.forEach(function (cell) { mark(cell, 'tab'); hid = true; });
    if (hid && !bar.hasAttribute('data-detox-pinbar')) respaceTabs(row);
  }

  // Facebook places each tab at a fixed spot, so a hidden tab leaves a gap. The remaining tabs are
  // shifted into even slots with the separate CSS 'translate' property, which leaves the site's own
  // positioning and inner layout alone (changing their layout instead broke the bar).
  // the row's tabs; when they're marked as tabs, only those (Facebook's other screens keep the
  // screen's header in the same block, and it must never be hidden or shifted)
  function tabCells(row) {
    var all = Array.prototype.slice.call(row.children);
    var tabs = all.filter(function (c) { return c.getAttribute('role') === 'tab'; });
    return tabs.length >= 3 ? tabs : all;
  }

  function respaceTabs(row) {
    var cells = tabCells(row);
    var shown = cells.filter(function (c) { return !c.hasAttribute(HIDDEN); });
    if (shown.length < 2 || shown.length === cells.length) return;
    var rr = row.getBoundingClientRect();
    if (!rr.width) return;
    var slot = rr.width / shown.length;
    shown.forEach(function (c, i) {
      var r = c.getBoundingClientRect();
      if (!r.width) return;
      var cur = parseFloat(c.style.getPropertyValue('translate')) || 0;   // "12px 0px" → 12
      var dx = Math.round(rr.left + i * slot + (slot - r.width) / 2 - (r.left - cur));
      if (Math.abs(dx - cur) >= 1) {
        if (dx) c.style.setProperty('translate', dx + 'px 0px', 'important'); else c.style.removeProperty('translate');
      }
      // each tab draws its own piece of a thin edge line; with the tabs spread out it would show gaps
      if (c.__detoxLines) return;
      c.__detoxLines = true;
      var parts = c.querySelectorAll('*');
      for (var k = 0; k < parts.length && k < 60; k++) {
        var pr = parts[k].getBoundingClientRect();
        if (pr.height > 0 && pr.height <= 3 && pr.width >= r.width * 0.8) mark(parts[k], 'line');
      }
    });
  }

  function describe(el) {
    var parts = [el.textContent || ''];
    var nodes = [el].concat(Array.prototype.slice.call(el.querySelectorAll('*'), 0, 80));
    for (var i = 0; i < nodes.length; i++) {
      var attrs = nodes[i].attributes;
      for (var a = 0; a < attrs.length; a++) {
        if (/^(aria-label|title|alt|href|name|data-[\w-]+)$/.test(attrs[a].name) && attrs[a].value.length < 300) parts.push(attrs[a].value);
      }
    }
    return parts.join(' ');
  }

  // Hide whole branches that hold certain links, but never a branch containing a "keep" element
  // (e.g. the Explore grid goes, the search bar above it stays).
  function runBranches(page) {
    list(R().hideBranches).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      var root = (rule.within && document.querySelector(rule.within)) || document.body;
      if (!root) return;
      var keep = qsa(rule.keep || 'input', root);
      if (!keep.length) return;   // nothing to protect: don't risk hiding the whole page
      var hasKeep = function (el) {
        for (var k = 0; k < keep.length; k++) if (el.contains(keep[k])) return true;
        return false;
      };
      list(rule.links).forEach(function (sel) {
        var links = qsa(sel, root);
        for (var i = 0; i < links.length; i++) {
          var el = links[i], top = null;
          while (el && el !== root && !hasKeep(el)) { top = el; el = el.parentElement; }
          if (top) {
            mark(top, 'branch');
            if (rule.notice) addNotice(top, rule.notice);
          }
        }
      });
    });
  }

  // Report the page's colours at the very top and bottom, so the app can paint the
  // status-bar and home-indicator areas to match (follows light/dark mode by itself).
  function opaque(c) {
    if (!c || c === 'transparent') return false;
    var m = c.match(/[\d.]+/g);
    if (!m || m.length < 3) return false;
    return m.length < 4 || parseFloat(m[3]) > 0.05;
  }

  function bgAt(x, y) {
    var el = document.elementFromPoint(x, y);
    while (el && el.nodeType === 1) {
      var c = getComputedStyle(el).backgroundColor;
      if (opaque(c)) return c;
      el = el.parentElement;
    }
    return '';
  }

  function reportEdges() {
    try {
      if (!document.body || document.hidden) return;
      var w = window.innerWidth, h = window.innerHeight;
      // pulled past the top or the end (iOS's rubber band): what's under the top line then isn't
      // the page's top (past the last post the strip over the page turned
      // black, from the video under Instagram's header, and the clock went). Look again once it
      // has settled back.
      var se = document.scrollingElement || document.documentElement;
      var y = window.scrollY || 0, maxY = Math.max(0, (se.scrollHeight || 0) - h);
      if (y < -1 || y > maxY + 1) { edgesSoon(); return; }
      // with no colour anywhere there, the page's own (Facebook sets none: what shows is the
      // browser's white, and the app's dark-mode black at the bottom of a post page was wrong)
      var top = bgAt(w / 2, 1) || bgAt(6, 1) || pageBackground();
      var bottom = bgAt(w / 2, h - 1) || bgAt(6, h - 1) || pageBackground();
      var key = top + '|' + bottom;
      if (key !== S.edges) {
        S.edges = key;
        post({ type: 'edges', top: top, bottom: bottom });
      }
    } catch (e) { /* never break the page */ }
  }

  // Hide the feed item (a post, a carousel) that holds an exact text such as "Sponsored" or "Reels".
  function findTextAll(texts, limit) {
    var out = [];
    if (!document.body) return out;
    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var n;
    while ((n = w.nextNode()) && out.length < (limit || 60)) {
      var v = n.nodeValue;
      if (v && v.length < 60 && texts.indexOf(label(v)) >= 0 && n.parentElement &&
          !n.parentElement.closest('[' + HIDDEN + '], .detox-notice')) out.push(n.parentElement);
    }
    return out;
  }

  function feedItemOf(el, rule) {
    var vh = window.innerHeight || 800;
    var minSiblings = rule.minSiblings || 3;
    for (var depth = 0; el && el.parentElement && el !== document.body && depth < 25; depth++) {
      var p = el.parentElement;
      if (p.children.length >= minSiblings) {
        var h = el.getBoundingClientRect().height;
        var linksOK = !rule.links || qsa(rule.links, el).length >= (rule.minLinks || 1);
        if (h >= 80 && h <= vh * 2.5 && linksOK) {
          // never hide navigation bars, tab bars or headers
          if (el.matches('[data-detox-moved], [role="tab"]') ||
              el.querySelector('nav, [role="navigation"], [role="tablist"], [role="tab"], [data-detox-moved], header')) return null;
          return el;
        }
      }
      el = p;
    }
    return null;
  }

  function runItemsWithText(page) {
    list(R().hideItemsWithText).forEach(function (rule, idx) {
      if (!active(rule) || !onPage(rule, page)) return;
      var key = 'items' + idx, now = Date.now();
      if (now - (S.markerAt[key] || 0) < 1000) return;   // text search is the expensive part
      S.markerAt[key] = now;
      findTextAll(list(rule.texts)).forEach(function (el) {
        var item = itemForText(el, rule);
        if (item) hideItem(item, 'item', !!rule.evenOnScreen && rule.evenOnScreen !== 'new');
      });
    });
  }

  // Hide a small bar holding an exact text (e.g. "Use the app"): the largest ancestor no taller than maxHeight.
  function runBanners(page) {
    list(R().hideBanners).forEach(function (rule, idx) {
      if (!active(rule) || !onPage(rule, page)) return;
      var key = 'banner' + idx, now = Date.now();
      if (now - (S.markerAt[key] || 0) < 1000) return;
      S.markerAt[key] = now;
      var max = rule.maxHeight || 90;
      findTextAll(list(rule.texts), 10).forEach(function (el) {
        var target = el;
        while (target.parentElement && target.parentElement !== document.body &&
               target.parentElement.getBoundingClientRect().height <= max) target = target.parentElement;
        mark(target, 'banner');
      });
    });
  }

  // Edge to edge: the page runs under the clock and the home bar. Stretch the site's own fixed
  // top bar and bottom bar (their real background colour) out to the screen edges, so those areas
  // look like part of the app instead of separate strips.
  function edgeBar(y) {
    var el = document.elementFromPoint((window.innerWidth || 390) / 2, y), bar = null;
    while (el && el !== document.body && el !== document.documentElement) {
      var pos = getComputedStyle(el).position;
      if (pos === 'fixed' || pos === 'sticky') bar = el;   // keep the outermost fixed/sticky ancestor
      el = el.parentElement;
    }
    return bar;
  }

  function applyEdgeBars() {
    try {
      var vw = window.innerWidth || 390, vh = window.innerHeight || 800;
      [['top', 1], ['bottom', vh - 1]].forEach(function (pair) {
        var side = pair[0], y = pair[1];
        var bar = S.prefs.edgeToEdge ? edgeBar(y) : null;
        if (bar) {
          var r = bar.getBoundingClientRect();
          if (r.width < vw * 0.9 || r.height > 240) bar = null;
        }
        var old = S.edgeBars[side];
        if (old && old !== bar) { old.style.removeProperty('box-shadow'); old.removeAttribute('data-detox-edge'); }
        S.edgeBars[side] = bar;
        if (!bar) return;
        var color = bgAt(vw / 2, y) || pageBackground();
        var shadow = (side === 'top' ? '0 -140px 0 140px ' : '0 140px 0 140px ') + color;
        if (bar.style.getPropertyValue('box-shadow') !== shadow) bar.style.setProperty('box-shadow', shadow, 'important');
        bar.setAttribute('data-detox-edge', side);
      });
    } catch (e) { /* never break the page */ }
  }

  function findText(texts) {
    if (!document.body) return null;
    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var n;
    while ((n = w.nextNode())) {
      var v = n.nodeValue;
      // never the app's own notices (the end notice says "You're all caught up" too)
      if (v && v.length < 80 && texts.indexOf(norm(v)) >= 0 && !n.parentElement.closest('.detox-notice')) return n.parentElement;
    }
    return null;
  }

  function runAfterText(page) {
    list(R().hideAfterText).forEach(function (rule, idx) {
      if (!active(rule) || !onPage(rule, page)) return;
      var marker = S.markers[idx];
      if (!marker || !marker.isConnected) {
        // full-text search is the expensive part: at most every 1.5 s
        var now = Date.now();
        if (now - (S.markerAt[idx] || 0) < 1500) return;   // next scroll/mutation re-checks
        S.markerAt[idx] = now;
        marker = findText(list(rule.markers));
        // or an element that marks the spot (Instagram's "caught up" check-mark picture)
        var sels = list(rule.markerSelectors);
        for (var s = 0; !marker && s < sels.length; s++) {
          var found = qsa(sels[s]);
          for (var f = 0; f < found.length && !marker; f++) if (!found[f].closest('.detox-notice')) marker = found[f];
        }
        S.markers[idx] = marker;
      }
      if (!marker) return;
      // everything after the marker goes, even on screen (nothing above it moves)
      var conts = qsa(rule.container);
      for (var i = 0; i < conts.length; i++) {
        if (marker.compareDocumentPosition(conts[i]) & Node.DOCUMENT_POSITION_FOLLOWING) hideItem(conts[i], 'after', true);
      }
      // (endNoticeV2: the same switch under a new name, so filters could turn build 201's
      // misfiring backstop off without losing the notice in later builds)
      if (rule.endNotice || rule.endNoticeV2) endFeed(marker, rule);
    });
  }

  // what happened to the end lately (for the diagnostics)
  function endLog(text) {
    var t = new Date(), pad = function (v) { return (v < 10 ? '0' : '') + v; };
    S.endEvents = S.endEvents || [];
    S.endEvents.push(pad(t.getHours()) + ':' + pad(t.getMinutes()) + ':' + pad(t.getSeconds()) + ' ' + text);
    if (S.endEvents.length > 40) S.endEvents.shift();
  }

  // a short name for an element: tag#id.class [role] [label]
  function nameOf(el) {
    if (!el || el.nodeType !== 1) return String(el);
    var out = el.tagName.toLowerCase();
    if (el.id) out += '#' + el.id;
    var cls = (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).filter(Boolean).slice(0, 3);
    if (cls.length) out += '.' + cls.join('.').slice(0, 40);
    var role = el.getAttribute('role'); if (role) out += '[role=' + role + ']';
    var label = el.getAttribute('aria-label'); if (label) out += '[label=' + label.slice(0, 30) + ']';
    var hid = el.getAttribute(HIDDEN); if (hid) out += '[hidden:' + hid + ']';
    return out;
  }

  // ---- The end of the feed
  // Past the posts from accounts you follow, the site keeps going with suggestions (hidden here).
  // Instead of an endless blank area, the feed ends with a notice and stops scrolling there.
  function endFeed(marker, rule, soft) {
    if (endPresent() && S.endBlock && S.endBlock.isConnected && S.endBlock.contains(marker)) {
      if (!soft && S.endSoft) { S.endSoft = false; makeFinal("Instagram's own end"); }
      keepEnd(); return;
    }
    if (endPresent() && belowEnd(marker)) {
      // already ended above it. The app's own guess gives way to Instagram's own end further down.
      if (soft || !S.endSoft) { keepEnd(); return; }
      endLog("Instagram's own end below the app's: the end moves there");
      removeEnd();
    }
    var sel = rule.container || 'article';
    // the feed-level block holding the marker: the first ancestor whose parent also holds posts
    var block = marker, host = null;
    for (var d = 0; block && block.parentElement && d < 14; d++) {
      var p = block.parentElement;
      if (p === document.body || p === document.documentElement) return;
      var items = p.querySelectorAll(sel), other = false;
      for (var i = 0; i < items.length; i++) if (!block.contains(items[i])) { other = true; break; }
      if (other) { host = p; break; }
      block = p;
    }
    if (!host) return;
    // never take posts from before the marker with it
    var inside = block.querySelectorAll(sel);
    for (var k = 0; k < inside.length; k++) {
      if (inside[k].compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING) return;
    }
    removeEnd();
    S.endBlock = block;
    S.endList = host;
    S.endRule = rule;
    S.endNote = endNotice(rule);
    host.insertBefore(S.endNote, block);
    S.endAfter = S.endNote.previousElementSibling;   // the last thing above the end (a post's row)
    S.endSoft = !!soft;
    startEnd(rule, soft ? 'empty screen past the last post' : "Instagram's own end", false);
  }

  // The app's end while it's only waiting isn't on the page at all: just a note of the feed row it
  // follows (S.endAfter, S.endPending). Anything put into Instagram's list, even an empty marker
  // with no height, throws off the heights it lays its posts out with when it re-adds them: the
  // feed emptied and refilled and the page jumped (build 321: every jump
  // with the marker being moved; posts vanishing in the 301 recording). The notice goes in only
  // once the end is final, when you're there.
  function endPresent() {
    if (!S.endNote) return false;
    if (S.endPending) return !!(S.endAfter && S.endAfter.isConnected);
    return S.endNote.isConnected;
  }

  // is el below the end?
  function belowEnd(el) {
    if (!el || !S.endNote) return false;
    if (S.endPending) {
      var a = S.endAfter;
      return !!(a && a !== el && !a.contains(el) && (a.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
    }
    return !!(S.endNote.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  }

  // the end's top on the screen
  function endTop() {
    if (S.endPending) return S.endAfter ? S.endAfter.getBoundingClientRect().bottom : Infinity;
    return S.endNote.getBoundingClientRect().top;
  }

  // A new end: Instagram's own, and the app's after you've scrolled into an empty screen, are final
  // at once. The wall (placed ahead of time, before you get there) starts as a quiet loading
  // footer, and only says "You're all caught up" once it's sure (reviewEnd).
  function startEnd(rule, why, waiting) {
    S.endFinal = !(S.endSoft && waiting);
    S.endQuietAt = Date.now();
    S.endCount = -1;
    S.endReachAt = 0;
    noticeFinal(S.endNote, S.endFinal);
    endLog((S.endFinal ? 'end (final) ' : 'end (waiting) ') + why + ', after ' + nameOf(S.endAfter));
    keepEnd();
    if (S.endSoft) reviewEnd(rule);
  }

  function endNotice(rule) {
    var n = document.createElement('div');
    n.className = 'detox-notice detox-end';
    n.setAttribute('style', 'display:flex;flex-direction:column;align-items:center;gap:6px;padding:40px 28px 56px;' +
      'text-align:center;font:15px/1.4 -apple-system,system-ui,sans-serif;color:rgb(142,142,142);' +
      '-webkit-user-select:none;user-select:none');
    var tick = document.createElement('div');
    tick.textContent = '✓';
    tick.setAttribute('style', 'width:52px;height:52px;border-radius:50%;border:2px solid currentColor;display:flex;' +
      'align-items:center;justify-content:center;font-size:26px;margin-bottom:6px');
    var title = document.createElement('div');
    title.textContent = rule.endTitle || "You're all caught up";
    title.setAttribute('style', 'font-size:17px;font-weight:600;color:inherit');
    var sub = document.createElement('div');
    sub.textContent = rule.endText || "You've seen the posts from accounts you follow.";
    n.appendChild(tick);
    n.appendChild(title);
    n.appendChild(sub);
    n.__parts = { tick: tick, title: title, sub: sub };
    return n;
  }

  // Final: the tick and "You're all caught up". Waiting: an invisible marker that takes no room,
  // and nothing else on the page is touched. (Build 291 showed the notice, hid and trimmed the
  // room after it, then took it all back a second later when a real post came in below: the end
  // showed after the first post, and Instagram's feed jumped about, worse than before.)
  function noticeFinal(n, final) {
    if (!n || !n.__parts) return;
    var p = n.__parts;
    [p.tick, p.title, p.sub].forEach(function (el) { el.style.display = final ? '' : 'none'; });
    n.style.padding = final ? '40px 28px 56px' : '0';
    n.style.height = final ? '' : '0';
    n.style.overflow = final ? '' : 'hidden';
    if (final) n.removeAttribute('data-detox-pending'); else n.setAttribute('data-detox-pending', '1');
  }

  // back to waiting (a real post turned up below a final end): whatever the end hid or trimmed
  // comes back
  function relaxEnd() {
    var pads = qsa('[data-detox-endpad], [data-detox-endtrim]');
    for (var i = 0; i < pads.length; i++) { pads[i].removeAttribute('data-detox-endpad'); pads[i].removeAttribute('data-detox-endtrim'); }
    var ends = qsa('[' + HIDDEN + '="end"]');
    for (var e = 0; e < ends.length; e++) unmark(ends[e]);
  }

  function makeFinal(why) {
    if (!S.endNote) return;
    if (S.endPending) {
      var after = S.endAfter;
      if (!after || !after.isConnected || !after.parentNode) { endLog('end removed: the post above it is gone'); removeEnd(); return; }
      after.parentNode.insertBefore(S.endNote, after.nextSibling);
      S.endList = after.parentNode;
      S.endPending = false;
    }
    S.endFinal = true;
    noticeFinal(S.endNote, true);
    endLog('caught up: ' + why);
    keepEnd();
  }

  // The app's own end, still waiting: final once enough hidden posts have piled up after the last
  // real one (Instagram is only sending suggestions now), or once the end has been on screen for a
  // while with nothing new coming in and nothing loading.
  function reviewEnd(rule) {
    if (!endPresent() || !S.endSoft || S.endFinal) return;
    var sel = rule.container || 'article', arts = qsa(sel), last = -1, hidden = 0;
    for (var i = 0; i < arts.length; i++) {
      if (gone(arts[i])) { if (last >= 0) hidden++; continue; }
      if (arts[i].getBoundingClientRect().height < 40) continue;
      last = i;
      hidden = 0;
    }
    if (hidden >= (rule.finalAfter || 8)) { makeFinal(hidden + ' hidden posts after the last real one'); return; }
    // reached: the end of the real posts is in the upper half of the screen, or above it (you're
    // looking at the room after them, where Instagram would load more)
    var vh = window.innerHeight || 800, vw = window.innerWidth || 390, now = Date.now(), r = { top: endTop() };
    var onScreen = r.top < vh * 0.5, loading = false;
    // (more than a screen past the last post, a spinner only loads more of what's hidden)
    var spins = r.top < -vh ? [] : qsa(SPINNER);
    for (var k = 0; k < spins.length; k++) {
      var sr = spins[k].getBoundingClientRect();
      // (only one you can see: one far below, past posts made invisible, kept the end from coming
      // while the screen was empty)
      if (sr.height > 0 && sr.top < vh && sr.bottom > 0 && !spins[k].closest('[' + HIDDEN + '], .detox-notice') &&
          belowEnd(spins[k])) { loading = true; break; }
    }
    // the barrier: as soon as the room after the last real post shows on the screen (its top in
    // the upper 60%), nothing in it, nothing loading and your finger up for half a second, the
    // end is final: the room goes and the notice shows (on 301 the end came only a second
    // after scrolling into the empty part)
    var top = Math.max(r.top + 40, vh * 0.15), bottom = vh - 110, empty = false;
    if (r.top < vh * 0.6 && top < bottom && !loading) {
      empty = emptyAt(vw / 2, top, sel) && emptyAt(vw / 2, (top + bottom) / 2, sel) && emptyAt(vw / 2, bottom, sel);
    }
    if (empty && !endSettle.touching) {
      if (!S.endReachAt) S.endReachAt = now;
      if (now - S.endReachAt >= (rule.reachFinal || 500)) { makeFinal('reached the empty room after the last post'); return; }
      schedule(200);
    } else {
      S.endReachAt = 0;
    }
    // (a spinner that keeps going without bringing anything gets longer, not forever)
    if (!onScreen || arts.length !== S.endCount) {
      S.endCount = arts.length;
      S.endQuietAt = now;
    } else if (now - S.endQuietAt >= (rule.quietFinal || 4000) * (loading ? 2.5 : 1)) {
      makeFinal('on screen ' + Math.round((now - S.endQuietAt) / 1000) + ' s with nothing new');
      return;
    }
    if (onScreen) schedule(500);
  }

  function keepEnd() {
    if (!S.endNote || !S.endNote.isConnected) return;
    if (S.endSoft && !S.endFinal) return;   // waiting: nothing on the page is touched
    var postSel = (S.endRule && S.endRule.container) || 'article';
    for (var s = S.endNote.nextElementSibling; s; s = s.nextElementSibling) {
      if (s.hasAttribute(HIDDEN)) continue;
      if (S.endSoft && hasRealPost(s, postSel)) continue;
      mark(s, 'end');
    }
    // the "loading more" spinner below the end (it would load suggestions forever)
    var spinners = qsa(SPINNER);
    for (var p = 0; p < spinners.length; p++) {
      if (!spinners[p].closest('[' + HIDDEN + ']') &&
          (S.endNote.compareDocumentPosition(spinners[p]) & Node.DOCUMENT_POSITION_FOLLOWING)) mark(spinners[p], 'end');
    }
    for (var a = S.endList, k = 0; a && k < 4 && a !== document.body && !a.matches('main, [role="main"]'); a = a.parentElement, k++) {
      if (!a.hasAttribute('data-detox-endpad')) a.setAttribute('data-detox-endpad', '1');
    }
    // whatever follows the list higher up, inside the page's main part (more suggestions, a
    // loading area): never the tab bar or anything fixed, never something holding a post you'd see
    var sel = S.endRule && S.endRule.container || 'article';
    for (var up = S.endList, n = 0; up && up.parentElement && n < 6; up = up.parentElement, n++) {
      if (up === document.body || up.matches('main, [role="main"]')) break;
      for (var sib = up.nextElementSibling; sib; sib = sib.nextElementSibling) {
        if (sib.hasAttribute(HIDDEN) || sib === S.endNote) continue;
        if (sib.matches('nav, header, [role="navigation"], [role="banner"]') || sib.querySelector('nav, [role="navigation"]')) continue;
        var pos = getComputedStyle(sib).position;
        if (pos === 'fixed' || pos === 'sticky') continue;
        var posts = sib.querySelectorAll(sel), real = false;
        for (var q = 0; q < posts.length; q++) if (!gone(posts[q])) { real = true; break; }
        if (!real) mark(sib, 'end');
      }
    }
    trimBelow();
  }

  // Room still left below the notice (the notice, then blank space to
  // scroll into): it's in a box around the feed, kept tall by its own height, minimum height or
  // bottom padding. Each such box around the notice is shrunk to its content; if that would cut
  // into what's above (the notice moves, or the box no longer reaches it), it's put back.
  function trimBelow() {
    var n = S.endNote;
    if (!n || !n.isConnected) return;
    var nr = n.getBoundingClientRect();
    if (!nr.height) return;
    var extra = 200;   // the site's own room for its tab bar stays
    for (var a = n.parentElement, d = 0; a && a !== document.documentElement && d < 14; a = a.parentElement, d++) {
      if (a.hasAttribute('data-detox-endtrim')) continue;
      var ar = a.getBoundingClientRect();
      if (ar.bottom - nr.bottom <= extra) continue;
      a.setAttribute('data-detox-endtrim', '1');
      var after = a.getBoundingClientRect(), now = n.getBoundingClientRect();
      if (Math.abs(now.top - nr.top) > 1 || after.bottom < now.bottom - 1 || after.bottom > ar.bottom - 1) {
        a.removeAttribute('data-detox-endtrim');   // didn't help, or cut in: leave it
      }
    }
  }

  function removeEnd() {
    if (S.endNote && S.endNote.parentNode) S.endNote.parentNode.removeChild(S.endNote);
    S.endNote = S.endBlock = S.endList = S.endAfter = null;
    S.endSoft = false;
    S.endFinal = false;
    S.endPending = false;
    var pads = qsa('[data-detox-endpad], [data-detox-endtrim]');
    for (var i = 0; i < pads.length; i++) { pads[i].removeAttribute('data-detox-endpad'); pads[i].removeAttribute('data-detox-endtrim'); }
    // whatever the end itself hid comes back (a new end hides again what's below it)
    var ends = qsa('[' + HIDDEN + '="end"]');
    for (var e = 0; e < ends.length; e++) unmark(ends[e]);
  }

  // The site redraws its list: the end stays. A notice it removed goes back after the same
  // post; only if that post is gone too (or you're on another page) does the end go.
  function holdEnd(page) {
    if (!S.endNote) return;
    if (page !== 'home') { endLog('end removed: left the home page'); removeEnd(); return; }
    if (S.endPending) {
      if (!S.endAfter || !S.endAfter.isConnected || !S.endAfter.parentNode) { endLog('end removed: the post above it is gone'); removeEnd(); return; }
      S.endList = S.endAfter.parentNode;
    } else if (!S.endNote.isConnected) {
      var after = S.endAfter;
      if (after && after.isConnected && after.parentNode) {
        after.parentNode.insertBefore(S.endNote, after.nextSibling);
        S.endList = after.parentNode;
      } else { endLog('end removed: the post above it is gone'); removeEnd(); return; }
    }
    if (S.endSoft) followPosts();
    keepEnd();
  }

  // a node the site adds below the end of the feed → the feed item to hide
  function afterEnd(node) {
    var host = S.endList, note = S.endNote;
    if (!host || !note || !note.isConnected || !host.contains(node)) return null;
    var item = node;
    while (item && item.parentElement !== host) item = item.parentElement;
    if (!item || item === note) return null;
    return (note.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING) ? item : null;
  }

  // Past the end: once you've stopped scrolling out beyond the notice (it's gone off the top of
  // the screen), the page glides back so the notice sits at the bottom. Nothing moves while your
  // finger is down or the page is still coasting. (Builds up to 221 pulled the page back on every
  // scroll event, fighting iOS's own scrolling: the Instagram feed jumped about.)
  var endSettle = { timer: null, touching: false };
  function settleEnd() {
    if (!S.endNote) return;
    clearTimeout(endSettle.timer);
    endSettle.timer = setTimeout(function () {
      var n = S.endNote;
      if (endSettle.touching || !n || !n.isConnected || S.lastPage !== 'home' || (S.endSoft && !S.endFinal)) return;
      var sel = (S.endRule && S.endRule.container) || 'article', posts = qsa(sel);
      for (var i = 0; i < posts.length; i++) {
        if ((n.compareDocumentPosition(posts[i]) & Node.DOCUMENT_POSITION_FOLLOWING) && !gone(posts[i])) return;   // a post below it is showing: it's moving down
      }
      var r = n.getBoundingClientRect();
      if (r.height <= 0 || r.bottom > 0) return;   // the notice is still on screen (or below it)
      var y = (window.scrollY || 0) + r.bottom - ((window.innerHeight || 800) - 120);   // 120 ≈ the tab bar plus air
      ownScroll('back to the end', function () {
        try { window.scrollTo({ top: Math.max(0, y), behavior: 'smooth' }); } catch (e) { window.scrollTo(0, Math.max(0, y)); }
      });
    }, 450);
  }

  // ---- The end of the feed when the site gives no marker
  // Past the last post you'd see, Instagram keeps an endless empty stretch: room it reserves for
  // the suggested posts the app hides, and it keeps loading more of them. The text marker above
  // didn't catch it (build 191). So: when you've scrolled into empty space with no post on
  // screen, past the last post you saw, and it stays empty for a moment, the feed ends right
  // below that post: the same notice there, and the scroll stops at it. A real post showing up
  // below the end later undoes it.
  var BE = { lastBottom: null, blankSince: 0, endY: null, note: null, scroller: null, at: 0 };
  var BE_NOTE_H = 190;

  // Opt-in per rule ("blankEnd": true). Build 201 had it on and it misfired on Instagram's normal
  // home feed (posts there aren't all <article>s): it "ended" the feed mid-way and kept pulling
  // the page back up. It now also needs the screen itself to look empty (blankScreen).
  function blankEndRule(page) {
    var rules = list(R().hideAfterText);
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if ((r.endNotice || r.endNoticeV2) && r.blankEnd && active(r) && onPage(r, page)) return r;
    }
    return null;
  }

  // Nothing on screen at five spots: no picture, no text, no coloured box (a loading placeholder),
  // only big empty containers.
  function blankScreen() {
    var w = window.innerWidth || 390, h = window.innerHeight || 800, bg = pageBackground();
    var spots = [[0.5, 0.3], [0.5, 0.5], [0.5, 0.7], [0.25, 0.5], [0.75, 0.5]];
    for (var i = 0; i < spots.length; i++) {
      var el = document.elementFromPoint(w * spots[i][0], h * spots[i][1]);
      if (!el || el === document.body || el === document.documentElement) continue;
      if (el.getBoundingClientRect().height < h * 0.8) return false;
      for (var a = el, d = 0; a && a !== document.body && d < 4; a = a.parentElement, d++) {
        if (/^(IMG|VIDEO|CANVAS|PICTURE|SVG|ARTICLE|BUTTON|A)$/i.test(a.tagName)) return false;
        var cs = getComputedStyle(a);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') return false;
        if (opaque(cs.backgroundColor) && cs.backgroundColor !== bg) return false;
      }
      for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && norm(c.nodeValue)) return false;
    }
    return true;
  }

  function isDocScroller(sc) { return !sc || sc === document.scrollingElement || sc === document.documentElement || sc === document.body; }
  function scrollerOf(el) {
    for (var a = el && el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      var oy = getComputedStyle(a).overflowY;
      if ((oy === 'auto' || oy === 'scroll') && a.scrollHeight > a.clientHeight + 50) return a;
    }
    return document.scrollingElement || document.documentElement;
  }
  function scTop(sc) { return isDocScroller(sc) ? (window.scrollY || 0) : sc.scrollTop; }
  function scViewTop(sc) { return isDocScroller(sc) ? 0 : sc.getBoundingClientRect().top; }
  function scViewH(sc) { return isDocScroller(sc) ? (window.innerHeight || 800) : sc.clientHeight; }
  function scSet(sc, y) { ownScroll('blank end', function () { if (isDocScroller(sc)) window.scrollTo(0, y); else sc.scrollTop = y; }); }

  function dropBlankEnd() {
    if (BE.note && BE.note.parentNode) BE.note.parentNode.removeChild(BE.note);
    BE.note = null;
    BE.endY = null;
    BE.blankSince = 0;
  }

  function resetBlankEnd() {
    dropBlankEnd();
    BE.lastBottom = null;
    BE.scroller = null;
  }

  function runBlankEnd(page) {
    var rule = blankEndRule(page);
    if (!rule || endPresent()) { if (BE.endY !== null || BE.note) dropBlankEnd(); return; }
    var now = Date.now();
    if (now - BE.at < 200) return;
    BE.at = now;
    var arts = qsa(rule.container || 'article'), vh = window.innerHeight || 800;
    var inView = false, last = null, lastTop = null, lastEl = null, anyEl = null;
    for (var i = 0; i < arts.length; i++) {
      var a = arts[i];
      anyEl = anyEl || a;
      if (a.closest('[' + HIDDEN + ']')) continue;
      var r = a.getBoundingClientRect();
      if (r.height < 40) continue;
      if (r.bottom > 70 && r.top < vh - 70) inView = true;
      if (last === null || r.bottom > last) { last = r.bottom; lastTop = r.top; lastEl = a; }
    }
    if (!anyEl) return;
    var sc = BE.scroller && BE.scroller.isConnected ? BE.scroller : (BE.scroller = scrollerOf(lastEl || anyEl));
    var st = scTop(sc), vt = scViewTop(sc), h = scViewH(sc);
    var lastAbs = lastEl ? st + (last - vt) : null;
    if (BE.endY !== null) {
      // a real post below the end after all (on screen, not just loaded ahead): the feed goes on
      if (lastAbs !== null && lastAbs > BE.endY + 40 && last > 70 && lastTop < vh - 40) { dropBlankEnd(); BE.lastBottom = lastAbs; return; }
      placeBlankEnd(rule);
      return;
    }
    if (lastAbs !== null && (BE.lastBottom === null || lastAbs > BE.lastBottom)) BE.lastBottom = lastAbs;
    var spinner = false, spins = qsa('[role="progressbar"], [data-visualcompletion="loading-state"], svg[aria-label*="oading"]');
    for (var s = 0; s < spins.length; s++) {
      var sr = spins[s].getBoundingClientRect();
      if (sr.height > 0 && sr.top < vh && sr.bottom > 0 && !spins[s].closest('[' + HIDDEN + ']')) { spinner = true; break; }
    }
    var pastLast = BE.lastBottom !== null && st + h * 0.5 > BE.lastBottom;
    if (inView || spinner || !pastLast || st < 400 || !blankScreen()) { BE.blankSince = 0; return; }
    if (!BE.blankSince) { BE.blankSince = now; schedule(1300); return; }
    if (now - BE.blankSince < 1200) { schedule(400); return; }
    BE.endY = BE.lastBottom;
    placeBlankEnd(rule);
  }

  // the notice sits right below the last post (drawn over the empty space, outside the site's
  // own list), and the scroll can't go past it
  function placeBlankEnd(rule) {
    var sc = BE.scroller;
    if (BE.endY === null || !sc) return;
    if (!BE.note || !BE.note.isConnected) {
      BE.note = endNotice(rule);
      BE.note.setAttribute('data-detox-blank-end', '1');
      (document.body || document.documentElement).appendChild(BE.note);
    }
    var st = scTop(sc), vt = scViewTop(sc), h = scViewH(sc);
    var bottomSpace = 110;   // Instagram's tab bar plus a little air
    var maxTop = Math.max(0, BE.endY + BE_NOTE_H + bottomSpace - h);
    if (st > maxTop + 2) { scSet(sc, maxTop); st = scTop(sc); }
    var y = vt + BE.endY - st;
    BE.note.style.cssText = 'position:fixed;left:0;right:0;top:' + Math.round(y) + 'px;height:' + BE_NOTE_H + 'px;z-index:1;' +
      'pointer-events:none;box-sizing:border-box;display:' + (y < h + vt && y + BE_NOTE_H > 0 ? 'flex' : 'none') + ';' +
      'flex-direction:column;align-items:center;justify-content:flex-start;gap:6px;padding:28px 28px 0;' +
      'text-align:center;font:15px/1.4 -apple-system,system-ui,sans-serif;color:rgb(142,142,142)';
  }

  // ---- The end of the feed when only empty space is left
  // No marker, and below the last post you'd see there is nothing but empty space (the hidden
  // suggestions and what the site keeps for them). Once that's all the screen shows for a moment,
  // with your finger off the screen, the feed ends at the first hidden post after the last one you
  // saw: the notice there, and everything after it gone, so the page itself ends (nothing pulls
  // the scroll back). On by rule ("deadEnd": true).
  var DE = { since: 0, at: 0 };
  function deadEndRule(page) {
    if (fdActive()) return null;   // the feed data filter ends the feed (build 401)
    var rules = list(R().hideAfterText);
    for (var i = 0; i < rules.length; i++) {
      var r = rules[i];
      if (r.deadEnd && active(r) && onPage(r, page)) return r;
    }
    return null;
  }

  // a spot showing nothing. elementFromPoint gives the innermost box at the spot: if that's a
  // plain container (no text of its own, no picture, button, link or post, no box standing out in
  // colour from what's around it), the spot is empty. A loading spinner counts as empty. (Build
  // 261 compared colours with the page's own: in dark mode Instagram's feed area is a different
  // dark from its page, so nothing ever looked empty.)
  var SPINNER = '[role="progressbar"], [data-visualcompletion="loading-state"], svg[aria-label*="oading"]';
  function emptyAt(x, y, sel) {
    var el;
    try { el = document.elementFromPoint(x, y); } catch (e) { return false; }
    if (!el || el === document.body || el === document.documentElement) return true;
    if (el.closest('#detox-tabbar, .detox-notice')) return false;
    try { if (el.closest(SPINNER)) return true; } catch (e) { /* ignore */ }
    try { if (el.closest(sel)) return false; } catch (e) { return false; }
    var vw = window.innerWidth || 390, vh = window.innerHeight || 800;
    for (var a = el, d = 0; a && a !== document.body && d < 4; a = a.parentElement, d++) {
      if (/^(IMG|VIDEO|CANVAS|PICTURE|SVG|ARTICLE|BUTTON|A|INPUT|TEXTAREA)$/i.test(a.tagName)) return false;
      var cs = getComputedStyle(a);
      if (cs.backgroundImage && cs.backgroundImage !== 'none') return false;
      if (!opaque(cs.backgroundColor)) continue;
      var r = a.getBoundingClientRect();
      if (r.width >= vw * 0.9 && r.height >= vh * 0.4) continue;   // a big area: the feed's own background
      if (cs.backgroundColor !== behind(a)) return false;           // a box that stands out (a placeholder)
    }
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && norm(c.nodeValue)) return false;
    return true;
  }

  // the colour showing behind an element: its nearest ancestor's with a colour, else the page's
  function behind(el) {
    for (var a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) {
      var bg = getComputedStyle(a).backgroundColor;
      if (opaque(bg)) return bg;
    }
    return pageBackground();
  }

  function gone(el) { return !!el.closest('[' + HIDDEN + '], [data-detox-veil]'); }

  function runDeadEnd(page) {
    var rule = deadEndRule(page);
    if (!rule) {
      DE.since = 0;
      if (S.endSoft && S.endNote && fdActive()) { endLog('end removed: the feed data ends the feed now'); removeEnd(); }
      return;
    }
    if (endPresent()) { DE.since = 0; if (S.endSoft && !S.endFinal) reviewEnd(rule); return; }
    var now = Date.now();
    if (now - DE.at < 250) return;
    DE.at = now;
    var vh = window.innerHeight || 800, vw = window.innerWidth || 390;
    if (wallAhead(rule, vh, now)) { DE.since = 0; return; }
    if ((window.scrollY || 0) < 400) { DE.since = 0; return; }
    var sel = rule.container || 'article', arts = qsa(sel), lastVis = -1;
    for (var i = 0; i < arts.length; i++) {
      if (gone(arts[i])) continue;
      var r = arts[i].getBoundingClientRect();
      if (r.height < 40) continue;
      if (r.bottom > 70 && r.top < vh - 70) { DE.since = 0; return; }   // a post on screen
      lastVis = i;
    }
    var lastBottom = lastVis >= 0 ? arts[lastVis].getBoundingClientRect().bottom : null;
    if (lastBottom !== null && lastBottom > 70) { DE.since = 0; return; }   // below: not past it
    // where the end goes: before the first hidden post after the last one you saw, or (the site
    // already dropped those) right after that last post
    var anchor = null, at = -1;
    for (var j = lastVis + 1; j < arts.length; j++) {
      if (gone(arts[j])) { anchor = arts[j]; at = j; break; }
    }
    if (!anchor && lastVis < 0) { DE.since = 0; return; }
    for (var k = (anchor ? at : lastVis) + 1; k < arts.length; k++) {
      if (!gone(arts[k]) && arts[k].getBoundingClientRect().height >= 40) { DE.since = 0; return; }   // real posts further down
    }
    // a spinner right below the last post may be loading real posts: wait. Deep in the empty part
    // (more than a screen past it) it only loads more of what's hidden.
    var deep = lastBottom !== null && lastBottom < -vh;
    if (!deep) {
      var spins = qsa(SPINNER);
      for (var s2 = 0; s2 < spins.length; s2++) {
        var sr = spins[s2].getBoundingClientRect();
        if (sr.height > 0 && sr.top < vh && sr.bottom > 0 && !spins[s2].closest('[' + HIDDEN + ']')) { DE.since = 0; return; }
      }
    }
    var spots = [[0.5, 0.3], [0.5, 0.5], [0.5, 0.7], [0.25, 0.5], [0.75, 0.5]];
    for (var p = 0; p < spots.length; p++) {
      if (!emptyAt(vw * spots[p][0], vh * spots[p][1], sel)) { DE.since = 0; return; }
    }
    // empty for a moment: the time counts while you flick too, but the end waits for your finger to lift
    if (!DE.since) { DE.since = now; schedule(600); return; }
    if (now - DE.since < 500 || endSettle.touching) { schedule(250); return; }
    DE.since = 0;
    if (anchor) endFeed(anchor, rule, true); else endFeedAfter(arts[lastVis], rule, true);
  }

  // The wall: once everything
  // the site has loaded after the last real post is hidden (at least 3 posts, nothing real among
  // them) and that post is within two and a half screens, the feed ends right after it, before
  // you get there; the room below goes, so the page simply stops. Soft: if real posts turn up
  // below later, the end lifts again.
  function wallAhead(rule, vh, now) {
    var sel = rule.container || 'article', arts = qsa(sel), last = -1, hidden = 0;
    for (var i = 0; i < arts.length; i++) {
      if (gone(arts[i])) { if (last >= 0) hidden++; continue; }
      var r = arts[i].getBoundingClientRect();
      if (r.height < 40) continue;
      last = i;
      hidden = 0;   // count only what comes after the last real one
    }
    if (last < 0 || hidden < (rule.wallAfter || 0)) return false;
    var lr = arts[last].getBoundingClientRect();
    if (lr.top > vh * 2.5) return false;
    // a page just opened is still loading: look again once it has settled (if you're not
    // scrolling, nothing else would start a scan)
    if (now < S.freshUntil) { schedule(S.freshUntil - now + 60); return false; }
    endFeedAfter(arts[last], rule, true, 'wall: ' + hidden + ' hidden posts after post ' + last, true);
    return endPresent();
  }

  // the end right after a post (its feed row), when nothing hidden is left below it to mark the spot
  function endFeedAfter(post, rule, soft, why, waiting) {
    var sel = rule.container || 'article', block = post, host = null;
    for (var d = 0; block && block.parentElement && d < 14; d++) {
      var p = block.parentElement;
      if (p === document.body || p === document.documentElement) return;
      var items = p.querySelectorAll(sel), other = false;
      for (var i = 0; i < items.length; i++) if (!block.contains(items[i])) { other = true; break; }
      if (other) { host = p; break; }
      block = p;
    }
    if (!host) return;
    removeEnd();
    S.endBlock = block;
    S.endList = host;
    S.endRule = rule;
    S.endNote = endNotice(rule);
    S.endAfter = block;
    S.endSoft = soft !== false;
    S.endPending = !!waiting && S.endSoft;
    if (!S.endPending) host.insertBefore(S.endNote, block.nextSibling);
    startEnd(rule, why || 'after the last post', !!waiting);
  }

  // a post the rules haven't hidden ('end' marks don't count: they're the end's own)
  function ruleHidden(el) {
    for (var a = el; a && a !== document.body; a = a.parentElement) {
      var why = a.getAttribute(HIDDEN);
      if ((why && why !== 'end') || a.hasAttribute(VEIL)) return true;
      if (a === S.endList) break;
    }
    return false;
  }

  function hasRealPost(el, sel) {
    if (el.matches && el.matches(sel)) return !ruleHidden(el);
    var posts = el.querySelectorAll ? el.querySelectorAll(sel) : [];
    for (var i = 0; i < posts.length; i++) if (!ruleHidden(posts[i])) return true;
    return false;
  }

  // The app's own end follows the feed: a real post that turns up below it (Instagram loaded more
  // posts you follow) gets the end moved under it at once, in one step, instead of the end going
  // away and coming back (build 291 lifted it after a second, then put it back: it jumped about).
  // A post still loading (no picture yet, or flat) is waited for.
  function followPosts() {
    var n = S.endNote, host = S.endList;
    if (!n || !host || !host.isConnected) return;
    if (S.endPending ? !(S.endAfter && host.contains(S.endAfter)) : !(n.isConnected && host.contains(n))) return;
    var sel = (S.endRule && S.endRule.container) || 'article', posts = host.querySelectorAll(sel), target = null;
    for (var i = 0; i < posts.length; i++) {
      var p = posts[i];
      if (!belowEnd(p) || ruleHidden(p)) continue;
      var held = p.closest('[' + HIDDEN + '="end"]');
      if (held && host.contains(held)) unmark(held);
      if (p.getBoundingClientRect().height < 40 || !p.querySelector('img, video')) continue;
      target = p;
    }
    if (!target) return;
    var item = target;
    while (item.parentElement && item.parentElement !== host) item = item.parentElement;
    if (item === S.endAfter) return;
    // a final end with a real post below it goes back to waiting, off the page: Instagram may have
    // more (nothing is moved inside its list while it's loading)
    if (S.endFinal) { S.endFinal = false; noticeFinal(n, false); relaxEnd(); }
    if (n.parentNode) n.parentNode.removeChild(n);
    S.endPending = true;
    S.endAfter = item;
    S.endBlock = null;
    var ends = qsa('[' + HIDDEN + '="end"]');
    for (var e = 0; e < ends.length; e++) if (!belowEnd(ends[e])) unmark(ends[e]);
    endLog('a real post came in below: the end now follows it (' + nameOf(item) + ')');
    S.endQuietAt = Date.now();
    S.endCount = -1;
  }

  // ---- Instagram: sponsored stories are skipped (they're blank with the ad blocker anyway)
  function runStoryAds(page) {
    var rule = R().skipStoryAds;
    if (!rule || !active(rule) || !onPage(rule, page)) return;
    var now = Date.now();
    if (now - (S.adSkipAt || 0) < 900) return;
    var maxTop = rule.maxTop || 180, vw = window.innerWidth || 390, label = null;
    findTextAll(list(rule.texts), 8).some(function (el) {
      var r = el.getBoundingClientRect();
      if (r.height > 0 && r.top >= 0 && r.top < maxTop && r.left < vw * 0.7) { label = el; return true; }
      return false;
    });
    if (!label) { S.adTry = null; return; }
    S.adSkipAt = now;
    var key = location.pathname + '|' + norm((label.parentElement || label).textContent).slice(0, 60);
    if (!S.adTry || S.adTry.key !== key) S.adTry = { key: key, n: 0 };
    advanceStory(rule, S.adTry.n++);
  }

  // one way per attempt (so a story is never skipped twice): the Next button, a tap on the right
  // side as a click, as pointer events, as touches
  function advanceStory(rule, attempt) {
    var ways = ['button', 'click', 'pointer', 'touch'];
    var way = ways[attempt % ways.length];
    if (way === 'button') {
      var sels = list(rule.next);
      for (var i = 0; i < sels.length; i++) {
        var found = qsa(sels[i]);
        for (var j = 0; j < found.length; j++) if (found[j].getClientRects().length) { found[j].click(); return; }
      }
      way = 'click';
    }
    var x = (window.innerWidth || 390) * (rule.tapX || 0.9), y = (window.innerHeight || 800) * 0.5;
    var el = document.elementFromPoint(x, y);
    if (!el) return;
    var base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, screenX: x, screenY: y, view: window };
    if (way === 'click') { el.dispatchEvent(new MouseEvent('click', base)); return; }
    if (way === 'pointer') {
      try {
        var pe = Object.assign({ pointerId: 7, pointerType: 'touch', isPrimary: true }, base);
        el.dispatchEvent(new PointerEvent('pointerdown', pe));
        el.dispatchEvent(new PointerEvent('pointerup', pe));
      } catch (e) { /* no pointer events */ }
      el.dispatchEvent(new MouseEvent('mousedown', base));
      el.dispatchEvent(new MouseEvent('mouseup', base));
      return;
    }
    try {
      var t = new Touch({ identifier: 7, target: el, clientX: x, clientY: y, screenX: x, screenY: y, pageX: x, pageY: y });
      el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true, touches: [t], targetTouches: [t], changedTouches: [t] }));
      el.dispatchEvent(new TouchEvent('touchend', { bubbles: true, cancelable: true, touches: [], targetTouches: [], changedTouches: [t] }));
    } catch (e) { /* no synthetic touches */ }
  }

  // ---- Instagram: double-tap a photo or video to like it (never un-likes, like the app)
  // On a video, one tap pauses or plays it, so a double tap used to pause it and start it again on
  // the way to the like. As in Instagram's own app, a tap on a video now waits a
  // moment (`wait`, 250 ms from the finger lifting) to see whether a second one follows:
  //   no second tap: the click is handed to Instagram (dtRelease), which pauses or plays as before;
  //   a second tap:  neither click reaches Instagram; the post is liked, the video isn't touched.
  // More quick taps after a double tap do nothing. Photos are as before (no click is held there).
  // "doubleTapLike": {"wait": 250}; 0 = clicks go straight through. Since 631.
  // On Facebook since 721 ("tapLike" in its filters: builds before that would have taken
  // "doubleTapLike" for Instagram's). A tap there opens the photo or video, so photos wait too
  // ("photos": true). Its like button has no name that can be relied on: it's the first of the row
  // of three or four at the post's end (fbLike), and coloured once you've reacted (then nothing is
  // tapped: a double tap never takes a like back).
  var DT = { last: null, held: null, expect: null, burst: null, seen: null, own: false, log: [],
             holds: 0, passed: 0, liked: 0, dropped: 0, anyway: 0 };
  var DT_NEAR = 40;

  function dtNote(msg) {
    DT.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (DT.log.length > 6) DT.log.shift();
  }
  function dtNear(a, b) { return Math.abs(a.x - b.x) < DT_NEAR && Math.abs(a.y - b.y) < DT_NEAR; }
  function dtRule() { return R().doubleTapLike || R().tapLike; }
  function dtWait(rule) { return rule.wait == null ? 250 : Math.max(0, +rule.wait || 0); }

  function setupDoubleTap() {
    var start = null;
    document.addEventListener('touchstart', function (e) {
      start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
      if (!DT.held) return;
      // a second finger-down in time: wait for it to lift (a tap is over within 350 ms)
      if (start && dtNear(start, DT.held.tap)) dtArm(400);
      else dtRelease();
    }, { passive: true, capture: true });
    document.addEventListener('touchcancel', function () { start = null; DT.last = null; dtRelease(); }, { passive: true, capture: true });
    document.addEventListener('touchend', function (e) {
      var begun = start;
      start = null;
      DT.expect = null;
      try { dtTouchEnd(e, begun); } catch (err) { noteError('doubleTapLike', err); DT.last = null; dtRelease(); }
    }, { passive: true, capture: true });
    // the click that follows a tap on a video: held, or (a double tap's) dropped
    window.addEventListener('click', function (e) {
      var ex = DT.expect, now = Date.now();
      if (DT.own || !ex) return;
      if (now > ex.until) { DT.expect = null; return; }
      if (!dtNear({ x: e.clientX, y: e.clientY }, ex.tap)) return;
      // iOS gives a tap just beside a button to the button: that's no tap on the video
      if (!ex.tap.post.contains(e.target) || !mediaAt(ex.tap.post, e.target, ex.tap.x, ex.tap.y)) {
        DT.expect = null;
        DT.last = null;
        return;
      }
      if (ex.hold) {
        DT.expect = null;
        var left = ex.tap.t + ex.wait - now;
        // (a click that came late, with no second finger down: nothing left to wait for)
        if (left <= 0 && !start) { ex.tap.spent = true; return; }
        DT.held = { tap: ex.tap, target: e.target, event: e, path: location.pathname };
        DT.holds++;
        dtArm(start ? 400 : left);
      } else {
        DT.dropped++;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }, true);
    // for the diagnostics: a video that pauses or plays although its click was held or dropped
    ['pause', 'play'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        if (DT.own || !e.target || e.target.tagName !== 'VIDEO' || e.target.ended) return;
        DT.seen = { video: e.target, name: name, at: Date.now() };
        var tap = DT.burst || DT.last;
        if (tap && !tap.spent && DT.seen.at - tap.t < 600) dtAnyway(tap, tap.t);
      }, true);
    });
  }

  function dtAnyway(tap, since) {
    if (!tap.video || !DT.seen || DT.seen.video !== tap.video || DT.seen.at < since) return;
    DT.anyway++;
    dtNote('"' + DT.seen.name + '" although Instagram got no click');
    DT.seen = null;
  }

  function dtTouchEnd(e, begun) {
    var rule = dtRule(), last = DT.last, burst = DT.burst, t = e.changedTouches[0], now = Date.now();
    DT.last = null;
    DT.burst = null;
    // a tap that closed a comments/share sheet (and the next one right after) likes nothing
    if (!rule || !active(rule) || !onPage(rule, S.lastPage) || !begun || e.touches.length || e.changedTouches.length !== 1 ||
        now < CS.swallowUntil) {
      dtRelease();
      return;
    }
    var tap = { x: t.clientX, y: t.clientY, t: now, post: null, video: null, spent: false };
    var isTap = Math.abs(tap.x - begun.x) < 12 && Math.abs(tap.y - begun.y) < 12 && now - begun.t < 350;
    var target = isTap ? document.elementFromPoint(tap.x, tap.y) : null;
    if (target && target.closest && target.closest('.detox-slop-cover')) { dtRelease(); return; }   // a covered post (AI slop)
    var postEl = target && dtPost(target, rule);
    var media = postEl && !(rule.controls && target.closest(trSel(rule.controls))) && mediaAt(postEl, target, tap.x, tap.y);
    if (!media) { dtRelease(); return; }
    var wait = dtWait(rule);
    tap.post = postEl;
    tap.video = wait ? dtVideo(postEl, tap.x, tap.y) : null;
    tap.waits = !!tap.video || (!!wait && !!rule.photos);
    dtAnyway(tap, begun.t);
    // still tapping after a double tap: part of it
    if (burst && burst.post === postEl && dtNear(burst, tap) && begun.t - burst.t < wait) {
      DT.burst = tap;
      DT.expect = { tap: tap, hold: false, until: now + 500 };
      return;
    }
    var twice = last && last.post === postEl && dtNear(last, tap) &&
      (last.waits ? !last.spent && begun.t - last.t < wait : now - last.t < 350);
    if (twice) {
      if (DT.held) { clearTimeout(DT.held.timer); DT.held = null; DT.dropped++; }
      if (tap.waits || last.waits) {
        DT.burst = tap;
        DT.expect = { tap: tap, hold: false, until: now + 500 };
      }
      DT.liked++;
      likePost(postEl, media, rule);
      return;
    }
    dtRelease();   // (a first tap somewhere else, still waiting)
    DT.last = tap;
    if (tap.waits) DT.expect = { tap: tap, hold: true, wait: wait, until: now + 700 };
  }

  function dtArm(ms) {
    clearTimeout(DT.held.timer);
    DT.held.timer = setTimeout(dtRelease, ms);
  }

  // one tap after all: Instagram gets the click it would have had
  function dtRelease() {
    var h = DT.held;
    if (!h) return;
    clearTimeout(h.timer);
    DT.held = null;
    h.tap.spent = true;
    var el = h.target;
    if (!el || !el.isConnected) {   // drawn anew meanwhile: what's there now, in the same post
      el = document.elementFromPoint(h.tap.x, h.tap.y);
      if (!el || !h.tap.post.contains(el)) el = null;
    }
    if (!el || location.pathname !== h.path) { dtNote('one tap: what it was on is gone'); return; }
    DT.passed++;
    DT.own = true;
    try { el.dispatchEvent(dtClick(h.event)); } catch (err) { noteError('doubleTapLike', err); } finally { DT.own = false; }
  }

  function dtClick(e) {
    var init = { bubbles: true, cancelable: true, composed: true, view: window, detail: 1, button: 0,
      clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY };
    if (typeof PointerEvent === 'function' && e instanceof PointerEvent) {
      try {
        return new PointerEvent('click', Object.assign({ pointerId: e.pointerId, pointerType: e.pointerType, isPrimary: e.isPrimary }, init));
      } catch (err) { /* a plain click, then */ }
    }
    return new MouseEvent('click', init);
  }

  // the post a tap is on: the article; on a post's own page, which may be drawn without one, the
  // smallest box around the tap that also holds the post's like icon (never for the pictures of
  // other posts below it, which are links)
  function dtPost(target, rule) {
    var box = S.site === 'facebook' ? postOf(target) : target.closest(rule.container || 'article');
    if (box || S.lastPage !== 'post' || target.closest('a[href*="/p/"], a[href*="/reel/"]')) return box;
    for (var a = target, i = 0; a && a !== document.documentElement && i < 25; a = a.parentElement, i++) {
      if (sizedMatch(a, rule.like) || sizedMatch(a, rule.liked)) return a;
    }
    return null;
  }

  // the post's video under a point (not its neighbours in a carousel)
  function dtVideo(postEl, x, y) {
    var els = postEl.querySelectorAll('video');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width >= 120 && r.height >= 120 && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return els[i];
    }
    return null;
  }

  function dtDescribe() {
    var rule = dtRule();
    if (!rule) return 'off';
    var wait = dtWait(rule);
    return 'liked ' + DT.liked + 'x; taps on ' + (rule.photos ? 'photos and videos ' : 'videos ') + (wait ? 'wait ' + wait + ' ms' : 'not held') + ': held ' + DT.holds +
      ', passed on ' + DT.passed + ', dropped (double taps) ' + DT.dropped + ', paused or played anyway ' + DT.anyway +
      (DT.log.length ? '; latest: ' + DT.log.join(' | ') : '');
  }

  // the post's photo/video under the tap (not a button on it, such as mute or a carousel arrow;
  // the play icon in the middle of a paused video counts as the video)
  function mediaAt(postEl, target, x, y) {
    var ctl = target.closest('button, input, textarea, select, a[href], [role="button"], [role="link"]');
    if (ctl) {
      var c = ctl.getBoundingClientRect();
      if ((ctl.tagName === 'BUTTON' || ctl.tagName === 'INPUT' || c.width < 100 || c.height < 100) &&
          !dtPlayIcon(postEl, ctl, c, x, y)) return null;
    }
    var best = null, area = 0, els = postEl.querySelectorAll('img, video');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width < 120 || r.height < 120) continue;
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom && r.width * r.height > area) { best = r; area = r.width * r.height; }
    }
    return best;
  }

  // a button or icon with no words on it, right in the middle of a video
  function dtPlayIcon(postEl, ctl, c, x, y) {
    if (/^(INPUT|TEXTAREA|SELECT|A)$/.test(ctl.tagName) || !c.width) return false;
    var v = dtVideo(postEl, x, y);
    if (!v) return false;
    var r = v.getBoundingClientRect();
    if (Math.abs(c.left + c.width / 2 - r.left - r.width / 2) > r.width * 0.1 ||
        Math.abs(c.top + c.height / 2 - r.top - r.height / 2) > r.height * 0.1) return false;
    var words = ctl.textContent || '';
    qsa('title, desc', ctl).forEach(function (n) { words = words.replace(n.textContent, ''); });
    return !norm(words);
  }

  // Facebook's like button in a post: the first of the row of three or four buttons of one height,
  // side by side, that ends it (like, comment, share, send), never in a post shared inside it.
  // {btn, on: you've reacted already} or null
  function fbLike(postEl) {
    var els = postEl.querySelectorAll('button, [role="button"], [data-action-id]'), cells = [], vw = window.innerWidth || 390;
    for (var i = 0; i < els.length && i < 400; i++) {
      var el = els[i], r = el.getBoundingClientRect();
      if (r.height < 24 || r.height > 64 || r.width < 30 || r.width > vw * 0.55) continue;
      if (cells.some(function (c) { return c.el.contains(el); })) continue;   // inside one already taken
      cells.push({ el: el, r: r });
    }
    for (var j = cells.length - 1; j >= 0; j--) {   // the lowest such row
      var row = cells.filter(function (c) { return Math.abs(c.r.top - cells[j].r.top) < 6 && Math.abs(c.r.height - cells[j].r.height) < 6; });
      if (row.length < 3 || row.length > 5) continue;
      var apart = row.every(function (c, k) { return !k || c.r.left >= row[k - 1].r.right - 4 || c.r.right <= row[k - 1].r.left + 4; });
      if (!apart || row.some(function (c) { return c.el.querySelector('img') && c.r.width > 80 && c.r.height > 60; })) continue;
      var first = row[0].el;
      // the button that also takes a long press (the reactions) says so
      for (var k = 0; k < row.length; k++) if (row[k].el.hasAttribute('data-long-click-action-id')) { first = row[k].el; break; }
      return { btn: first, on: fbColoured(first) || !!first.querySelector('img') || first.getAttribute('aria-pressed') === 'true', n: row.length };
    }
    return null;
  }

  // a button drawn in a colour (Facebook's buttons are grey until you've reacted)
  function fbColoured(btn) {
    var els = [btn].concat([].slice.call(btn.querySelectorAll('*'), 0, 12));
    for (var i = 0; i < els.length; i++) {
      var own = false;
      for (var c = els[i].firstChild; c; c = c.nextSibling) if (c.nodeType === 3 && c.nodeValue.trim()) own = true;
      var m = own && /rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)/.exec(getComputedStyle(els[i]).color);
      if (m && Math.max(+m[1], +m[2], +m[3]) - Math.min(+m[1], +m[2], +m[3]) > 60) return true;
    }
    return false;
  }

  function likePost(postEl, rect, rule) {
    if (S.site === 'facebook') {
      var like = fbLike(postEl);
      if (!like) { DT.liked--; dtNote('no like button found in the post'); return; }
      heartBurst(rect);
      if (like.on) { dtNote('already liked'); return; }
      DT.own = true;
      try { like.btn.click(); } finally { DT.own = false; }
      return;
    }
    heartBurst(rect);
    if (sizedMatch(postEl, rule.liked)) return;          // already liked
    setTimeout(function () {
      if (!postEl.isConnected || sizedMatch(postEl, rule.liked)) return;   // Instagram liked it itself
      var icon = sizedMatch(postEl, rule.like);
      var btn = icon && (icon.closest('button, [role="button"]') || icon.parentElement);
      if (!btn) return;
      DT.own = true;
      try { btn.click(); } finally { DT.own = false; }
    }, 300);
  }

  // the post's own like icon (comment hearts are much smaller)
  function sizedMatch(root, sels) {
    var s = list(sels);
    for (var i = 0; i < s.length; i++) {
      var els = qsa(s[i], root);
      for (var j = 0; j < els.length; j++) {
        var r = els[j].getBoundingClientRect();
        if (r.width >= 18 && r.height >= 18) return els[j];
      }
    }
    return null;
  }

  function heartBurst(r) {
    var size = Math.max(60, Math.min(110, r.width * 0.3));
    var d = document.createElement('div');
    d.className = 'detox-heart';
    d.setAttribute('style', 'position:fixed;left:' + (r.left + r.width / 2 - size / 2) + 'px;top:' +
      (r.top + r.height / 2 - size / 2) + 'px;width:' + size + 'px;height:' + size + 'px;z-index:2147483600;pointer-events:none');
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '100%');
    svg.setAttribute('height', '100%');
    svg.style.filter = 'drop-shadow(0 2px 10px rgba(0,0,0,0.35))';
    var path = document.createElementNS(ns, 'path');
    path.setAttribute('d', S.site === 'facebook'
      ? 'M2 10.5h3.6V21H2zM7.4 10.7l4.3-7.4c1.5 0 2.4 1.2 2.1 2.7L13.200 9h6c1.300 0 2.200 1.200 1.900 2.500l-1.700 7.300c-.3 1.300-1.400 2.200-2.700 2.200H9.400c-1.100 0-2-.9-2-2z'
      : 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09' +
      'C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z');
    path.setAttribute('fill', '#fff');
    svg.appendChild(path);
    d.appendChild(svg);
    (document.body || document.documentElement).appendChild(d);
    try {
      d.animate([
        { transform: 'scale(0)', opacity: 0 },
        { transform: 'scale(1.15)', opacity: 1, offset: 0.2 },
        { transform: 'scale(0.95)', opacity: 1, offset: 0.35 },
        { transform: 'scale(1)', opacity: 1, offset: 0.7 },
        { transform: 'scale(1)', opacity: 0 }
      ], { duration: 900, easing: 'ease-out' });
    } catch (e) { /* no animation */ }
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 900);
  }

  // ---- Instagram (and Facebook's home feed since 721): a bar to move through a video
  // Instagram's web feed has no way to move through a video (a reel from someone you follow, a
  // post's video). The video in view gets a thin line along its bottom showing how far it has got.
  // Touching the bottom strip of the video and sliding along it moves through the video (the time
  // shows above the bar, the picture follows the finger); a tap jumps to that spot. The strip
  // leaves the corners free for Instagram's mute and tag buttons. The bar is the app's own element
  // on <body>, outside Instagram's feed list (a node of ours inside the list threw off Instagram's
  // layout, build 351): it scrolls with the page and is re-placed when the video moves.
  // The strip takes the whole touch from the start (touch-action none, touchstart prevented): in
  // 361 iOS took a quick sideways drag as a page pan and the bar only followed after a press and
  // hold. An up or down drag that starts there scrolls the feed by the app's hand, with a
  // fling at the end like iOS's own (deceleration 0.998 per ms).
  // Since 671 the strip also reaches VB_BELOW px below the video: the line is the video's bottom edge, and a
  // finger aimed at it lands as often just below it as just above, where the strip used to end.
  // Below the video a drag still moves through it, but a tap on something there (the comment or
  // share button's top edge) is handed to it as a click; a tap on nothing there moves the video.
  var VB = { root: null, track: null, fill: null, knob: null, label: null, grip: null, v: null, rect: null,
             touch: null, raf: 0, limits: null, limitsAt: 0, log: [], idle: null, on: false, below: -1, passed: 0,
             drags: 0, missed: 0, missedAt: 0 };
  // Build 681: the bar sits above every layer of Instagram's
  // (z-index 10 let a see-through layer of the post's sit over the strip: the line showed, the
  // finger went to Instagram), it reaches across the video's whole width but for 20 px at each
  // screen edge (iOS's back swipe and the app's dock), a tap on a button inside the strip (the
  // mute and tags buttons in the video's corners) is passed on like one below it, and a slide
  // counts as moving through the video unless it goes clearly more up or down than across. The
  // video bar's diagnostics line notes touches that land on the strip's spot but reach something
  // else, and what each touch was taken as.
  var VB_H = 30, VB_SIDE = 20, VB_BELOW = 18;

  function videoBarRule() {
    var rule = R().videoBar;
    if (!rule || !active(rule) || miniMode) return null;
    return onPage(rule, S.lastPage || pageOf(location.pathname)) ? rule : null;
  }

  function vbLog(msg) {
    VB.log.push(sgTime() + ' ' + msg);
    if (VB.log.length > 10) VB.log.shift();
  }

  function vbBuild() {
    if (!document.body) return null;
    if (!VB.root) {
      var root = document.createElement('div');
      root.id = 'detox-vbar';
      root.style.cssText = 'position:absolute;left:0;top:0;width:0;height:' + VB_H + 'px;margin:0;padding:0;z-index:2147482000;' +
        'pointer-events:none;display:none;will-change:transform';
      var track = part(root, 'position:absolute;left:0;right:0;bottom:0;height:2px;background:rgba(255,255,255,0.35);' +
        'box-shadow:0 0 2px rgba(0,0,0,0.25);transition:height 0.15s');
      var fill = part(track, 'position:absolute;left:0;top:0;bottom:0;width:0;background:#fff');
      var knob = part(track, 'position:absolute;left:0;top:50%;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;' +
        'background:#fff;box-shadow:0 0 3px rgba(0,0,0,0.4);opacity:0;transition:opacity 0.15s');
      var label = part(root, 'position:absolute;left:50%;bottom:18px;transform:translateX(-50%);padding:3px 9px;border-radius:11px;' +
        'background:rgba(0,0,0,0.6);color:#fff;font:600 13px -apple-system,system-ui,sans-serif;font-variant-numeric:tabular-nums;' +
        'white-space:nowrap;opacity:0;transition:opacity 0.15s', '');
      var grip = part(root, 'position:absolute;left:' + VB_SIDE + 'px;right:' + VB_SIDE + 'px;bottom:0;height:' + VB_H + 'px;' +
        'pointer-events:auto;touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none');
      grip.addEventListener('touchstart', vbStart, { passive: false });
      grip.addEventListener('touchmove', vbMove, { passive: false });
      grip.addEventListener('touchend', vbEnd, { passive: false });
      grip.addEventListener('touchcancel', vbCancel, { passive: false });
      VB.root = root; VB.track = track; VB.fill = fill; VB.knob = knob; VB.label = label; VB.grip = grip;
    }
    if (VB.root.parentNode !== document.body) document.body.appendChild(VB.root);
    return VB.root;
  }

  // Instagram's own bars at the top and bottom of the screen (the video bar never shows under them)
  function vbLimits() {
    var now = Date.now();
    if (VB.limits && now - VB.limitsAt < 1500) return VB.limits;
    var vh = window.innerHeight || 800, vw = window.innerWidth || 390, top = 0, bottom = vh;
    var t = fixedBarAt(vw / 2, 3), b = fixedBarAt(vw / 2, vh - 3);
    if (t) top = Math.max(top, t.bottom);
    if (b) bottom = Math.min(bottom, b.top);
    VB.limits = { top: top, bottom: bottom };
    VB.limitsAt = now;
    return VB.limits;
  }

  function topmostAt(x, y) {
    var els = [];
    try { els = document.elementsFromPoint ? document.elementsFromPoint(x, y) : [document.elementFromPoint(x, y)]; } catch (e) { return null; }
    for (var i = 0; i < els.length; i++) {
      if (els[i] && !(VB.root && VB.root.contains(els[i]))) return els[i];
    }
    return null;
  }

  function fixedBarAt(x, y) {
    for (var a = topmostAt(x, y); a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      var pos = getComputedStyle(a).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      var r = a.getBoundingClientRect();
      return r.height < (window.innerHeight || 800) * 0.4 ? r : null;   // a bar, not a layer over the whole screen
    }
    return null;
  }

  // the video most in view (one that's playing first), never one Instagram moved off to the side
  // (a carousel's other slides) or one the app hid
  function vbPick() {
    var lim = vbLimits(), vh = window.innerHeight || 800, vw = window.innerWidth || 390, best = null, score = 0;
    var vids = document.getElementsByTagName('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i], r = v.getBoundingClientRect();
      if (r.width < 200 || r.height < 150 || r.left < -2 || r.right > vw + 2) continue;
      var seen = Math.min(r.bottom, lim.bottom) - Math.max(r.top, lim.top);
      if (seen < Math.min(r.height * 0.5, vh * 0.35)) continue;
      if (v.closest('[' + HIDDEN + '],[data-detox-veil]') || slCovered(v)) continue;
      var s = seen * r.width * (v.paused ? 1 : 4);
      if (s > score) { score = s; best = v; }
    }
    return best;
  }

  // something else over the bar's spot (Instagram's tab bar or header, a sheet, a menu)
  function vbCovered(v, r) {
    var hit = topmostAt(r.left + r.width / 2, r.bottom - 4);
    if (!hit) return true;
    var box = postOf(v);
    if (!box) { box = v; for (var d = 0; d < 4 && box.parentElement; d++) box = box.parentElement; }
    return !(hit === v || box.contains(hit));
  }

  function vbSoon() {
    if (VB.raf || (!R().videoBar && !VB.root)) return;
    var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
    VB.raf = raf(function () {
      VB.raf = 0;
      try { vbPlace(); } catch (e) { noteError('videoBar', e); }
    });
  }

  function vbPlace() {
    var c = VB.touch && !VB.touch.scrolling ? VB.touch : null;   // a finger on the bar keeps it on its video
    var v = c ? c.v : (videoBarRule() && !document.hidden ? vbPick() : null);
    if (v !== VB.v) vbFollow(v);
    if (!v || !v.isConnected) { vbHide(); return; }
    var d = v.duration, r = v.getBoundingClientRect(), lim = vbLimits();
    var ok = isFinite(d) && d >= 1 && !v.webkitDisplayingFullscreen && r.width >= 200 &&
      r.bottom <= lim.bottom + 1 && r.bottom - VB_H >= lim.top;
    if (!c && (!ok || vbCovered(v, r))) { vbHide(); return; }
    var root = vbBuild();
    if (!root) return;
    root.style.display = 'block';
    root.style.width = r.width + 'px';
    // below the video, down to Instagram's bottom bar at most
    var below = c ? Math.max(VB.below, 0) : Math.max(0, Math.min(VB_BELOW, Math.floor(lim.bottom - r.bottom)));
    if (below !== VB.below) {
      VB.below = below;
      root.style.height = (VB_H + below) + 'px';
      VB.grip.style.height = (VB_H + below) + 'px';
      VB.track.style.bottom = below + 'px';
      VB.label.style.bottom = (below + 18) + 'px';
    }
    var vw = window.innerWidth || 390, gl = Math.max(0, VB_SIDE - r.left), gr = Math.max(0, r.right - (vw - VB_SIDE));
    // Facebook's sound icon in the video's corner keeps its spot: a finger there reaches it itself
    var icon = R().keepSound && R().keepSound.icon ? sndIcon(v) : null, ir = icon && icon.getBoundingClientRect();
    if (ir && ir.width && ir.width < r.width / 3 && ir.bottom > r.bottom - VB_H) {
      if (ir.left > r.left + r.width / 2) gr = Math.max(gr, r.right - ir.left + 4); else gl = Math.max(gl, ir.right - r.left + 4);
    }
    VB.grip.style.left = gl + 'px';
    VB.grip.style.right = gr + 'px';
    // where it should be on screen, whatever box it ends up placed against
    var at = root.getBoundingClientRect();
    var L = parseFloat(root.style.left) || 0, T = parseFloat(root.style.top) || 0;
    if (Math.abs(at.left - r.left) > 0.5) root.style.left = (L + r.left - at.left) + 'px';
    if (Math.abs(at.top - (r.bottom - VB_H)) > 0.5) root.style.top = (T + r.bottom - VB_H - at.top) + 'px';
    VB.rect = r;
    if (!c || !c.scrub) vbShow(v.currentTime, d);
  }

  function vbHide() {
    if (VB.root && VB.root.style.display !== 'none') VB.root.style.display = 'none';
    VB.rect = null;
  }

  function vbFollow(v) {
    if (VB.v) {
      VB.v.removeEventListener('timeupdate', vbTime);
      VB.v.removeEventListener('durationchange', vbSoon);
    }
    VB.v = v;
    if (v) {
      v.addEventListener('timeupdate', vbTime);
      v.addEventListener('durationchange', vbSoon);
    }
  }

  function vbTime() {
    if (VB.v && !(VB.touch && VB.touch.scrub)) vbShow(VB.v.currentTime, VB.v.duration);
  }

  function vbShow(t, d) {
    if (!VB.fill) return;
    var f = isFinite(d) && d > 0 ? Math.max(0, Math.min(1, t / d)) : 0;
    VB.fill.style.width = (f * 100) + '%';
    VB.knob.style.left = (f * 100) + '%';
    if (VB.on) VB.label.textContent = clock(t) + ' / ' + clock(d);
  }

  function vbActive(on) {
    clearTimeout(VB.idle);
    VB.on = on;
    if (!VB.track) return;
    VB.track.style.height = on ? '5px' : '2px';
    VB.knob.style.opacity = on ? '1' : '0';
    VB.label.style.opacity = on ? '1' : '0';
  }

  function vbIdleSoon(ms) {
    clearTimeout(VB.idle);
    VB.idle = setTimeout(function () { vbActive(false); }, ms);
  }

  function vbTimeAt(v, x) {
    var r = v.getBoundingClientRect(), d = v.duration;
    if (!isFinite(d) || d <= 0 || r.width <= 0) return v.currentTime;
    return Math.min(d - 0.1, Math.max(0, Math.min(1, (x - r.left) / r.width)) * d);
  }

  // the picture follows the finger: often where it's already loaded, now and then where it isn't
  function vbPreview(c) {
    var now = Date.now(), v = c.v, t = c.to, buffered = false;
    if (c.previewTo !== null && Math.abs(t - c.previewTo) < 0.15) return;
    try {
      for (var i = 0; i < v.buffered.length; i++) if (t >= v.buffered.start(i) && t <= v.buffered.end(i)) { buffered = true; break; }
    } catch (e) { buffered = false; }
    if (now - c.previewAt < (buffered ? 90 : 450)) return;
    c.previewAt = now;
    c.previewTo = t;
    try { if (buffered && v.fastSeek) v.fastSeek(t); else v.currentTime = t; } catch (e) { /* ignore */ }
  }

  function vbSeek(v, t) {
    var d = v.duration;
    if (!isFinite(d)) return;
    try { v.currentTime = Math.max(0, Math.min(d - 0.1, t)); } catch (e) { /* ignore */ }
  }

  function vbStart(e) {
    var v = VB.v;
    VB.touch = null;
    if (e.cancelable) e.preventDefault();   // the bar's touch, from the start: iOS never starts a pan here
    e.stopPropagation();
    if (e.touches.length !== 1 || !v || !VB.rect) {
      vbLog('touch on the strip not taken (' + (e.touches.length !== 1 ? e.touches.length + ' fingers' : !v ? 'no video' : 'not placed') + ')');
      return;
    }
    var t = e.touches[0];
    VB.touch = { v: v, x: t.clientX, y: t.clientY, t0: Date.now(), scrub: false, scrolling: false,
                 under: t.clientY > v.getBoundingClientRect().bottom,   // below the video
                 from: v.currentTime, to: v.currentTime, previewAt: 0, previewTo: null, moves: 0, trail: [] };
    vbActive(true);
    vbShow(v.currentTime, v.duration);
  }

  function vbMove(e) {
    var c = VB.touch;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
    if (!c || !e.touches.length) return;
    c.moves++;
    var t = e.touches[0], dx = t.clientX - c.x, dy = t.clientY - c.y;
    if (!c.scrub && !c.scrolling) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx) * 1.5) {
        // clearly up or down: the feed scrolls (by the app's hand: the strip keeps iOS from doing it)
        c.scrolling = true;
        c.lastY = c.y;
        vbActive(false);
        vbLog('touch ' + (Date.now() - c.t0) + ' ms: scrolls the page (' + Math.round(dx) + ', ' + Math.round(dy) + ')');
      } else if (Math.abs(dx) >= 3) {
        c.scrub = true;
      } else {
        return;
      }
    }
    if (c.scrolling) {
      vbStopFling();
      vbScrollBy(c.lastY - t.clientY);
      c.lastY = t.clientY;
      c.trail.push({ t: Date.now(), y: t.clientY });
      if (c.trail.length > 8) c.trail.shift();
      return;
    }
    c.to = vbTimeAt(c.v, t.clientX);
    vbShow(c.to, c.v.duration);
    vbPreview(c);
  }

  function vbEnd(e) {
    var c = VB.touch;
    if (e.cancelable) e.preventDefault();   // no click on whatever is under the bar
    e.stopPropagation();
    VB.touch = null;
    if (!c) return;
    var ct = e.changedTouches && e.changedTouches[0];
    if (c.scrolling) {
      vbFling(vbVelocity(c));
      vbSoon();
      return;
    }
    if (c.scrub) {
      vbSeek(c.v, c.to);
      VB.drags++;
      vbLog('drag ' + clock(c.from) + ' -> ' + clock(c.to) + ' (' + c.moves + ' moves, ' + (Date.now() - c.t0) + ' ms)');
    } else if (ct && Math.abs(ct.clientX - c.x) < 12 && Math.abs(ct.clientY - c.y) < 12 && Date.now() - c.t0 < 600) {
      if (vbPass(c.x, c.y, c.v)) { vbIdleSoon(0); vbSoon(); return; }
      var to = vbTimeAt(c.v, ct.clientX);
      vbSeek(c.v, to);
      vbShow(to, c.v.duration);
      vbLog('tap ' + clock(c.from) + ' -> ' + clock(to));
    }
    vbIdleSoon(800);
    vbSoon();
  }

  // a tap on something in the strip that takes taps (a button or link under the video, the mute or
  // tags button in its corners): it gets the click
  function vbPass(x, y, v) {
    var el = topmostAt(x, y);
    var hit = el && el.closest && el.closest('button, a, [role="button"], [role="link"]' + (S.site === 'facebook' ? ', [data-action-id]' : ''));
    if (!hit || hit.contains(v)) return false;   // nothing there, or a link around the video itself
    var hr = hit.getBoundingClientRect(), vr = v.getBoundingClientRect();
    if (hr.width > vr.width / 2 || hr.height > vr.height / 2) return false;   // a layer over the whole video: the tap is the bar's
    VB.passed++;
    vbLog('tap passed on to ' + hit.tagName.toLowerCase() + (hit.getAttribute('role') ? '[' + hit.getAttribute('role') + ']' : ''));
    try {
      el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window, detail: 1,
        button: 0, clientX: x, clientY: y }));
    } catch (err) { noteError('videoBar', err); }
    return true;
  }

  function vbCancel() {
    var c = VB.touch;
    VB.touch = null;
    if (c) vbLog('touch cancelled by the browser after ' + c.moves + ' moves' + (c.scrub ? ' (dragging)' : ''));
    if (c && c.scrub) vbSeek(c.v, c.to);   // the finger got that far: keep it
    vbIdleSoon(300);
    vbSoon();
  }

  // The feed scrolled by the app for a drag that starts on the strip, and the fling after it
  var FL = { raf: 0, acc: 0 };
  function vbScrollBy(dy) {
    FL.acc += dy;
    var step = Math.round(FL.acc);
    if (!step) return;
    FL.acc -= step;
    ownScroll('drag on the video bar', function () { window.scrollBy(0, step); });
  }

  // px per ms the page should keep moving (down the feed = positive), from the last 100 ms of the finger
  function vbVelocity(c) {
    var tr = c.trail, now = Date.now();
    if (tr.length < 2 || now - tr[tr.length - 1].t > 80) return 0;   // the finger stopped before lifting
    var first = tr[tr.length - 1];
    for (var i = tr.length - 2; i >= 0 && now - tr[i].t <= 100; i--) first = tr[i];
    var last = tr[tr.length - 1], dt = last.t - first.t;
    return dt > 0 ? (first.y - last.y) / dt : 0;
  }

  function vbFling(v) {
    vbStopFling();
    if (Math.abs(v) < 0.1) return;
    var raf = window.requestAnimationFrame || function (f) { return setTimeout(function () { f(Date.now()); }, 16); };
    var last = null;
    function step(ts) {
      FL.raf = 0;
      if (last !== null) {
        var dt = Math.min(48, Math.max(1, ts - last));
        v *= Math.pow(0.998, dt);
        if (Math.abs(v) < 0.02) return;
        var y0 = window.scrollY || 0;
        vbScrollBy(v * dt);
        if (Math.abs(v * dt) >= 1 && (window.scrollY || 0) === y0) return;   // the top or the end
      }
      last = ts;
      FL.raf = raf(step);
    }
    FL.raf = raf(step);
  }

  function vbStopFling() {
    if (!FL.raf) return;
    try { (window.cancelAnimationFrame || clearTimeout)(FL.raf); } catch (e) { /* ignore */ }
    try { clearTimeout(FL.raf); } catch (e) { /* ignore */ }
    FL.raf = 0;
    FL.acc = 0;
  }

  function vbDescribe() {
    var v = VB.v, shown = VB.root && VB.root.style.display !== 'none';
    var s = !R().videoBar ? 'off' : !videoBarRule() ? 'not on this page' : !v ? 'no video in view' :
      'on the video at ' + Math.round(v.getBoundingClientRect().top) + ', ' + clock(v.currentTime) + ' of ' +
      (isFinite(v.duration) ? clock(v.duration) : '?') + (shown ? ', shown' : ', hidden') +
      ', strip ' + VB_H + ' px over the line and ' + Math.max(VB.below, 0) + ' below it, drags ' + VB.drags + ', taps passed on ' + VB.passed +
      'x, touches on the strip\'s spot that reached something else ' + VB.missed + 'x' + vbOnTop();
    return s + (VB.log.length ? ' | ' + VB.log.join(', ') : '');
  }

  // what a finger on the middle of the strip would reach now
  function vbOnTop() {
    if (!VB.grip || !VB.root || VB.root.style.display === 'none') return '';
    var g = VB.grip.getBoundingClientRect(), el = null;
    try { el = document.elementFromPoint(g.left + g.width / 2, g.top + g.height / 2); } catch (e) { el = null; }
    return el && VB.root.contains(el) ? ', the strip is on top' : ', ON TOP OF THE STRIP: ' + (el ? sig(el) : 'nothing');
  }

  // a finger put down where the strip is that didn't reach it (something over it)
  function vbMissed(e) {
    if (!VB.grip || !VB.root || VB.root.style.display === 'none' || !e.touches || e.touches.length !== 1) return;
    var t = e.touches[0], g = VB.grip.getBoundingClientRect();
    if (t.clientX < g.left || t.clientX > g.right || t.clientY < g.top || t.clientY > g.bottom) return;
    if (e.target && VB.root.contains(e.target)) return;
    VB.missed++;
    if (Date.now() - VB.missedAt > 3000) { VB.missedAt = Date.now(); vbLog('a touch on the strip reached ' + (e.target && e.target.tagName ? sig(e.target) : 'something else')); }
  }

  function setupVideoBar() {
    window.addEventListener('touchstart', vbStopFling, { passive: true, capture: true });   // a finger anywhere stops a fling
    window.addEventListener('touchstart', vbMissed, { passive: true, capture: true });
    window.addEventListener('scroll', vbSoon, { passive: true });
    window.addEventListener('resize', function () { VB.limits = null; vbSoon(); });
    ['play', 'playing', 'pause', 'loadedmetadata'].forEach(function (name) { document.addEventListener(name, vbSoon, true); });
    // the line moves along while a video plays; with nothing playing and nothing happening there's
    // nothing to redraw (build 451: up to 441 it looked every 600 ms on the feed regardless)
    setInterval(function () {
      if (S.away || document.hidden) return;   // another site, or the app in the background
      var shown = VB.root && VB.root.style.display !== 'none';
      if (!videoBarRule()) { if (shown) vbSoon(); return; }   // left the page: it goes
      var playing = VB.v && VB.v.isConnected && !VB.v.paused;
      if (playing || Date.now() - ACT.at < 2000) vbSoon();
    }, 600);
  }

  // ---- Instagram and Facebook: sound on stays on, sound off stays off, off at each launch
  // Instagram's mobile site starts every video muted. The app notes your last choice (a video's sound turned on
  // or off within 0.8 s of a tap, on a video in view; kept in localStorage, so it lasts) and gives
  // the video playing in view the same, through Instagram's own sound button when it has one (so
  // its icon agrees and the next tap on it does what you'd expect), otherwise on the video itself.
  // Never a video the app hid. If Instagram keeps undoing it on a video, the app stops after three
  // goes on that one ("keepSound" in the filters).
  // Since 721: the choice
  // lasts as long as the app's launch. The app gives its pages the launch's name (cfg.launch: the
  // same after leaving the app and coming back, a new one once it was closed for good); a choice
  // kept under another name doesn't count, and the page starts muted. Page loads, other sites in
  // the app and time away change nothing.
  // On Facebook too since 721, with its own choice. Facebook's sound button is an icon on the video
  // (.inline-video-icon.sound, with sound-on or sound-off) inside a box that opens the video when
  // it's tapped: never clicked by the app. The video's own sound is set and the icon made to agree;
  // if a tap on the icon changes nothing (Facebook thought it was the other way round), the app does
  // what you asked. A video Facebook opens with sound because you tapped it keeps it, that one only.
  // Filters: {"icon": [...], "on": "sound-on", "off": "sound-off"}.
  var SND = { on: null, at: '', tapAt: 0, own: false, applied: 0, viaButton: 0, gaveUp: 0, timer: 0, fixed: 0, fresh: false };
  var SND_KEY = S.site === 'facebook' ? 'detox-fb-sound' : 'detox-ig-sound';
  var SND_LAUNCH = String(cfg.launch || '');
  var SND_LABEL = /audio|sound|mute|volume|אודיו|שמע|קול|השתק|מושתק/i;

  function sndRule() {
    return (S.site === 'instagram' || S.site === 'facebook') && !cfg.mini ? R().keepSound : null;
  }

  function sndLoad() {
    try {
      var v = (window.localStorage.getItem(SND_KEY) || '').split(' ');
      if (SND_LAUNCH && v[1] !== SND_LAUNCH) { SND.on = false; SND.fresh = true; return; }   // a new launch: muted
      SND.on = v[0] === '1' ? true : v[0] === '0' ? false : null;
    } catch (e) { SND.on = SND_LAUNCH ? false : null; }
  }

  function sndSave(on) {
    SND.on = on;
    SND.fresh = false;
    SND.at = sgTime();
    try { window.localStorage.setItem(SND_KEY, (on ? '1' : '0') + (SND_LAUNCH ? ' ' + SND_LAUNCH : '')); } catch (e) { /* kept for this page only */ }
  }

  // Facebook's sound icon on this video, made to say what the video really does
  function sndIcon(v) {
    var rule = sndRule(), sel = trSel(rule && rule.icon, '');
    if (!sel) return null;
    for (var box = v.parentElement, d = 0; box && d < 6 && box !== document.body; box = box.parentElement, d++) {
      var el = qsa(sel, box)[0];
      if (el) return el;
      if (box.querySelectorAll('video').length > 1) break;
    }
    return null;
  }

  function sndShow(v) {
    var rule = sndRule() || {}, el = rule.icon && sndIcon(v), on = rule.on || 'sound-on', off = rule.off || 'sound-off';
    if (!el || !el.classList || el.classList.contains(on) === el.classList.contains(off)) return;
    if (el.classList.contains(on) !== !v.muted) { el.classList.toggle(on, !v.muted); el.classList.toggle(off, v.muted); }
  }

  function sndVisible(v, min) {
    var r = v.getBoundingClientRect(), vh = window.innerHeight || 800;
    if (r.width < 120 || r.height < 120) return 0;
    var seen = Math.min(r.bottom, vh) - Math.max(r.top, 0);
    return seen >= r.height * (min || 0.5) ? seen * r.width : 0;
  }

  // the video playing that's most in view (never one the app hid)
  function sndMain() {
    var vids = document.getElementsByTagName('video'), best = null, area = 0;
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (v.paused || v.__detoxSndYours || v.closest('[' + HIDDEN + '],[data-detox-veil]')) continue;
      var a = sndVisible(v);
      if (a > area) { area = a; best = v; }
    }
    return best;
  }

  function sndLabel(el) {
    var t = (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('title') || '');
    var inner = el.querySelectorAll('[aria-label], title');
    for (var i = 0; i < inner.length && i < 6; i++) t += ' ' + (inner[i].getAttribute('aria-label') || inner[i].textContent || '');
    return t;
  }

  // Instagram's sound button for this video: the nearest one going out from the video
  function sndButton(v) {
    for (var box = v.parentElement, d = 0; box && d < 6 && box !== document.body; box = box.parentElement, d++) {
      var btns = box.querySelectorAll('button, [role="button"]');
      for (var i = 0; i < btns.length; i++) if (SND_LABEL.test(sndLabel(btns[i]))) return btns[i];
      if (box.tagName === 'ARTICLE') break;
    }
    return null;
  }

  function sndSet(v, muted) {
    v.__detoxSnd = { muted: muted, at: Date.now() };
    try { v.muted = muted; } catch (e) { /* ignore */ }
    sndShow(v);
  }

  function sndSync() {
    if (!sndRule() || SND.on === null || document.hidden || S.away) return;
    if (sndRule().icon) {   // Facebook: a video you opened with sound is the feed's again once it's out of view
      var all = document.getElementsByTagName('video');
      for (var i = 0; i < all.length; i++) if (all[i].__detoxSndYours && !sndVisible(all[i], 0.1)) all[i].__detoxSndYours = false;
    }
    var v = sndMain();
    if (!v) return;
    var want = !SND.on;   // muted or not
    if (v.muted === want) return;
    var now = Date.now(), m = v.__detoxSndTries || (v.__detoxSndTries = { n: 0, at: 0 });
    if (now - m.at < 1500) return;   // just tried: give Instagram a moment
    if (now - m.at > 15000) m.n = 0;
    if (m.n >= 3) { if (m.n === 3) { m.n++; SND.gaveUp++; } return; }
    m.n++;
    m.at = now;
    SND.applied++;
    var btn = sndRule().icon ? null : sndButton(v);   // (Facebook's icon is never clicked, see above)
    if (btn) {
      SND.viaButton++;
      v.__detoxSnd = { muted: want, at: now };
      SND.own = true;
      try { btn.click(); } catch (e) { /* ignore */ } finally { SND.own = false; }
      // a button out of step with its video (or not a sound button at all): set the video itself
      setTimeout(function () { if (v.isConnected && v.muted !== want) sndSet(v, want); }, 300);
    } else {
      sndSet(v, want);
    }
  }

  function sndSoon(ms) {
    clearTimeout(SND.timer);
    SND.timer = setTimeout(function () { try { sndSync(); } catch (e) { noteError('sound', e); } }, ms || 0);
  }

  function sndDescribe() {
    if (!R().keepSound) return 'off';
    return (SND.on === null ? 'nothing chosen yet' : (SND.on ? 'on' : 'off') +
      (SND.at ? ' (a tap at ' + SND.at + ')' : SND.fresh ? ' (muted: the app was just opened)' : ' (from before)')) +
      ', set by the app ' + SND.applied + ' times (' + SND.viaButton + ' with Instagram\'s button)' + (SND.gaveUp ? ', gave up on ' + SND.gaveUp : '') +
      (SND.fixed ? ', taps on the icon that did nothing by themselves ' + SND.fixed : '') + (SND_LAUNCH ? '' : ', no launch name from the app');
  }

  function setupKeepSound() {
    sndLoad();
    var start = null;
    // a tap: the only way your choice is read (Instagram changes the sound itself too)
    document.addEventListener('touchstart', function (e) {
      start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
    }, { passive: true, capture: true });
    // (on a sound button, wherever it is: a story's sits above the video)
    function tapped(x, y, target) {
      SND.tapAt = Date.now();
      SND.tapPath = location.pathname;
      SND.tapX = x;
      SND.tapY = y;
      var b = target && target.closest ? target.closest('button, [role="button"]') : null;
      var br = b && b.getBoundingClientRect();
      SND.tapSound = !!b && br.width <= 120 && br.height <= 120 && SND_LABEL.test(sndLabel(b));
    }
    document.addEventListener('touchend', function (e) {
      var t = e.changedTouches && e.changedTouches[0];
      if (start && t && Math.abs(t.clientX - start.x) < 12 && Math.abs(t.clientY - start.y) < 12 && Date.now() - start.t < 600) {
        tapped(t.clientX, t.clientY, e.target);
        try { iconTapped(t.clientX, t.clientY); } catch (err) { noteError('sound', err); }
      }
      start = null;
    }, { passive: true, capture: true });
    document.addEventListener('click', function (e) {
      if (!SND.own && (e.clientX || e.clientY)) tapped(e.clientX, e.clientY, e.target);
    }, true);
    function overIcon(el, x, y) {
      var r = el && el.getBoundingClientRect();
      return !!r && r.width > 0 && x >= r.left - 6 && x <= r.right + 6 && y >= r.top - 6 && y <= r.bottom + 6;
    }
    // a tap on Facebook's sound icon always does what it says: if the video's sound is the same a
    // moment later, the app changes it (nothing if the tap opened something instead)
    function iconTapped(x, y) {
      var rule = sndRule();
      if (!rule || !rule.icon) return;
      var vids = document.getElementsByTagName('video');
      for (var i = 0; i < vids.length; i++) {
        var v = vids[i];
        if (!sndVisible(v, 0.3) || !overIcon(sndIcon(v), x, y)) continue;
        var was = v.muted, path = location.pathname;
        setTimeout(function () {
          if (!v.isConnected || location.pathname !== path || v.muted !== was || !sndVisible(v, 0.3)) return;
          SND.fixed++;
          v.__detoxSndYours = false;
          sndSet(v, !was);
          sndSave(was);
        }, 350);
        return;
      }
    }
    // the tap was on this video's post (Instagram's sound button sits on the video)
    function tapOn(v) {
      if (SND.tapSound) return true;
      var box = postOf(v) || v, r = box.getBoundingClientRect();
      return SND.tapX >= r.left - 4 && SND.tapX <= r.right + 4 && SND.tapY >= r.top - 4 && SND.tapY <= r.bottom + 4;
    }
    document.addEventListener('volumechange', function (e) {
      var v = e.target;
      if (!v || v.tagName !== 'VIDEO' || !sndRule()) return;
      var mine = v.__detoxSnd;
      if (mine && Date.now() - mine.at < 1500 && v.muted === mine.muted) return;   // the app's own
      if (Date.now() - SND.tapAt > 800 || v.closest('[' + HIDDEN + '],[data-detox-veil]') || !sndVisible(v, 0.3) || !tapOn(v)) {
        sndSoon(200);   // Instagram's doing: put your choice back
        return;
      }
      // Facebook: a tap on the video (not its sound icon) opens it, with sound: that one keeps it,
      // the feed's choice stays as it is
      if (sndRule().icon && !overIcon(sndIcon(v), SND.tapX, SND.tapY)) { v.__detoxSndYours = !v.muted; return; }
      v.__detoxSndYours = false;
      if (SND.on !== !v.muted) sndSave(!v.muted);
      sndShow(v);
    }, true);
    ['play', 'playing', 'loadeddata'].forEach(function (name) {
      document.addEventListener(name, function (e) {
        var v = e.target;
        if (!v || v.tagName !== 'VIDEO') return;
        // (opened by your tap, starting with sound: the same)
        if (name === 'play' && sndRule() && sndRule().icon && !v.muted && Date.now() - SND.tapAt < 1500 && !v.__detoxSnd &&
            (SND.tapPath !== location.pathname || tapOn(v))) v.__detoxSndYours = true;
        sndSoon(60);
      }, true);
    });
    window.addEventListener('scroll', function () { sndSoon(250); }, { passive: true });
    setInterval(function () { try { sndSync(); } catch (e) { /* ignore */ } }, 1000);
  }

  // ---- Unread private messages (for the app's home screen)
  // The count is the badge on the site's messages tab: its digits, or a "2 new" style label.
  function unreadCount() {
    var rule = R().unread;
    if (!rule) return null;
    var cells = [];
    list(rule.links).forEach(function (sel) {
      var f = qsa(sel);
      for (var i = 0; i < f.length; i++) if (cells.indexOf(f[i]) < 0) cells.push(f[i]);
    });
    if (rule.tabPattern) {
      if (!S.unreadRx || S.unreadRx.src !== rule.tabPattern) {
        try { S.unreadRx = { src: rule.tabPattern, re: new RegExp(rule.tabPattern, 'i') }; } catch (e) { S.unreadRx = null; }
      }
      var bars = qsa('[data-detox-moved], [role="tablist"]');
      for (var b = 0; b < bars.length && S.unreadRx; b++) {
        var row = bars[b];
        while (row.children.length === 1) row = row.children[0];
        for (var c = 0; c < row.children.length; c++) {
          if (cells.indexOf(row.children[c]) < 0 && S.unreadRx.re.test(describe(row.children[c]))) cells.push(row.children[c]);
        }
      }
    }
    if (!cells.length) return null;
    var best = 0;
    cells.forEach(function (el) {
      var m = norm(el.textContent).match(/(\d+)\s*\+?/) ||
              (el.getAttribute('aria-label') || '').match(/(\d+)\+?\s*(new|unread|חדש)/i);
      if (m) best = Math.max(best, parseInt(m[1], 10));
    });
    return best;
  }

  function reportUnread() {
    var now = Date.now();
    if (now - (S.unreadAt || 0) < 2000) return;
    S.unreadAt = now;
    var n = unreadCount();
    if (n === null || n === S.unread) return;
    S.unread = n;
    post({ type: 'unread', count: n });
  }

  // ---- Pages built like an app
  // A fixed-height page with an inner list doing the scrolling (Instagram's messages) assumes the
  // screen ends at the safe area. The app lays such pages out inside it, so nothing hides under the
  // Dynamic Island or the home bar.
  function appLike() {
    var se = document.scrollingElement || document.documentElement;
    var vh = window.innerHeight || 800;
    if (!se || !document.body || se.scrollHeight - vh > 150) return false;
    var els = document.body.getElementsByTagName('*');
    for (var i = 0; i < els.length && i < 4000; i++) {
      var el = els[i];
      if (el.clientHeight < vh * 0.35 || el.scrollHeight < el.clientHeight + 40) continue;
      var oy = getComputedStyle(el).overflowY;
      if (oy === 'auto' || oy === 'scroll') return true;
    }
    return false;
  }

  function reportLayout(page) {
    var now = Date.now();
    if (now - (S.layoutAt || 0) < 700) return;
    S.layoutAt = now;
    var fit = page !== 'stories' && appLike();
    // Switching to the safe area happens at once (no visible jump after the screen opens) and
    // starts the page at its top. Switching back waits for the same answer twice in a row, so a
    // page in mid-change doesn't make it flicker.
    if (fit !== S.fit && (fit || fit === S.fitSeen)) {
      S.fit = fit;
      if (fit && (window.scrollY || 0) > 0) ownScroll('app-like page', function () { window.scrollTo(0, 0); });
      post({ type: 'layout', fit: fit });
    }
    S.fitSeen = fit;
  }

  // The site's own home-screen icon, for the app's chooser and dock.
  function reportIcon() {
    if (S.iconSent || !document.head) return;
    var best = null, bestSize = -1;
    var links = qsa('link[rel~="apple-touch-icon"], link[rel~="apple-touch-icon-precomposed"], link[rel~="icon"]');
    for (var i = 0; i < links.length; i++) {
      var href = links[i].href;
      if (!href || /\.svg(\?|$)/i.test(href)) continue;
      var touch = /apple-touch/.test(links[i].rel);
      var size = parseInt((links[i].getAttribute('sizes') || '').split('x')[0], 10) || (touch ? 180 : 32);
      if (touch) size += 1000;   // prefer the home-screen icon
      if (size > bestSize) { best = href; bestSize = size; }
    }
    if (!best) return;
    S.iconSent = true;
    post({ type: 'icon', href: best });
  }

  // story pages: black, like the story (the strip above it by the clock goes black too)
  function clearEdges() {
    if (S.edges === 'story') return;
    S.edges = 'story';
    post({ type: 'edges', top: 'rgb(0,0,0)', bottom: '' });
  }

  // ---- Instagram: stories from the Following feed
  // Instagram's Following feed (where the app sends Home) has no stories row. A small button at
  // its top opens the normal home page, which has one (same filters: no suggestions, it ends when
  // you're caught up); a button there goes back to the Following feed.
  function runStoriesButton(page) {
    var rule = R().storiesButton;
    var want = null;
    if (rule && active(rule) && page === 'home') {
      var search = location.search || '';
      // (Instagram may tidy the address afterwards; the feed stays the Following one)
      if (rule.followingQuery && search.indexOf(rule.followingQuery) >= 0) S.onFollowing = true;
      if (flagOn(rule.flag || 'stories')) want = 'following';
      else if (S.onFollowing) want = 'stories';
    } else {
      S.onFollowing = false;
    }
    // the stories switch lasts while you're on the home page or watching stories
    if (rule && page !== 'home' && page !== 'stories' && flagOn(rule.flag || 'stories')) setFlag(rule.flag || 'stories', false);
    var b = S.storiesBtn;
    if (!want) { if (b && b.parentNode) b.parentNode.removeChild(b); return; }
    if (!b) {
      b = S.storiesBtn = document.createElement('div');
      b.setAttribute('role', 'button');
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        var r = R().storiesButton || {};
        if (b.getAttribute('data-want') === 'stories') {
          setFlag(r.flag || 'stories', true);
          location.assign(r.storiesUrl || '/?detox=stories');
        } else {
          setFlag(r.flag || 'stories', false);
          location.assign(r.followingUrl || '/?variant=following');
        }
      }, true);
    }
    if (b.getAttribute('data-want') !== want) {
      b.setAttribute('data-want', want);
      b.textContent = want === 'stories' ? (rule.label || 'Stories') : (rule.backLabel || 'Following');
    }
    var dark = false;
    try { dark = matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { /* ignore */ }
    var bottom = storiesButtonBottom();
    var shown = (window.scrollY || 0) < 40;
    b.style.cssText = 'position:fixed;z-index:2147483100;left:50%;transform:translateX(-50%);bottom:' + bottom + 'px;' +
      'padding:7px 16px;border-radius:18px;font:600 14px -apple-system,system-ui,sans-serif;cursor:pointer;' +
      'box-shadow:0 2px 10px rgba(0,0,0,0.18);transition:opacity 0.2s;' +
      (dark ? 'background:#262626;color:#fff;' : 'background:#fff;color:#000;border:0.5px solid rgba(0,0,0,0.12);') +
      'opacity:' + (shown ? 1 : 0) + ';pointer-events:' + (shown ? 'auto' : 'none');
    if (!b.isConnected && document.body) document.body.appendChild(b);
  }

  // just above Instagram's own bottom tab bar (at the top it would cover the stories row)
  function storiesButtonBottom() {
    var vh = window.innerHeight || 800, navTop = 0;
    var els = qsa('nav, [role="navigation"], [role="tablist"], div[style*="position: fixed"]');
    for (var i = 0; i < els.length && i < 60; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.bottom >= vh - 2 && r.height > 30 && r.height < 120 && r.width > (window.innerWidth || 390) * 0.6) {
        navTop = navTop ? Math.min(navTop, r.top) : r.top;
      }
    }
    return Math.round(navTop ? vh - navTop + 14 : 100);
  }

  function scan() {
    S.timer = null;
    if (document.hidden || miniMode) return;   // rescanned on visibilitychange
    var t0 = Date.now();
    try {
      if (!S.style || !S.style.isConnected) installStyle();
      var page = setPage();
      reportIcon();
      holdEnd(page);
      try { settleVeils(); } catch (e) { noteError('settleVeils', e); }
      var steps = [runSelectors, runContainers, runBranches, runChildText, runItemsWithText, runBanners,
                   runMoveToBottom, runAfterText, runBlankEnd, runDeadEnd, runStoryAds, reportUnread, reportLayout];
      if (S.site === 'youtube') steps.push(runTopBar);
      if (page !== 'stories') steps.push(applyEdgeBars, reportEdges);
      else steps.push(clearEdges);
      if (S.site === 'instagram' && FD.ended) steps.push(fdShowEnd);   // the feed's end follows Instagram's content
      if (S.site === 'facebook') steps.push(runFeedLimit);   // after the other rules: what they hide doesn't count
      if (R().rtlText) steps.push(runRtlText);
      steps.push(runStoriesButton);
      steps.push(runSlop);   // after the other rules (build 691)
      // each step on its own: one failing never skips the rest
      steps.forEach(function (step) { try { step(page); } catch (e) { noteError(step.name || 'step', e); } });
    } catch (e) { /* never break the page */ }
    S.scanCost = Date.now() - t0;
    S.scanAt = Date.now();
  }

  // On heavy pages (Facebook keeps every screen it showed) a scan can take long; the page's own
  // changes would then keep the engine busy. The next scan waits about 8× as long as the last one
  // took (at most 3 s), so the engine stays a small share of the work.
  // A scan asked for sooner than the one already planned brings it forward (a long wait asked
  // for earlier, e.g. until a page has settled, used to hold back every scan after it).
  function schedule(delay) {
    var wait = Math.max(delay || 300, Math.min(3000, (S.scanCost || 0) * 8) - (Date.now() - (S.scanAt || 0)));
    var due = Date.now() + Math.max(delay || 0, wait);
    if (S.timer) {
      if (due >= (S.timerAt || 0) - 5) return;
      clearTimeout(S.timer);
    }
    S.timerAt = due;
    S.timer = setTimeout(scan, Math.max(0, due - Date.now()));
  }

  function changed() {
    if (redirect(location.href, true)) return;
    var onWatch = S.site === 'youtube' && /^\/watch/.test(location.pathname);
    if (onWatch) {
      var id = watchId();
      if (id && id !== S.watchId) { S.watchId = id; post({ type: 'watching', id: id }); }
    }
    if (S.site === 'youtube') { apMoved(); peTick(); }
    if (location.pathname === S.path) { schedule(); return; }
    S.path = location.pathname;
    S.pathAt = Date.now();
    if (S.site === 'instagram') ppClose(true);
    S.markers = {};
    S.markerAt = {};
    S.checks = new WeakMap();
    S.freshUntil = Date.now() + 1500;
    S.layoutAt = 0;   // check the new page's layout on the next scan
    resetBlankEnd();
    var before = S.lastPage;
    setPage();
    if (S.site === 'instagram' || (S.site === 'facebook' && R().holdPost)) backArrive(before, S.lastPage);
    if (S.site === 'youtube') syncPlayerGestures();
    if (S.site === 'youtube') nfpArrived();
    schedule();
    edgesSoon();
  }

  // Edge colours (used for the bottom strip): checked once movement settles, never per frame.
  var edgeTrail = null;
  function edgesSoon() {
    clearTimeout(edgeTrail);
    edgeTrail = setTimeout(function () { reportEdges(); applyEdgeBars(); }, 150);
  }

  // ------------------------------------------------------------ video fullscreen
  function mainVideo() {
    var vids = qsa('video'), best = null, bestArea = 0;
    for (var i = 0; i < vids.length; i++) {
      var r = vids[i].getBoundingClientRect(), area = r.width * r.height;
      if (area > 0 && !vids[i].paused) return vids[i];
      if (area > bestArea) { best = vids[i]; bestArea = area; }
    }
    return best;
  }

  // The app allows landscape only while a video is fullscreen, and turning the phone sideways then
  // just turns the picture. It used to go by the begin and end events alone, so one missed end event
  // left it thinking a video was still fullscreen: turning the phone showed the page sideways
  // instead of the video fullscreen (after listening in the background: "on", never "off"). An end event is missed, for one, when the video has left the page by
  // then: WebKit sends it to the video, and it no longer passes through the document. So while
  // fullscreen is on, WebKit is also asked every second, and on coming back to the app.
  function fsNote(text) {
    vl('fullscreen: ' + text);
    FS.log.push(new Date().toISOString().slice(11, 19) + ' ' + text);
    if (FS.log.length > 8) FS.log.shift();
  }
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsNative(v) {
    try { return !!v && !!v.webkitDisplayingFullscreen && modeOf(v) !== 'picture-in-picture'; } catch (e) { return false; }
  }
  // the video WebKit shows fullscreen, also when it's no longer in the page
  function fsVideo() {
    var vids = qsa('video');
    for (var i = 0; i < vids.length; i++) { if (fsNative(vids[i])) return vids[i]; }
    return fsNative(FS.video) ? FS.video : null;
  }
  function fsShowing() { return !!(fsElement() || fsVideo()); }
  function fsTell(on, why) {
    if (on !== FS.on) fsNote((on ? 'on' : 'off') + ' (' + why + ')');
    FS.on = on;
    clearInterval(FS.timer);
    if (on) {
      FS.at = Date.now();
      FS.tries = 0;
      FS.timer = setInterval(function () { fsCheck('no end event'); }, 1000);
    } else {
      FS.video = null;
    }
    post({ type: 'fullscreen', on: on });
  }
  // Is it still on? Tells the app if it isn't. (If this WebKit never said a video was fullscreen
  // while one was, its answer means nothing and the events are all there is.)
  function fsCheck(why) {
    if (!FS.on) return false;
    if (fsShowing()) { FS.seen = true; return true; }
    if (!FS.seen) return true;
    fsTell(false, why);
    refitSoon();
    return false;
  }
  // WebKit still counts the video as fullscreen, but nothing covers the page: make it let go, or
  // the next "go fullscreen" does nothing (WebKit ignores it for a video that "is" fullscreen).
  function fsLetGo(why) {
    var v = fsVideo();
    FS.resetAt = Date.now();
    if (v) { try { v.webkitExitFullscreen(); } catch (e) { /* ignore */ } }
    if (FS.on) fsTell(false, why);
    refitSoon();
  }
  // Right after leaving, WebKit refuses to go fullscreen until it has finished leaving: if it
  // hasn't opened in a moment, the app asks again (three times at most; a page can't by itself,
  // WebKit wants a tap or the app behind it).
  function fsExpect(tap) {
    var asked = Date.now();
    clearTimeout(FS.wait);
    FS.wait = setTimeout(function () {
      if (FS.on || FS.at >= asked) return;
      if (FS.tries >= 3) { fsNote('did not open'); return; }
      FS.tries++;
      fsNote('did not open yet, trying again');
      post({ type: 'fullscreenAgain', tap: !!tap });
    }, 600);
  }

  function enterFullscreen(tap) {
    if (fsCheck('seen on turning sideways')) return 'already';
    var v = mainVideo();
    if (!v || v.readyState < 1) return 'no video';
    if (fsNative(v)) fsLetGo('left over');
    try {
      if (v.webkitEnterFullscreen) {
        fsExpect(tap);
        FS.own = true;
        try { v.webkitEnterFullscreen(); } finally { FS.own = false; }
        return 'native';
      }
      if (v.requestFullscreen) { v.requestFullscreen(); return 'element'; }
    } catch (e) { return 'error: ' + e; }
    return 'unsupported';
  }

  function exitFullscreen() {
    var v = fsVideo() || mainVideo();
    try { if (v && v.webkitDisplayingFullscreen && v.webkitExitFullscreen) { v.webkitExitFullscreen(); return 'native'; } } catch (e) { /* */ }
    try { if (document.fullscreenElement && document.exitFullscreen) { document.exitFullscreen(); return 'element'; } } catch (e) { /* */ }
    try { if (document.webkitFullscreenElement && document.webkitExitFullscreen) { document.webkitExitFullscreen(); return 'element'; } } catch (e) { /* */ }
    fsCheck('nothing to leave');
    return 'none';
  }

  function setupFullscreen() {
    document.addEventListener('webkitbeginfullscreen', function (e) {
      var v = e.target;
      FS.video = v && v.tagName === 'VIDEO' ? v : null;
      if (fsShowing()) FS.seen = true;
      fsTell(true, 'opened');
      if (FS.video && !v.__detoxFsEnd) {
        // the end event of a video that has left the page doesn't reach the document
        v.__detoxFsEnd = true;
        v.addEventListener('webkitendfullscreen', function () { if (!v.isConnected && FS.on && !fsShowing()) fsTell(false, 'closed, the video had left the page'); });
      }
    }, true);
    document.addEventListener('webkitendfullscreen', function () { fsTell(false, 'closed'); }, true);
    ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (name) {
      document.addEventListener(name, function () {
        var on = fsShowing();
        if (on) FS.seen = true;
        fsTell(on, name);
      }, true);
    });
    // A finger on the page while a video is said to cover the whole screen: it doesn't (iOS shows a
    // fullscreen video in a window of its own, over the page). Not for element fullscreen, which is
    // the page itself.
    window.addEventListener('touchstart', function () {
      if (!FS.on || fsElement() || Date.now() - FS.at < 2000) return;
      if (fsCheck('the page was touched')) fsLetGo('the page was touched, nothing covers it');
    }, { passive: true, capture: true });
    // That finger may well be on YouTube's own fullscreen button.
    try {
      var VP = HTMLVideoElement.prototype, enter = VP.webkitEnterFullscreen;
      if (S.site === 'youtube' && typeof enter === 'function') {
        VP.webkitEnterFullscreen = function () {
          if (FS.own || !FS.resetAt || Date.now() - FS.resetAt > 3000) return enter.apply(this, arguments);
          FS.tries = 0;
          fsExpect(true);
          try { return enter.apply(this, arguments); } catch (e) { /* not done leaving: asked again in a moment */ }
        };
      }
    } catch (e) { noteError('fullscreen', e); }
  }
  function fsDescribe() {
    var v = fsVideo();
    return 'told the app ' + (FS.on ? 'on' : 'off') + ', WebKit says ' + (fsElement() ? 'on (element)' : v ? 'on' + (v.isConnected ? '' : ' (a video no longer in the page)') : 'off') +
      (FS.on && !FS.seen ? ' (never said on)' : '') + (FS.log.length ? '; latest: ' + FS.log.join(' | ') : '');
  }

  // ------------------------------------------------------------ debug outline
  function sig(el) {
    var s = el.tagName.toLowerCase();
    if (el.id) s += '#' + el.id;
    var cls = (el.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean);
    if (cls.length) s += '.' + cls.slice(0, 4).join('.') + (cls.length > 4 ? '…' : '');
    ['href', 'role', 'aria-label', 'data-detox-hidden'].forEach(function (a) {
      var v = el.getAttribute(a);
      if (v != null) s += ' [' + a + '=' + String(v).slice(0, 40) + ']';
    });
    return s;
  }

  function ownText(el) {
    var t = '';
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) t += c.nodeValue;
    t = norm(t);
    return t ? ' "' + t.slice(0, 24) + (t.length > 24 ? '…' : '') + '"' : '';
  }

  // position and data-* details for the focus sections of the outline
  function boxInfo(el) {
    var r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    var data = [];
    for (var a = 0; a < el.attributes.length; a++) {
      var n = el.attributes[a].name, v = el.attributes[a].value;
      if (/^data-/.test(n) && !/^data-detox-(edge)/.test(n)) data.push(n + (v && v.length < 24 ? '=' + v : ''));
    }
    return ' {' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) +
      (cs.position !== 'static' ? ' ' + cs.position : '') + (cs.display === 'none' ? ' display:none' : '') +
      (data.length ? ' ' + data.join(' ') : '') + '}';
  }

  // what decides whether a fixed bar can sit at the bottom: each ancestor's position/transform
  function chainInfo(el) {
    var out = [];
    for (var a = el.parentElement, d = 0; a && a !== document.documentElement && d < 14; a = a.parentElement, d++) {
      var cs = getComputedStyle(a), bits = [];
      if (cs.position !== 'static') bits.push(cs.position);
      if (cs.transform !== 'none') bits.push('transform:' + cs.transform);
      if (cs.willChange && cs.willChange !== 'auto') bits.push('will-change:' + cs.willChange);
      if (cs.contain && cs.contain !== 'none') bits.push('contain:' + cs.contain);
      if (cs.filter && cs.filter !== 'none') bits.push('filter');
      if (cs.display === 'none') bits.push('display:none');
      if (cs.visibility === 'hidden') bits.push('hidden');
      var r = a.getBoundingClientRect();
      out.push('   ^ ' + sig(a).slice(0, 60) + ' {' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) + (bits.length ? ' ' + bits.join(' ') : '') + '}');
    }
    return out;
  }

  function focusSections(lines) {
    var bars = qsa('[data-detox-moved], [data-detox-nomove]');
    for (var b = 0; b < bars.length && b < 3; b++) {
      lines.push('== moved bar ' + b + (bars[b].hasAttribute('data-detox-nomove') ? ' (could not pin, try ' + bars[b].getAttribute('data-detox-nomove') + ')' : ''));
      (function dump(el, depth) {
        if (depth > 6 || lines.length > 260) return;
        lines.push(new Array(depth + 2).join(' ') + sig(el) + ownText(el) + boxInfo(el));
        for (var c = 0; c < el.children.length; c++) dump(el.children[c], depth + 1);
      })(bars[b], 0);
    }
    // every visible tab bar, moved or not, with its ancestors (Facebook's other screens)
    var lists = qsa('[role="tablist"]'), n = 0;
    for (var t = 0; t < lists.length && n < 4; t++) {
      if (!lists[t].getClientRects().length) continue;
      n++;
      var tabs = qsa('[role="tab"]', lists[t]);
      lines.push('== visible tab bar ' + n + ': ' + sig(lists[t]) + boxInfo(lists[t]) + ' tabs=' + tabs.length);
      for (var k = 0; k < tabs.length && k < 8; k++) lines.push('   tab ' + sig(tabs[k]).slice(0, 90) + boxInfo(tabs[k]));
      lines.push.apply(lines, chainInfo(lists[t]));
    }
    // the app's own bottom bar for a tabs + header block, and what sits on top of it, if anything
    var tb = document.getElementById('detox-tabbar');
    if (tb || S.proxyOff) {
      var line = '== app tab bar: ' + (tb ? tb.children.length + ' tabs' + boxInfo(tb) : 'none') + (S.proxyOff ? ' (off: taps did not reach the site)' : '');
      if (tb && tb.firstElementChild) {
        var tr = tb.firstElementChild.getBoundingClientRect();
        var hit = document.elementFromPoint ? document.elementFromPoint(tr.left + tr.width / 2, tr.top + tr.height / 2) : null;
        line += ' | at its first tab: ' + (hit ? (tb.contains(hit) ? 'the bar' : sig(hit).slice(0, 80)) : 'nothing');
      }
      lines.push(line);
      for (var sl = tb ? tb.firstElementChild : null, si = 0; sl && si < 2; sl = sl.nextElementSibling, si++) {
        var real = sl.__detoxReal;
        lines.push('   real tab ' + si + ': ' + (real ? (real.getAttribute('style') || '(no style)').slice(0, 160) + ' | ' +
          (real.__detoxPinCSS || []).slice(0, 3).map(function (pv) { return pv[0] + ':' + pv[1]; }).join(' ') : 'gone'));
        (function dumpCopy(el, depth) {
          if (depth > 4) return;
          lines.push('   ' + new Array(depth + 1).join(' ') + sig(el).slice(0, 60) + boxInfo(el));
          for (var cc = 0; cc < el.children.length && cc < 4; cc++) dumpCopy(el.children[cc], depth + 1);
        })(sl, 0);
      }
    }
    var texts = [];
    list(R().hideItemsWithText).forEach(function (r) { texts = texts.concat(list(r.texts)); });
    if (!document.body || !texts.length) return;
    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT), n, found = 0;
    while ((n = w.nextNode()) && found < 3) {
      if (!n.nodeValue || texts.indexOf(norm(n.nodeValue)) < 0 || !n.parentElement) continue;
      found++;
      lines.push('== text "' + norm(n.nodeValue) + '" and its ancestors');
      for (var el = n.parentElement, d = 0; el && el !== document.body && d < 16; el = el.parentElement, d++) {
        lines.push('  ' + sig(el) + ' kids=' + el.children.length + boxInfo(el));
      }
    }
  }

  function outline(maxLines) {
    maxLines = maxLines || 900;
    var lines = ['detox outline | ' + S.site + ' | ' + location.pathname + ' | page=' + pageOf(location.pathname) +
                 ' | rules v' + (S.rules.version || '?')];
    try { focusSections(lines); } catch (e) { lines.push('focus error ' + e); }
    lines.push('== page');
    function walk(el, depth) {
      if (lines.length >= maxLines) return;
      var tag = el.tagName.toLowerCase();
      if (['script', 'style', 'noscript', 'link', 'meta', 'template'].indexOf(tag) >= 0) return;
      var pad = new Array(depth + 1).join(' ');
      // screens the site keeps hidden (Facebook keeps every earlier screen) take one line
      if (depth > 0 && !el.getClientRects().length && getComputedStyle(el).display !== 'contents') {
        lines.push(pad + sig(el) + ' (hidden, ' + el.getElementsByTagName('*').length + ' inside)');
        return;
      }
      lines.push(pad + sig(el) + ownText(el));
      if (tag === 'svg' || depth > 45) return;
      var kids = el.children;
      var i = 0;
      while (i < kids.length) {
        var s0 = sig(kids[i]);
        var j = i + 1;
        while (j < kids.length && sig(kids[j]) === s0) j++;
        var run = j - i;
        for (var k = i; k < Math.min(j, i + 2); k++) walk(kids[k], depth + 1);
        if (run > 2) lines.push(pad + ' … ' + (run - 2) + ' more like the above');
        i = j;
      }
    }
    if (document.body) walk(document.body, 0);
    if (lines.length >= maxLines) lines.push('[truncated]');
    return lines.join('\n');
  }

  function sameVideo(href, id) {
    try {
      var u = new URL(href, location.href);
      return /^\/watch/.test(u.pathname) && u.searchParams.get('v') === id;
    } catch (e) { return false; }
  }

  // ------------------------------------------------------------ YouTube: translate comments
  // YouTube's app has "Translate to English" under comments in other languages; its mobile site
  // doesn't. The app adds it, the way other apps built on YouTube's mobile site do:
  // the page hands the comments' text to the app, which tells which are in a language other than
  // English or Hebrew (Apple's language recognizer, on the phone); only those get the button. A
  // tap asks the app for the translation (Apple's on-device translation when that language is
  // downloaded on the phone, else Google Translate) and shows it in place of the comment's text;
  // "See original" puts YouTube's own text back. The text sits inside YouTube's button that opens
  // the replies, so a tap on the app's button is kept from YouTube: it's handled first, at the
  // window, and goes no further. Written with textContent only (YouTube enforces Trusted Types).
  // ("commentTranslate" in the filters: {comments, text, label, original, busy, failed}; absent = off)
  var TR_COMMENTS = 'ytm-comment-renderer, ytm-comment-view-model';
  var TR_TEXT = '.YtmCommentRendererText, .comment-text, #content-text';
  var TR = { n: 0, items: {}, timer: 0, sent: 0, offered: 0, done: 0, failed: 0, touch: null, toggledAt: 0 };

  function trRule() {
    var r = R().commentTranslate;
    return S.site === 'youtube' && !cfg.mini && r ? r : null;
  }

  // a selector list from the filters (one selector per string), or the built-in one
  function trSel(x, fallback) {
    return Array.isArray(x) && x.length ? x.join(', ') : (typeof x === 'string' && x ? x : fallback);
  }

  function trLabels(rule) {
    return {
      idle: rule.label || 'Translate to English',
      shown: rule.original || 'See original',
      busy: rule.busy || 'Translating…',
      failed: rule.failed || 'Couldn’t translate · Try again'
    };
  }

  function trSoon() {
    if (TR.timer || !trRule()) return;
    TR.timer = setTimeout(function () {
      TR.timer = 0;
      try { trScan(); } catch (e) { noteError('translate', e); }
    }, 400);
  }

  function trRaw(el) { return String(el.innerText || el.textContent || '').trim(); }

  function trForget(it) {
    clearTimeout(it.busyTimer);
    if (it.btn) it.btn.remove();
    if (it.el.getAttribute('data-detox-tr') === it.id) it.el.removeAttribute('data-detox-tr');
    delete TR.items[it.id];
  }

  function trScan() {
    var rule = trRule();
    if (!rule) return;
    var comments = trSel(rule.comments, TR_COMMENTS), textSel = trSel(rule.text, TR_TEXT);
    Object.keys(TR.items).forEach(function (id) {
      var it = TR.items[id];
      if (!it.el.isConnected) { trForget(it); return; }
      // YouTube redrew the comment's insides: the button goes back under the text
      if (it.btn && !it.btn.isConnected) it.el.insertAdjacentElement('afterend', it.btn);
    });
    if (!document.querySelector(comments)) return;
    var els = qsa(textSel), batch = [], more = false;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el.closest(comments) || el.closest('.detox-tr')) continue;
      var up = el.parentElement && el.parentElement.closest(textSel);
      if (up && up.closest(comments) === el.closest(comments)) continue;   // inside another match: the outer one counts
      var raw = trRaw(el), text = norm(raw), id = el.getAttribute('data-detox-tr'), it = id && TR.items[id];
      if (it) {
        if (text === it.text || text === it.shownText) continue;
        trForget(it);   // YouTube reused this element for another comment
      }
      if (text.length < 2) continue;
      if (batch.length >= 40) { more = true; break; }
      id = String(++TR.n);
      el.setAttribute('data-detox-tr', id);
      TR.items[id] = { id: id, el: el, raw: raw, text: text, shownText: null, state: 'new', btn: null, orig: null, lang: '' };
      batch.push({ id: id, text: raw.slice(0, 600) });
    }
    if (batch.length) {
      TR.sent += batch.length;
      post({ type: 'commentLangs', items: batch });
    }
    if (more) trSoon();
  }

  function trLabel(it) {
    var rule = trRule();
    if (!it.btn || !rule) return;
    var labels = trLabels(rule), want = labels[it.state] || labels.idle;
    if (it.btn.textContent !== want) it.btn.textContent = want;
    it.btn.setAttribute('data-state', it.state);
  }

  // the app's answer: for each comment, the language to translate from ('' = no button)
  function trOffer(map) {
    var rule = trRule();
    if (!rule || !map) return 'off';
    Object.keys(map).forEach(function (id) {
      var it = TR.items[id];
      if (!it || !it.el.isConnected || it.btn) return;
      if (!map[id]) { it.state = 'native'; return; }
      it.lang = String(map[id]);
      it.state = 'idle';
      var b = document.createElement('span');
      b.className = 'detox-tr';
      b.setAttribute('role', 'button');
      b.setAttribute('data-detox-tr-for', id);
      it.btn = b;
      trLabel(it);
      it.el.insertAdjacentElement('afterend', b);
      TR.offered++;
    });
    return 'ok';
  }

  function trShow(it) {
    if (!it.orig) it.orig = Array.prototype.map.call(it.el.childNodes, function (n) { return n.cloneNode(true); });
    it.el.textContent = it.translated;
    it.shownText = norm(it.translated);
    it.state = 'shown';
    trLabel(it);
  }

  function trRestore(it) {
    if (it.orig) {
      var nodes = it.orig;
      it.orig = null;
      while (it.el.firstChild) it.el.removeChild(it.el.firstChild);
      nodes.forEach(function (n) { it.el.appendChild(n); });
    }
    it.state = 'idle';
    trLabel(it);
  }

  function trToggle(it) {
    if (!it || !trRule() || it.state === 'busy') return;
    if (it.state === 'shown') { trRestore(it); return; }
    if (it.translated) { trShow(it); return; }
    it.state = 'busy';
    trLabel(it);
    post({ type: 'translateComment', id: it.id, text: it.raw.slice(0, 5000), lang: it.lang || '' });
    clearTimeout(it.busyTimer);
    // no answer at all: a tap can try again
    it.busyTimer = setTimeout(function () { if (it.state === 'busy') { it.state = 'failed'; trLabel(it); } }, 20000);
  }

  function trDone(id, text) {
    var it = TR.items[id];
    if (!it) return 'gone';
    clearTimeout(it.busyTimer);
    if (!text) {
      it.state = 'failed';
      TR.failed++;
      trLabel(it);
      return 'failed';
    }
    it.translated = String(text);
    TR.done++;
    if (it.el.isConnected) trShow(it);
    return 'ok';
  }

  function trButtonOf(e) {
    var t = e.target;
    if (t && t.nodeType !== 1) t = t.parentElement;
    return t && t.closest ? t.closest('.detox-tr') : null;
  }

  function trItemOf(b) { return b ? TR.items[b.getAttribute('data-detox-tr-for')] : null; }

  function setupCommentTranslate() {
    if (TR.setup || !trRule()) return;
    TR.setup = true;
    var st = document.createElement('style');
    st.id = 'detox-tr-style';
    st.textContent = '.detox-tr{display:block;width:fit-content;margin:6px 0 2px;padding:2px 0;font-size:12px;line-height:16px;' +
      'font-weight:500;color:inherit;opacity:.62;-webkit-user-select:none;user-select:none;cursor:pointer}' +
      '.detox-tr[data-state="busy"]{opacity:.42}';
    (document.head || document.documentElement).appendChild(st);
    // Taps on the app's button: YouTube never sees them (its button around the text would open
    // the replies). The finger can still scroll the comments from there (nothing is prevented
    // until it lifts).
    window.addEventListener('touchstart', function (e) {
      var b = trButtonOf(e), t = e.touches && e.touches[0];
      TR.touch = b && t && e.touches.length === 1 ? { b: b, x: t.clientX, y: t.clientY, at: Date.now() } : null;
      if (b) e.stopImmediatePropagation();
    }, { capture: true, passive: true });
    window.addEventListener('touchend', function (e) {
      var start = TR.touch, b = trButtonOf(e);
      TR.touch = null;
      if (!b && !start) return;
      e.stopImmediatePropagation();
      if (e.cancelable) e.preventDefault();   // no click after it
      var c = e.changedTouches && e.changedTouches[0];
      if (start && c && Math.abs(c.clientX - start.x) < 10 && Math.abs(c.clientY - start.y) < 10 && Date.now() - start.at < 800) {
        TR.toggledAt = Date.now();
        trToggle(trItemOf(start.b));
      }
    }, { capture: true, passive: false });
    window.addEventListener('touchcancel', function () { TR.touch = null; }, { capture: true, passive: true });
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click'].forEach(function (name) {
      window.addEventListener(name, function (e) {
        var b = trButtonOf(e);
        if (!b) return;
        e.stopImmediatePropagation();
        if (name !== 'click') return;
        e.preventDefault();
        // a click with no touch before it (VoiceOver, a keyboard)
        if (Date.now() - TR.toggledAt > 700) { TR.toggledAt = Date.now(); trToggle(trItemOf(b)); }
      }, true);
    });
    trSoon();
  }

  function trDescribe() {
    var rule = trRule();
    if (!rule) return 'off';
    var comments = qsa(trSel(rule.comments, TR_COMMENTS)).length, texts = qsa(trSel(rule.text, TR_TEXT)).length;
    return 'on, ' + comments + ' comments and ' + texts + ' comment texts on the page now; sent ' + TR.sent + ' to the app, ' +
      TR.offered + ' got the button, translated ' + TR.done + ', failed ' + TR.failed;
  }

  // ------------------------------------------------------------ Hebrew and Arabic text on the right
  // The sites' mobile pages lay a caption, comment or bio out left to right whatever its language:
  // Instagram's texts are inline <span dir="auto"> in a left-to-right block, so Hebrew read right
  // to left but sat on the left. A text holding Hebrew or Arabic
  // gets `unicode-bidi: plaintext` with `text-align: start` on the block it lines up in: each line
  // (paragraph) takes its direction from its first letter and lines up on that side, as in the
  // apps; a line that starts in English stays on the left.
  // - An inline text alone on its lines becomes a block of its own (`block`).
  // - A Hebrew text after a name on its first line (Instagram's caption: the username's
  //   inline-block, then the text, in a box that shrinks to fit): the name floats left
  //   (`rtlname`), the box goes right to left (`rtlcap`); see rtlMark.
  // - An inline text sharing a line otherwise ("… more" after a cut caption) has its isolation
  //   dropped (`inline`) and its block gets the rule (`data-detox-rtlbox`).
  // - A box that shrinks to fit the text (inline-block) is made as wide as its block (`rtlwide`).
  // - Loose English text before it in its block (not in an element of its own): left as it is.
  // - A text that's already a block gets the rule itself (`box`); stretched to the width when its
  //   flex parent would shrink it to its words.
  // A block centred or right-aligned by the site keeps its alignment (`-keep`): only the direction
  // of its lines changes. Filters: "rtlText": {"selectors": [...]} per site; absent = off.
  var RTL_CHAR = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/;
  var LTR_CHAR = /[A-Za-zÀ-ʯͰ-ϿЀ-ԯ]/;
  var RTL = { seen: new WeakMap(), cost: 0, last: [] };

  function runRtlText() {
    var rule = R().rtlText;
    if (!rule || !active(rule)) return;
    var sel = list(rule.selectors).join(',');
    if (!sel) return;
    var t0 = Date.now(), els = qsa(sel);
    for (var i = 0; i < els.length; i++) {
      var el = els[i], text = el.textContent || '';
      if (RTL.seen.get(el) === text.length) continue;
      var done = true;
      try { done = rtlMark(el, text); } catch (e) { noteError('rtlText', e); }
      if (done) RTL.seen.set(el, text.length);   // not drawn yet: looked at again on the next scan
    }
    RTL.cost = Date.now() - t0;
  }

  function rtlNote(el, how) {
    RTL.last.push(how + ' ' + el.tagName.toLowerCase() + ' "' + norm(el.textContent).slice(0, 24) + '"');
    if (RTL.last.length > 4) RTL.last.shift();
  }

  // true: decided (or nothing to do); false: try again later
  function rtlMark(el, text) {
    if (el.closest('input, textarea, [contenteditable], [id^="detox-"], .detox-notice')) return true;
    var cur = el.getAttribute('data-detox-rtl');
    if (!RTL_CHAR.test(text)) {
      if (cur !== null) el.removeAttribute('data-detox-rtl');   // reused for other text
      return true;
    }
    if (cur !== null) return true;   // decided once: a block stays a block
    var cs = getComputedStyle(el);
    if (cs.display === 'none') return false;
    if (cs.display === 'inline') {
      var c = el.parentElement;
      while (c && c !== document.body && /^(inline|contents)$/.test(getComputedStyle(c).display)) c = c.parentElement;
      if (!c || c === document.body) return true;
      var around = rtlAround(el, c), cAligns = rtlAligns(getComputedStyle(c));
      if (!around) return false;
      // English text loose in its block before it (not in an element of its own): left as it is
      if (!rtlLead(c, el)) return true;
      if (!around.before && !around.after) {
        // alone on its lines: a block of its own, lined up as its block was (inline text has its
        // block's alignment)
        el.setAttribute('data-detox-rtl', cAligns ? 'block' : 'block-keep');
        rtlLead(el, null);
        rtlFill(el);
        rtlWiden(c);
        rtlNote(el, 'own line');
        return true;
      }
      var names = around.before && cAligns && rtlStartsRtl(el) ? rtlNames(el, c) : [];
      if (names.length) {
        // Instagram's caption: [username (inline-block)] [text] in a box that shrinks to fit.
        // The name keeps the left (floated, left to right inside); the
        // box becomes as wide as its block and right to left (direction: rtl, not only the line's
        // direction: WebKit kept a left float's room on the wrong side of a right-to-left line in
        // a left-to-right box: 511's first line stopped a name's width short of the right, and the
        // cut caption's text ran over the name); each paragraph still takes its own direction.
        names.forEach(function (n) { n.setAttribute('data-detox-rtlname', ''); });
        rtlLead(el, null);   // an @mention starting it: set apart
        el.setAttribute('data-detox-rtl', 'inline');
        if (!c.hasAttribute('data-detox-rtlcap')) c.setAttribute('data-detox-rtlcap', '1');
        rtlWiden(c);
        rtlNote(el, 'beside a name');
        return true;
      }
      // shares a line otherwise ("… more" after a cut caption, or English starting the text after
      // a name): its block's lines decide, each by its own first letter
      el.setAttribute('data-detox-rtl', 'inline');
      if (!c.hasAttribute('data-detox-rtlbox')) c.setAttribute('data-detox-rtlbox', cAligns ? '1' : 'keep');
      rtlWiden(c);
      rtlNote(el, 'shared line');
      return true;
    }
    if (/flex|grid|table(?!-cell)/.test(cs.display)) return true;   // its text sits in boxes of its own
    el.setAttribute('data-detox-rtl', rtlAligns(cs) ? 'box' : 'box-keep');
    rtlLead(el, null);
    rtlFill(el);
    rtlNote(el, 'block');
    return true;
  }

  // The first line's direction comes from its first letter, skipping anything set apart.
  // - box is the text itself (el null): English in an element of its own at its start (an
  //   @mention, a name inside the text) gets `data-detox-rtliso` (unicode-bidi: isolate): it stays
  //   as it reads, at the start of the right-to-left line, and the Hebrew after it decides.
  // - box is the text's block (el the text): only a check; false when loose English text (not in
  //   an element of its own, e.g. "by someone") comes before el in its block: then its line is
  //   left as it is. English in elements of their own before it (the username) is fine.
  var STRONG_CHAR = /[A-Za-zÀ-ʯͰ-ϿЀ-ԯ֐-ࣿיִ-﷿ﹰ-ﻼ]/;
  function rtlLead(box, el) {
    var texts = [], w = document.createTreeWalker(box, 4 /* NodeFilter.SHOW_TEXT */, null), t;
    while ((t = w.nextNode()) && texts.length < 60) texts.push(t);
    var found = [];
    for (var i = 0; i < texts.length; i++) {
      t = texts[i];
      if (found.some(function (x) { return x.contains(t); })) continue;
      var m = STRONG_CHAR.exec(t.nodeValue || '');
      if (!m) continue;
      if (RTL_CHAR.test(m[0])) break;                     // the line starts in Hebrew
      if (el && el.contains(t)) break;                     // the text itself starts in English: its own choice
      // English first: the outermost inline element around it with no Hebrew in it (and not
      // holding the text)
      var iso = null;
      for (var a = t.parentNode; a && a !== box; a = a.parentNode) {
        if (el && a.contains(el)) break;
        if (getComputedStyle(a).display.indexOf('inline') === 0 && !RTL_CHAR.test(a.textContent || '')) iso = a;
      }
      if (!iso) {
        if (!el) break;                                    // loose English starting the text itself: its own choice
        return false;                                      // loose English before the text in its block
      }
      found.push(iso);
    }
    if (!el) found.forEach(function (x) { x.setAttribute('data-detox-rtliso', ''); });
    return true;
  }

  // the text's first letter is Hebrew/Arabic, not counting English in elements of their own at its
  // start (an @mention: set apart by rtlLead, so the Hebrew after it decides)
  function rtlStartsRtl(el) {
    var w = document.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */, null), t, n = 0;
    while ((t = w.nextNode()) && n++ < 60) {
      var m = STRONG_CHAR.exec(t.nodeValue || '');
      if (!m) continue;
      if (RTL_CHAR.test(m[0])) return true;
      var own = false;
      for (var a = t.parentNode; a && a !== el; a = a.parentNode) {
        if (getComputedStyle(a).display.indexOf('inline') === 0 && !RTL_CHAR.test(a.textContent || '')) { own = true; break; }
      }
      if (!own) return false;   // loose English first
    }
    return false;
  }

  // what comes before the text in its block (the username's wrapper, a badge): the elements before
  // it at each level up to the block, shown, with no Hebrew/Arabic; none when loose text with
  // letters comes before it
  function rtlNames(el, c) {
    var out = [];
    for (var node = el; node && node !== c; node = node.parentNode) {
      for (var sib = node.previousSibling; sib; sib = sib.previousSibling) {
        if (sib.nodeType === 3) {
          if (STRONG_CHAR.test(sib.nodeValue || '')) return [];
          continue;
        }
        if (sib.nodeType !== 1) continue;
        if (RTL_CHAR.test(sib.textContent || '')) return [];
        var d = getComputedStyle(sib).display;
        if (d === 'none') continue;
        if (d.indexOf('inline') !== 0) return [];   // a block before it: not a name on its line
        out.unshift(sib);
      }
    }
    return out;
  }

  // a box that shrinks to fit its words (an inline-block: Instagram's caption) can't line anything
  // up: as wide as its block, if it's alone on its lines there
  function rtlWiden(c) {
    if (!c || c.hasAttribute('data-detox-rtlwide')) return;
    if (!/^inline-(block|flow-root)$/.test(getComputedStyle(c).display)) return;
    var pb = c.parentElement;
    while (pb && pb !== document.body && /^(inline|contents)$/.test(getComputedStyle(pb).display)) pb = pb.parentElement;
    if (!pb || pb === document.body) return;
    var ar = rtlAround(c, pb);
    if (!ar || ar.before || ar.after) return;   // shares its line in its block (or not drawn): left as it is
    c.setAttribute('data-detox-rtlwide', '');
  }

  // aligned to the left by the site (or by default): the start of each line is fine; centred or
  // right-aligned: left as the site has it
  function rtlAligns(cs) {
    return /^(start|left|-webkit-left|auto|justify)$/.test(cs.textAlign || 'start');
  }

  // null: not drawn; else whether something else sits on its first line (before it) or its last
  // line (after it)
  function rtlAround(el, c) {
    var rects = el.getClientRects();
    if (!rects.length) return null;
    var first = rects[0], last = rects[rects.length - 1];
    var rg = document.createRange();
    rg.setStart(c, 0);
    rg.setEndBefore(el);
    var before = rtlOnLine(rg.getClientRects(), first);
    rg.setStartAfter(el);
    rg.setEnd(c, c.childNodes.length);
    return { before: before, after: rtlOnLine(rg.getClientRects(), last) };
  }

  function rtlOnLine(rs, line) {
    for (var i = 0; rs && i < rs.length; i++) {
      var r = rs[i];
      if (r.width < 1 || r.height < 1) continue;
      if (r.bottom > line.top + 2 && r.top < line.bottom - 2) return true;
    }
    return false;
  }

  // a flex parent that would shrink the text to its words: stretch it to the width
  function rtlFill(el) {
    var p = el.parentElement;
    if (!p) return;
    var ps = getComputedStyle(p);
    if (!/flex/.test(ps.display)) return;
    var es = getComputedStyle(el);
    if (/column/.test(ps.flexDirection)) {
      var align = es.alignSelf === 'auto' || !es.alignSelf ? ps.alignItems : es.alignSelf;
      if (/^(flex-start|start|self-start|center|baseline|flex-end|end)$/.test(align || '')) el.setAttribute('data-detox-rtlfill', 'col');
    } else if (p.children.length === 1) {
      el.setAttribute('data-detox-rtlfill', 'row');
    }
  }

  function rtlClear() {
    var attrs = ['data-detox-rtl', 'data-detox-rtlbox', 'data-detox-rtlfill', 'data-detox-rtliso', 'data-detox-rtlname', 'data-detox-rtlcap', 'data-detox-rtlwide'];
    var els = qsa(attrs.map(function (a) { return '[' + a + ']'; }).join(', '));
    for (var i = 0; i < els.length; i++) {
      attrs.forEach(function (a) { els[i].removeAttribute(a); });
    }
    RTL.seen = new WeakMap();
  }

  // `:not(#detox-x)` gives each rule an id's weight: Instagram's own rules for its text spans won
  // over plain attribute rules (521's display:block on the caption never took: the diagnostics
  // showed it still inline)
  function rtlCss() {
    var X = ':not(#detox-x)';
    return [
      '[data-detox-rtl^="block"]' + X + ',[data-detox-rtlwide]' + X + '{display:block!important}',
      '[data-detox-rtl^="block"]' + X + ',[data-detox-rtl^="box"]' + X + ',[data-detox-rtlbox]' + X + ',[data-detox-rtlcap]' + X + '{unicode-bidi:plaintext!important}',
      '[data-detox-rtl="block"]' + X + ',[data-detox-rtl="box"]' + X + ',[data-detox-rtlbox="1"]' + X + ',[data-detox-rtlcap]' + X + '{text-align:start!important}',
      '[data-detox-rtlcap]' + X + '{direction:rtl!important}',
      '[data-detox-rtl="inline"]' + X + '{unicode-bidi:normal!important}',
      '[data-detox-rtliso]' + X + '{unicode-bidi:isolate!important}',
      // the username beside a Hebrew caption: on the left, reading left to right (its badge after it)
      '[data-detox-rtlname]' + X + '{float:left!important;direction:ltr!important;unicode-bidi:isolate!important;margin-right:0.3em!important}',
      '[data-detox-rtlfill="col"]' + X + '{align-self:stretch!important}',
      '[data-detox-rtlfill="row"]' + X + '{flex-grow:1!important;min-width:0!important}'
    ].join('\n');
  }

  // the markup around the first texts lined up (for fixing the layout without a phone): each
  // text, its block, and the block's children, with display/float/position and size
  function rtlStructure() {
    function nm(e) {
      if (!e || e.nodeType !== 1) return '#text "' + norm(e && e.nodeValue).slice(0, 12) + '"';
      var cs = getComputedStyle(e), r = e.getBoundingClientRect();
      var cls = String(e.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean).slice(0, 2).join('.');
      var marked = false;
      var marks = ['data-detox-rtl', 'data-detox-rtlbox', 'data-detox-rtlcap', 'data-detox-rtlname', 'data-detox-rtlwide', 'data-detox-rtliso', 'dir', 'role'].map(function (a) {
        if (!e.hasAttribute(a)) return '';
        if (a.indexOf('data-detox-') === 0) marked = true;
        return '[' + a.replace('data-detox-', '') + (e.getAttribute(a) ? '=' + e.getAttribute(a) : '') + ']';
      }).join('');
      // what the app's rules should have changed: shows whether they took
      if (marked) marks += ' {' + cs.direction + ' ' + cs.unicodeBidi + ' ' + cs.textAlign + '}';
      return e.tagName.toLowerCase() + (cls ? '.' + cls : '') + marks + ' ' + cs.display +
        (cs.cssFloat && cs.cssFloat !== 'none' ? ' float ' + cs.cssFloat : '') + (cs.position !== 'static' ? ' ' + cs.position : '') +
        (cs.webkitLineClamp && cs.webkitLineClamp !== 'none' ? ' clamp ' + cs.webkitLineClamp : '') +
        ' ' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height) +
        (e.children.length ? '' : ' "' + norm(e.textContent).slice(0, 14) + '"');
    }
    var out = [], els = qsa('[data-detox-rtl]');
    for (var i = 0; i < els.length && out.length < 14; i++) {
      var el = els[i];
      if (el.parentElement && el.parentElement.closest('[data-detox-rtl]')) continue;   // inside one already shown
      var chain = [];
      for (var a = el.parentElement, d = 0; a && a !== document.body && d < 4; a = a.parentElement, d++) chain.push(nm(a));
      out.push('  text: ' + nm(el) + ' < ' + chain.join(' < '));
      var p = el.parentElement;
      if (p) {
        for (var k = 0; k < p.childNodes.length && k < 6; k++) {
          var ch = p.childNodes[k];
          if (ch.nodeType === 3 && !norm(ch.nodeValue)) continue;
          out.push('    ' + (ch === el ? '* ' : '- ') + nm(ch));
        }
      }
    }
    return out;
  }

  function rtlDescribe() {
    var rule = R().rtlText;
    if (!rule) return 'off (no "rtlText" in the filters)';
    var marked = qsa('[data-detox-rtl]'), boxes = qsa('[data-detox-rtlbox]'), kinds = {};
    for (var i = 0; i < marked.length; i++) {
      var k = marked[i].getAttribute('data-detox-rtl');
      kinds[k] = (kinds[k] || 0) + 1;
    }
    var parts = Object.keys(kinds).map(function (k) { return kinds[k] + ' ' + k; });
    return 'on: ' + qsa(list(rule.selectors).join(',') || 'x-none').length + ' texts matched, ' +
      (marked.length ? marked.length + ' with Hebrew/Arabic (' + parts.join(', ') + '), ' + boxes.length + ' blocks lined up, ' +
        qsa('[data-detox-rtlcap]').length + ' captions beside a name (' + qsa('[data-detox-rtlname]').length + ' names on the left), ' +
        qsa('[data-detox-rtlwide]').length + ' widened, ' + qsa('[data-detox-rtliso]').length + ' set apart' : 'none with Hebrew/Arabic') +
      '; last scan ' + RTL.cost + ' ms' + (RTL.last.length ? '; latest: ' + RTL.last.join(' | ') : '');
  }

  // ------------------------------------------------------------ Instagram: hold a profile picture to see it big
  // Instagram's app shows a profile picture big when you press and hold it; its mobile site has
  // nothing. Hold a profile picture anywhere (a profile's header, a post's or comment's
  // author, search, followers lists) for 0.45 s without moving: it opens big in the middle of the
  // screen over the blurred page, growing out of the small one, first from the picture already on
  // the page, then at full size once Instagram's own API answers (web_profile_info:
  // profile_pic_url_hd; then users/<id>/info: hd_profile_pic_url_info, up to 1080 px, when it
  // answers on the web). The finger lifting doesn't tap what's under it (no story opens, no profile
  // link). Two fingers zoom into it (it springs back to the big circle when you let go);
  // a tap anywhere closes it, so does leaving the page.
  // Filters: "profilePhoto": {"alt": [...], "selectors": [...], "round": true, "hold": 450,
  // "appId": "...", "fullSize": true}; absent = off.
  var PP = { timer: 0, start: null, fired: 0, swallowUntil: 0, token: 0, cache: {}, log: [], opened: 0, hd: 0, failed: 0,
             zoom: { tap: null, multi: false, pinch: null, s: 1 }, listening: false, pinches: 0, maxZoom: 1 };
  var PP_RESERVED = /^(explore|reels?|p|tv|direct|stories|accounts|about|legal|developer|web|api|challenge|emails|session|privacy|terms|lite|nametag|your_activity|notifications|settings|archive|saved|igtv)$/;

  function ppNote(msg) {
    PP.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (PP.log.length > 8) PP.log.shift();
  }

  function setupProfilePhoto() {
    var passive = { capture: true, passive: true };
    document.addEventListener('touchstart', function (e) {
      ppCancel();
      var rule = R().profilePhoto;
      if (!rule || !active(rule) || e.touches.length !== 1 || S.lastPage === 'stories' || document.getElementById('detox-pp')) return;
      var t = e.touches[0];
      PP.start = { x: t.clientX, y: t.clientY, target: e.target, y0: window.scrollY || 0 };
      PP.timer = setTimeout(ppFire, Math.max(250, +rule.hold || 450));
    }, passive);
    document.addEventListener('touchmove', function (e) {
      if (!PP.start) return;
      var t = e.touches && e.touches[0];
      if (!t || e.touches.length > 1 || Math.abs(t.clientX - PP.start.x) > 10 || Math.abs(t.clientY - PP.start.y) > 10) ppCancel();
    }, passive);
    document.addEventListener('touchcancel', function () { ppCancel(); PP.fired = 0; }, passive);
    document.addEventListener('touchend', function (e) {
      ppCancel();
      if (PP.fired && !(e.touches && e.touches.length)) {
        // the finger that opened the picture: what's under it gets no tap
        if (e.cancelable) e.preventDefault();
        PP.fired = 0;
        PP.swallowUntil = Date.now() + 600;
      }
    }, { capture: true, passive: false });
    window.addEventListener('scroll', function () {
      if (PP.start && Math.abs((window.scrollY || 0) - PP.start.y0) > 6) ppCancel();
    }, { passive: true });
    // a click from that finger anyway (or from the tap that closes the picture) never reaches the page
    ['click', 'contextmenu'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (Date.now() > PP.swallowUntil) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      }, true);
    });
    document.addEventListener('visibilitychange', function () { if (document.hidden) ppClose(true); });
  }

  function ppCancel() {
    if (PP.timer) clearTimeout(PP.timer);
    PP.timer = 0;
    PP.start = null;
  }

  function ppFire() {
    var st = PP.start;
    PP.timer = 0;
    if (!st || !st.target || !st.target.isConnected) return;
    var img = ppFind(st.target, st.x, st.y);
    if (!img) return;
    if (ppOpen(img)) {
      PP.fired = Date.now();
      post({ type: 'haptic' });
    }
  }

  // the profile picture under the finger: the touched picture, or one in the few boxes around the
  // touched element (a ring, a button or a link drawn over it) that holds the point
  function ppFind(target, x, y) {
    var rule = R().profilePhoto;
    if (!rule || !target || target.nodeType !== 1 || target.closest('[id^="detox-"]')) return null;
    var cands = target.tagName === 'IMG' ? [target] : [];
    for (var a = target, d = 0; a && a !== document.body && d < 4 && !cands.length; a = a.parentElement, d++) {
      var imgs = a.querySelectorAll('img');
      for (var i = 0; i < imgs.length && i < 20; i++) cands.push(imgs[i]);
    }
    for (var j = 0; j < cands.length; j++) {
      var r = cands[j].getBoundingClientRect();
      if (x < r.left - 4 || x > r.right + 4 || y < r.top - 4 || y > r.bottom + 4) continue;
      if (ppIsAvatar(cands[j], r, rule)) return cands[j];
    }
    return null;
  }

  function ppIsAvatar(img, r, rule) {
    if (r.width < 20 || r.width > 420 || Math.abs(r.width - r.height) > r.width * 0.15) return false;
    var alt = (img.getAttribute('alt') || '').toLowerCase();
    var alts = list(rule.alt);
    for (var i = 0; i < alts.length; i++) if (alts[i] && alt.indexOf(String(alts[i]).toLowerCase()) >= 0) return true;
    var sels = list(rule.selectors);
    for (var s = 0; s < sels.length; s++) { try { if (img.closest(sels[s])) return true; } catch (e) { /* bad selector */ } }
    if (rule.round === false) return false;
    // a round picture (the picture itself or a wrapper about its size clips it to a circle)
    for (var a = img, d = 0; a && d < 4; a = a.parentElement, d++) {
      var ar = d ? a.getBoundingClientRect() : r;
      if (Math.abs(ar.width - r.width) > 8 || Math.abs(ar.height - r.height) > 8) continue;
      var rad = parseFloat(getComputedStyle(a).borderTopLeftRadius) || 0;
      if (/%/.test(getComputedStyle(a).borderTopLeftRadius || '')) rad = rad / 100 * ar.width;
      if (rad >= ar.width * 0.4) return true;
    }
    return false;
  }

  // whose picture it is: the profile link around it, the story link, the picture's alt text, or the
  // profile page you're on (its header). A link to something else (a highlight) names nobody.
  function ppUser(img) {
    for (var a = img; a && a !== document.body; a = a.parentElement) {
      if (a.tagName !== 'A' || !a.getAttribute('href')) continue;
      var path = '';
      try { path = new URL(a.getAttribute('href'), location.href).pathname; } catch (e) { path = ''; }
      var m = /^\/([A-Za-z0-9._]{1,30})\/?$/.exec(path);
      if (m && !PP_RESERVED.test(m[1])) return m[1];
      var st = /^\/stories\/([A-Za-z0-9._]{1,30})(\/|$)/.exec(path);
      if (st && st[1] !== 'highlights') return st[1];
      return '';
    }
    var alt = img.getAttribute('alt') || '';
    var m2 = /^([A-Za-z0-9._]{1,30})['’]s /.exec(alt) || /של ([A-Za-z0-9._]{1,30})\s*$/.exec(alt);
    if (m2) return m2[1];
    var pm = /^\/([A-Za-z0-9._]{1,30})\/?$/.exec(location.pathname);
    if (pm && !PP_RESERVED.test(pm[1]) && img.closest('header')) return pm[1];
    return '';
  }

  // the largest picture the page already has
  function ppBestSrc(img) {
    var best = img.currentSrc || img.getAttribute('src') || '', bw = 0;
    (img.getAttribute('srcset') || '').split(',').forEach(function (part) {
      var m = /^\s*(\S+)\s+(\d+)w\s*$/.exec(part);
      if (m && +m[2] > bw) { bw = +m[2]; best = m[1]; }
    });
    return best;
  }

  function ppOpen(img) {
    var src = ppBestSrc(img);
    if (!src) return false;
    ppClose(true);
    var user = ppUser(img), token = ++PP.token, r = img.getBoundingClientRect();
    var vw = window.innerWidth || 390, vh = window.innerHeight || 800;
    var size = Math.round(Math.min(vw * 0.82, vh * 0.55, 440));
    var ov = document.createElement('div');
    ov.id = 'detox-pp';
    ov.setAttribute('style', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483600;display:flex;flex-direction:column;' +
      'align-items:center;justify-content:center;background:rgba(0,0,0,0.5);-webkit-backdrop-filter:blur(24px) saturate(1.3);' +
      'backdrop-filter:blur(24px) saturate(1.3);touch-action:none;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none');
    var pic = document.createElement('img');
    pic.alt = '';
    pic.src = src;
    pic.setAttribute('style', 'width:' + size + 'px;height:' + size + 'px;border-radius:50%;object-fit:cover;display:block;' +
      'background:rgba(128,128,128,0.3);box-shadow:0 12px 44px rgba(0,0,0,0.35);pointer-events:none;-webkit-touch-callout:none');
    ov.appendChild(pic);
    if (user) {
      var name = document.createElement('div');
      name.textContent = user;
      name.setAttribute('style', 'margin-top:18px;color:#fff;font:600 16px -apple-system,system-ui,sans-serif;' +
        'text-shadow:0 1px 8px rgba(0,0,0,0.45);pointer-events:none');
      ov.appendChild(name);
    }
    // touches while it's open: two fingers zoom, a tap closes it (ppTouch, on the document so a
    // pinch that uses the finger still holding the picture works too)
    ov.addEventListener('click', function () { ppClose(false); });
    (document.body || document.documentElement).appendChild(ov);
    ppListen(true);
    PP.opened++;
    ppNote('opened' + (user ? ' @' + user : ' (nobody named: the picture on the page)'));
    // growing out of the small picture
    try {
      var pr = pic.getBoundingClientRect();
      var dx = r.left + r.width / 2 - (pr.left + size / 2), dy = r.top + r.height / 2 - (pr.top + size / 2);
      if (pr.width) {
        pic.animate([{ transform: 'translate(' + dx + 'px,' + dy + 'px) scale(' + (r.width / size) + ')' }, { transform: 'none' }],
          { duration: 240, easing: 'cubic-bezier(0.2,0.85,0.25,1)' });
      }
      ov.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    } catch (e) { /* no animations: it just shows */ }
    if (user) ppLoadFull(user, pic, token);
    return true;
  }

  function ppClose(now) {
    var ov = document.getElementById('detox-pp');
    PP.token++;
    ppListen(false);
    PP.zoom = { tap: null, multi: false, pinch: null, s: 1 };
    if (!ov) return;
    ov.id = 'detox-pp-closing';
    if (now) { ov.remove(); return; }
    var gone = false;
    function rm() { if (!gone) { gone = true; ov.remove(); } }
    try { ov.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140 }).onfinish = rm; } catch (e) { rm(); }
    setTimeout(rm, 300);
  }

  // ---- zooming into the big picture, as in Instagram: two fingers pinch it bigger (and move it
  // with them); letting go springs it back to the big circle; a tap (one finger, not moved, not
  // part of a pinch) closes it. The listeners are on the document only while the picture is open:
  // a touchmove listener that can cancel scrolling would otherwise slow every scroll of the page.
  // (The app's own pinch-zoom is off in its web views, so two-finger touches reach the page.)
  function ppListen(on) {
    if (on === PP.listening) return;
    PP.listening = on;
    var opts = { capture: true, passive: false };
    ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (type) {
      if (on) document.addEventListener(type, ppTouch, opts);
      else document.removeEventListener(type, ppTouch, opts);
    });
  }

  function ppTouch(e) {
    var ov = document.getElementById('detox-pp');
    if (!ov) { ppListen(false); return; }
    if (e.cancelable) e.preventDefault();   // nothing under it scrolls or gets a tap
    var pic = ov.querySelector('img'), Z = PP.zoom, ts = e.touches || [], n = ts.length;
    if (e.type === 'touchstart') {
      if (n >= 2) {
        Z.multi = true;
        Z.tap = null;
        if (!Z.pinch) ppPinchStart(pic, ts);
      } else if (n === 1 && !Z.multi) {
        Z.tap = { x: ts[0].clientX, y: ts[0].clientY, t: Date.now() };
      }
      return;
    }
    if (e.type === 'touchmove') {
      if (Z.pinch && n >= 2) ppPinchMove(pic, ov, ts);
      else if (Z.tap && n === 1 && (Math.abs(ts[0].clientX - Z.tap.x) > 10 || Math.abs(ts[0].clientY - Z.tap.y) > 10)) Z.tap = null;
      return;
    }
    // touchend / touchcancel
    if (Z.pinch && n < 2) ppPinchEnd(pic, ov);
    if (n === 0) {
      var tap = Z.tap, multi = Z.multi;
      Z.tap = null;
      Z.multi = false;
      if (e.type === 'touchend' && tap && !multi && Date.now() - tap.t < 700) {
        PP.swallowUntil = Date.now() + 500;
        ppClose(false);
      }
    }
  }

  function ppMid(ts) { return { x: (ts[0].clientX + ts[1].clientX) / 2, y: (ts[0].clientY + ts[1].clientY) / 2 }; }
  function ppDist(ts) { return Math.max(1, Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY)); }

  function ppPinchStart(pic, ts) {
    if (!pic) return;
    // a spring back still running: from the big circle again
    try { (pic.getAnimations ? pic.getAnimations() : []).forEach(function (a) { a.cancel(); }); } catch (e) { /* ignore */ }
    pic.style.transform = '';
    pic.style.transformOrigin = '0 0';
    pic.style.willChange = 'transform';
    var r = pic.getBoundingClientRect(), m = ppMid(ts);
    // the point of the picture between the fingers stays between them
    PP.zoom.pinch = { left: r.left, top: r.top, d0: ppDist(ts), px: m.x - r.left, py: m.y - r.top };
    PP.zoom.s = 1;
    PP.pinches++;
  }

  function ppPinchMove(pic, ov, ts) {
    var P = PP.zoom.pinch;
    if (!pic || !P) return;
    var raw = ppDist(ts) / P.d0;
    // bigger up to 6x; smaller than the circle only a little, with resistance
    var sc = raw < 1 ? 1 - (1 - raw) * 0.35 : Math.min(raw, 6);
    var m = ppMid(ts);
    var tx = m.x - P.left - sc * P.px, ty = m.y - P.top - sc * P.py;
    pic.style.transform = 'translate(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px) scale(' + sc.toFixed(4) + ')';
    PP.zoom.s = sc;
    if (sc > PP.maxZoom) PP.maxZoom = sc;
    var name = pic.nextElementSibling;
    if (name) name.style.opacity = sc > 1.05 ? '0' : '';
    ov.style.background = sc > 1.05 ? 'rgba(0,0,0,0.72)' : 'rgba(0,0,0,0.5)';
  }

  function ppPinchEnd(pic, ov) {
    PP.zoom.pinch = null;
    PP.zoom.s = 1;
    if (!pic) return;
    var from = pic.style.transform;
    pic.style.transform = '';
    var name = pic.nextElementSibling;
    if (name) name.style.opacity = '';
    ov.style.background = 'rgba(0,0,0,0.5)';
    if (!from || from === 'none') return;
    try {
      pic.animate([{ transform: from }, { transform: 'translate(0px,0px) scale(1)' }],
        { duration: 320, easing: 'cubic-bezier(0.2,1.1,0.4,1)' });   // a little spring at the end
    } catch (e) { /* no animations: it just goes back */ }
  }

  function ppGet(url, headers) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 7000);
    return fetch(url, { credentials: 'include', headers: headers, signal: ctl ? ctl.signal : undefined }).then(function (res) {
      clearTimeout(timer);
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return res.text();
    }, function (e) { clearTimeout(timer); throw e; }).then(function (t) {
      try { return JSON.parse(t); } catch (e) { throw new Error('not JSON'); }
    });
  }

  // full size from Instagram's API (asked as the site itself asks, with your session)
  function ppLoadFull(user, pic, token) {
    var key = user.toLowerCase(), rule = R().profilePhoto || {};
    if (PP.cache[key]) { ppSwap(pic, PP.cache[key], token); ppNote('@' + user + ': ' + PP.cache[key].how + ' (seen before)'); return; }
    var headers = { 'X-IG-App-ID': String(rule.appId || '936619743392459'), 'X-Requested-With': 'XMLHttpRequest', 'Accept': '*/*' };
    var best = null;
    ppGet('/api/v1/users/web_profile_info/?username=' + encodeURIComponent(user), headers).then(function (j) {
      var u = j && j.data && j.data.user;
      if (!u || String(u.username || '').toLowerCase() !== key) throw new Error('no such user in the answer');
      if (u.profile_pic_url_hd || u.profile_pic_url) {
        best = { url: u.profile_pic_url_hd || u.profile_pic_url, size: u.profile_pic_url_hd ? 320 : 150, how: 'web profile' };
        PP.cache[key] = best;
        ppSwap(pic, best, token);
      }
      if (!u.id || rule.fullSize === false) return;
      return ppGet('/api/v1/users/' + encodeURIComponent(u.id) + '/info/', headers).then(function (j2) {
        var info = j2 && j2.user, top = null;
        if (!info) throw new Error('no user');
        if (info.hd_profile_pic_url_info && info.hd_profile_pic_url_info.url) top = info.hd_profile_pic_url_info;
        list(info.hd_profile_pic_versions).forEach(function (v) {
          if (v && v.url && (!top || (+v.width || 0) > (+top.width || 0))) top = v;
        });
        if (top && (!best || (+top.width || 1080) > best.size)) {
          best = { url: top.url, size: +top.width || 1080, how: 'full size' };
          PP.cache[key] = best;
          ppSwap(pic, best, token);
        }
      }, function (e) { ppNote('@' + user + ' full size: ' + (e && e.message || e)); });
    }).then(function () {
      if (best) { PP.hd++; ppNote('@' + user + ': ' + best.how + ', ' + best.size + ' px'); }
      else { PP.failed++; ppNote('@' + user + ': no bigger picture (the one on the page shown)'); }
    }, function (e) {
      PP.failed++;
      ppNote('@' + user + ': ' + (e && e.message || e) + ' (the picture on the page shown)');
    });
  }

  // the bigger picture replaces the small one once it has loaded (never a blank moment)
  function ppSwap(pic, best, token) {
    var im = new Image();
    im.onload = function () {
      if (token !== PP.token || !pic.isConnected) return;
      pic.src = best.url;
    };
    im.src = best.url;
  }

  function ppDescribe() {
    var rule = R().profilePhoto;
    if (!rule) return ['off (no "profilePhoto" in the filters)'];
    var out = ['hold to see it big: opened ' + PP.opened + ', bigger picture ' + PP.hd + ', failed ' + PP.failed +
      ', pinched ' + PP.pinches + 'x (most ' + PP.maxZoom.toFixed(1) + 'x)' +
      (document.getElementById('detox-pp') ? ', showing now' : '')];
    PP.log.forEach(function (l) { out.push('  ' + l); });
    var imgs = qsa('img'), n = 0;
    for (var i = 0; i < imgs.length; i++) {
      var r = imgs[i].getBoundingClientRect();
      if (r.width && r.bottom > 0 && r.top < (window.innerHeight || 800) && ppIsAvatar(imgs[i], r, rule)) n++;
    }
    out.push('  profile pictures on the screen now: ' + n);
    return out;
  }

  // ------------------------------------------------------------ Instagram: pinch a photo to zoom
  // Instagram's app lifts a post's photo off the page when two fingers spread on it: it grows and
  // moves with them over the darkened page and springs back into its post when they let go. Its
  // mobile site has nothing, and the browser's own zoom is off in the app. Any photo at least `min` of
  // the screen's width does it (a
  // post's, each one of a carousel, one opened in messages), and a post's video.
  // What moves is a copy on <body> (#detox-iz) at the photo's very place, because the photo itself
  // sits in boxes that cut it off (the post, the carousel); the photo is see-through meanwhile and
  // Instagram's page isn't changed. A video's copy is a canvas that gets its frames; the video
  // plays on, with its sound.
  // The page mustn't scroll under the two fingers. The listeners here can't say so on iOS (they're
  // passive: one that can hold a scroll back makes every scroll of the feed wait for the page), so
  // the app is asked to hold the page's scrolling (post "holdScroll", repeated every second; it lets
  // go by itself 2.5 s after the last one). Android has no such hold, but can prevent the touch.
  // Once it has begun, Instagram hears no more of these fingers (a carousel would swipe): it's told
  // the touch was cancelled.
  // Filters: "photoZoom": {"min": 0.45, "max": 5, "dim": 0.6, "video": true, "exceptPages": [...]};
  // absent = off. Since 711; on Facebook since 721.
  var IZ = { arm: null, run: null, back: null, rest: false, own: false, beat: 0, held: false, ptrs: {}, swallowUntil: 0,
             photos: 0, videos: 0, most: 1, missed: 0, log: [] };
  var IZ_START = 6;   // px the fingers move apart before the photo lifts off

  function izNote(msg) {
    IZ.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (IZ.log.length > 6) IZ.log.shift();
  }

  function izRule() {
    var rule = R().photoZoom;
    return rule && active(rule) && onPage(rule, S.lastPage) ? rule : null;
  }

  function setupPhotoZoom() {
    var opts = { capture: true, passive: cfg.platform !== 'android' };
    ['touchstart', 'touchmove', 'touchend', 'touchcancel'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (IZ.own) return;
        try { izTouch(e); } catch (err) { noteError('photoZoom', err); izReset(); }
      }, opts);
    });
    ['pointerdown', 'pointermove', 'pointerup', 'pointercancel'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (IZ.own) return;
        if (type === 'pointerdown') IZ.ptrs[e.pointerId] = e.target;
        else if (type !== 'pointermove') delete IZ.ptrs[e.pointerId];
        if (IZ.run || IZ.rest) izStop(e);
      }, { capture: true, passive: true });
    });
    // no tap comes of a pinch
    window.addEventListener('click', function (e) {
      if (e.isTrusted && Date.now() < IZ.swallowUntil) { e.preventDefault(); izStop(e); }
    }, true);
    document.addEventListener('visibilitychange', function () { if (document.hidden) izReset(); });
  }

  function izStop(e) {
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
  }

  // the app holds the page's scrolling while two fingers are on a photo
  function izHold(on) {
    clearInterval(IZ.beat);
    IZ.beat = 0;
    if (!on && !IZ.held) return;
    IZ.held = on;
    post({ type: 'holdScroll', on: on });
    if (on) IZ.beat = setInterval(function () { post({ type: 'holdScroll', on: true }); }, 1000);
  }

  function izPair(ts, ids) {
    var out = [];
    for (var i = 0; i < ts.length; i++) {
      var k = ids.indexOf(ts[i].identifier);
      if (k >= 0) out[k] = ts[i];
    }
    return out[0] && out[1] ? out : null;
  }

  function izTouch(e) {
    var ts = e.touches || [], n = ts.length, pair;
    if (e.type === 'touchstart') {
      // a first finger while a pinch still counts as on: its end never came (its element was taken away)
      if (n === 1 && (IZ.arm || IZ.run || IZ.rest)) izReset();
      if (IZ.run || IZ.rest) { izStop(e); return; }
      if (n !== 2 || IZ.arm) return;
      var rule = izRule();
      if (!rule) return;
      pair = [ts[0], ts[1]];
      var el = izFind(pair, rule);
      if (!el) return;
      IZ.arm = { el: el, rule: rule, ids: [pair[0].identifier, pair[1].identifier], d0: ppDist(pair), target: ts[0].target };
      izHold(true);
      if (cfg.platform && e.cancelable) e.preventDefault();
      return;
    }
    if (e.type === 'touchmove') {
      if (cfg.platform && (IZ.arm || IZ.run || IZ.rest) && e.cancelable) e.preventDefault();
      if (IZ.arm) {
        pair = izPair(ts, IZ.arm.ids);
        if (!pair) return;
        var d = ppDist(pair);
        IZ.arm.d0 = Math.min(IZ.arm.d0, d);
        if (d - IZ.arm.d0 < IZ_START) return;
        izBegin(pair);
        if (IZ.run) izMove(pair);
      } else if (IZ.run) {
        pair = izPair(ts, IZ.run.ids);
        if (pair) izMove(pair);
      }
      if (IZ.run || IZ.rest) izStop(e);
      return;
    }
    // touchend / touchcancel: either of the two fingers up is the end of it
    if (IZ.arm && !izPair(ts, IZ.arm.ids)) { IZ.arm = null; izHold(false); return; }
    if (IZ.run && !izPair(ts, IZ.run.ids)) { izBack(); IZ.rest = true; }
    if (IZ.run) { izStop(e); return; }
    if (!IZ.rest) return;
    izStop(e);
    if (n) return;
    IZ.rest = false;
    IZ.swallowUntil = Date.now() + 300;
    izHold(false);
  }

  // everything back as it was, at once
  function izReset() {
    IZ.arm = null;
    IZ.rest = false;
    var z = IZ.run;
    IZ.run = null;
    if (z) izFinish(z);
    if (IZ.back) izFinish(IZ.back);
    izHold(false);
  }

  // the photo between the two fingers, else under one of them
  function izFind(pair, rule) {
    var own = '[id^="detox-"], .detox-slop-cover, .detox-notice, input, textarea, [contenteditable]';
    for (var i = 0; i < 2; i++) {
      var t = pair[i].target;
      if (t && t.closest && t.closest(own)) return null;   // the app's own things (the video bar, a cover)
    }
    var pts = [ppMid(pair), { x: pair[0].clientX, y: pair[0].clientY }, { x: pair[1].clientX, y: pair[1].clientY }];
    for (var p = 0; p < pts.length; p++) {
      var hit = document.elementFromPoint(pts[p].x, pts[p].y);
      if (!hit || !hit.closest || hit.closest(own)) continue;
      var el = izAt(hit, pts[p].x, pts[p].y, rule);
      if (el) return el;
    }
    IZ.missed++;
    return null;
  }

  function izAt(hit, x, y, rule) {
    var min = (window.innerWidth || 390) * (+rule.min || 0.45);
    for (var a = hit, up = 0; a && a !== document.body && a.nodeType === 1 && up < 14; a = a.parentElement, up++) {
      var els = /^(IMG|VIDEO)$/.test(a.tagName) ? [a] : a.querySelectorAll('img, video'), photo = null;
      if (els.length > 80) return null;   // out of the post, into the feed
      for (var i = 0; i < els.length; i++) {
        var el = els[i], r = el.getBoundingClientRect();
        if (r.width < min || r.height < 100 || x < r.left || x > r.right || y < r.top || y > r.bottom) continue;
        var cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
        if (el.tagName === 'VIDEO') {
          if (rule.video !== false && el.readyState >= 2 && el.videoWidth) return el;
        } else if (el.naturalWidth) photo = el;
      }
      if (photo) return photo;
      if (a.tagName === 'ARTICLE' || (S.site === 'facebook' && a.matches(FL_POST) && a === postOf(a))) return null;
    }
    return null;
  }

  // Instagram (and the engine's own taps and holds) saw these fingers go down: they're told it's over
  function izCancelForPage(pair) {
    IZ.own = true;
    try {
      var t = pair[0].target;
      t.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true, cancelable: false, touches: [], targetTouches: [], changedTouches: pair }));
    } catch (e) { /* no synthetic touches */ }
    try {
      Object.keys(IZ.ptrs).forEach(function (id) {
        var to = IZ.ptrs[id];
        if (to && to.dispatchEvent) to.dispatchEvent(new PointerEvent('pointercancel', { bubbles: true, pointerId: +id, pointerType: 'touch' }));
      });
    } catch (e) { /* no pointer events */ }
    IZ.ptrs = {};
    IZ.own = false;
  }

  // the part of the photo its post shows, when a smaller box in it crops it: "inset(…)" or ''
  function izCrop(el, r) {
    var t = r.top, b = r.bottom, l = r.left, ri = r.right;
    for (var a = el.parentElement, i = 0; a && i < 8 && a.tagName !== 'ARTICLE'; a = a.parentElement, i++) {
      var ar = a.getBoundingClientRect();
      if (!ar.width || !ar.height || ar.left < r.left - 1 || ar.right > r.right + 1) continue;
      if (getComputedStyle(a).overflowY === 'visible') continue;
      t = Math.max(t, ar.top); b = Math.min(b, ar.bottom); l = Math.max(l, ar.left); ri = Math.min(ri, ar.right);
    }
    var cut = [t - r.top, r.right - ri, r.bottom - b, l - r.left];
    if (b - t < 40 || ri - l < 40 || Math.max.apply(null, cut) < 1) return '';
    return 'inset(' + cut.map(function (c) { return Math.max(0, c).toFixed(1) + 'px'; }).join(' ') + ')';
  }

  function izBegin(pair) {
    var A = IZ.arm, el = A.el, rule = A.rule;
    IZ.arm = null;
    if (IZ.back) izFinish(IZ.back);   // the last one still on its way home
    if (!el.isConnected) { izHold(false); return; }
    var r = el.getBoundingClientRect(), cs = getComputedStyle(el), m = ppMid(pair), video = el.tagName === 'VIDEO';
    var root = document.createElement('div'), shade = document.createElement('div');
    root.id = 'detox-iz';
    root.setAttribute('style', 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483500;overflow:hidden;pointer-events:none');
    shade.setAttribute('style', 'position:absolute;left:0;top:0;right:0;bottom:0;background:#000;opacity:0;will-change:opacity');
    root.appendChild(shade);
    var z = IZ.run = { el: el, root: root, shade: shade, copy: null, ids: A.ids, d0: A.d0 + IZ_START, px: m.x - r.left, py: m.y - r.top,
      left: r.left, top: r.top, w: r.width, tf: 'translate(0px,0px) scale(1)', dark: 0, y0: window.scrollY || 0, raf: 0, s: 1,
      max: +rule.max || 5, dim: rule.dim == null ? 0.6 : +rule.dim,
      css: 'position:absolute;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;margin:0;padding:0;border:0;' +
        'max-width:none;max-height:none;display:block;transform-origin:0 0;will-change:transform;object-fit:' + (cs.objectFit || 'fill') +
        ';object-position:' + (cs.objectPosition || '50% 50%') + ';border-radius:' + (cs.borderTopLeftRadius || 0) + ';clip-path:' + (izCrop(el, r) || 'none') };
    if (video) izVideo(z); else izPhoto(z);
    (document.body || document.documentElement).appendChild(root);
    IZ[video ? 'videos' : 'photos']++;
    izCancelForPage(pair);
  }

  // the copy, in place of the one there was (at the size and spot the fingers have it now)
  function izPut(z, node) {
    node.setAttribute('style', z.css);
    node.style.transform = z.tf;
    if (z.copy) z.copy.remove();
    z.copy = node;
    z.root.appendChild(node);
  }

  function izPhoto(z) {
    var el = z.el, src = el.currentSrc || el.src, pic = izImage(el, src);
    if (pic.complete && pic.naturalWidth) izPut(z, pic);   // the page has it: there at once
    else {
      var c = document.createElement('canvas');
      c.width = el.naturalWidth;
      c.height = el.naturalHeight;
      c.getContext('2d').drawImage(el, 0, 0);
      izPut(z, c);
    }
    z.el.setAttribute('data-detox-iz', '');
    // the largest one Instagram lists, for looking closely
    var best = ppBestSrc(el);
    if (!best || best === src) return;
    var big = izImage(el, best);
    var put = function () { if (IZ.run === z && big.naturalWidth) izPut(z, big); };
    if (big.decode) big.decode().then(put, function () { /* the one there stays */ });
    else big.onload = put;
  }

  function izImage(el, src) {
    var pic = new Image();
    pic.alt = '';
    pic.decoding = 'sync';
    if (el.crossOrigin != null) pic.crossOrigin = el.crossOrigin;   // or it would be loaded again
    if (el.referrerPolicy) pic.referrerPolicy = el.referrerPolicy;
    pic.src = src;
    return pic;
  }

  function izVideo(z) {
    var v = z.el, k = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(v.videoWidth * k));
    c.height = Math.max(1, Math.round(v.videoHeight * k));
    var ctx = c.getContext('2d'), shown = false;
    izPut(z, c);
    (function draw() {
      z.raf = 0;
      if (z.gone) return;
      try {
        ctx.drawImage(v, 0, 0, c.width, c.height);
        // the video itself goes see-through only once the canvas really has its picture
        if (!shown && izDrawn(ctx, c)) { shown = true; v.setAttribute('data-detox-iz', ''); }
      } catch (e) { /* no frame just now */ }
      z.raf = requestAnimationFrame(draw);
    })();
  }

  function izDrawn(ctx, c) {
    try { return ctx.getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3] > 0; } catch (e) { return true; }   // another site's video can't be read
  }

  function izMove(pair) {
    var z = IZ.run, m = ppMid(pair), s = Math.max(1, Math.min(z.max, ppDist(pair) / z.d0));
    z.s = s;
    if (s > IZ.most) IZ.most = s;
    // the point of the photo between the fingers stays between them
    z.tf = 'translate(' + (m.x - z.left - s * z.px).toFixed(1) + 'px,' + (m.y - z.top - s * z.py).toFixed(1) + 'px) scale(' + s.toFixed(4) + ')';
    z.dark = z.dim * Math.min(1, (s - 1) / 0.7);
    if (z.copy) z.copy.style.transform = z.tf;
    z.shade.style.opacity = z.dark.toFixed(3);
  }

  // let go: back into its post, wherever that is now
  function izBack() {
    var z = IZ.run, el = z.el, r = el.isConnected ? el.getBoundingClientRect() : null, moved = Math.round((window.scrollY || 0) - z.y0);
    IZ.run = null;
    IZ.back = z;
    izNote((el.tagName === 'VIDEO' ? 'video' : 'photo') + ' ' + z.s.toFixed(1) + 'x' + (moved ? ', the page moved ' + moved + ' px meanwhile' : ''));
    var home = r && r.width > 0 && r.bottom > 0 && r.top < (window.innerHeight || 800) && r.right > 0 && r.left < (window.innerWidth || 390);
    var how = { duration: 230, easing: 'cubic-bezier(0.2,0.8,0.2,1)', fill: 'forwards' };
    try {
      z.shade.animate([{ opacity: z.dark }, { opacity: 0 }], how);
      var a = z.copy.animate(home
        ? [{ transform: z.tf }, { transform: 'translate(' + (r.left - z.left) + 'px,' + (r.top - z.top) + 'px) scale(' + r.width / z.w + ')' }]
        : [{ opacity: 1 }, { opacity: 0 }], how);
      a.onfinish = function () { izFinish(z); };
      setTimeout(function () { izFinish(z); }, 400);
    } catch (e) { izFinish(z); }
  }

  function izFinish(z) {
    if (z.gone) return;
    z.gone = true;
    if (IZ.back === z) IZ.back = null;
    if (z.raf) cancelAnimationFrame(z.raf);
    z.el.removeAttribute('data-detox-iz');
    // the copy goes a frame after the photo is back: never a blank moment
    z.root.id = 'detox-iz-done';
    requestAnimationFrame(function () { z.root.remove(); });
  }

  function izDescribe() {
    if (!R().photoZoom) return 'off';
    return (izRule() ? 'on' : 'not on this page') + ', photos ' + IZ.photos + 'x, videos ' + IZ.videos + 'x (most ' + IZ.most.toFixed(1) +
      'x), two fingers with no photo under them ' + IZ.missed + 'x' + (IZ.run ? ', zoomed now' : '') + (IZ.log.length ? '; latest: ' + IZ.log.join(' | ') : '');
  }

  // ------------------------------------------------------------ Instagram: comments in a sheet
  // Instagram's site opens a post's comments as a page of their own, so the video stops. A tap on a
  // post's comment button (or "View all n comments") is caught before Instagram's own code sees it,
  // the post's photo or video is scrolled up to just under the top bar, and the app opens the
  // comments page in a sheet over the feed, starting just under the post's media (`openComments`
  // with mediaBottom): the feed stays as it is, so the video keeps playing above the sheet. In the
  // sheet's own page (cfg.sheet) the comments page's back button closes the sheet
  // (on the page it opened with). Filters: "commentsSheet": {"onlyPages": [...], "icons": [...],
  // "links": [...], "back": [...]}; absent = off.
  var CS = { opened: 0, shared: 0, last: '', log: [], open: null, media: null, raf: 0, left: 0, sheetTop: null,
    tapped: 0, swallowUntil: 0 };
  function csNote(msg) {
    CS.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (CS.log.length > 6) CS.log.shift();
  }

  function setupCommentsSheet() {
    setupSheetTapOutside();
    window.addEventListener('click', function (e) {
      var rule = R().commentsSheet;
      if (!rule || !active(rule) || cfg.mini || cfg.sheet) return;
      var page = S.lastPage || pageOf(location.pathname), t = e.target;
      if (t && t.nodeType === 3) t = t.parentElement;
      if (!t || !t.closest) return;
      var hit = csHit(t, rule);
      if (!hit) return;
      if (!onPage(rule, page)) { csNote('comment button on page "' + page + '" (' + location.pathname + '): left to Instagram'); return; }
      var url = csUrl(hit);
      if (!url) { csNote('comment button, but no post link found: left to Instagram'); return; }
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      var bottom = null;
      try { bottom = csShowMedia(hit); } catch (err) { noteError('commentsSheet', err); }
      CS.opened++;
      CS.last = url;
      csNote('opened ' + url.replace(/^https?:\/\/[^\/]+/, '') + (bottom != null ? ', media ends at ' + bottom : ''));
      CS.open = { media: CS.media, art: csPostBox(hit), code: csCode(url.replace(/\/comments\/$/, '/')),
        sheetTop: bottom, touched: false, at: Date.now() };
      CS.sheetTop = bottom;
      post({ type: 'openComments', url: url, mediaBottom: bottom });
    }, true);
    // a post's share button: the same sheet, with Instagram's share window in it (since 581)
    window.addEventListener('click', function (e) {
      var rule = R().shareSheet;
      if (!rule || !active(rule) || cfg.mini || cfg.sheet) return;
      var page = S.lastPage || pageOf(location.pathname);
      var t = e.target;
      if (t && t.nodeType === 3) t = t.parentElement;
      if (!t || !t.closest) return;
      var hit = shareHit(t, rule);
      if (!hit || (!hit.closest('article') && page !== 'post' && page !== 'reel')) return;
      if (!onPage(rule, page)) { csNote('share button on page "' + page + '" (' + location.pathname + '): left to Instagram'); return; }
      var code = csPostCode(hit);
      if (!code) { csNote('share button, but no post link found: left to Instagram'); return; }
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      var bottom = null;
      try { bottom = csShowMedia(hit); } catch (err) { noteError('shareSheet', err); }
      CS.shared++;
      csNote('share opened for /p/' + code + '/' + (bottom != null ? ', media ends at ' + bottom : ''));
      CS.open = { media: CS.media, art: csPostBox(hit), code: code, sheetTop: bottom, touched: false, at: Date.now() };
      CS.sheetTop = bottom;
      post({ type: 'openComments', url: location.origin + '/p/' + code + '/', mediaBottom: bottom, kind: 'share' });
    }, true);
    // scrolling past the post closes its sheet (see csPast)
    window.addEventListener('touchstart', function () { if (CS.open) CS.open.touched = true; }, { passive: true, capture: true });
    window.addEventListener('scroll', function () {
      if (!CS.open || CS.raf) return;
      CS.raf = requestAnimationFrame(function () {
        CS.raf = 0;
        try { csPast(); } catch (err) { noteError('commentsSheet', err); }
      });
    }, { passive: true });
  }

  // A tap on the page above an open sheet (the post, its video, the top bar) closes the sheet and
  // does nothing else, as a tap outside a sheet does in iOS apps. A tap = one finger, lifted within 400 ms
  // (a held profile picture opens at 450), moved ≤ 10 px, the page not scrolled meanwhile, and put
  // down after the sheet opened. The page gets no click from it (touchend's default prevented, and
  // any click, mousedown or mouseup in the next 700 ms is swallowed); a drag still scrolls the feed
  // as before. "commentsSheet": {"tapOutside": false} turns it off. Since 591.
  function setupSheetTapOutside() {
    var tap = null;
    window.addEventListener('touchstart', function (e) {
      var p = e.touches && e.touches[0];
      tap = CS.open && p && e.touches.length === 1 ? { x: p.clientX, y: p.clientY, at: Date.now(), y0: window.scrollY || 0 } : null;
    }, { passive: true, capture: true });
    window.addEventListener('touchmove', function (e) {
      var p = e.touches && e.touches[0];
      if (tap && (!p || e.touches.length > 1 || Math.abs(p.clientX - tap.x) > 10 || Math.abs(p.clientY - tap.y) > 10)) tap = null;
    }, { passive: true, capture: true });
    window.addEventListener('touchcancel', function () { tap = null; }, { passive: true, capture: true });
    window.addEventListener('touchend', function (e) {
      var t = tap, o = CS.open, rule = R().commentsSheet || {};
      tap = null;
      if (!t || !o || rule.tapOutside === false || (e.touches && e.touches.length)) return;
      if (t.at < o.at || Date.now() - t.at > 400 || Math.abs((window.scrollY || 0) - t.y0) > 10) return;
      if (PP.fired || document.getElementById('detox-pp')) return;
      if (e.cancelable) e.preventDefault();   // no click from this tap
      CS.swallowUntil = Date.now() + 700;
      CS.tapped++;
      csLeave('tapped outside the sheet');
    }, { passive: false, capture: true });
    ['click', 'mousedown', 'mouseup'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (Date.now() > CS.swallowUntil) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      }, true);
    });
  }

  // While a post's sheet is open, the feed above it still scrolls. Once less than `leaveAt` (35%)
  // of the post's photo or video still shows between the top bar and the sheet (scrolled on past
  // it, or back up so the sheet covers it), the sheet closes. Only after a finger has been on the feed
  // since it opened: the app's own
  // scroll that put the post under the top bar doesn't count. The app tells the page where the
  // sheet's top is (csSheet); dragged up to the whole screen, nothing of the feed shows and nothing
  // is judged. "commentsSheet": {"leaveAt": 0.35}; 0 = the sheet stays.
  function csPast() {
    var o = CS.open, rule = R().commentsSheet;
    if (!o || !rule) return;
    var at = rule.leaveAt == null ? 0.35 : +rule.leaveAt;
    if (!(at > 0) || !o.touched || Date.now() - o.at < 400) return;
    var m = csOpenMedia(o);
    if (!m) { csLeave('the post is no longer on the page'); return; }
    var top = csTopBar(), bottom = o.sheetTop;
    if (bottom == null || bottom - top < 80) return;
    var r = m.getBoundingClientRect();
    if (r.height < 20) return;
    var shown = Math.min(r.bottom, bottom) - Math.max(r.top, top), room = Math.min(r.height, bottom - top);
    if (shown / room < at) csLeave(r.top + r.height / 2 < top ? 'scrolled past the post' : 'scrolled back up, the sheet over the post');
  }

  // the open post's photo or video, found again if Instagram drew the post anew
  function csOpenMedia(o) {
    if (o.media && o.media.isConnected) return o.media;
    var art = o.art && o.art.isConnected ? o.art : null;
    if (!art && o.code) {
      var links = qsa('article a[href*="/' + o.code + '"]');
      for (var i = 0; i < links.length && !art; i++) if (csCode(links[i].getAttribute('href')) === o.code) art = links[i].closest('article');
    }
    // the post's own page, drawn without an article: its biggest photo or video
    if (!art && o.code && csCode(location.pathname) === o.code && !qsa('article').length && csBiggest(document.body)) art = document.body;
    if (!art) return null;
    o.art = art;
    o.media = csBiggest(art);
    return o.media;
  }

  function csLeave(why) {
    CS.open = null;
    CS.left++;
    csNote('closed: ' + why);
    post({ type: 'closeComments' });
  }

  // the comment button (a control holding one of the icons) or a link to the comments
  function csHit(t, rule) {
    var links = list(rule.links), icons = list(rule.icons), i, el;
    for (i = 0; i < links.length; i++) {
      try { el = t.closest(links[i]); } catch (e) { el = null; }
      if (el) return el;
    }
    var ctl = t.closest('a, button, [role="button"]');
    for (i = 0; i < icons.length; i++) {
      try {
        if (t.closest(icons[i])) return ctl || t.closest(icons[i]);
        if (ctl && ctl.querySelector(icons[i])) return ctl;
      } catch (e) { /* bad selector */ }
    }
    return null;
  }

  // a post's share button (a control holding one of the share icons)
  function shareHit(t, rule) {
    var icons = list(rule.icons), ctl = t.closest('a, button, [role="button"]');
    for (var i = 0; i < icons.length; i++) {
      try {
        var ic = t.closest(icons[i]);
        if (ic) return ctl || ic;
        if (ctl && ctl.querySelector(icons[i])) return ctl;
      } catch (e) { /* bad selector */ }
    }
    return null;
  }

  // a post's link: /p/CODE/, /reel/CODE/, /tv/CODE/ (also after a username). Not /reels/…: a video
  // post's "original audio" link is /reels/audio/<id>/, and 541 took "audio" for the post ("/p/audio/comments/", a page that has nothing to do with the post).
  var CS_POST = /^\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|tv)\/([A-Za-z0-9_-]{5,})(?:\/|$)/;
  function csCode(href) {
    if (!href) return '';
    var path = '';
    try { path = new URL(href, location.href).pathname; } catch (e) { return ''; }
    var m = CS_POST.exec(path);
    return m && !/^(audio|tags|locations)$/i.test(m[1]) ? m[1] : '';
  }

  // the post's comments page: from the tapped link, else the post's time link (its permalink),
  // else another link to the post in its article, else the post page you're on
  function csUrl(hit) {
    var code = csPostCode(hit);
    return code ? location.origin + '/p/' + code + '/comments/' : '';
  }
  function csPostCode(hit) {
    var a = hit.closest('a[href]'), code = a ? csCode(a.getAttribute('href')) : '';
    var art = hit.closest('article');
    if (!code && art) {
      var times = art.querySelectorAll('a[href] time');
      for (var j = 0; j < times.length && !code; j++) code = csCode(times[j].closest('a[href]').getAttribute('href'));
      var links = art.querySelectorAll('a[href]');
      for (var i = 0; i < links.length && !code; i++) code = csCode(links[i].getAttribute('href'));
    }
    if (!code) code = csCode(location.pathname);
    return code;
  }

  // the post around a tapped control: its article, else the smallest box around the control that
  // holds a photo or video of 150 px or more (a post opened on its own page may not be drawn in
  // an article; since 591)
  function csPostBox(hit) {
    var art = hit.closest('article');
    if (art) return art;
    for (var a = hit.parentElement, d = 0; a && a !== document.body && a !== document.documentElement && d < 16; a = a.parentElement, d++) {
      if (csBiggest(a)) return a;
    }
    return null;
  }

  // the post's photo or video scrolled up to just under the top bar; where it ends (CSS px)
  function csShowMedia(hit) {
    var art = csPostBox(hit);
    CS.media = null;
    if (!art) return null;
    var best = csBiggest(art);
    CS.media = best;
    if (!best) return null;
    var rb = best.getBoundingClientRect(), dy = rb.top - csTopBar();
    if (Math.abs(dy) > 4) ownScroll('comments sheet: the post above it', function () { window.scrollBy(0, dy); });
    return Math.round(best.getBoundingClientRect().bottom);
  }

  // a post's largest photo or video (at least 150 px each way)
  function csBiggest(art) {
    var best = null, area = 0, els = art.querySelectorAll('video, img');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width < 150 || r.height < 150) continue;
      if (r.width * r.height > area) { best = els[i]; area = r.width * r.height; }
    }
    return best;
  }

  // the bottom of the bar fixed at the top of the page (Instagram's logo bar), or 0
  function csTopBar() {
    var el = null;
    try { el = document.elementFromPoint((window.innerWidth || 390) / 2, 2); } catch (e) { el = null; }
    for (var a = el; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      var pos = getComputedStyle(a).position;
      if (pos === 'fixed' || pos === 'sticky') return Math.max(0, Math.round(a.getBoundingClientRect().bottom));
    }
    return 0;
  }

  // the sheet's page: the back button on the page it opened with closes the sheet
  function setupSheetPage() {
    var start = location.pathname;
    window.addEventListener('click', function (e) {
      var rule = R().commentsSheet;
      if (!rule || location.pathname !== start) return;
      var t = e.target;
      if (!t || !t.closest) return;
      var ctl = t.closest('a, button, [role="button"]');
      var back = list(rule.back).some(function (sel) {
        try { return !!t.closest(sel) || !!(ctl && ctl.querySelector(sel)); } catch (err) { return false; }
      });
      if (!back) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      post({ type: 'sheetClose' });
    }, true);
  }

  // the share sheet's line: icons found, and the icon labels in the first post on the screen (to
  // see what Instagram calls its share button if none is found)
  function shareDescribe() {
    var rule = R().shareSheet;
    if (!rule) return 'off (no "shareSheet" in the filters)';
    var n = 0;
    list(rule.icons).forEach(function (sel) { n += qsa('article ' + sel).length; });
    var labels = [], arts = qsa('article');
    for (var i = 0; i < arts.length && !labels.length; i++) {
      var r = arts[i].getBoundingClientRect();
      if (r.bottom < 0 || r.top > (window.innerHeight || 800)) continue;
      var svgs = arts[i].querySelectorAll('svg[aria-label]');
      for (var j = 0; j < svgs.length && labels.length < 10; j++) {
        var l = svgs[j].getAttribute('aria-label');
        if (labels.indexOf(l) < 0) labels.push(l);
      }
    }
    return 'on: opened ' + CS.shared + ', share icons in posts now ' + n + (labels.length ? '; icons in the post on the screen: ' + labels.join(', ') : '');
  }

  // The share sheet's page (cfg.share): the post's own page, loaded in the sheet. Until
  // Instagram's share window is up, the page is hidden (a spinner shows); the post's share button
  // is tapped by the app (again after 1.5 s if no window came, at most 3 times); once a window
  // (role="dialog") that wasn't there before shows, only it is shown, filling the sheet ("fill",
  // default on). When it goes (sent, link copied, closed), the sheet closes. No share button or
  // window in `wait` ms (8 s): the post page is shown as it is (its share button is there).
  // What happened goes to the app (sheetInfo) for Copy diagnostics.
  var SHP = { state: '', start: 0, clicks: 0, lastClick: 0, goneAt: 0, timer: 0, before: [] };
  function shpNote(msg) {
    post({ type: 'sheetInfo', text: new Date().toTimeString().slice(0, 8) + ' share: ' + msg });
  }
  function setupShareSheetPage() {
    var rule = R().shareSheet;
    if (!rule) return;
    var de = document.documentElement;
    SHP.state = 'wait';
    SHP.start = Date.now();
    de.setAttribute('data-detox-share', 'wait');
    var css = [
      'html[data-detox-share="wait"] body{visibility:hidden!important}',
      '#detox-share-wait{position:fixed;left:50%;top:40%;width:28px;height:28px;margin:-14px 0 0 -14px;border-radius:50%;' +
        'border:3px solid rgba(128,128,128,0.3);border-top-color:rgba(128,128,128,0.9);animation:detox-share-spin 0.8s linear infinite;' +
        'z-index:2147483647;pointer-events:none}',
      '@keyframes detox-share-spin{to{transform:rotate(360deg)}}',
      'html:not([data-detox-share="wait"]) #detox-share-wait{display:none}',
      'html[data-detox-share="open"] body *{visibility:hidden!important}',
      'html[data-detox-share="open"] [role="dialog"],html[data-detox-share="open"] [role="dialog"] *{visibility:visible!important}'
    ];
    if (rule.fill !== false) {
      css.push('html[data-detox-share="open"] [role="dialog"]{position:fixed!important;inset:0!important;width:auto!important;' +
        'max-width:none!important;height:auto!important;max-height:none!important;margin:0!important;transform:none!important;' +
        'border-radius:0!important}');
    }
    var st = document.createElement('style');
    st.id = 'detox-share-css';
    st.textContent = css.join('\n');
    de.appendChild(st);
    var spin = document.createElement('div');
    spin.id = 'detox-share-wait';
    de.appendChild(spin);
    SHP.timer = setInterval(function () { try { shpTick(); } catch (e) { noteError('shareSheet', e); } }, 150);
  }
  function shpDialogs() {
    var out = [], ds = qsa('[role="dialog"]');
    for (var i = 0; i < ds.length; i++) {
      var r = ds[i].getBoundingClientRect();
      if (r.width > 50 && r.height > 50) out.push(ds[i]);
    }
    return out;
  }
  function shpNewDialog() {
    var ds = shpDialogs();
    for (var i = 0; i < ds.length; i++) if (SHP.before.indexOf(ds[i]) < 0) return ds[i];
    return null;
  }
  function shpButton(rule) {
    var icons = list(rule.icons);
    for (var i = 0; i < icons.length; i++) {
      var els = qsa(icons[i]);
      for (var j = 0; j < els.length; j++) {
        var r = els[j].getBoundingClientRect();
        if (!r.width || !r.height) continue;
        return els[j].closest('a, button, [role="button"]') || els[j].parentElement || els[j];
      }
    }
    return null;
  }
  function shpWhat(el) {
    var svg = el.tagName === 'svg' ? el : el.querySelector('svg[aria-label]');
    return el.tagName.toLowerCase() + (el.getAttribute('role') ? '[' + el.getAttribute('role') + ']' : '') +
      (svg ? ' "' + svg.getAttribute('aria-label') + '"' : '');
  }
  function shpShape(d) {
    var r = d.getBoundingClientRect(), out = 'window ' + Math.round(r.width) + 'x' + Math.round(r.height) + ' at ' +
      Math.round(r.left) + ',' + Math.round(r.top) + (d.getAttribute('aria-label') ? ' "' + d.getAttribute('aria-label') + '"' : '');
    var c = d.firstElementChild, depth = 0;
    while (c && depth < 3) {
      var rc = c.getBoundingClientRect();
      out += ' > ' + c.tagName.toLowerCase() + ' ' + Math.round(rc.width) + 'x' + Math.round(rc.height);
      c = c.firstElementChild;
      depth++;
    }
    return out;
  }
  function shpTick() {
    var rule = R().shareSheet || {}, now = Date.now(), de = document.documentElement;
    if (SHP.state === 'wait') {
      var d = SHP.clicks ? shpNewDialog() : null;
      if (d) {
        SHP.state = 'open';
        de.setAttribute('data-detox-share', 'open');
        shpNote('share window open after ' + (now - SHP.start) + ' ms: ' + shpShape(d));
        return;
      }
      if (now - SHP.start > (+rule.wait || 8000)) {
        SHP.state = 'failed';
        clearInterval(SHP.timer);
        de.removeAttribute('data-detox-share');
        var labels = [], svgs = qsa('svg[aria-label]');
        for (var i = 0; i < svgs.length && labels.length < 14; i++) {
          var l = svgs[i].getAttribute('aria-label');
          if (labels.indexOf(l) < 0) labels.push(l);
        }
        shpNote('no share window after ' + (now - SHP.start) + ' ms (' + (SHP.clicks ? 'tapped ' + SHP.clicks + 'x' : 'no share button found') +
          '; icons on the page: ' + labels.join(', ') + '): the post page is shown');
        return;
      }
      if (SHP.clicks < 3 && (!SHP.clicks || now - SHP.lastClick > 1500)) {
        var b = shpButton(rule);
        if (b) {
          if (!SHP.clicks) SHP.before = shpDialogs();
          SHP.clicks++;
          SHP.lastClick = now;
          if (SHP.clicks === 1) shpNote('tapped ' + shpWhat(b) + ' after ' + (now - SHP.start) + ' ms');
          try { b.click(); } catch (e) { noteError('shareSheet', e); }
        }
      }
    } else if (SHP.state === 'open') {
      if (shpNewDialog()) { SHP.goneAt = 0; return; }
      if (!SHP.goneAt) { SHP.goneAt = now; return; }
      if (now - SHP.goneAt > 400) {
        SHP.state = 'closed';
        clearInterval(SHP.timer);
        shpNote('share window closed: the sheet closes');
        post({ type: 'sheetClose' });
      }
    }
  }

  function csDescribe() {
    if (!R().commentsSheet) return 'off (no "commentsSheet" in the filters)';
    var icons = 0;
    list(R().commentsSheet.icons).forEach(function (sel) { icons += qsa(sel).length; });
    var at = R().commentsSheet.leaveAt == null ? 0.35 : +R().commentsSheet.leaveAt;
    return 'on: opened ' + CS.opened + (CS.last ? ' (last ' + CS.last.replace(/^https?:\/\/[^\/]+/, '') + ')' : '') +
      ', comment icons on the page now ' + icons + ', closed by scrolling ' + (CS.left - CS.tapped) +
      (at > 0 ? ' (under ' + Math.round(at * 100) + '% of the post showing)' : ' (off)') +
      ', by a tap outside ' + CS.tapped + (R().commentsSheet.tapOutside === false ? ' (off)' : '') +
      ', page "' + (S.lastPage || pageOf(location.pathname)) + '"' +
      (CS.open ? ', open now (sheet top ' + CS.open.sheetTop + ', finger on the feed since: ' + (CS.open.touched ? 'yes' : 'no') + ')' : '') +
      (CS.log.length ? '; latest: ' + CS.log.join(' | ') : '');
  }

  // ------------------------------------------------------------ Instagram: replying to a story
  // Tapping a story's reply box left it behind the keyboard: the page had to be dragged up to see
  // the message and Send, and the story went off the top. Now the story stays where it is and
  // only the bar with the message (srPick: the box around the field that's no taller than a bar)
  // moves up, to just above the keyboard; the quick reactions go up with it if it would cover them.
  // - How tall the keyboard is: from the app (`__detox.keyboard`), as it starts to come up; before
  //   that, what it was last time (SR_KEY), so the bar is in place in the frame the field is focused
  //   in: WebKit reads where the field and its cursor are then, and doesn't follow them later.
  //   Never inside the focus event itself: the tap's mouseup and click are still to come, and would
  //   land on the story behind the bar (next story).
  // - The page can't be dragged meanwhile (touch-action, APP_CSS); a swipe down on the story puts
  //   the keyboard away. If iOS scrolls the page to the field, it's put back.
  // - If the bar can't be seen where it was put (cut off, or under something), the page is as before
  //   and the app scrolls it to its end instead (`revealField`).
  // Filters: "storyReply": {"onlyPages": ["stories"], "fields": [...], "gap": 8}; absent = off.
  // Android: the page is made shorter by the keyboard there, so nothing is covered and this rests.
  var SR = { field: null, box: null, lift: 0, moved: [], kb: 0, h: 0, at: 0, baseY: 0, timer: null, drop: null, raf: false,
             fallback: false, checked: 0, n: 0, scrolled: 0, put: 0, start: null, shape: [], log: [] };
  var SR_KEY = 'detox-keyboard';
  var SR_FIELDS = 'textarea, input, [contenteditable="true"], [contenteditable=""], [role="textbox"]';

  function srNote(msg) {
    SR.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (SR.log.length > 8) SR.log.shift();
  }
  function srRule() {
    var rule = R().storyReply;
    return rule && active(rule) && onPage(rule, pageOf(location.pathname)) ? rule : null;
  }
  function srIsField(el) {
    var rule = srRule();
    if (!rule || !el || !el.matches) return false;
    if (el.tagName === 'INPUT' && /^(button|submit|checkbox|radio|file|range|hidden)$/i.test(el.type || '')) return false;
    try { return el.matches(list(rule.fields).join(', ') || SR_FIELDS); } catch (e) { return el.matches(SR_FIELDS); }
  }
  // the height of the app's page view (the page's own can be a little less: the home bar's room)
  function srHeight() { return SR.h || document.documentElement.clientHeight || window.innerHeight || 800; }

  // where the keyboard starts, in the page (as getBoundingClientRect counts), or null: no keyboard
  function srKeyboardTop() {
    var vv = window.visualViewport, top = vv ? vv.offsetTop || 0 : 0;
    if (SR.kb > 0) return top + srHeight() - SR.kb;
    if (vv && (vv.scale || 1) < 1.05 && document.documentElement.clientHeight - vv.height > 120) return top + vv.height;
    // just tapped, the keyboard is on its way: as tall as last time
    if (Date.now() - SR.at < 900) {
      var last = null;
      try { last = JSON.parse(localStorage.getItem(SR_KEY) || 'null'); } catch (e) { last = null; }
      if (last && last.kb > 120 && last.page === document.documentElement.clientHeight) return top + last.h - last.kb;
    }
    return null;
  }

  // how far up the app has moved this element (it moves things with `translate`, which Instagram's
  // own transforms don't touch; 0 when Instagram has drawn the element's style again)
  function srShift(el) {
    var m = /^0(?:px)?\s+(-?[\d.]+)px/.exec(el.style.getPropertyValue('translate') || '');
    return m ? -parseFloat(m[1]) || 0 : 0;
  }
  function srMove(el, up) {
    var known = SR.moved.some(function (m) { return m.el === el; });
    if (!known) {
      if (up < 1) return;
      SR.moved.push({ el: el, old: el.style.getPropertyValue('translate'), z: null });
    }
    if (Math.abs(srShift(el) - up) < 0.5) return;
    if (up < 1) el.style.removeProperty('translate');
    else el.style.setProperty('translate', '0px ' + (-Math.round(up * 10) / 10) + 'px', 'important');
  }

  // the bar the field is in: the biggest box around it that's still no taller than a bar (or a
  // somewhat taller one that would cut the bar off, without the story in it)
  function srPick(field) {
    var H = srHeight(), max = Math.max(170, H * 0.28), box = field;
    for (var a = field.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      var r = a.getBoundingClientRect(), cs = getComputedStyle(a);
      if (r.height > H * 0.6) break;
      if (r.height <= 0 || cs.display === 'inline' || cs.display === 'contents') continue;
      if (r.height <= max || (/hidden|clip|auto|scroll/.test(cs.overflowY || cs.overflow) && !a.querySelector('video'))) box = a;
    }
    return box;
  }

  // the part of the bar that has to be seen: the field, the pill drawn around it, and the buttons
  // beside it (what's under them, room for the home bar, can go behind the keyboard)
  function srRow(box, field) {
    var f = field.getBoundingClientRect(), top = f.top, bottom = f.bottom;
    for (var a = field.parentElement; a && box.contains(a); a = a.parentElement) {
      var r = a.getBoundingClientRect();
      if (r.height > f.height + 40) break;
      var cs = null;
      try { cs = getComputedStyle(a); } catch (e) { cs = null; }
      var drawn = cs && (parseFloat(cs.borderTopWidth) > 0 || (cs.backgroundColor && !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(cs.backgroundColor)));
      if (drawn && r.height > 0) { top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom); }
    }
    var buttons = qsa('button, [role="button"]', box);
    for (var i = 0; i < buttons.length && i < 20; i++) {
      var b = buttons[i].getBoundingClientRect();
      if (b.height <= 0 || b.height > 70 || b.bottom < f.top || b.top > f.bottom) continue;
      top = Math.min(top, b.top);
      bottom = Math.max(bottom, b.bottom);
    }
    return { top: top, bottom: bottom };
  }

  // the quick reactions over the story (a few buttons with nothing but an emoji), as the boxes to move
  function srReactions(box, field) {
    var emoji = null, out = [], found = 0;
    try { emoji = new RegExp('^(?:\\p{Extended_Pictographic}|\\p{Emoji_Modifier}|\\u200d|\\ufe0f)+$', 'u'); } catch (e) { return out; }
    var buttons = qsa('button, [role="button"]'), H = srHeight();
    for (var i = 0; i < buttons.length && i < 80; i++) {
      var b = buttons[i];
      if (box.contains(b)) continue;
      var text = norm(b.textContent).replace(/\s/g, '');
      if (!text) { var img = b.querySelector('img[alt]'); text = img ? norm(img.getAttribute('alt')) : ''; }
      if (!text || text.length > 14 || !emoji.test(text) || b.getBoundingClientRect().height <= 0) continue;
      found++;
      var top = b;
      for (var a = b.parentElement; a && a !== document.body && !a.contains(field); a = a.parentElement) {
        var h = a.getBoundingClientRect().height;
        if (h > H * 0.6) break;
        if (h > 0) top = a;
      }
      if (out.indexOf(top) < 0) out.push(top);
    }
    return found >= 3 ? out : [];
  }

  // puts the bar just above the keyboard (again and again while the field is in use: Instagram draws
  // the bar again, the message grows by a line, another keyboard is taller)
  function srPlace() {
    var f = SR.field, rule = srRule();
    if (!f || SR.fallback) return;
    if (!rule || !f.isConnected) { srEnd(rule ? 'the field went' : 'not on a story'); return; }
    var kbTop = srKeyboardTop();
    if (kbTop === null) {
      if (!SR.drop && Date.now() - SR.at > 900) srEnd('no keyboard');
      return;
    }
    var box = SR.box;
    if (!box || !box.isConnected || !box.contains(f)) {
      if (box) srRestore();
      box = SR.box = srPick(f);
    }
    var gap = rule.gap == null ? 8 : +rule.gap || 0;
    var row = srRow(box, f), now = srShift(box);
    var up = Math.min(row.bottom + now - (kbTop - gap), row.top + now - 8);   // (never off the top)
    if (up < 1) { if (now) srMove(box, 0); SR.lift = 0; srMark(false); return; }
    var first = !SR.lift;
    srMove(box, up);
    SR.lift = up;
    srMark(true);
    // the reactions, if the bar is over them now
    var rs = srReactions(box, f), under = 0, high = Infinity;
    rs.forEach(function (el) {
      var r = el.getBoundingClientRect(), s = srShift(el);
      under = Math.max(under, r.bottom + s);
      high = Math.min(high, r.top + s);
    });
    var over = rs.length ? Math.max(0, Math.min(under - (row.top + now - up - 14), high - 8)) : 0;
    rs.forEach(function (el) { srMove(el, over); });
    if (first) {
      SR.n++;
      // (no sliding: the cursor would stay where the bar started)
      try { if (box.animate) box.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' }); } catch (e) { /* no animations */ }
    }
    srStay();
  }

  function srMark(on) {
    var root = document.documentElement;
    if (on === root.hasAttribute('data-detox-story-reply')) return;
    if (on) root.setAttribute('data-detox-story-reply', ''); else root.removeAttribute('data-detox-story-reply');
  }

  // iOS scrolled the page to the field it had behind the keyboard: the story goes back
  function srStay() {
    if (!SR.lift || SR.fallback) return;
    var vv = window.visualViewport, y = Math.max(window.scrollY || 0, vv ? vv.pageTop || 0 : 0);
    if (Math.abs(y - SR.baseY) < 1 || SR.put > 40) return;
    SR.put++;
    ownScroll('story reply: the story stays', function () { window.scrollTo(0, SR.baseY); });
  }

  // can the field be seen and tapped where it was put?
  function srSeen() {
    var f = SR.field, r = f.getBoundingClientRect(), kbTop = srKeyboardTop();
    if (kbTop !== null && (r.bottom > kbTop + 2 || r.top < -2)) return 'behind the keyboard';
    var hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return hit && SR.box.contains(hit) ? '' : 'under ' + (hit ? nameOf(hit) : 'nothing');
  }
  function srCheck() {
    if (!SR.field || !SR.lift || SR.fallback) return;
    var why = srSeen();
    if (why && /^under /.test(why)) {
      // something of the story's is drawn over it there: the bar goes on top
      var m = SR.moved.filter(function (x) { return x.el === SR.box; })[0];
      if (m && !m.z) {
        var cs = getComputedStyle(SR.box);
        m.z = { z: SR.box.style.getPropertyValue('z-index'), pos: SR.box.style.getPropertyValue('position') };
        SR.box.style.setProperty('z-index', '2147483000', 'important');
        if (cs.position === 'static') SR.box.style.setProperty('position', 'relative', 'important');
        srNote('the bar was ' + why + ': put on top');
        why = srSeen();
      }
    }
    if (!why) return;
    // it can't be shown there: scroll the page to its end instead, as you'd do by hand
    srNote('the bar couldn\'t be shown above the keyboard (' + why + '): scrolled instead');
    SR.scrolled++;
    srShape();
    srRestore();
    SR.fallback = true;
    post({ type: 'revealField' });
  }

  function srRestore() {
    SR.moved.forEach(function (m) {
      if (m.old) m.el.style.setProperty('translate', m.old); else m.el.style.removeProperty('translate');
      if (m.z) {
        if (m.z.z) m.el.style.setProperty('z-index', m.z.z); else m.el.style.removeProperty('z-index');
        if (m.z.pos) m.el.style.setProperty('position', m.z.pos); else m.el.style.removeProperty('position');
      }
    });
    SR.moved = [];
    SR.box = null;
    SR.lift = 0;
    srMark(false);
  }

  function srEnd(why) {
    clearInterval(SR.timer);
    clearTimeout(SR.drop);
    SR.timer = SR.drop = null;
    if (SR.field && (SR.lift || SR.fallback || why === 'no keyboard')) srNote(why);
    srRestore();
    SR.field = null;
    SR.fallback = false;
  }
  // a moment later: the tap that took the field's focus away (Send) still has its click to come
  function srEndSoon(why) {
    clearTimeout(SR.drop);
    SR.drop = setTimeout(function () {
      SR.drop = null;
      if (SR.field && document.activeElement === SR.field && (SR.kb > 0 || why !== 'keyboard away')) return;
      srEnd(why);
    }, 120);
  }

  function srSafe() { try { srPlace(); } catch (e) { noteError('storyReply', e); srEnd('an error'); } }

  function srBegin(field) {
    clearTimeout(SR.drop);
    SR.drop = null;
    if (SR.field === field && SR.timer) return;
    if (!SR.field) {
      var se = document.scrollingElement || document.documentElement;
      SR.baseY = Math.max(0, Math.min(window.scrollY || 0, (se ? se.scrollHeight : 0) - document.documentElement.clientHeight));
      SR.put = 0;
      SR.fallback = false;
    }
    SR.field = field;
    SR.at = Date.now();
    SR.checked = 0;
    clearInterval(SR.timer);
    SR.timer = setInterval(function () {
      srSafe();
      // once the keyboard is up and Instagram has drawn what it draws
      if (SR.field && SR.lift && SR.checked < 2 && Date.now() - SR.at > (SR.checked ? 1400 : 250)) {
        SR.checked++;
        try { srCheck(); if (SR.field && !SR.fallback) srShape(); } catch (e) { noteError('storyReply', e); }
      }
    }, 150);
    var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
    raf(srSafe);
    raf(function () { raf(srSafe); });
  }

  // the app: the keyboard is coming up or going (kb: how much of the page it covers; h: the page's
  // whole height; both in CSS px)
  function srKeyboard(kb, h) {
    SR.kb = Math.max(0, +kb || 0);
    SR.h = +h || 0;
    if (SR.kb > 120) { try { localStorage.setItem(SR_KEY, JSON.stringify({ kb: SR.kb, h: SR.h, page: document.documentElement.clientHeight })); } catch (e) { /* no storage */ } }
    if (SR.field) { if (SR.kb) { clearTimeout(SR.drop); SR.drop = null; srSafe(); } else srEndSoon('keyboard away'); }
    else if (SR.kb && srIsField(document.activeElement)) srBegin(document.activeElement);   // back in the app
    return 'ok';
  }

  function setupStoryReply() {
    document.addEventListener('focusin', function (e) {
      try { if (srIsField(e.target)) srBegin(e.target); } catch (err) { noteError('storyReply', err); }
    }, true);
    document.addEventListener('focusout', function (e) { if (SR.field && e.target === SR.field) srEndSoon('done'); }, true);
    document.addEventListener('input', function () { if (SR.field) srSafe(); }, true);
    window.addEventListener('scroll', srStay, { passive: true });
    if (window.visualViewport && window.visualViewport.addEventListener) {
      window.visualViewport.addEventListener('scroll', function () { if (SR.field) srStay(); });
      window.visualViewport.addEventListener('resize', function () { if (SR.field) srSafe(); });
    }
    // a swipe down on the story puts the keyboard away
    window.addEventListener('touchstart', function (e) {
      var t = e.touches && e.touches.length === 1 ? e.touches[0] : null;
      SR.start = t && SR.lift && SR.box && !SR.box.contains(e.target) ? { x: t.clientX, y: t.clientY } : null;
    }, { passive: true, capture: true });
    window.addEventListener('touchmove', function (e) {
      var s = SR.start, t = e.touches && e.touches[0];
      if (!s || !t || !SR.field) return;
      var dy = t.clientY - s.y;
      if (dy < 60 || Math.abs(t.clientX - s.x) > dy * 0.6) return;
      SR.start = null;
      SR.field.blur();
    }, { passive: true, capture: true });
  }

  // for the diagnostics: the boxes around the field as they were (no texts)
  function srShape() {
    var out = [], f = SR.field, vv = window.visualViewport;
    out.push('page ' + Math.round(srHeight()) + ' tall, keyboard ' + Math.round(SR.kb) + ', its top at ' + Math.round(srKeyboardTop() || 0) +
      ', visual ' + (vv ? Math.round(vv.height) + ' at ' + Math.round(vv.offsetTop) : '?') + ', scroll ' + Math.round(window.scrollY || 0) +
      ' (kept at ' + Math.round(SR.baseY) + '), moved up ' + Math.round(SR.lift) + ', boxes moved ' + SR.moved.length);
    for (var a = f, d = 0; a && a !== document.documentElement && d < 16; a = a.parentElement, d++) {
      var r = a.getBoundingClientRect(), cs = getComputedStyle(a);
      out.push((a === SR.box ? '* ' : '  ') + nameOf(a).replace(/\[label=[^\]]*\]/, '') + ' ' + [r.left, r.top, r.width, r.height].map(Math.round).join(',') +
        ' ' + cs.position + ' ' + cs.display + ' overflow ' + cs.overflowY + ' z ' + cs.zIndex + (cs.transform && cs.transform !== 'none' ? ' transform' : ''));
    }
    SR.shape = out;
  }
  function srDescribe() {
    if (!R().storyReply) return ['story reply: off (no "storyReply" in the filters)'];
    var last = '';
    try { last = localStorage.getItem(SR_KEY) || 'none'; } catch (e) { last = '?'; }
    return ['story reply: on, bar moved above the keyboard ' + SR.n + 'x, scrolled instead ' + SR.scrolled + 'x, page put back ' + SR.put +
      'x last time; keyboard now ' + Math.round(SR.kb) + ', last ' + last + (SR.log.length ? '; latest: ' + SR.log.join(' | ') : '')]
      .concat(SR.shape.map(function (l) { return '  ' + l; }));
  }

  // ------------------------------------------------------------ Instagram: a tap on a cut caption opens it
  // A caption cut with "… more" opens only from "more" on the site; in the app a tap anywhere on
  // its text does. Links in it (the name, @mentions, #tags) and buttons keep their
  // own taps. Filters: "expandCaption": {"text": [...], "more": ["more", "עוד", ...]}; absent = off.
  var EC = { opened: 0, busy: false, missed: 0, log: [] };
  function ecNote(msg) {
    EC.log.push(new Date().toTimeString().slice(0, 8) + ' ' + msg);
    if (EC.log.length > 5) EC.log.shift();
  }

  function setupExpandCaption() {
    window.addEventListener('click', function (e) {
      var rule = R().expandCaption;
      if (!rule || !active(rule) || cfg.mini || EC.busy || Date.now() < PP.swallowUntil) return;
      var t = e.target;
      if (t && t.nodeType === 3) t = t.parentElement;
      if (!t || !t.closest || t.closest('input, textarea, [contenteditable]')) return;
      var text = null;
      list(rule.text).some(function (sel) { try { text = t.closest(sel); } catch (err) { text = null; } return !!text; });
      if (!text) return;
      // the outermost caption text (Instagram nests one in another)
      for (var up = text.parentElement; up && up !== document.body; up = up.parentElement) {
        if (list(rule.text).some(function (sel) { try { return up.matches(sel); } catch (err) { return false; } })) text = up;
      }
      // a link or button in the caption (a #tag, an @mention, "more") keeps its own tap; one
      // around the whole caption doesn't count
      var ctl = t.closest('a[href], button, [role="button"]');
      if (ctl && !ctl.contains(text)) return;
      var more = ecMore(text, rule);
      if (!more) {
        EC.missed++;
        ecNote('tap on a caption, no "more" found (' + ecAround(text) + ')');
        return;
      }
      if (more === t || more.contains(t)) return;   // "more" itself: its own tap
      e.preventDefault();
      e.stopPropagation();
      EC.busy = true;
      try { more.click(); EC.opened++; ecNote('opened (' + norm(more.textContent).slice(0, 12) + ')'); }
      catch (err) { noteError('expandCaption', err); } finally { EC.busy = false; }
    }, true);
  }

  // the caption's "more": the first element after the start of the caption text, in its post,
  // whose whole text is "more" (with "…"/"..." before it, or "עוד"), before anything else with
  // its own "more" (another comment's)
  function ecIsMore(el, rule) {
    var tx = norm(el.textContent).toLowerCase();
    if (!tx || tx.length > 12) return false;
    var words = list(rule.more).map(function (w) { return norm(w).toLowerCase().replace(/^(…|\.\.\.)\s*/, ''); });
    var bare = tx.replace(/^(…|\.\.\.)\s*/, '');
    return words.indexOf(bare) >= 0;
  }
  function ecMore(text, rule) {
    var scope = text.closest('article') || text.parentElement;
    for (var d = 0; d < 5 && scope && scope.parentElement && scope.tagName !== 'ARTICLE'; d++) scope = scope.parentElement;
    if (!scope) return null;
    // the next text after this one (a comment's) and its "more" aren't this caption's
    var stop = null, others = [];
    list(rule.text).forEach(function (sel) { others = others.concat(Array.prototype.slice.call(qsa(sel, scope))); });
    others.forEach(function (o) {
      if (o === text || text.contains(o) || o.contains(text) || !(text.compareDocumentPosition(o) & 4)) return;
      if (!stop || (o.compareDocumentPosition(stop) & 4)) stop = o;
    });
    var cands = scope.querySelectorAll('[role="button"], button, span, div, a');
    for (var i = 0; i < cands.length && i < 600; i++) {
      var c = cands[i];
      if (c.children.length > 3) continue;
      if (stop && (c === stop || stop.contains(c) || (stop.compareDocumentPosition(c) & 4))) break;
      // after the caption's start (inside it or after it)
      if (c !== text && !text.contains(c) && !(text.compareDocumentPosition(c) & 4 /* FOLLOWING */)) continue;
      if (!ecIsMore(c, rule)) continue;
      // the innermost element with that text (a wrapper's click wouldn't reach the button in it)
      var subs = c.querySelectorAll('*');
      for (var k = 0; k < subs.length; k++) if (ecIsMore(subs[k], rule)) c = subs[k];
      var ctl = c.closest('[role="button"], button, a[href]');
      return ctl && scope.contains(ctl) ? ctl : c;
    }
    return null;
  }

  // for the diagnostics: what's around a caption with no "more" found (short texts of controls)
  function ecAround(text) {
    var scope = text.closest('article') || text.parentElement, out = [];
    var els = scope ? scope.querySelectorAll('[role="button"], button, span') : [];
    for (var i = 0; i < els.length && out.length < 6; i++) {
      var e = els[i];
      if (!(text.compareDocumentPosition(e) & 4) && !text.contains(e)) continue;
      var tx = norm(e.textContent);
      if (!tx || tx.length > 14 || e.children.length > 3) continue;
      out.push(e.tagName.toLowerCase() + (e.getAttribute('role') ? '[' + e.getAttribute('role') + ']' : '') + ' "' + tx + '"');
    }
    return out.length ? out.join(', ') : 'no short texts after it';
  }

  // ------------------------------------------------------------ a site's own extra style
  // "style" in a site's filters (a CSS string, or a list of rules): added to its pages as it is,
  // so a part of a site can be restyled with a filter update, without a new build (first for
  // YouTube's search list). A child of <html>, so a site replacing <head> keeps it.
  // Since 601. Put again by update() (new filters reach an open page without a reload, since 611).
  function siteStyle() {
    var css = R().style;
    if (Array.isArray(css)) css = css.join('\n');
    var st = document.getElementById('detox-site-style');
    if (!css || typeof css !== 'string') {
      if (st) st.remove();
      return;
    }
    if (!st) {
      st = document.createElement('style');
      st.id = 'detox-site-style';
    }
    if (st.textContent !== css) st.textContent = css;
    if (st.parentNode !== document.documentElement) document.documentElement.appendChild(st);
  }

  // ------------------------------------------------------------ YouTube: the search list, recorded for the diagnostics
  // The list of past searches and suggestions that opens under YouTube's search box looks old
  // next to YouTube's app. Its markup isn't known yet,
  // and it closes when Settings opens, so whenever a search box is focused or typed in, what's
  // under it is recorded 600 ms later: the box and its ancestors, what's at points down the screen
  // with their styles, and the outline of the box holding those points. Texts are given as lengths
  // only (they're your past searches). Copy diagnostics shows the last one. Since 601.
  var YTS = { n: 0, at: '', lines: [], timer: 0 };
  function setupSearchRecord() {
    function soon(e) {
      if (!ytsInput(e.target)) return;
      clearTimeout(YTS.timer);
      YTS.timer = setTimeout(function () { try { ytsRecord(); } catch (err) { noteError('searchList', err); } }, 600);
    }
    document.addEventListener('focusin', soon, true);
    document.addEventListener('input', soon, true);
  }
  function ytsInput(el) {
    return !!el && el.tagName === 'INPUT' && /^(search|text)?$/i.test(el.getAttribute('type') || '');
  }
  function ytsBox(el) {
    var r = el.getBoundingClientRect();
    return Math.round(r.left) + ',' + Math.round(r.top) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height);
  }
  function ytsCss(el, props) {
    var cs = getComputedStyle(el);
    return props.map(function (p) { return p + ':' + String(cs.getPropertyValue(p) || '').slice(0, 48); }).join('; ');
  }
  function ytsText(el) {
    var t = '';
    for (var c = el.firstChild; c; c = c.nextSibling) if (c.nodeType === 3) t += c.nodeValue;
    t = norm(t);
    return t ? ' (text ' + t.length + ')' : '';
  }
  var YTS_ROW = ['font-size', 'font-family', 'font-weight', 'line-height', 'color', 'background-color', 'padding', 'margin',
    'border-bottom', 'border-radius', 'display', 'align-items', 'height'];
  function ytsRecord() {
    var input = document.activeElement;
    if (!ytsInput(input)) return;
    var out = [], vw = window.innerWidth || 390, vh = window.innerHeight || 800;
    out.push('input ' + sig(input) + ' ' + ytsBox(input) + ', typed ' + (input.value || '').length + ' chars | ' +
      ytsCss(input, ['font-size', 'font-family', 'color', 'background-color', 'border-radius', 'padding', 'height']));
    for (var a = input.parentElement, d = 0; a && a !== document.documentElement && d < 10; a = a.parentElement, d++) {
      out.push('  up ' + d + ': ' + sig(a) + ' ' + ytsBox(a) + ' | ' + ytsCss(a, ['position', 'display', 'background-color', 'z-index']));
    }
    // the first five points under the box that land on something (the list's top rows) decide
    // which box is outlined
    var ir = input.getBoundingClientRect(), hits = [], points = 0;
    for (var y = Math.round(ir.bottom) + 24; y < vh - 20 && points < 9; y += 52, points++) {
      var el = null;
      try { el = document.elementFromPoint(vw / 2, y); } catch (err) { el = null; }
      if (!el) continue;
      if (el !== document.body && el !== document.documentElement && hits.length < 5) hits.push(el);
      out.push('point y ' + y + ': ' + sig(el) + ytsText(el) + ' ' + ytsBox(el) + ' | ' + ytsCss(el, YTS_ROW));
      for (var b = el.parentElement, k = 0; b && b !== document.body && k < 4; b = b.parentElement, k++) {
        out.push('    up ' + k + ': ' + sig(b) + ' ' + ytsBox(b) + ' | ' + ytsCss(b, YTS_ROW));
      }
    }
    // the box holding every point (not the body): its outline, with the row parts' sizes
    var box = hits[0] || null;
    while (box && box !== document.body && !hits.every(function (h) { return box.contains(h); })) box = box.parentElement;
    if (box && box !== document.body && box !== document.documentElement) {
      out.push('the box holding them: ' + sig(box) + ' ' + ytsBox(box) + ' | ' + ytsCss(box, ['position', 'top', 'background-color', 'overflow', 'z-index']));
      var n = 0;
      (function walk(el, depth) {
        if (n >= 80) return;
        n++;
        out.push(new Array(depth + 2).join('  ') + sig(el) + ytsText(el) + ' ' + ytsBox(el));
        if (el.tagName.toLowerCase() === 'svg' || depth > 12) return;
        var kids = el.children;
        for (var i = 0; i < kids.length; i++) {
          if (i === 3 && kids.length > 4) { out.push(new Array(depth + 3).join('  ') + '… ' + (kids.length - 3) + ' more'); break; }
          walk(kids[i], depth + 1);
        }
      })(box, 0);
    } else {
      out.push('no box holds the first points (' + hits.length + ' of them)');
    }
    YTS.n++;
    YTS.at = new Date().toTimeString().slice(0, 8) + ' on ' + location.pathname;
    YTS.lines = out;
  }
  function ytsDescribe() {
    if (!YTS) return ['search list: not set up on this page'];
    return YTS.n ? ['search list: recorded ' + YTS.n + 'x, last at ' + YTS.at].concat(YTS.lines.map(function (l) { return '  ' + l; }))
      : ['search list: not recorded yet (tap YouTube\'s search first)'];
  }

  // ------------------------------------------------------------ YouTube: past searches get the fill-in arrow
  // The past searches showed an × where YouTube's app has the ↖ that puts a search in the box. YouTube's mobile site gives a past search
  // a Remove link (a.ytSuggestionComponentRemoveLink) and no arrow; only typed suggestions get
  // YouTube's own arrow button. With "searchFill" in the filters the page is marked
  // (html[data-detox-ysfill]), the filters' style draws that Remove link as the arrow, and a tap on
  // it puts the search in the box (the keyboard stays up, YouTube suggests from it) instead of
  // removing it. Removing is a long press on a past search, as in YouTube's app: a small dialog
  // asks first ("confirm": false = at once), then YouTube's own Remove link is clicked. A click on
  // the link with no finger behind it (VoiceOver) still removes. Old builds never mark the page, so
  // the filters' arrow never shows on a link that would remove. Since 671. A past search can also
  // be slid to the left to delete it (since 681, see "Swiping a past search"). Filters:
  // "searchFill": {"hold": 500, "confirm": true, "ask", "remove", "cancel", "swipe": {…}}; absent = off.
  var YSF = { touch: null, swallowUntil: 0, swallowRow: null, own: false, filled: 0, held: 0, removed: 0, log: [], dlg: null };
  var YSF_ROW = '.ytSuggestionComponentSuggestion', YSF_LINK = 'a.ytSuggestionComponentRemoveLink';

  function ysfRule() {
    var rule = S.site === 'youtube' && !cfg.mini ? R().searchFill : null;
    return rule && active(rule) ? rule : null;
  }
  function ysfNote(msg) {
    YSF.log.push(sgTime() + ' ' + msg);
    if (YSF.log.length > 6) YSF.log.shift();
  }
  function ysfMark() {
    var html = document.documentElement, on = !!ysfRule();
    if (html && html.hasAttribute('data-detox-ysfill') !== on) {
      if (on) html.setAttribute('data-detox-ysfill', ''); else html.removeAttribute('data-detox-ysfill');
    }
  }
  function ysfEl(t) {
    if (t && t.nodeType === 3) t = t.parentElement;
    return t && t.closest ? t : null;
  }
  // a past search: YouTube's personalized row, or any row with a Remove link
  function ysfPast(row) {
    return !!row && (row.classList.contains('ytSuggestionComponentPersonalizedSuggestion') || !!row.querySelector(YSF_LINK));
  }
  // the search as shown (the typed part and the rest), else the option's label
  function ysfQuery(row) {
    var left = row.querySelector('.ytSuggestionComponentLeftContainer');
    var q = norm(left ? left.textContent : '');
    if (!q) {
      var opt = row.querySelector('[role="option"]') || row;
      q = norm(opt.getAttribute('aria-label') || opt.textContent);
    }
    return q;
  }
  function ysfInput(row) {
    var a = document.activeElement;
    if (ytsInput(a)) return a;
    var box = row && row.closest('yt-searchbox, [role="search"], form, header');
    var i = box && box.querySelector('input');
    if (ytsInput(i)) return i;
    i = document.querySelector('yt-searchbox input, header input[type="search"], header input[type="text"]');
    return ytsInput(i) ? i : null;
  }

  // the search goes in the box, as YouTube's own arrow does it. On the phone (671) a value set
  // from script with an "input" event didn't reach the box, so the text is typed in as the keyboard
  // types (WebKit's own
  // editing: insertText over the whole of what's there, the same trusted beforeinput and input
  // events a key press makes); only if that does nothing is the value set by hand. 300 ms later the
  // note says whether the box still holds it.
  function ysfFill(row) {
    var q = ysfQuery(row), input = ysfInput(row);
    if (!q || !input) { ysfNote('arrow: ' + (!q ? 'no search text found' : 'no search box found')); return; }
    var how = '';
    try { if (document.activeElement !== input) input.focus(); } catch (e) { /* ignore */ }
    try {
      input.setSelectionRange(0, (input.value || '').length);
      if (document.execCommand && document.execCommand('insertText', false, q) && input.value === q) how = 'typed';
    } catch (e) { how = ''; }
    if (!how) {
      try {
        var desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        if (desc && desc.set) desc.set.call(input, q); else input.value = q;
      } catch (e) { input.value = q; }
      var ev;
      try { ev = new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: q }); }
      catch (e) { ev = document.createEvent('Event'); ev.initEvent('input', true, false); }
      input.dispatchEvent(ev);
      try { input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Unidentified' })); } catch (e) { /* ignore */ }
      how = 'set';
    }
    try { input.setSelectionRange(q.length, q.length); } catch (e) { /* ignore */ }
    YSF.filled++;
    var tag = how === 'typed' ? 'typed in' : 'set by hand (typing did nothing)';
    setTimeout(function () {
      var v = input.value || '';
      ysfNote('arrow: ' + q.length + ' chars ' + tag + ', 300 ms later the box ' +
        (v === q ? 'holds them' : 'has ' + v.length + ' chars' + (document.activeElement === input ? '' : ', not focused')));
    }, 300);
  }

  // YouTube's own Remove link, clicked for you (again with the full press if the row stays).
  // done(gone) once YouTube has redrawn the row (or after 1 s). "Gone" = out of the page, or the
  // same element now showing another search (a list that reuses its rows): then the full press is
  // never tried, or it would remove that other one.
  function ysfRemove(row, done) {
    var link = row && row.querySelector(YSF_LINK);
    if (!link) { ysfNote('remove: no Remove link in the row'); if (done) done(false); return; }
    var q = ysfQuery(row), finished = false, mo = null;
    function gone() { return !row.isConnected || !link.isConnected || ysfQuery(row) !== q; }
    function finish(ok) {
      if (finished) return;
      finished = true;
      if (mo) { try { mo.disconnect(); } catch (e) { /* ignore */ } }
      if (done) done(ok);
    }
    YSF.own = true;
    try { link.click(); } catch (e) { noteError('searchFill', e); } finally { YSF.own = false; }
    YSF.removed++;
    try {
      mo = new MutationObserver(function () { if (gone()) finish(true); });
      mo.observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    } catch (e) { mo = null; }
    setTimeout(function () {
      if (gone()) { ysfNote('remove: gone from the list'); finish(true); return; }
      var r = link.getBoundingClientRect(), init = { bubbles: true, cancelable: true, composed: true, view: window,
        clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0, detail: 1 };
      YSF.own = true;
      try {
        ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach(function (type) {
          var Ev = /^pointer/.test(type) && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
          link.dispatchEvent(new Ev(type, init));
        });
      } catch (e) { noteError('searchFill', e); } finally { YSF.own = false; }
      setTimeout(function () {
        var g = gone();
        ysfNote('remove: ' + (g ? 'gone after the full press' : 'still in the list'));
        finish(g);
      }, 500);
    }, 500);
  }

  // ---- Swiping a past search to the left. As in iOS lists: the row slides with the finger and a red Delete
  // shows in the room it leaves (#detox-ysw, the app's own box over the list, never a node in
  // YouTube's); let go past half the button and it stays open, a flick left opens it too; slide
  // past "full" (0.6) of the row's width and letting go deletes at once (a haptic when it gets
  // there). Open: a tap on Delete deletes, a tap anywhere else (the row included) only closes it,
  // and scrolling or typing closes it. Only past searches; the row's own touch-action is pan-y (the
  // filters' style), so a sideways slide never scrolls anything. Filters: searchFill.swipe
  // {"width": 88, "full": 0.6, "text": "Delete"}; absent = no swiping. Since 681.
  var YSW = { row: null, open: false, off: 0, rect: null, box: null, label: null, armed: false, timer: 0, check: 0,
    opened: 0, deleted: 0 };
  function yswRule() {
    var r = ysfRule(), sw = r && r.swipe;
    return sw ? (sw === true ? {} : sw) : null;
  }
  function yswWidth() { var sw = yswRule() || {}; return Math.max(60, +sw.width || 88); }
  function yswBox() {
    var sw = yswRule() || {};
    if (!YSW.box) {
      var dark = false;
      try { dark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { dark = false; }
      var b = document.createElement('div');
      b.id = 'detox-ysw';
      b.setAttribute('role', 'button');
      b.style.cssText = 'position:fixed;z-index:2147482500;overflow:hidden;display:none;left:0;top:0;width:0;height:0;' +
        'background:' + (dark ? '#ff453a' : '#ff3b30') + ';-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;touch-action:none';
      YSW.label = part(b, 'position:absolute;left:0;top:0;bottom:0;display:flex;align-items:center;justify-content:center;' +
        'color:#fff;font:500 16px -apple-system,system-ui,sans-serif;white-space:nowrap', '');
      YSW.box = b;
    }
    YSW.label.textContent = sw.text || 'Delete';
    YSW.label.style.width = yswWidth() + 'px';
    var host = document.body || document.documentElement;
    if (YSW.box.parentNode !== host) host.appendChild(YSW.box);
    return YSW.box;
  }
  // the row where it sits when closed
  function yswRect(row) {
    var r = row.getBoundingClientRect(), off = YSW.row === row ? YSW.off : 0;
    return { left: r.left - off, right: r.right - off, top: r.top, height: r.height, width: r.width };
  }
  function yswSet(row, off, ms) {
    var rect = YSW.rect;
    if (!row || !rect) return;
    row.style.transition = ms ? 'transform ' + ms + 'ms ease' : 'none';
    row.style.transform = off ? 'translateX(' + off + 'px)' : 'none';
    var b = yswBox();
    b.style.transition = ms ? 'left ' + ms + 'ms ease, width ' + ms + 'ms ease' : 'none';
    b.style.top = rect.top + 'px';
    b.style.height = rect.height + 'px';
    b.style.left = (rect.right + off) + 'px';
    b.style.width = Math.max(0, -off) + 'px';
    if (off < 0) b.style.display = 'block';
    YSW.off = off;
  }
  function yswStart(row) {
    if (YSW.row && YSW.row !== row) yswReset();
    clearTimeout(YSW.timer);
    if (YSW.row !== row) { YSW.rect = yswRect(row); YSW.row = row; YSW.off = 0; }
    YSW.armed = false;
  }
  function yswMove(row, off) {
    var full = (+(yswRule() || {}).full || 0.6) * YSW.rect.width, armed = off <= -full;
    if (armed !== YSW.armed) { YSW.armed = armed; if (armed) post({ type: 'haptic' }); }
    yswSet(row, off, 0);
  }
  function yswEnd(row, v) {
    var W = yswWidth(), off = YSW.off, full = (+(yswRule() || {}).full || 0.6) * YSW.rect.width;
    if (off <= -full) { yswDelete('slid all the way'); return; }
    if (v < 0.35 && (off < -W / 2 || (v < -0.35 && off < -12))) {
      yswSet(row, -W, 220);
      if (!YSW.open) { YSW.opened++; ysfNote('swipe: Delete shown'); }
      YSW.open = true;
      clearInterval(YSW.check);
      YSW.check = setInterval(function () { if (!YSW.row || !YSW.row.isConnected || !ysfRule()) yswReset(); }, 400);
      return;
    }
    yswClose(220);
  }
  function yswClose(ms) {
    var row = YSW.row;
    if (!row) return;
    YSW.open = false;
    clearInterval(YSW.check);
    yswSet(row, 0, ms);
    clearTimeout(YSW.timer);
    YSW.timer = setTimeout(function () { if (YSW.row === row && !YSW.open && !YSW.off) yswReset(); }, ms + 30);
  }
  function yswReset(only) {
    var row = YSW.row;
    if (only && row !== only) { if (only.style) { only.style.transition = ''; only.style.transform = ''; } return; }
    clearTimeout(YSW.timer);
    clearInterval(YSW.check);
    if (row) { row.style.transition = ''; row.style.transform = ''; }
    if (YSW.box) { YSW.box.style.transition = 'none'; YSW.box.style.display = 'none'; YSW.box.style.width = '0px'; }
    YSW.row = null;
    YSW.open = false;
    YSW.off = 0;
    YSW.armed = false;
  }
  function yswDelete(why) {
    var row = YSW.row;
    if (!row) return;
    YSW.open = false;
    clearInterval(YSW.check);
    yswSet(row, -YSW.rect.width, 200);
    YSW.deleted++;
    ysfNote('swipe: deleted (' + why + ')');
    setTimeout(function () {
      ysfRemove(row, function () { yswReset(row); });
    }, 200);
  }
  function yswVelocity(c) {
    var tr = c.trail, now = Date.now();
    if (tr.length < 2 || now - tr[tr.length - 1].t > 80) return 0;
    var first = tr[tr.length - 1];
    for (var i = tr.length - 2; i >= 0 && now - tr[i].t <= 100; i--) first = tr[i];
    var last = tr[tr.length - 1], dt = last.t - first.t;
    return dt > 0 ? (last.x - first.x) / dt : 0;
  }

  function ysfHold() {
    var c = YSF.touch, rule = ysfRule();
    if (!c || !rule) return;
    c.timer = 0;
    c.fired = true;
    YSF.held++;
    post({ type: 'haptic' });
    if (rule.confirm === false) { ysfRemove(c.row); return; }
    ysfDialog(c.row, rule);
  }

  // "Remove from search history?" over the page, in the middle of what the keyboard leaves
  function ysfDialog(row, rule) {
    ysfClose();
    var dark = false;
    try { dark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { dark = false; }
    var vv = window.visualViewport, vw = window.innerWidth || 390;
    var mid = vv ? vv.offsetTop + vv.height / 2 : (window.innerHeight || 800) / 2;
    var o = document.createElement('div');
    o.id = 'detox-ysf';
    o.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483000;background:rgba(0,0,0,0.5);' +
      '-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;touch-action:none';
    var card = part(o, 'position:absolute;left:50%;top:' + Math.round(mid) + 'px;transform:translate(-50%,-50%);width:' +
      Math.min(300, vw - 48) + 'px;box-sizing:border-box;padding:20px 20px 10px;border-radius:12px;background:' +
      (dark ? '#212121' : '#fff') + ';color:' + (dark ? '#f1f1f1' : '#0f0f0f') + ';font:400 14px Roboto,"Helvetica Neue",Arial,sans-serif;' +
      'box-shadow:0 4px 24px rgba(0,0,0,0.3)');
    part(card, 'font-size:16px;font-weight:500;line-height:22px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', ysfQuery(row));
    part(card, 'margin-top:8px;line-height:20px;color:' + (dark ? '#aaa' : '#606060'), rule.ask || 'Remove from search history?');
    var bar = part(card, 'display:flex;justify-content:flex-end;gap:4px;margin-top:14px');
    var bs = 'height:36px;line-height:36px;padding:0 14px;border-radius:18px;font-weight:500;font-size:14px';
    var cancel = part(bar, bs + ';color:' + (dark ? '#f1f1f1' : '#0f0f0f'), rule.cancel || 'Cancel');
    var remove = part(bar, bs + ';color:' + (dark ? '#3ea6ff' : '#065fd4'), rule.remove || 'Remove');
    cancel.setAttribute('role', 'button');
    remove.setAttribute('role', 'button');
    function act(el) {
      if (remove.contains(el)) { ysfClose(); ysfRemove(row); ysfNote('remove: confirmed'); }
      else if (cancel.contains(el) || !card.contains(el)) { ysfClose(); ysfNote('remove: cancelled'); }
    }
    var down = null;
    // the dialog's own touches: the search box keeps its focus (the keyboard stays up)
    o.addEventListener('touchstart', function (e) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      down = e.target;
    }, { passive: false });
    o.addEventListener('touchmove', function (e) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); }, { passive: false });
    o.addEventListener('touchend', function (e) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      var t = e.changedTouches && e.changedTouches[0];
      var el = t ? document.elementFromPoint(t.clientX, t.clientY) : null;
      var was = down;
      down = null;
      if (!el || !was) return;
      if ((remove.contains(was) && remove.contains(el)) || (cancel.contains(was) && cancel.contains(el)) ||
          (!card.contains(was) && !card.contains(el))) act(el);   // lifted where it went down
    }, { passive: false });
    o.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); act(e.target); });   // VoiceOver
    (document.body || document.documentElement).appendChild(o);
    YSF.dlg = o;
  }
  function ysfClose() {
    if (YSF.dlg && YSF.dlg.parentNode) YSF.dlg.parentNode.removeChild(YSF.dlg);
    YSF.dlg = null;
  }

  function setupSearchFill() {
    ysfMark();
    var opts = { capture: true, passive: false };
    function stop(e) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    }
    document.addEventListener('focusin', function (e) { if (ytsInput(e.target)) ysfMark(); }, true);
    window.addEventListener('touchstart', function (e) {
      var c = YSF.touch;
      if (c) { clearTimeout(c.timer); YSF.touch = null; }
      if (!ysfRule() || YSF.dlg) return;
      var t = ysfEl(e.target), p = e.touches[0];
      if (!p) return;
      if (t && YSW.open && YSW.box && YSW.box.contains(t)) {   // the red Delete
        YSF.touch = { del: true, x: p.clientX, y: p.clientY, moved: false };
        stop(e);
        return;
      }
      var row = t && t.closest(YSF_ROW);
      if (YSW.open && row !== YSW.row) {   // a touch anywhere else closes the open one, and a tap there does nothing else
        yswClose(220);
        YSF.touch = { closing: true, row: row, x: p.clientX, y: p.clientY, moved: false };
        return;
      }
      if (!row || e.touches.length !== 1) return;
      var link = t.closest(YSF_LINK), rule = ysfRule(), open = YSW.open && YSW.row === row;
      c = YSF.touch = { row: row, link: link, x: p.clientX, y: p.clientY, moved: false, fired: false, timer: 0,
        past: ysfPast(row), open: open, base: open ? YSW.off : 0, swipe: false, vertical: false, trail: [] };
      if (c.past && !open) c.timer = setTimeout(ysfHold, Math.max(250, +rule.hold || 500));
      if (link || open) stop(e);   // the arrow (no blur, no click, YouTube never hears of it), or an open row
    }, opts);
    window.addEventListener('touchmove', function (e) {
      var c = YSF.touch, p = e.touches[0];
      if (!c || !p) return;
      var dx = p.clientX - c.x, dy = p.clientY - c.y;
      if (!c.moved && Math.abs(dx) + Math.abs(dy) > 10) {
        c.moved = true;
        clearTimeout(c.timer);
        c.timer = 0;
      }
      if (c.del) { stop(e); return; }
      if (c.closing) return;
      if (c.past && !c.swipe && !c.vertical && !c.fired && yswRule()) {
        if (Math.abs(dx) >= 8 && Math.abs(dx) > Math.abs(dy) * 1.2 && (dx < 0 || c.open)) {
          c.swipe = true;
          clearTimeout(c.timer);
          c.timer = 0;
          yswStart(c.row);
        } else if (Math.abs(dy) >= 8 && Math.abs(dy) >= Math.abs(dx)) c.vertical = true;
      }
      if (c.swipe) {
        stop(e);
        c.trail.push({ t: Date.now(), x: p.clientX });
        if (c.trail.length > 8) c.trail.shift();
        yswMove(c.row, Math.max(-YSW.rect.width, Math.min(0, c.base + dx)));
        return;
      }
      if (c.link || c.fired || c.open) stop(e);
    }, opts);
    window.addEventListener('touchend', function (e) {
      var c = YSF.touch;
      if (!c) return;
      YSF.touch = null;
      clearTimeout(c.timer);
      if (c.del) {
        stop(e);
        if (!c.moved) yswDelete('Delete tapped');
        return;
      }
      if (c.closing) {
        if (!c.moved) { stop(e); YSF.swallowUntil = Date.now() + 800; YSF.swallowRow = c.row; }
        return;
      }
      if (c.swipe || c.open || c.fired || c.link) {
        stop(e);
        YSF.swallowUntil = Date.now() + 800;
        YSF.swallowRow = c.row;
      }
      if (c.swipe) { yswEnd(c.row, yswVelocity(c)); return; }
      if (c.open) { yswClose(220); return; }   // a tap on the open row only closes it
      if (c.link && !c.fired && !c.moved && ysfRule()) ysfFill(c.row);
    }, opts);
    window.addEventListener('touchcancel', function () {
      var c = YSF.touch;
      if (c) clearTimeout(c.timer);
      YSF.touch = null;
      if (c && c.swipe) yswEnd(c.row, 0);
    }, true);
    // scrolling the list or typing closes an open row
    window.addEventListener('scroll', function () { if (YSW.open && !YSF.touch) yswClose(220); }, { capture: true, passive: true });
    document.addEventListener('input', function (e) { if (YSW.row && ytsInput(e.target)) yswReset(); }, true);
    document.addEventListener('focusout', function (e) {
      if (!YSW.row || !ytsInput(e.target)) return;
      setTimeout(function () { if (!ytsInput(document.activeElement)) yswReset(); }, 300);
    }, true);
    // what the finger did here is the app's: YouTube's own pointer and mouse handlers never see it
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (YSF.own || !ysfRule()) return;
        var t = ysfEl(e.target);
        if (!t || !t.closest(YSF_ROW)) return;
        var c = YSF.touch, touch = e.pointerType === 'touch';
        if ((touch && (t.closest(YSF_LINK) || (c && (c.fired || c.swipe || c.open)) || (YSW.open && YSW.row && YSW.row.contains(t)))) ||
            ysfSwallow(t)) stop(e);
      }, opts);
    });
    window.addEventListener('click', function (e) {
      if (YSF.own || !ysfRule()) return;
      var t = ysfEl(e.target);
      if (t && t.closest(YSF_ROW) && ysfSwallow(t)) stop(e);
    }, opts);
    window.addEventListener('hashchange', function () { ysfClose(); yswReset(); });
  }
  // what follows a touch the app took (on the same row, within 0.8 s): not YouTube's
  function ysfSwallow(t) {
    var row = YSF.swallowRow;
    return Date.now() < YSF.swallowUntil && !!row && (!row.isConnected || row.contains(t));
  }
  function ysfDescribe() {
    var rule = R().searchFill;
    var s = !rule ? 'off' : !ysfRule() ? 'not on here' : 'on (' + (document.documentElement.hasAttribute('data-detox-ysfill') ? 'page marked' : 'page NOT marked') +
      '), filled ' + YSF.filled + 'x, held ' + YSF.held + 'x, removed ' + YSF.removed + 'x, swipe ' +
      (yswRule() ? 'on (Delete shown ' + YSW.opened + 'x, deleted by swiping ' + YSW.deleted + 'x' + (YSW.open ? ', one open now' : '') + ')' : 'off');
    return s + (YSF.log.length ? ' | ' + YSF.log.join(', ') : '');
  }

  // ------------------------------------------------------------ AI slop
  // What goes: what the sites label as AI, a community list of YouTube slop channels, and a list of
  // your own on all three sites (hold an account's name to block it); an AI-labelled post from an
  // account you follow gets a cover with "Show anyway", anyone else's goes; and Facebook's home keeps
  // only friends, groups and Pages you follow (a "hideItemsWithText" rule, Follow / Join). Nothing can
  // catch all of it: the sites label only some AI content, and judging the pixels is too unreliable.
  // The data part is near the top (YouTube's data; Instagram's in fdConnection). On the page:
  // - covers over the picture or video of AI-labelled posts (Instagram: its data, or the label's
  //   words in the post; Facebook: the label's words; YouTube: a video in Subscriptions or on a
  //   channel's page whose data has the label, and a video's own page, which also gets one when its
  //   channel is on a list). The cover keeps the post's size (nothing moves), pauses its video, and
  //   takes the taps meant for the post; "Show anyway" lifts it for that post.
  // - holding an account's name (YouTube: its picture, or a video) asks whether to block it;
  //   blocked accounts' posts already on the page go as other hidden posts do.
  // - on a blocked account's own page, a bar: "On your AI-slop list · Unblock" (YouTube: "On the
  //   community AI-slop list · Allow" for the community's).
  // ("slop" in a site's filters: hold, aiTexts, aiData (Instagram), community (YouTube), tiles,
  // tileSel, player, owner (YouTube), item, header (Facebook), texts; absent = off.)
  var SL_TILE_SEL = 'ytm-rich-item-renderer, ytm-video-with-context-renderer, ytm-compact-video-renderer, ytm-video-card-renderer, ' +
    'ytm-lockup-view-model, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytm-reel-item-renderer, ' +
    'ytm-compact-channel-renderer, ytm-channel-renderer';
  var SL_TEXTS = {
    ai: 'AI-labelled', aiSub: { instagram: 'Instagram marked this as made with AI', facebook: 'Facebook marked this as made with AI', youtube: 'YouTube marked this as made with AI' },
    own: 'On your AI-slop list', list: 'On the community AI-slop list', show: 'Show anyway', watch: 'Watch anyway', back: 'Go back',
    unblock: 'Unblock', allow: 'Allow', block: 'Block', cancel: 'Cancel',
    askBlock: 'Hide everything from this account in Socials, as AI slop?', askUnblock: 'It\'s on your AI-slop list.',
    askAllow: 'It\'s on the community AI-slop list. Allow it?'
  };
  function slT(rule, k) {
    var t = rule && rule.texts && rule.texts[k];
    if (typeof t === 'string' && t) return t;
    var d = SL_TEXTS[k];
    return d && typeof d === 'object' ? d[S.site] || '' : d || '';
  }

  function slItemSel(rule) {
    if (rule && rule.item) return rule.item;
    return S.site === 'facebook' ? FL_POST : 'article';
  }

  // The box around a post's picture or video, the size it's drawn at (a carousel: the box you see
  // through, not the strip of all its pictures).
  function slMediaBox(item) {
    var best = null, area = 0, els = item.querySelectorAll('video, img');
    for (var i = 0; i < els.length; i++) {
      var r = els[i].getBoundingClientRect();
      if (r.width < 100 || r.height < 70) continue;
      if (r.width * r.height > area) { best = els[i]; area = r.width * r.height; }
    }
    if (!best) return null;
    var r0 = best.getBoundingClientRect(), box = best.parentElement;
    for (var a = best.parentElement, d = 0; a && a !== item && d < 8; a = a.parentElement, d++) {
      var r1 = a.getBoundingClientRect();
      if (Math.abs(r1.width - r0.width) <= 12 && Math.abs(r1.height - r0.height) <= 12) box = a;
      else if (r1.height > r0.height + 12) break;
    }
    return box && box !== item ? box : null;
  }

  function slCoverOf(box) {
    var kids = box ? box.children : [];
    for (var i = 0; i < kids.length; i++) if (kids[i].classList && kids[i].classList.contains('detox-slop-cover')) return kids[i];
    return null;
  }

  function slCovered(v) {
    var b = v && v.closest ? v.closest('[data-detox-slopbox]') : null;
    return !!(b && slCoverOf(b));
  }

  function slPauseIn(box) {
    var vids = box.querySelectorAll('video');
    for (var i = 0; i < vids.length; i++) {
      var v = vids[i];
      if (!v.paused) asApp('pause', function () { try { v.pause(); } catch (e) { /* ignore */ } });
    }
  }

  // kind: 'ai', 'own', 'list'; opts: box (cover this), keys (the account, for Unblock / Allow),
  // watch (a video's own page: Watch anyway, Go back)
  function slCover(item, key, kind, opts) {
    opts = opts || {};
    if (SLOP.shown[key]) return null;
    var box = opts.box || slMediaBox(item) || (opts.whole ? item : null);
    if (!box || !box.isConnected) return null;
    var c = slCoverOf(box);
    if (c && c.getAttribute('data-key') === key) return c;
    if (c) c.remove();
    var rule = slRule();
    if (getComputedStyle(box).position === 'static') { box.style.position = 'relative'; box.setAttribute('data-detox-slopstatic', '1'); }
    var r = box.getBoundingClientRect(), small = r.height < 150 || r.width < 220;
    c = document.createElement('div');
    c.className = 'detox-slop-cover';
    c.setAttribute('data-key', key);
    c.style.cssText = 'position:absolute;left:0;top:0;right:0;bottom:0;z-index:' + (opts.z || 60) + ';display:flex;flex-direction:column;' +
      'align-items:center;justify-content:center;gap:' + (small ? 3 : 8) + 'px;padding:10px;box-sizing:border-box;' +
      'background:rgba(24,24,27,0.8);-webkit-backdrop-filter:blur(26px) saturate(0.7);backdrop-filter:blur(26px) saturate(0.7);' +
      'color:#fff;text-align:center;font:600 ' + (small ? 13 : 16) + 'px -apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;' +
      'line-height:1.25;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;touch-action:pan-y;border-radius:inherit;overflow:hidden';
    part(c, '', kind === 'ai' ? slT(rule, 'ai') : kind === 'own' ? slT(rule, 'own') : slT(rule, 'list'));
    if (!small && kind === 'ai') part(c, 'font-weight:400;font-size:13px;opacity:0.75;max-width:280px', slT(rule, 'aiSub'));
    var row = part(c, 'display:flex;gap:8px;margin-top:' + (small ? 2 : 6) + 'px;flex-wrap:wrap;justify-content:center');
    var bs = 'padding:' + (small ? '5px 12px' : '8px 18px') + ';border-radius:999px;background:rgba(255,255,255,0.2);font-weight:600;font-size:' +
      (small ? 12 : 14) + 'px;cursor:pointer';
    function btn(act, text) {
      var b = part(row, bs, text);
      b.setAttribute('role', 'button');
      b.setAttribute('data-act', act);
      return b;
    }
    if (opts.watch) btn('back', slT(rule, 'back'));
    btn('show', opts.watch ? slT(rule, 'watch') : slT(rule, 'show'));
    if (opts.keys && kind === 'own') btn('unblock', slT(rule, 'unblock'));
    if (opts.keys && kind === 'list') btn('allow', slT(rule, 'allow'));
    c.__keys = opts.keys || null;
    c.__watch = !!opts.watch;
    slCoverEvents(c);
    box.appendChild(c);
    box.setAttribute('data-detox-slopbox', key);
    slPauseIn(box);
    SLOP.covered++;
    return c;
  }

  // The cover's own touches: scrolling through it works (pan-y), a tap does nothing under it (no
  // click reaches the post), a tap on a button acts.
  function slCoverEvents(c) {
    var down = null;
    function stop(e) { e.stopPropagation(); }
    c.addEventListener('touchstart', function (e) {
      stop(e);
      var p = e.touches && e.touches[0];
      down = p && e.touches.length === 1 ? { x: p.clientX, y: p.clientY, t: e.target } : null;
    }, { passive: true });
    c.addEventListener('touchmove', function (e) {
      stop(e);
      var p = e.touches && e.touches[0];
      if (down && p && Math.abs(p.clientX - down.x) + Math.abs(p.clientY - down.y) > 10) down = null;
    }, { passive: true });
    c.addEventListener('touchend', function (e) {
      stop(e);
      var d = down;
      down = null;
      if (!d) return;
      if (e.cancelable) e.preventDefault();
      var b = d.t && d.t.closest ? d.t.closest('[data-act]') : null;
      if (b && c.contains(b)) slAct(c, b.getAttribute('data-act'));
    }, { passive: false });
    c.addEventListener('touchcancel', function (e) { stop(e); down = null; });
    c.addEventListener('click', function (e) {   // VoiceOver, a keyboard
      e.preventDefault();
      stop(e);
      var b = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
      if (b && c.contains(b)) slAct(c, b.getAttribute('data-act'));
    });
    ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'dblclick'].forEach(function (n) { c.addEventListener(n, stop); });
  }

  function slUncover(c) {
    if (!c) return;
    var box = c.parentElement;
    c.remove();
    if (box) {
      box.removeAttribute('data-detox-slopbox');
      if (box.getAttribute('data-detox-slopstatic')) { box.style.removeProperty('position'); box.removeAttribute('data-detox-slopstatic'); }
    }
  }

  function slAct(c, act) {
    var key = c.getAttribute('data-key') || '', keys = c.__keys;
    if (act === 'back') { slNote('cover: went back'); try { history.back(); } catch (e) { /* ignore */ } return; }
    if (act === 'unblock' && keys) slUnblock(keys);
    if (act === 'allow' && keys) slAllow(keys);
    SLOP.shown[key] = 1;
    SLOP.shownN++;
    var box = c.parentElement, watch = c.__watch;
    slUncover(c);
    slNote('cover: ' + act + ' (' + key.slice(0, 24) + ')');
    if (watch && act !== 'back') {
      var v = box && box.querySelector('video');
      try { if (v && v.paused) v.play().catch(function () { /* YouTube's own button then */ }); } catch (e) { /* ignore */ }
    }
  }

  // ---- your own list
  function slBlock(who) {
    var keys = slExpand(who.keys);
    slSave(function (s) { keys.forEach(function (k) { s.b[k] = { n: who.name || keys[0], t: Date.now() }; delete s.a[k]; }); });
    SLOP.blocked++;
    slNote('blocked ' + (who.name || keys[0]));
    schedule(30);
  }

  function slUnblock(keys) {
    keys = slExpand(keys);
    slSave(function (s) { keys.forEach(function (k) { delete s.b[k]; }); });
    SLOP.unblocked++;
    slNote('unblocked ' + keys[0]);
    slUnhide();
    schedule(30);
  }

  function slAllow(keys) {
    keys = slExpand(keys);
    slSave(function (s) { keys.forEach(function (k) { s.a[k] = { t: Date.now() }; delete s.b[k]; }); });
    SLOP.allowed++;
    slNote('allowed ' + keys[0]);
    slUnhide();
    schedule(30);
  }

  // what the list hid comes back (looked at again on the next check: what's still on it goes again)
  function slUnhide() {
    var els = qsa('[' + HIDDEN + '="slop"]');
    for (var i = 0; i < els.length; i++) {
      if (els[i].__detoxKey) delete S.hiddenKeys[els[i].__detoxKey];
      unmark(els[i]);
    }
    var vs = qsa('[' + VEIL + '="slop"]');
    for (var j = 0; j < vs.length; j++) unveil(vs[j]);
    SLOP.checked = null;
  }

  // ---- holding an account's name
  // Instagram: its name (a picture held is the big profile picture's); YouTube: a channel's name
  // or picture, or a video (its channel); Facebook: a name with a link, or a name at the top of a
  // post (Facebook's mobile site has few real links: the name is then what's kept).
  function slYtTileKeys(tile) {
    var a = tile.querySelector('a[href^="/@"], a[href^="/channel/UC"], a[href*="youtube.com/@"], a[href*="youtube.com/channel/UC"]');
    var k = a && slKeysOfHref(a.getAttribute('href'));
    if (k) return { keys: slExpand(k), name: slYtName(a, k[0]) };
    var vid = slTileVid(tile), o = vid && SLOP.owner[vid];
    if (o) { var ks = slKeys(o); return { keys: ks, name: ks[0] }; }
    return { keys: [], name: '' };
  }

  function slYtName(a, fallback) {
    var t = norm(a.textContent);
    if (!t) t = norm(a.getAttribute('aria-label') || '').replace(/^Go to channel\s*/i, '');
    return (t || fallback || '').slice(0, 60);
  }

  function slTileVid(tile) {
    var a = tile.querySelector('a[href*="/watch?v="], a[href*="/shorts/"]');
    var m = a && /(?:[?&]v=|\/shorts\/)([\w-]{11})/.exec(a.getAttribute('href') || '');
    return m ? m[1] : '';
  }

  function slOuterTile(el, sel) {
    var out = null;
    for (var a = el, d = 0; a && a !== document.body && d < 16; a = a.parentElement, d++) {
      try { if (a.matches(sel)) out = a; } catch (e) { return null; }
    }
    return out;
  }

  function slHoldWho(t, rule) {
    var a = t.closest('a[href]'), k;
    if (S.site === 'instagram') {
      if (!a || t.closest('img, video, canvas') || !norm(a.textContent)) return null;
      k = slKeysOfHref(a.getAttribute('href'));
      return k ? { keys: k, name: norm(a.textContent).slice(0, 40) } : null;
    }
    if (S.site === 'youtube') {
      if (t.closest('#player-container-id, #player, .player-container, ' + YSF_ROW + ', ytm-comment-renderer, ytm-comment-view-model, ytm-pivot-bar-renderer, header')) return null;
      k = a && slKeysOfHref(a.getAttribute('href'));
      if (k) return { keys: slExpand(k), name: slYtName(a, k[0]) };
      var tile = slOuterTile(t, rule.tileSel || SL_TILE_SEL);
      if (!tile) return null;
      var tk = slYtTileKeys(tile);
      return tk.keys.length ? tk : null;
    }
    if (S.site === 'facebook') {
      k = a && slKeysOfHref(a.getAttribute('href'));
      if (k) return { keys: k, name: norm(a.textContent).slice(0, 60) || k[0] };
      var item = t.closest(slItemSel(rule));
      if (!item) return null;
      var ir = item.getBoundingClientRect(), tr = t.getBoundingClientRect(), txt = norm(t.textContent);
      if (tr.top - ir.top > (+rule.header || 90) || txt.length < 2 || txt.length > 60 || t.querySelector('img, svg, video') ||
          /^(·\s*)?(\d+\s*[smhdwy]|Follow|Join|Sponsored|מעקב|הצטרפות|ממומן)$/i.test(txt)) return null;
      return { keys: ['name:' + txt.toLowerCase()], name: txt };
    }
    return null;
  }

  function slTouchClear() {
    var c = SLOP.touch;
    if (c) clearTimeout(c.timer);
    SLOP.touch = null;
  }

  function slHoldFire() {
    var c = SLOP.touch, rule = slRule();
    if (!c || !rule) return;
    c.timer = 0;
    c.fired = true;
    SLOP.held++;
    post({ type: 'haptic' });
    var who = c.who, keys = slExpand(who.keys);
    var why = slWhy(keys, S.site === 'youtube' ? slCommunity(rule) : null);
    if (why === 'own') {
      slDialog(who.name, slT(rule, 'askUnblock'), slT(rule, 'unblock'), false, function () { slUnblock(keys); });
    } else if (why === 'list') {
      slDialog(who.name, slT(rule, 'askAllow'), slT(rule, 'allow'), false, function () { slAllow(keys); });
    } else {
      slDialog(who.name, slT(rule, 'askBlock'), slT(rule, 'block'), true, function () { slBlock({ keys: keys, name: who.name }); });
    }
  }

  // the app's own question over the page (built like the past searches' one)
  function slDialog(title, text, okText, red, onOk) {
    slDialogClose();
    var rule = slRule(), dark = false;
    try { dark = window.matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { dark = false; }
    var vw = window.innerWidth || 390, vh = window.innerHeight || 800;
    var o = document.createElement('div');
    o.id = 'detox-slop-dlg';
    o.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;z-index:2147483000;background:rgba(0,0,0,0.45);' +
      '-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;touch-action:none';
    var card = part(o, 'position:absolute;left:50%;top:' + Math.round(vh / 2) + 'px;transform:translate(-50%,-50%);width:' +
      Math.min(300, vw - 48) + 'px;box-sizing:border-box;padding:20px 20px 10px;border-radius:14px;background:' +
      (dark ? '#262626' : '#fff') + ';color:' + (dark ? '#f5f5f5' : '#111') + ';font:400 14px -apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;' +
      'box-shadow:0 4px 24px rgba(0,0,0,0.3)');
    part(card, 'font-size:16px;font-weight:600;line-height:22px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap', title);
    part(card, 'margin-top:6px;line-height:20px;color:' + (dark ? '#a8a8a8' : '#666'), text);
    var bar = part(card, 'display:flex;justify-content:flex-end;gap:4px;margin-top:14px');
    var bs = 'height:36px;line-height:36px;padding:0 14px;border-radius:18px;font-weight:600;font-size:14px';
    var cancel = part(bar, bs + ';color:' + (dark ? '#f5f5f5' : '#111'), slT(rule, 'cancel'));
    var ok = part(bar, bs + ';color:' + (red ? (dark ? '#ff6961' : '#e0245e') : (dark ? '#4cb5f9' : '#0095f6')), okText);
    cancel.setAttribute('role', 'button');
    ok.setAttribute('role', 'button');
    function act(el) {
      if (ok.contains(el)) { slDialogClose(); try { onOk(); } catch (e) { noteError('slop', e); } }
      else if (cancel.contains(el) || !card.contains(el)) { slDialogClose(); slNote('hold: cancelled'); }
    }
    var down = null;
    o.addEventListener('touchstart', function (e) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); down = e.target; }, { passive: false });
    o.addEventListener('touchmove', function (e) { if (e.cancelable) e.preventDefault(); e.stopPropagation(); }, { passive: false });
    o.addEventListener('touchend', function (e) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      var t = e.changedTouches && e.changedTouches[0];
      var el = t ? document.elementFromPoint(t.clientX, t.clientY) : null;
      var was = down;
      down = null;
      if (!el || !was) return;
      if ((ok.contains(was) && ok.contains(el)) || (cancel.contains(was) && cancel.contains(el)) ||
          (!card.contains(was) && !card.contains(el))) act(el);   // lifted where it went down
    }, { passive: false });
    o.addEventListener('click', function (e) { e.preventDefault(); e.stopPropagation(); act(e.target); });   // VoiceOver
    (document.body || document.documentElement).appendChild(o);
    SLOP.dlg = o;
  }

  function slDialogClose() {
    if (SLOP.dlg && SLOP.dlg.parentNode) SLOP.dlg.parentNode.removeChild(SLOP.dlg);
    SLOP.dlg = null;
  }

  function setupSlop() {
    window.addEventListener('touchstart', function (e) {
      slTouchClear();
      var rule = slRule();
      if (!rule || SLOP.dlg || !e.touches || e.touches.length !== 1) return;
      var hold = rule.hold == null ? 550 : +rule.hold;
      if (!(hold > 0)) return;
      var t = e.target, p = e.touches[0];
      if (!t || t.nodeType !== 1 || !p || S.lastPage === 'stories') return;
      // a finger that stops the page coasting, and rests there, isn't asking anything
      if (Date.now() - (SLOP.scrollAt || 0) < 300) return;
      if (t.closest('[id^="detox-"], .detox-slop-cover, .detox-notice, input, textarea, [contenteditable], [role="dialog"]')) return;
      var who = null;
      try { who = slHoldWho(t, rule); } catch (err) { noteError('slop', err); }
      if (!who || !who.keys || !who.keys.length) return;
      SLOP.touch = { who: who, x: p.clientX, y: p.clientY, fired: false, timer: setTimeout(slHoldFire, Math.max(300, hold)) };
    }, { capture: true, passive: true });
    window.addEventListener('touchmove', function (e) {
      var c = SLOP.touch, p = e.touches && e.touches[0];
      if (!c || !p || c.fired) return;
      if (Math.abs(p.clientX - c.x) + Math.abs(p.clientY - c.y) > 10) slTouchClear();
    }, { capture: true, passive: true });
    window.addEventListener('touchend', function (e) {
      var c = SLOP.touch;
      if (!c) return;
      slTouchClear();
      if (!c.fired) return;
      // the finger that held: nothing under it hears of it (no link opens), the question stays
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      SLOP.swallowUntil = Date.now() + 800;
    }, { capture: true, passive: false });
    window.addEventListener('touchcancel', slTouchClear, true);
    window.addEventListener('scroll', function () {
      SLOP.scrollAt = Date.now();
      if (SLOP.touch && !SLOP.touch.fired) slTouchClear();
    }, { capture: true, passive: true });
    ['click', 'mouseup', 'pointerup', 'mousedown'].forEach(function (type) {
      window.addEventListener(type, function (e) {
        if (Date.now() > SLOP.swallowUntil || (SLOP.dlg && SLOP.dlg.contains(e.target))) return;
        e.preventDefault();
        e.stopPropagation();
        if (e.stopImmediatePropagation) e.stopImmediatePropagation();
      }, true);
    });
    // a covered video that starts (the site's autoplay) stops again
    document.addEventListener('play', function (e) {
      var v = e.target;
      if (!v || v.tagName !== 'VIDEO' || !slCovered(v)) return;
      setTimeout(function () { if (slCovered(v) && !v.paused) asApp('pause', function () { try { v.pause(); } catch (err) { /* ignore */ } }); }, 0);
    }, true);
  }

  // ---- what's on the page
  function slTextHits(rule) {
    var now = Date.now(), texts = list(rule.aiTexts);
    if (!texts.length) return [];
    if (now - SLOP.textAt > 1000) { SLOP.textAt = now; SLOP.textHits = findTextAll(texts.map(label), 80); }
    return SLOP.textHits;
  }

  function slIgCode(art) {
    var links = art.querySelectorAll('a[href*="/p/"], a[href*="/reel/"]');
    for (var i = 0; i < links.length; i++) {
      var m = /\/(?:p|reel)\/([\w-]{5,})/.exec(links[i].getAttribute('href') || '');
      if (m) return m[1];
    }
    return '';
  }

  function slIgAuthor(art) {
    var links = art.querySelectorAll('a[href]');
    for (var i = 0; i < links.length && i < 12; i++) {
      var k = slKeysOfHref(links[i].getAttribute('href'));
      if (k) return k[0];
    }
    return '';
  }

  function slInstagram(page, rule) {
    var sel = slItemSel(rule), hits = slTextHits(rule), labelled = [];
    hits.forEach(function (el) { var it = el.closest(sel); if (it) labelled.push(it); });
    var arts = qsa(sel);
    for (var i = 0; i < arts.length; i++) {
      var art = arts[i];
      if (art.closest('[' + HIDDEN + '],[' + VEIL + ']')) continue;
      if (page === 'home') {
        var who = slIgAuthor(art);
        if (who && slWhy([who], null) === 'own') { hideItem(art, 'slop', false); continue; }
      }
      var code = slIgCode(art);
      if ((code && SLOP.aiPost[code]) || labelled.indexOf(art) >= 0) slCover(art, 'i:' + (code || itemKey(art)), 'ai');
    }
  }

  function slFacebook(page, rule) {
    var sel = slItemSel(rule), hits = slTextHits(rule);
    hits.forEach(function (el) {
      var it = itemForText(el, { container: sel }) || el.closest(sel) || feedItemOf(el, {});
      if (it && !it.closest('[' + HIDDEN + '],[' + VEIL + ']')) slCover(it, 'f:' + (it.getAttribute('data-tracking-duration-id') || itemKey(it)), 'ai', { whole: true });
    });
    if (page !== 'home') return;
    var s = slStore(), names = [], keys = Object.keys(s.b);
    keys.forEach(function (k) { if (k.indexOf('name:') === 0 && s.b[k] && s.b[k].n) names.push(label(s.b[k].n)); });
    var now = Date.now();
    if (names.length && now - SLOP.nameAt > 1000) { SLOP.nameAt = now; SLOP.nameHits = findTextAll(names, 80); }
    if (names.length) SLOP.nameHits.forEach(function (el) {
      var it = el.isConnected && itemForText(el, { container: sel });
      if (!it) return;
      var ir = it.getBoundingClientRect(), er = el.getBoundingClientRect();
      if (er.top - ir.top <= (+rule.header || 90)) hideItem(it, 'slop', false);
    });
    if (keys.length) {
      var items = qsa(sel);
      for (var i = 0; i < items.length; i++) {
        var it2 = items[i];
        if (it2.closest('[' + HIDDEN + '],[' + VEIL + ']')) continue;
        var links = it2.querySelectorAll('a[href]');
        for (var j = 0; j < links.length && j < 8; j++) {
          var k = slKeysOfHref(links[j].getAttribute('href'));
          if (k && slWhy(k, null) === 'own') { hideItem(it2, 'slop', false); break; }
        }
      }
    }
  }

  function slYouTube(page, rule) {
    var sel = rule.tileSel || SL_TILE_SEL, community = page === 'subscriptions' || page === 'channel' ? null : slCommunity(rule);
    var keep = page === 'subscriptions' || page === 'channel';
    if (!SLOP.checked || SLOP.checkedRev !== SLOP.rev) { SLOP.checked = new WeakMap(); SLOP.checkedRev = SLOP.rev; }
    var tiles = qsa(sel);
    for (var i = 0; i < tiles.length; i++) {
      var tile = tiles[i];
      if (tile.parentElement && tile.parentElement.closest(sel)) continue;   // the outer one only
      if (tile.closest('[' + HIDDEN + '],[' + VEIL + ']')) continue;
      var sig = (tile.querySelector('a[href]') || {}).href || '', vid = slTileVid(tile);
      var seen = SLOP.checked.get(tile);
      if (seen && seen.sig === sig && seen.page === page && !(vid && keep && SLOP.aiVideo[vid] && !slCoverOf(slMediaBox(tile) || tile))) continue;
      SLOP.checked.set(tile, { sig: sig, page: page });
      var tk = slYtTileKeys(tile);
      if (slWhy(tk.keys, community)) { hideItem(tile, 'slop', false); continue; }
      if (vid && SLOP.aiVideo[vid]) {
        if (keep) slCover(tile, 'v:' + vid, 'ai');
        else hideItem(tile, 'slop', false);
      }
    }
    slWatchCover(page, rule);
  }

  // A video's own page: covered (paused) when YouTube's data has its AI label, or its channel is on
  // a list. "Watch anyway" for this video; "Go back".
  function slWatchCover(page, rule) {
    var id = page === 'watch' ? watchId() : '', cur = SLOP.wcover;
    if (cur && (cur.id !== id || !cur.el.isConnected)) { slUncover(cur.el); SLOP.wcover = null; cur = null; }
    if (!id || SLOP.shown['w:' + id] || miniMode) return;
    var w = SLOP.watch[id] || {}, keys = w.owner ? slKeys(w.owner) : [];
    if (!keys.length) {
      var a = document.querySelector(rule.owner || 'ytm-slim-owner-renderer a[href], ytm-video-owner-renderer a[href], .slim-owner-icon-and-title[href]');
      keys = (a && slExpand(slKeysOfHref(a.getAttribute('href')) || [])) || [];
    }
    var why = slWhy(keys, slCommunity(rule)), kind = why || (w.ai ? 'ai' : '');
    if (!kind) return;
    var box = document.querySelector(rule.player || '#player-container-id');
    if (!box) return;
    var c = slCover(null, 'w:' + id, kind, { box: box, keys: why ? keys : null, watch: true, z: 2000 });
    if (c) SLOP.wcover = { id: id, el: c };
  }

  // the bar on the own page of an account on a list
  function slPageKeys(page) {
    if (S.site === 'youtube') return page === 'channel' ? slKeysOfHref(location.pathname) : null;
    if (S.site === 'instagram') return page === 'other' ? slKeysOfHref(location.pathname) : null;
    if (S.site === 'facebook') return page === 'other' ? slKeysOfHref(location.pathname + location.search) : null;
    return null;
  }

  function slBar(rule, page) {
    var keys = slPageKeys(page);
    keys = keys ? slExpand(keys) : null;
    var why = keys ? slWhy(keys, S.site === 'youtube' ? slCommunity(rule) : null) : '';
    var b = SLOP.bar, sig = why ? why + ' ' + keys.join(' ') : '';
    if (b && (b.getAttribute('data-sig') !== sig || !b.isConnected)) { b.remove(); SLOP.bar = b = null; }
    if (!why || b) return;
    b = document.createElement('div');
    b.id = 'detox-slop-bar';
    b.setAttribute('data-sig', sig);
    b.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:' + (INSET_BOTTOM + 70) + 'px;z-index:2147482500;' +
      'display:flex;align-items:center;gap:12px;max-width:calc(100% - 32px);box-sizing:border-box;padding:9px 10px 9px 16px;border-radius:22px;' +
      'background:rgba(28,28,30,0.94);color:#fff;font:500 14px -apple-system,BlinkMacSystemFont,Roboto,"Helvetica Neue",Arial,sans-serif;' +
      'box-shadow:0 2px 12px rgba(0,0,0,0.3);-webkit-user-select:none;user-select:none;white-space:nowrap';
    part(b, 'overflow:hidden;text-overflow:ellipsis', why === 'own' ? slT(rule, 'own') : slT(rule, 'list'));
    var btn = part(b, 'padding:6px 12px;border-radius:16px;background:rgba(255,255,255,0.18);font-weight:600', why === 'own' ? slT(rule, 'unblock') : slT(rule, 'allow'));
    btn.setAttribute('role', 'button');
    var down = false;
    function go(e) {
      if (e.cancelable) e.preventDefault();
      e.stopPropagation();
      if (why === 'own') slUnblock(keys); else slAllow(keys);
      b.remove();
      SLOP.bar = null;
    }
    btn.addEventListener('touchstart', function (e) { e.stopPropagation(); down = true; }, { passive: true });
    btn.addEventListener('touchend', function (e) { if (down) go(e); down = false; }, { passive: false });
    btn.addEventListener('click', go);
    (document.body || document.documentElement).appendChild(b);
    SLOP.bar = b;
  }

  function slClearAll() {
    qsa('.detox-slop-cover').forEach(slUncover);
    SLOP.wcover = null;
    if (SLOP.bar) { SLOP.bar.remove(); SLOP.bar = null; }
  }

  function runSlop(page) {
    var rule = slRule();
    if (!rule || cfg.sheet) { if (SLOP.bar || SLOP.wcover || SLOP.covered) slClearAll(); return; }
    if (S.site === 'youtube') slYouTube(page, rule);
    else if (S.site === 'instagram') slInstagram(page, rule);
    else if (S.site === 'facebook') slFacebook(page, rule);
    // covered videos stay paused (a site may start one without a play event the app sees)
    var boxes = qsa('[data-detox-slopbox]');
    for (var i = 0; i < boxes.length; i++) if (slCoverOf(boxes[i])) slPauseIn(boxes[i]);
    slBar(rule, page);
  }

  function slDescribe() {
    var rule = slRule();
    if (!rule) return [R().slop ? 'AI slop: not on (a setting)' : 'AI slop: off'];
    var s = slStore(), own = Object.keys(s.b), allowed = Object.keys(s.a).length, com = S.site === 'youtube' ? slCommunity(rule) : null;
    var names = [];
    own.forEach(function (k) { var n = s.b[k] && s.b[k].n; if (n && names.indexOf(n) < 0 && names.length < 8) names.push(n); });
    var out = ['AI slop: on; your list ' + own.length + ' keys' + (names.length ? ' (' + names.join(', ') + ')' : '') + ', allowed ' + allowed +
      (S.site === 'youtube' ? '; community list ' + (com ? SLOP.communityN + ' channels' : 'off') : '') +
      '; held ' + SLOP.held + 'x, blocked ' + SLOP.blocked + 'x, unblocked ' + SLOP.unblocked + 'x, allowed ' + SLOP.allowed + 'x' +
      '; out of the data: ' + SLOP.out.own + ' yours, ' + SLOP.out.list + ' community, ' + SLOP.out.ai + ' AI-labelled' +
      (S.site === 'youtube' ? ' (' + SLOP.data + ' responses looked into)' : '') +
      '; covered ' + SLOP.covered + 'x, shown anyway ' + SLOP.shownN + 'x; on the page now: ' + qsa('.detox-slop-cover').length + ' covers, ' +
      qsa('[' + HIDDEN + '="slop"]').length + ' hidden' + (SLOP.bar ? ', the list bar' : '')];
    var hits = list(rule.aiTexts).length ? findTextAll(list(rule.aiTexts).map(norm), 20) : [];
    out.push('  AI label words on the page now: ' + hits.length + (hits.length ? ' (' + hits.slice(0, 4).map(function (el) { return norm(el.textContent).slice(0, 30); }).join(', ') + ')' : ''));
    if (S.site === 'instagram') {
      var f = Object.keys(SLOP.fields);
      out.push('  AI fields in the feed data: ' + (f.length ? f.slice(0, 14).map(function (k) { return k + ' x' + SLOP.fields[k]; }).join(', ') : 'none seen') +
        '; posts marked AI by their data ' + Object.keys(SLOP.aiPost).length);
    }
    if (S.site === 'youtube') {
      var id = watchId(), w = id && SLOP.watch[id];
      if (id) out.push('  this video: ' + (w ? 'label ' + (w.ai || 'none') + ', channel ' + (w.owner ? slKeys(w.owner).join(' / ') : 'not found in its data') +
        (w.cands.length ? '; texts that might be the label: ' + w.cands.join(' | ') : '; no label-like texts in its data') : 'its data wasn\'t seen') +
        (SLOP.wcover ? ', covered now' : ''));
      out.push('  AI-labelled videos seen in feeds ' + Object.keys(SLOP.aiVideo).length + ', video owners known ' + SLOP.ownerN + ', channel names paired ' + (SLOP.aliasN / 2));
    }
    if (SLOP.log.length) out.push('  latest: ' + SLOP.log.join(' | '));
    return out;
  }

  // ------------------------------------------------------------ wiring
  if (redirect(location.href, true)) return;
  if (!cfg.mini) { try { siteStyle(); } catch (e) { noteError('style', e); } }

  ['pushState', 'replaceState'].forEach(function (name) {
    var orig = history[name];
    history[name] = function (state, title, url) {
      if (url != null) {
        var target = null;
        try { target = new URL(url, location.href); } catch (e) { target = null; }
        if (target && target.origin === location.origin) {
          if (swipeLocked(location.pathname, target.pathname)) { location.replace(location.href); return; }
          if (redirect(target.href, name === 'replaceState')) return;
          if (name === 'pushState' && ovOn() && /^\/watch/.test(target.pathname) && !/^\/watch/.test(location.pathname)) {
            OV.inside++;
            ovNote('a video opened inside ' + pageOf(location.pathname) + ', not over it');
          }
          leavingWatch(location.pathname, target.pathname, S.watchId);
        }
      }
      var res = orig.apply(this, arguments);
      changed();
      return res;
    };
  });
  window.addEventListener('popstate', function () {
    leavingWatch(S.path, location.pathname, S.watchId);
    if (!/^\/watch/.test(location.pathname)) S.watchId = null;
    changed();
  });
  // ------------------------------------------------------------ do the main filters still find things?
  // The sites change their pages, and a filter that no longer finds what it looks for does nothing
  // without a word. Each check in the site's "health" (filters) names something that is always there
  // on a page that's up, like the Reels tab or a feed's posts; what the page shows goes to the app
  // ("health": ok, miss or leak), which keeps count over days and puts a note in Settings. Nothing
  // leaves the phone, and nothing of the page's texts is in it.
  //   find: selectors, any of them will do; engine: "feedData" (Instagram's feed as data) or "slop"
  //   (the channels in YouTube's data) instead; hidden: what's found must not show (it does: leak);
  //   optional: finding nothing says nothing.
  // A page counts as up with 10 links and buttons on it, and no password box (signed out). "miss"
  // only after "wait" seconds of that; "leak" only when seen at two looks in a row (a page just
  // changing shows things for a moment before they're hidden).
  var HL = { since: 0, path: '', said: {}, at: {}, leaking: {} };
  var HL_AGAIN = 10 * 60000;   // the same answer isn't given again sooner
  function hlRule() {
    var r = R().health;
    return r && list(r.checks).length && !cfg.mini && !cfg.sheet ? r : null;
  }

  function hlUp() {
    return document.readyState === 'complete' && !document.querySelector('input[type="password"]') &&
      qsa('a[href],button,[role="button"],[role="tab"]').length >= 10;
  }

  function hlShows(el) {
    if (el.closest('[' + HIDDEN + '],[data-detox-veil],[data-detox-proxied],[id^="detox-"]')) return false;
    var r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.bottom <= 0 || r.right <= 0 ||
        r.top >= (window.innerHeight || 800) || r.left >= (window.innerWidth || 390)) return false;
    var cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  }

  // 'ok', 'miss', 'leak', or '' when the page can't tell
  function hlLook(c) {
    if (c.engine === 'feedData') return !fdRule() ? '' : FD.responses > 0 ? 'ok' : 'miss';
    if (c.engine === 'slop') return !slRule() ? '' : SLOP.named > 0 ? 'ok' : 'miss';
    var found = 0, shows = false;
    list(c.find).forEach(function (sel) {
      var els = qsa(sel);
      found += els.length;
      if (c.hidden) for (var i = 0; i < els.length && i < 60 && !shows; i++) shows = hlShows(els[i]);
    });
    if (!found) return c.optional ? '' : 'miss';
    return shows ? 'leak' : 'ok';
  }

  function hlTick() {
    var rule = hlRule(), now = Date.now();
    if (!rule || document.hidden || S.away || miniMode || S.closed) return;
    if (HL.path !== location.pathname) { HL.path = location.pathname; HL.since = 0; HL.leaking = {}; }
    if (!hlUp()) { HL.since = 0; return; }
    if (!HL.since) HL.since = now;
    var page = pageOf(location.pathname), wait = (+rule.wait || 15) * 1000;
    list(rule.checks).forEach(function (c) {
      if (!c || !c.id || !active(c) || !onPage(c, page)) return;
      var said = HL.said[c.id], fresh = said && now - HL.at[c.id] < HL_AGAIN;
      if (fresh && said === 'ok' && !c.hidden) return;   // still holds: nothing to look at
      var is = hlLook(c);
      if (is === 'leak') {
        if (!HL.leaking[c.id]) { HL.leaking[c.id] = now; return; }   // still there at the next look?
      } else delete HL.leaking[c.id];
      if (!is || (is === 'miss' && now - HL.since < wait) || (fresh && said === is)) return;
      HL.said[c.id] = is;
      HL.at[c.id] = now;
      post({ type: 'health', id: String(c.id), name: String(c.name || c.id), state: is });
    });
  }

  function hlDescribe() {
    var rule = hlRule();
    if (!rule) return 'not watched';
    return list(rule.checks).map(function (c) {
      return c.name + ' ' + (HL.said[c.id] || 'not seen yet') + ' (now ' + (!active(c) ? 'off' : hlLook(c) || 'nothing to go by') + ')';
    }).join(', ') + '; page up ' + hlUp();
  }
  if (!cfg.mini && !cfg.sheet) setInterval(function () {
    try { hlTick(); } catch (e) { noteError('health', e); }
  }, 4000);

  if (S.site === 'youtube') setupPullDown();
  if (dtRule()) setupDoubleTap();
  if ((S.site === 'instagram' || (S.site === 'facebook' && R().videoBar)) && !cfg.mini) setupVideoBar();
  if ((S.site === 'instagram' || (S.site === 'facebook' && R().keepSound)) && !cfg.mini) setupKeepSound();
  if (S.site === 'instagram' && !cfg.mini) setupProfilePhoto();
  if ((S.site === 'instagram' || (S.site === 'facebook' && R().photoZoom)) && !cfg.mini && !cfg.sheet) setupPhotoZoom();
  if (S.site === 'instagram' && !cfg.mini && !cfg.sheet) setupCommentsSheet();
  if (S.site === 'instagram' && cfg.sheet) setupSheetPage();
  if (S.site === 'instagram' && cfg.sheet && cfg.share) setupShareSheetPage();
  if (S.site === 'instagram' && !cfg.mini) setupExpandCaption();
  if (S.site === 'instagram' && !cfg.mini && !cfg.sheet) setupStoryReply();
  if (S.site === 'youtube' && !cfg.mini) setupCommentTranslate();
  if (S.site === 'youtube' && !cfg.mini) setupSearchRecord();
  if (S.site === 'youtube' && !cfg.mini) setupSearchFill();
  if (!cfg.mini && !cfg.sheet) setupSlop();
  if (R().skipStoryAds) {
    setInterval(function () { if (S.lastPage === 'stories' && !document.hidden) runStoryAds('stories'); }, 1000);
  }

  // catch taps on links that would be redirected, before the site's own router sees them
  document.addEventListener('click', function (e) {
    var t = e.target;
    if (!t || !t.closest) return;
    var tabs = list(R().tabs);
    for (var i = 0; i < tabs.length; i++) {
      try { if (t.closest(tabs[i])) { post('tab'); break; } } catch (err) { /* bad selector */ }
    }
    var a = t.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href');
    // the video already playing in the mini player: make it big again instead of starting over
    if (S.miniId && href && sameVideo(href, S.miniId)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      post({ type: 'expandMini' });
      return;
    }
    // any other video: over this page, which stays as it is underneath (since 731)
    if (ovTap(href, a)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (!href || !redirectTarget(href)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    redirect(href, false);
  }, true);

  installStyle();
  changed();
  ovStart();
  new MutationObserver(function (records) {
    try { quickScan(records); } catch (e) { /* never break the page */ }
    if (S.site === 'facebook' && FBL.ended) try { flQuick(records); } catch (e) { noteError('post limit', e); }
    if (HOLD_SITE) {
      ACT.at = Date.now();
      if (HOLD.el || HOLD.raf) holdSafe();   // Instagram changed the feed: the post you're on stays put
      holdWake();
    }
    if (TR.setup) trSoon();
    schedule();
  }).observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { S.edges = null; schedule(50); edgesSoon(); refitSoon(); }
  });
  window.addEventListener('scroll', edgesSoon, { passive: true, capture: true });
  window.addEventListener('scroll', settleEnd, { passive: true });
  window.addEventListener('scroll', function () {
    if (FBS.nudging) return;   // the app asking Facebook's list to look again, not a scroll
    var now = Date.now(), y = window.scrollY || 0;
    var se = document.scrollingElement || document.documentElement, h = se ? se.scrollHeight : 0;
    // big jumps between two scroll events close together, for the diagnostics (with the page's
    // height before and after: a feed that emptied and refilled shows as the height dropping)
    if (S.scrollAt && now - S.scrollAt < 120 && Math.abs(y - (S.scrollY || 0)) > 500) {
      // and whether a script asked for it just before (who), or nothing did (the browser itself)
      var ask = SG.last && now - SG.last.at < 150 ? ', ' + SG.last.who + ' ' + SG.last.kind + (SG.last.block ? ' (blocked)' : '') + ' just before' : ', no script scroll';
      (S.jumps = S.jumps || []).push(new Date().toTimeString().slice(0, 8) + ' ' + Math.round(S.scrollY) + ' -> ' + Math.round(y) +
        ' (page ' + Math.round(S.docH || 0) + ' -> ' + Math.round(h) + ' tall, ' + postCount() + ' posts' +
        (endSettle.touching ? ', finger down' : '') + ask + ')');
      if (S.jumps.length > 12) S.jumps.shift();
    }
    S.scrollAt = now;
    S.scrollY = y;
    S.docH = h;
    if (S.lastPage) { try { runDeadEnd(S.lastPage); } catch (e) { /* never break the page */ } }
    if (S.veiled && S.veiled.length) {
      clearTimeout(S.veilTimer);
      S.veilTimer = setTimeout(function () { try { settleVeils(); } catch (e) { /* ignore */ } }, 450);
    }
  }, { passive: true });
  // A post on the screen that moves in the page (something above it changed size) moves on the
  // screen too, unless the page moves with it. Checked every 250 ms on Instagram's home feed, for
  // the diagnostics: a move nothing made up for is a jump you see with no change in the scroll
  // position (the scroll-jump lines above can't show those).
  var SW = { el: null, y: 0, sy: 0, h: 0, n: 0, shown: 0, kept: 0, log: [] };
  function shiftWatch() {
    // (resting while nothing happens, or while Instagram isn't the site you're on: build 451)
    if (S.site === 'youtube' || S.lastPage !== 'home' || document.hidden || miniMode || S.away || Date.now() - ACT.at > 3000) { SW.el = null; return; }
    var sy = window.scrollY || 0, vh = window.innerHeight || 800, vw = window.innerWidth || 390;
    var se = document.scrollingElement || document.documentElement, h = se ? se.scrollHeight : 0;
    var n = postCount();
    var r = SW.el && SW.el.isConnected ? SW.el.getBoundingClientRect() : null;
    if (r && r.height > 0) {
      var moved = r.top + sy - SW.y, seen = moved - (sy - SW.sy);
      if (Math.abs(moved) > 150) {
        var shown = (S.shownAgain || 0) - SW.shown;
        SW.log.push(sgTime() + ' a post on screen moved ' + Math.round(moved) + ' in the page, ' +
          (Math.abs(seen) < 40 ? 'the page moved with it' : 'seen moving ' + Math.round(seen)) +
          ' (page ' + Math.round(SW.h) + ' -> ' + Math.round(h) + ' tall, ' + SW.n + ' -> ' + n + ' posts' +
          (shown ? ', ' + shown + ' shown again by the app' : '') + ((S.keptCount || 0) !== SW.kept ? ', app kept in place' : '') +
          (endSettle.touching ? ', finger down' : '') + ')');
        if (SW.log.length > 12) SW.log.shift();
      }
    }
    // keep following the same post while it's near the middle of the screen
    if (!r || r.height <= 0 || r.bottom < vh * 0.2 || r.top > vh * 0.8) {
      var hit = null;
      try { hit = document.elementFromPoint(vw / 2, vh / 2); } catch (e) { hit = null; }
      var art = postOf(hit);
      SW.el = art && !art.closest('[' + HIDDEN + '],[data-detox-veil]') ? art : null;
      r = SW.el ? SW.el.getBoundingClientRect() : null;
    }
    if (SW.el && r) SW.y = r.top + sy;
    if (!BACK.run) noteSpot();
    SW.sy = sy;
    SW.h = h;
    SW.n = n;
    SW.shown = S.shownAgain || 0;
    SW.kept = S.keptCount || 0;
  }
  if (S.site === 'instagram' || (S.site === 'facebook' && R().holdPost)) setInterval(function () { try { shiftWatch(); } catch (e) { /* diagnostics only */ } }, 250);

  // ---- Instagram: back to where you were on the feed
  // Coming back from a profile (or a post, or stories) showed the top of the feed.
  // Instagram puts you back itself only once enough of the feed has loaded again, which with the
  // hidden posts can take seconds; by then you're scrolling, and the guard took it for a jump
  // (most likely build 351's 313 -> 2712 too). The app now does it itself: it keeps note of the
  // post you're looking at (every 250 ms and on each touch), and coming back to the feed it puts
  // that post where it was on the screen as soon as it's on the page (checked every 100 ms, for up
  // to 8 s, then kept there for 1.5 s while the feed settles). Touching the screen stops it: you've
  // started from where you are. Near the top (under 150 px) there's nothing to put back.
  // On Facebook too since 721. Its posts have no addresses to know them by, but it keeps the feed's
  // screen while another one shows: the post itself is remembered.
  function noteSpot() {
    if (S.lastPage !== 'home' || document.hidden) return;
    var sy = window.scrollY || 0, vh = window.innerHeight || 800, vw = window.innerWidth || 390;
    if (sy < 150) { BACK.spot = null; return; }
    var hit = null;
    try { hit = document.elementFromPoint(vw / 2, vh * 0.4); } catch (e) { hit = null; }
    var art = postOf(hit), fb = S.site === 'facebook';
    if (!art || art.closest('[' + HIDDEN + '],[data-detox-veil]')) return;
    var key = itemKey(art);
    if (!key || (!fb && key.charAt(0) !== '/')) return;
    BACK.spot = { key: key, el: fb ? art : null, top: art.getBoundingClientRect().top, y: sy, at: Date.now() };
  }

  function backFind(key, el) {
    if (S.site === 'facebook') return holdUsable(el) ? el : null;
    var links = qsa('article a[href]');
    for (var i = 0; i < links.length; i++) {
      if (links[i].getAttribute('href') !== key) continue;
      var art = links[i].closest('article');
      if (art && !art.closest('[' + HIDDEN + '],[data-detox-veil]')) return art;
    }
    return null;
  }

  function backArrive(before, page) {
    backStop(null);
    var spot = BACK.spot;
    if (page !== 'home' || before === 'home' || !before || !spot || Date.now() - spot.at > 20 * 60000) return;
    BACK.run = { spot: spot, t0: Date.now(), okAt: 0 };
    BACK.timer = setInterval(backTry, 100);
    backTry();
  }

  function backTry() {
    var run = BACK.run;
    if (!run) return;
    var now = Date.now();
    if (S.lastPage !== 'home') { backStop('left the feed'); return; }
    if (run.okAt && now - run.okAt > 1500) { backStop(null); return; }   // placed, and it stayed there
    if (now - run.t0 > 8000) { backStop(run.okAt ? null : 'the post never came back'); return; }
    var el = backFind(run.spot.key, run.spot.el);
    var r = el && el.getBoundingClientRect();
    if (!r || r.height <= 0) return;
    var off = r.top - run.spot.top;
    if (Math.abs(off) > 2) {
      var y0 = window.scrollY || 0;
      ownScroll('back to where you were', function () { window.scrollTo(0, Math.max(0, y0 + off)); });
      off = el.getBoundingClientRect().top - run.spot.top;
    }
    if (Math.abs(off) <= 2) {
      if (!run.okAt) {
        run.okAt = now;
        sgNote('app back to where you were: the post is in place after ' + (now - run.t0) + ' ms');
      }
    } else {
      run.okAt = 0;   // the page isn't long enough yet (or the feed above it is still changing)
    }
  }

  function backStop(why) {
    if (BACK.run && why) sgNote('app back to where you were: stopped, ' + why);
    clearInterval(BACK.timer);
    BACK.timer = null;
    BACK.run = null;
  }

  // ---- Instagram: the post you're looking at stays where it is
  // Build 371's diagnostics: twice in four
  // seconds the post on screen moved down the page (703 px, then 1112 px) while Instagram's list
  // put posts in and took them out around it (the page 5476 -> 6178 -> 10503 -> 7024 px tall),
  // with no script scrolling and no finger down. WebKit's own scroll anchoring has been off on
  // Instagram since 361, and the app only made up for its own changes (keepInPlace), so nothing
  // made up for Instagram's. Now the app does it for every change, like scroll anchoring: it
  // follows the post near 40% of the screen height, and when that post's place in the page
  // changes (something above it got taller or shorter, or was added or taken away), the page moves
  // by the same amount before the screen is drawn (after each change to the page, and each frame).
  // Scrolling, yours or a script's, doesn't change a post's place in the page, so it's left alone;
  // a script scroll that already made up for the change counts against it ("holdPost" in the
  // filters, the home feed only; not at the very top, nor while the app is putting you back where
  // you were). On Facebook too since 721: it empties and removes posts far above the screen as you go.
  function holdOn() {
    return S.site !== 'youtube' && !cfg.mini && !!R().holdPost && S.lastPage === 'home' && !document.hidden;
  }

  function holdUsable(el) {
    return el && el.isConnected && !el.closest('[' + HIDDEN + '],[data-detox-veil]');
  }

  function holdPick() {
    var vh = window.innerHeight || 800, vw = window.innerWidth || 390, spots = [0.4, 0.55, 0.25, 0.7, 0.85];
    for (var i = 0; i < spots.length; i++) {
      var hit = null;
      try { hit = document.elementFromPoint(vw / 2, vh * spots[i]); } catch (e) { hit = null; }
      var art = postOf(hit);
      if (holdUsable(art) && art.getBoundingClientRect().height > 0) return art;
    }
    return null;
  }

  function holdCheck() {
    if (!holdOn()) { HOLD.el = null; HOLD.scripted = 0; return; }
    var sy = window.scrollY || 0, vh = window.innerHeight || 800, now = Date.now();
    var se = document.scrollingElement || document.documentElement;
    var el = HOLD.el;
    if (el && !holdUsable(el)) el = HOLD.key ? backFind(HOLD.key) : null;   // the same post, drawn again
    var r = el ? el.getBoundingClientRect() : null;
    if (r && r.height > 0 && !BACK.run && sy > 10 && now > HOLD.pausedUntil) {
      var moved = r.top + sy - HOLD.y, fix = moved, s = HOLD.scripted;
      if (s * moved > 0) fix = Math.abs(s) >= Math.abs(moved) ? 0 : moved - s;   // already made up for
      if (Math.abs(fix) >= 1) {
        var h0 = HOLD.h, n0 = HOLD.n;
        ownScroll('kept the post in place', function () { window.scrollBy(0, fix); });
        HOLD.count++;
        HOLD.total += Math.abs(fix);
        if (Math.abs(fix) >= 100) {
          var h1 = se ? se.scrollHeight : 0, n1 = postCount();
          HOLD.log.push(sgTime() + ' ' + (fix > 0 ? '+' : '') + Math.round(fix) + ' (page ' + Math.round(h0) + ' -> ' + Math.round(h1) +
            ' tall, ' + n0 + ' -> ' + n1 + ' posts' + (endSettle.touching ? ', finger down' : '') + ')');
          if (HOLD.log.length > 10) HOLD.log.shift();
          // a feed that never stops changing: stop following it for a while rather than chase it
          HOLD.recent = HOLD.recent.filter(function (t) { return now - t < 3000; });
          HOLD.recent.push(now);
          if (HOLD.recent.length >= 12) {
            HOLD.pausedUntil = now + 5000;
            HOLD.recent = [];
            HOLD.log.push(sgTime() + ' paused for 5 s: the feed kept changing');
          }
        }
        sy = window.scrollY || 0;
        r = el.getBoundingClientRect();
      }
    }
    // a new post to follow once this one is no longer near the middle of the screen
    if (!r || r.height <= 0 || r.bottom < vh * 0.15 || r.top > vh * 0.85) {
      el = holdPick();
      r = el ? el.getBoundingClientRect() : null;
    }
    var key = el ? itemKey(el) : '';
    HOLD.el = el;
    HOLD.key = key && key.charAt(0) === '/' ? key : '';
    HOLD.y = r ? r.top + sy : 0;
    HOLD.h = se ? se.scrollHeight : 0;
    HOLD.n = postCount();
    HOLD.scripted = 0;
  }

  function holdSafe() {
    try { holdCheck(); } catch (e) { HOLD.el = null; noteError('hold', e); }
  }

  // Every frame, but only while something is happening (build 451). Up to 441 the loop ran every
  // frame for as long as Instagram was open: reading a post, on a profile, even with Instagram in
  // the background behind YouTube (the web views all stay alive). WebKit's own advice on power is
  // to bring idle work to zero: no timers or animation frames when nothing changes. Now a touch,
  // a scroll, a change to the page, a video or a picture loading wakes it, and it goes back to
  // sleep 1.5 s after the last of those; a single check a second stays while you're on the feed.
  // Never on other pages, nor while Instagram isn't the site you're on.
  var HOLD_SITE = !cfg.mini && (S.site === 'instagram' || (S.site === 'facebook' && !!(R().holdPost || R().closeItems)));
  function holdLoopOK() {
    return holdOn() && !S.away;
  }

  function holdWake() {
    HOLD.wakeAt = Date.now();
    if (HOLD.raf || !holdLoopOK()) return;
    var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
    HOLD.raf = raf(holdFrame);
  }

  function holdFrame() {
    HOLD.raf = 0;
    if (!holdLoopOK()) return;
    holdSafe();
    HOLD.frames++;
    if (Date.now() - HOLD.wakeAt > 1500) return;   // nothing happening: no more frames until something does
    var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
    HOLD.raf = raf(holdFrame);
  }

  function activity() {
    ACT.at = Date.now();
    if (HOLD_SITE) holdWake();
  }

  if (HOLD_SITE) {
    holdWake();
    setInterval(function () { if (!HOLD.raf && holdLoopOK()) holdSafe(); }, 1000);
    window.addEventListener('scroll', activity, { passive: true });
    window.addEventListener('resize', activity, { passive: true });
    ['touchstart', 'touchmove', 'touchend'].forEach(function (name) {
      window.addEventListener(name, activity, { passive: true, capture: true });
    });
    // pictures and videos don't bubble these, but the document sees them on the way down
    ['load', 'loadedmetadata', 'play', 'playing', 'pause', 'ended', 'transitionend', 'animationend'].forEach(function (name) {
      document.addEventListener(name, activity, { passive: true, capture: true });
    });
    document.addEventListener('visibilitychange', activity);
    // Instagram's list grows or shrinks its spacers by their style, with no element added or
    // taken away (the change the every-frame loop caught): that wakes it too. Not the app's own
    // things (the video bar's line moves while a video plays).
    try {
      new MutationObserver(function (records) {
        for (var i = 0; i < records.length; i++) {
          var t = records[i].target, id = (t && t.id) || '';
          if (t && t.hasAttribute && t.hasAttribute(SHUT)) { fbKeepShut(t); continue; }
          if (id.indexOf('detox-') !== 0 && !(t.closest && t.closest('[id^="detox-"]'))) { activity(); return; }
        }
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'], subtree: true });
    } catch (e) { /* older engines */ }
  }

  window.addEventListener('touchstart', function () {
    endSettle.touching = true;
    clearTimeout(endSettle.timer);
    if (HOLD_SITE) {
      if (BACK.run) backStop('you touched the screen');
      else try { noteSpot(); } catch (e) { /* ignore */ }
    }
  }, { passive: true, capture: true });
  ['touchend', 'touchcancel'].forEach(function (name) {
    window.addEventListener(name, function (e) {
      if (e.touches && e.touches.length) return;
      endSettle.touching = false;
      settleEnd();
      if (S.lastPage && deadEndRule(S.lastPage)) schedule(300);
    }, { passive: true, capture: true });
  });
  // the feed's own end (no marker): keep the notice in place and the scroll stopped at it
  window.addEventListener('scroll', function () {
    var page = S.lastPage, rule = page && blankEndRule(page);
    if (!rule) return;
    try { if (BE.endY !== null) placeBlankEnd(rule); else runBlankEnd(page); } catch (e) { /* never break the page */ }
  }, { passive: true, capture: true });
  window.addEventListener('scroll', function () {
    var b = S.storiesBtn;
    if (!b || !b.isConnected) return;
    var shown = (window.scrollY || 0) < 40;
    b.style.opacity = shown ? '1' : '0';
    b.style.pointerEvents = shown ? 'auto' : 'none';
  }, { passive: true });
  ['touchend', 'transitionend', 'animationend'].forEach(function (name) {
    document.addEventListener(name, edgesSoon, { passive: true, capture: true });
  });
  window.addEventListener('resize', function () { schedule(100); edgesSoon(); });
  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
      S.edges = null;
      schedule(50);
      edgesSoon();
    });
  } catch (e) { /* older engines */ }

  // Tell the app when a video goes fullscreen, so it can allow landscape just for that.
  setupFullscreen();
  setInterval(function () { if (location.pathname !== S.path) changed(); }, 800);

  window.__detox = {
    update: function (rules, prefs) {
      if (rules) S.rules = rules;
      if (prefs) S.prefs = prefs;
      clearMarks();
      rtlClear();   // looked at again with the new filters
      if (S.site === 'facebook') flClear();   // the post limit counts again with the new settings
      installStyle();
      if (!cfg.mini) { try { siteStyle(); } catch (e) { noteError('style', e); } }   // since 611
      if (S.site === 'youtube' && !cfg.mini) ysfMark();   // the past searches' arrow, as the filters now say
      slClearAll();   // covers and the list bar, as the filters now say
      SLOP.checked = null;
      if (rules) { HL.said = {}; HL.at = {}; HL.leaking = {}; HL.since = 0; }   // the new filters are judged afresh
      S.path = null;
      changed();
      if (S.site === 'youtube' && !cfg.mini) setupCommentTranslate();   // filters that just turned it on
      if (S.site === 'youtube') apSettings();
    },
    setPrefs: setPrefs,
    // YouTube comments: which get "Translate to English", and the translations (from the app)
    trOffer: trOffer,
    trDone: trDone,
    audReassert: audReassert,
    // the keyboard: how much of the page it covers, and the page's height (replying to a story)
    keyboard: srKeyboard,
    // Instagram's comments sheet: where its top is in this page (CSS px), and that it closed
    csSheet: function (top) { CS.sheetTop = +top; if (CS.open) CS.open.sheetTop = +top; return 'ok'; },
    csClosed: function () { if (CS.open) csNote('sheet closed'); CS.open = null; return 'ok'; },
    outline: outline,
    diagnose: diagnose,
    // called by the app when the phone is turned sideways / upright
    // (again: the app's answer to "fullscreenAgain"; tap: that began with a tap, not a turn)
    autoFullscreen: function (again, tap) {
      if (!/^\/watch/.test(location.pathname)) return 'not a video page';
      if (!again) FS.tries = 0;
      return enterFullscreen(tap);
    },
    exitFullscreen: exitFullscreen,
    // the app asks whether a video is still fullscreen (gone: WebKit's window for it has closed)
    fullscreenState: function (gone) {
      if (gone && FS.on) fsLetGo('its window has closed');
      return fsCheck('seen when the app asked') ? 'on' : 'off';
    },
    leave: leaveNow,
    close: closeForGood,
    cameBack: cameBack,
    live: liveSet,
    backgrounding: backgrounding,
    enteredBackground: enteredBackground,
    foregrounded: foregrounded,
    unmuteSoon: unmuteSoon,
    // YouTube mini player (this page moved into it) and the back swipe on a video
    enterMini: enterMini,
    exitMini: exitMini,
    afterExpand: function () {
      exitMini();
      try { window.dispatchEvent(new Event('resize')); } catch (e) { /* ignore */ }
      refitSoon();
      vl('expanded from the mini player (' + (window.innerWidth || 0) + ' px wide)');
      return 'ok';
    },
    miniTime: miniTime,
    miniToggle: miniToggle,
    isPlaying: isPlaying,
    minimize: minimizeOrBack,
    // the app tells the page you browse which video is in the mini player (null when none)
    setMiniVideo: function (id) { S.miniId = id || null; return 'ok'; },
    videoLog: videoLog,
    // the app set aside an edge colour seen while the page was pulled past its end: look again
    edgesAgain: function () { S.edges = ''; edgesSoon(); return 'ok'; },
    // the app's blank-page check: undo all hiding on this page
    unhideAll: function () {
      clearMarks();
      S.hiddenKeys = {};
      S.freshUntil = Date.now() + 1500;
      return 'ok';
    },
    status: function () {
      return 'site=' + S.site + ' page=' + pageOf(location.pathname) +
        ' hidden=' + qsa('[' + HIDDEN + ']').length + ' rules=v' + (S.rules.version || '?');
    }
  };
})();
