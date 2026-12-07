/*
 * Socials Detox filter engine.
 * Injected at document start into instagram.com and m.youtube.com (main frame only).
 * All behaviour comes from filters.json (data only: selectors, URL patterns, texts).
 * window.__detoxConfig = { site, rules, prefs } is set just before this script runs.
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
    checks: new WeakMap()
  };

  // Make the page behave like an app instead of a web page:
  // no tap flashes, no long-press link menus, no text-selection loupe (inputs still work).
  var APP_CSS = [
    'html{-webkit-tap-highlight-color:rgba(0,0,0,0)!important;-webkit-text-size-adjust:100%}',
    'a,img,video{-webkit-touch-callout:none!important;-webkit-user-drag:none!important}',
    'body{-webkit-user-select:none;user-select:none}',
    'input,textarea,[contenteditable],[contenteditable] *{-webkit-user-select:text;user-select:text}'
  ].join('\n');

  function lockZoom() {
    if (!document.head) return;
    var m = document.querySelector('meta[name="viewport"]');
    if (!m) {
      m = document.createElement('meta');
      m.setAttribute('name', 'viewport');
      m.setAttribute('content', 'width=device-width, initial-scale=1');
      document.head.appendChild(m);
    }
    var c = m.getAttribute('content') || '';
    if (c.indexOf('user-scalable=no') < 0) {
      m.setAttribute('content', c.replace(/,?\s*(maximum-scale|user-scalable)=[^,]*/g, '') +
        ', maximum-scale=1, user-scalable=no');
    }
  }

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

  function clearMarks() {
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
    return page;
  }

  function runSelectors(page) {
    list(R().hide).forEach(function (rule) {
      if (!active(rule) || !onPage(rule, page)) return;
      list(rule.selectors).forEach(function (sel) {
        var els = qsa(sel);
        for (var i = 0; i < els.length; i++) mark(els[i], 'css');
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
        if (target) mark(target, 'link');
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
          if (words.indexOf(norm(kids[k].textContent)) >= 0) { mark(c, 'text'); break; }
        }
      }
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
          if (top) mark(top, 'branch');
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
        if (marker.compareDocumentPosition(conts[i]) & Node.DOCUMENT_POSITION_FOLLOWING) mark(conts[i], 'after');
      }
    });
  }

  function scan() {
    S.timer = null;
    if (document.hidden) return;   // rescanned on visibilitychange
    try {
      if (!S.style || !S.style.isConnected) installStyle();
      lockZoom();
      var page = setPage();
      runSelectors(page);
      runContainers(page);
      runBranches(page);
      runChildText(page);
      runAfterText(page);
      reportEdges();
    } catch (e) { /* never break the page */ }
  }

  function schedule(delay) {
    if (!S.timer) S.timer = setTimeout(scan, delay || 200);
  }

  function changed() {
    if (redirect(location.href, true)) return;
    if (location.pathname === S.path) { schedule(); return; }
    S.path = location.pathname;
    S.markers = {};
    S.markerAt = {};
    S.checks = new WeakMap();
    clearMarks();
    setPage();
    schedule();
    edgesSoon();
  }

  // Edge colours: sampled up to every animation frame (~12 times a second at most) while
  // anything moves, plus a trailing check once transitions settle.
  var edgeRaf = 0, edgeLast = 0, edgeTrail = null;
  function edgesSoon() {
    var now = Date.now();
    if (!edgeRaf && now - edgeLast > 80) {
      edgeRaf = requestAnimationFrame(function () {
        edgeRaf = 0;
        edgeLast = Date.now();
        reportEdges();
      });
    }
    clearTimeout(edgeTrail);
    edgeTrail = setTimeout(reportEdges, 350);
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
        }
      }
      var res = orig.apply(this, arguments);
      changed();
      return res;
    };
  });
  window.addEventListener('popstate', changed);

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
  new MutationObserver(function () { schedule(); edgesSoon(); })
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
    status: function () {
      return 'site=' + S.site + ' page=' + pageOf(location.pathname) +
        ' hidden=' + qsa('[' + HIDDEN + ']').length + ' rules=v' + (S.rules.version || '?');
    }
  };
})();
