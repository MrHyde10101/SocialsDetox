/*
 * Socials Detox filter engine.
 * Injected at document start into instagram.com, m.youtube.com and facebook.com (main frame only).
 * All filtering comes from filters.json (data only: selectors, URL patterns, texts).
 * window.__detoxConfig = { site, rules, prefs, mini } is set just before this script runs.
 */
(function () {
  'use strict';
  if (window.__detox) return;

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

  // Make the page behave like an app instead of a web page:
  // no tap flashes, no long-press link menus, no text-selection loupe (inputs still work).
  var APP_CSS = [
    'html{-webkit-tap-highlight-color:rgba(0,0,0,0)!important;-webkit-text-size-adjust:100%}',
    'a,img,video{-webkit-touch-callout:none!important;-webkit-user-drag:none!important}',
    'body{-webkit-user-select:none;user-select:none}',
    'input,textarea,[contenteditable],[contenteditable] *{-webkit-user-select:text;user-select:text}'
  ].join('\n');

  // (Zoom is blocked natively by the app. Rewriting the page's viewport tag fought with
  // Instagram's own code and made the feed jump, so the page's viewport is left alone.)

  function post(msg) {
    try { window.webkit.messageHandlers.detox.postMessage(msg); } catch (e) { /* not in the app */ }
  }

  // ------------------------------------------------------------ helpers
  function R() { return (S.rules && S.rules[S.site]) || {}; }
  function list(x) { return Array.isArray(x) ? x : []; }
  function norm(s) { return (s || '').replace(/\s+/g, ' ').trim(); }
  function re(src) { try { return new RegExp(src); } catch (e) { return null; } }
  function qsa(sel, root) {
    try { return (root || document).querySelectorAll(sel); } catch (e) { return []; }
  }

  // ------------------------------------------------------------ YouTube extras
  if (S.site === 'youtube' && S.prefs.blockAds) youtubeAdShield();
  if (S.site === 'youtube' && (S.prefs.pip || S.prefs.miniPlayer || cfg.mini)) keepPlayingInBackground();
  if (cfg.mini) {
    // The floating mini player: a second YouTube page showing only the video.
    setupMini();
    window.__detox = miniApi();
    return;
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

  // ---- Picture in Picture
  function pipNow() {
    var v = mainVideo();
    if (!v || v.paused || !v.webkitSupportsPresentationMode || !v.webkitSupportsPresentationMode('picture-in-picture')) return 'none';
    try {
      v.disablePictureInPicture = false;
      v.removeAttribute('disablepictureinpicture');
      if (v.webkitPresentationMode !== 'picture-in-picture') v.webkitSetPresentationMode('picture-in-picture');
      return 'pip';
    } catch (e) { return 'error'; }
  }

  function inlineNow() {
    var vids = qsa('video');
    for (var i = 0; i < vids.length; i++) {
      if (vids[i].webkitPresentationMode === 'picture-in-picture') {
        try { vids[i].webkitSetPresentationMode('inline'); } catch (e) { /* ignore */ }
      }
    }
    return 'ok';
  }

  function leaveNow(allowPip) {
    if (allowPip && pipNow() === 'pip') return 'pip';
    var media = qsa('video,audio');
    for (var i = 0; i < media.length; i++) {
      if (media[i].webkitPresentationMode !== 'picture-in-picture') { try { media[i].pause(); } catch (e) { /* ignore */ } }
    }
    return 'paused';
  }

  // ---- Background playback
  // Pulling down Notification Center doesn't touch the video. When the app really goes to the
  // background, iOS pauses web video; if it was playing, start it again so the sound continues.
  var bgState = { video: null, until: 0 };

  function backgrounding() {
    var v = mainVideo();
    bgState.video = (v && !v.paused) ? v : null;
    return bgState.video ? 'remembered' : 'idle';
  }

  function resume(v) {
    if (!v || !v.paused) return;
    try { var p = v.play(); if (p && p.catch) p.catch(function () { /* ignore */ }); } catch (e) { /* ignore */ }
  }

  function enteredBackground() {
    bgState.until = Date.now() + 2500;
    resume(bgState.video);
    return bgState.video ? 'resumed' : 'none';
  }

  function foregrounded() {
    bgState.video = null;
    bgState.until = 0;
    return 'ok';
  }

  document.addEventListener('pause', function (e) {
    if (e.target === bgState.video && Date.now() < bgState.until) {
      setTimeout(function () { resume(bgState.video); }, 60);
    }
  }, true);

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
      'body>*:not(.detox-mini-video){visibility:hidden!important}',
      '.detox-mini-video{position:fixed!important;left:0!important;top:0!important;width:100vw!important;height:100vh!important;' +
        'object-fit:contain!important;z-index:2147483647!important;background:#000!important;visibility:visible!important;' +
        'transform:none!important;margin:0!important}'
    ].join('\n');
    var st = document.createElement('style');
    st.textContent = css;
    var reported = false;
    setInterval(function () {
      var parent = document.head || document.documentElement;
      if (parent && !st.isConnected) parent.appendChild(st);
      var v = mainVideo();
      if (!v || !document.body) return;
      if (v.parentNode !== document.body) document.body.appendChild(v);
      if (!v.classList.contains('detox-mini-video')) v.classList.add('detox-mini-video');
      if (v.paused && !S.miniPaused && v.readyState >= 2) { try { v.play(); } catch (e) { /* ignore */ } }
      // YouTube sometimes autoplays silently; the mini player should have sound (except during an ad)
      if (v.muted && !document.querySelector('.ad-showing, .ad-interrupting')) v.muted = false;
      if (!reported && !v.paused && v.currentTime > 0) { reported = true; post({ type: 'miniPlaying' }); }
    }, 400);
  }

  function miniApi() {
    return {
      miniTime: function () { var v = mainVideo(); return v ? String(v.currentTime || 0) : '0'; },
      miniToggle: function () {
        var v = mainVideo();
        if (!v) return 'none';
        if (v.paused) { S.miniPaused = false; try { v.play(); } catch (e) { /* ignore */ } return 'playing'; }
        S.miniPaused = true;
        v.pause();
        return 'paused';
      },
      pip: pipNow,
      inline: inlineNow,
      leave: leaveNow,
      backgrounding: backgrounding,
      enteredBackground: enteredBackground,
      foregrounded: foregrounded
    };
  }

  // ---- Shrinking a playing video into the mini player (main YouTube page)
  function watchId() {
    try { return new URLSearchParams(location.search).get('v'); } catch (e) { return null; }
  }

  function minimizeNow(goBack, id) {
    var v = mainVideo();
    id = id || watchId();
    if (!v || !id) return false;
    var time = v.currentTime || 0;
    try { v.pause(); } catch (e) { /* ignore */ }
    post({ type: 'minimize', id: id, time: time });
    if (goBack) {
      if (history.length > 1) history.back(); else location.assign('/');
    }
    return true;
  }

  // leaving a watch page while the video plays → keep it going in the mini player
  function leavingWatch(fromPath, newPath, id) {
    if (S.site !== 'youtube' || !S.prefs.miniPlayer) return;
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
      var v = mainVideo();
      if (!v) return;
      var box = (v.closest('#player-container-id, .player-container, ytm-player, #player') || v).getBoundingClientRect();
      var t = e.touches[0];
      if (t.clientY >= box.top && t.clientY <= box.bottom) start = { x: t.clientX, y: t.clientY };
    }, { passive: true, capture: true });
    document.addEventListener('touchmove', function (e) {
      if (!start || !e.touches.length) return;
      var t = e.touches[0];
      if (t.clientY - start.y > 70 && Math.abs(t.clientX - start.x) < 50) {
        start = null;
        minimizeNow(true);
      }
    }, { passive: true, capture: true });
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

  function hideItem(el, why) {
    if (!el || el.hasAttribute(HIDDEN)) return;
    var key = itemKey(el);
    if (!key || !S.hiddenKeys[key]) {
      var r = el.getBoundingClientRect();
      var onOrAboveScreen = r.height > 0 && r.top < (window.innerHeight || 800) + 40;
      if (onOrAboveScreen && Date.now() > S.freshUntil) return;
      if (key) S.hiddenKeys[key] = true;
    }
    mark(el, why);
  }

  function clearMarks() {
    var notes = qsa('.detox-notice');
    for (var n = 0; n < notes.length; n++) notes[n].remove();
    if (S.movedBar) { S.movedBar.removeAttribute('style'); S.movedBar.removeAttribute('data-detox-moved'); S.movedBar = null; }
    var els = qsa('[' + HIDDEN + ']');
    for (var i = 0; i < els.length; i++) {
      els[i].removeAttribute(HIDDEN);
      els[i].style.removeProperty('display');
    }
  }

  function cssText() {
    var out = [APP_CSS, '[' + HIDDEN + ']{display:none!important}'];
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

  function runSelectors(page) {
    list(R().hide).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      list(rule.selectors).forEach(function (sel) {
        var els = qsa(sel);
        for (var i = 0; i < els.length; i++) {
          mark(els[i], 'css');
          if (rule.collapse) {
            // also hide wrappers that only existed for this element, so neighbours re-space evenly
            var p = els[i].parentElement;
            while (p && p !== document.body && p.children.length === 1) { mark(p, 'css'); p = p.parentElement; }
          }
        }
      });
    });
  }

  function runContainers(page) {
    list(R().hideContainers).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      var links = qsa(rule.link);
      var groups = list(rule.containers);
      for (var i = 0; i < links.length; i++) {
        var target = null;
        for (var g = 0; g < groups.length && !target; g++) {
          try { target = links[i].closest(list(groups[g]).join(',')); } catch (e) { target = null; }
        }
        if (target) hideItem(target, 'link');
      }
    });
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
        var kids = qsa(rule.child, c);
        for (var k = 0; k < kids.length; k++) {
          if (words.indexOf(norm(kids[k].textContent)) >= 0) { hideItem(c, 'text'); break; }
        }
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
  function pageBackground() {
    var els = [document.body, document.documentElement];
    for (var i = 0; i < els.length; i++) {
      if (!els[i]) continue;
      var c = getComputedStyle(els[i]).backgroundColor;
      if (opaque(c)) return c;
    }
    try { return matchMedia('(prefers-color-scheme: dark)').matches ? 'rgb(24,25,26)' : 'rgb(255,255,255)'; } catch (e) { return 'rgb(255,255,255)'; }
  }

  function runMoveToBottom(page) {
    list(R().moveToBottom).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      if (S.movedBar && S.movedBar.isConnected) return;
      var need = rule.minLinks || 3, links = [];
      list(rule.links).forEach(function (sel) {
        var found = qsa(sel);
        for (var i = 0; i < found.length; i++) if (links.indexOf(found[i]) < 0) links.push(found[i]);
      });
      if (links.length < need) return;
      var bar = null;
      for (var el = links[0].parentElement; el && el !== document.body; el = el.parentElement) {
        var n = 0;
        for (var j = 0; j < links.length; j++) if (el.contains(links[j])) n++;
        if (n >= need) { bar = el; break; }
      }
      if (!bar) return;
      var r = bar.getBoundingClientRect();
      if (r.height <= 0 || r.height > (rule.maxHeight || 90) || r.top > (window.innerHeight || 800) / 2) return;
      // position:fixed only sticks to the screen if no ancestor is transformed
      for (var a = bar.parentElement; a && a !== document.documentElement; a = a.parentElement) {
        var cs = getComputedStyle(a);
        if (cs.transform !== 'none' || cs.filter !== 'none' || (cs.willChange || '').indexOf('transform') >= 0) {
          a.style.setProperty('transform', 'none', 'important');
          a.style.setProperty('filter', 'none', 'important');
          a.style.setProperty('will-change', 'auto', 'important');
        }
      }
      var props = { position: 'fixed', top: 'auto', bottom: '0', left: '0', right: '0', 'z-index': '2147483000',
        background: pageBackground(), 'border-top': '0.5px solid rgba(128,128,128,0.35)', 'padding-bottom': 'env(safe-area-inset-bottom)' };
      for (var k in props) bar.style.setProperty(k, props[k], 'important');
      if (document.body) document.body.style.setProperty('padding-bottom', Math.ceil(r.height) + 'px', 'important');
      bar.setAttribute('data-detox-moved', '1');
      S.movedBar = bar;
    });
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
      var top = bgAt(w / 2, 1) || bgAt(6, 1);
      var bottom = bgAt(w / 2, h - 1) || bgAt(6, h - 1);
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
      if (v && v.length < 60 && texts.indexOf(norm(v)) >= 0 && n.parentElement &&
          !n.parentElement.closest('[' + HIDDEN + ']')) out.push(n.parentElement);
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
          // never hide navigation bars or headers
          if (el.querySelector('nav, [role="navigation"], [role="tablist"], header')) return null;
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
        var item = feedItemOf(el, rule);
        if (item) hideItem(item, 'item');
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
      if (v && v.length < 80 && texts.indexOf(norm(v)) >= 0) return n.parentElement;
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
        S.markers[idx] = marker;
      }
      if (!marker) return;
      var conts = qsa(rule.container);
      for (var i = 0; i < conts.length; i++) {
        if (marker.compareDocumentPosition(conts[i]) & Node.DOCUMENT_POSITION_FOLLOWING) hideItem(conts[i], 'after');
      }
    });
  }

  function scan() {
    S.timer = null;
    if (document.hidden) return;   // rescanned on visibilitychange
    try {
      if (!S.style || !S.style.isConnected) installStyle();
      var page = setPage();
      runSelectors(page);
      runContainers(page);
      runBranches(page);
      runChildText(page);
      runItemsWithText(page);
      runBanners(page);
      runMoveToBottom(page);
      applyEdgeBars();
      runAfterText(page);
      reportEdges();
    } catch (e) { /* never break the page */ }
  }

  function schedule(delay) {
    if (!S.timer) S.timer = setTimeout(scan, delay || 300);
  }

  function changed() {
    if (redirect(location.href, true)) return;
    var onWatch = S.site === 'youtube' && /^\/watch/.test(location.pathname);
    if (onWatch) {
      var id = watchId();
      if (id && id !== S.watchId) { S.watchId = id; post({ type: 'watching', id: id }); }
    }
    if (location.pathname === S.path) { schedule(); return; }
    S.path = location.pathname;
    S.markers = {};
    S.markerAt = {};
    S.checks = new WeakMap();
    S.freshUntil = Date.now() + 1500;
    setPage();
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

  function enterFullscreen() {
    var v = mainVideo();
    if (!v || v.readyState < 1) return 'no video';
    try {
      if (v.webkitEnterFullscreen) { v.webkitEnterFullscreen(); return 'native'; }
      if (v.requestFullscreen) { v.requestFullscreen(); return 'element'; }
    } catch (e) { return 'error: ' + e; }
    return 'unsupported';
  }

  function exitFullscreen() {
    var v = mainVideo();
    try { if (v && v.webkitDisplayingFullscreen && v.webkitExitFullscreen) { v.webkitExitFullscreen(); return 'native'; } } catch (e) { /* */ }
    try { if (document.fullscreenElement && document.exitFullscreen) { document.exitFullscreen(); return 'element'; } } catch (e) { /* */ }
    try { if (document.webkitFullscreenElement && document.webkitExitFullscreen) { document.webkitExitFullscreen(); return 'element'; } } catch (e) { /* */ }
    return 'none';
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

  function outline(maxLines) {
    maxLines = maxLines || 700;
    var lines = ['detox outline | ' + S.site + ' | ' + location.pathname + ' | page=' + pageOf(location.pathname) +
                 ' | rules v' + (S.rules.version || '?')];
    function walk(el, depth) {
      if (lines.length >= maxLines) return;
      var tag = el.tagName.toLowerCase();
      if (['script', 'style', 'noscript', 'link', 'meta', 'template'].indexOf(tag) >= 0) return;
      var pad = new Array(depth + 1).join(' ');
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

  // ------------------------------------------------------------ wiring
  if (redirect(location.href, true)) return;

  ['pushState', 'replaceState'].forEach(function (name) {
    var orig = history[name];
    history[name] = function (state, title, url) {
      if (url != null) {
        var target = null;
        try { target = new URL(url, location.href); } catch (e) { target = null; }
        if (target && target.origin === location.origin) {
          if (swipeLocked(location.pathname, target.pathname)) { location.replace(location.href); return; }
          if (redirect(target.href, name === 'replaceState')) return;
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
  if (S.site === 'youtube') setupPullDown();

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
    if (!href || !redirectTarget(href)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    redirect(href, false);
  }, true);

  installStyle();
  changed();
  new MutationObserver(function () { schedule(); })
    .observe(document.documentElement, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) { S.edges = null; schedule(50); edgesSoon(); }
  });
  window.addEventListener('scroll', edgesSoon, { passive: true, capture: true });
  ['touchend', 'transitionend', 'animationend'].forEach(function (name) {
    document.addEventListener(name, edgesSoon, { passive: true, capture: true });
  });
  window.addEventListener('resize', function () { schedule(100); edgesSoon(); });
  try {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
      S.edges = null;
      edgesSoon();
    });
  } catch (e) { /* older engines */ }

  // Tell the app when a video goes fullscreen, so it can allow landscape just for that.
  document.addEventListener('webkitbeginfullscreen', function () { post({ type: 'fullscreen', on: true }); }, true);
  document.addEventListener('webkitendfullscreen', function () { post({ type: 'fullscreen', on: false }); }, true);
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (name) {
    document.addEventListener(name, function () {
      post({ type: 'fullscreen', on: !!(document.fullscreenElement || document.webkitFullscreenElement) });
    }, true);
  });
  setInterval(function () { if (location.pathname !== S.path) changed(); }, 800);

  window.__detox = {
    update: function (rules, prefs) {
      if (rules) S.rules = rules;
      if (prefs) S.prefs = prefs;
      clearMarks();
      installStyle();
      S.path = null;
      changed();
    },
    outline: outline,
    // called by the app when the phone is turned sideways / upright
    autoFullscreen: function () {
      if (!/^\/watch/.test(location.pathname)) return 'not a video page';
      return enterFullscreen();
    },
    exitFullscreen: exitFullscreen,
    pip: pipNow,
    inline: inlineNow,
    leave: leaveNow,
    backgrounding: backgrounding,
    enteredBackground: enteredBackground,
    foregrounded: foregrounded,
    unmuteSoon: unmuteSoon,
    status: function () {
      return 'site=' + S.site + ' page=' + pageOf(location.pathname) +
        ' hidden=' + qsa('[' + HIDDEN + ']').length + ' rules=v' + (S.rules.version || '?');
    }
  };
})();
