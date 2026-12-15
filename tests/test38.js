// Build 601: YouTube's search list is recorded for the diagnostics when a search box is focused
// (texts as lengths only), and a site's "style" in the filters is added to its pages.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test38.js <detox.js> <filters.json>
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

function setup(filters) {
  const body = '<header id="hdr" data-r="0,48"><div class="searchbox" data-r="4,40"><input id="q" type="text" class="searchbox-input" data-r="8,32"></div></header>' +
    '<div class="searchbox-dropdown" id="dd" data-r="48,400">' +
    ['old search one', 'cats', 'how to bake bread at home', 'piano nocturne', 'news'].map((t, i) =>
      '<div class="sbsb_c" data-r="' + (48 + i * 48) + ',48"><span class="sbqs_c" data-r="' + (60 + i * 48) + ',24">' + t + '</span></div>').join('') +
    '</div>';
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + body + '</body></html>',
    { url: 'https://m.youtube.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  win.webkit = { messageHandlers: { detox: { postMessage: () => {} } } };
  win.scrollTo = () => {};
  win.Element.prototype.getBoundingClientRect = function () {
    const r = this.getAttribute && this.getAttribute('data-r');
    if (!r) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 };
    const [t, h] = r.split(',').map(Number);
    return { top: t, bottom: t + h, left: 0, right: VW, width: VW, height: h, x: 0, y: t };
  };
  // a row's text where the point falls on one, else the list
  doc.elementFromPoint = (x, y) => {
    const spans = doc.querySelectorAll('.sbqs_c');
    for (const s of spans) { const r = s.getBoundingClientRect(); if (y >= r.top && y <= r.bottom) return s; }
    const rows = doc.querySelectorAll('.sbsb_c');
    for (const s of rows) { const r = s.getBoundingClientRect(); if (y >= r.top && y < r.bottom) return s; }
    return y < 448 ? doc.getElementById('dd') : doc.body;
  };
  win.__detoxConfig = { site: 'youtube', rules: filters || FILTERS, prefs: {} };
  win.eval(ENGINE);
  return { win, doc };
}

(async function main() {
  console.log('YouTube\'s search list is recorded for the diagnostics');
  {
    const f0 = clone(FILTERS);
    delete f0.youtube.style;
    const t = setup(f0);
    await sleep(200);
    let d = t.win.__detox.diagnose();
    ok(/search list: not recorded yet/.test(d), 'before a search: "not recorded yet"');
    const q = t.doc.getElementById('q');
    q.focus();
    await sleep(800);
    d = t.win.__detox.diagnose();
    ok(/search list: recorded 1x, last at \d\d:\d\d:\d\d on \//.test(d), 'the search box focused: recorded (' + (d.match(/search list:[^\n]*/) || [''])[0] + ')');
    ok(/input input#q\.searchbox-input \[type=text\]|input input#q\.searchbox-input/.test(d) && /up 0: div\.searchbox/.test(d), '… the box and its ancestors');
    ok(/point y \d+: span\.sbqs_c \(text \d+\)/.test(d) && /font-size:/.test(d), '… what\'s at points down the screen, with styles');
    ok(/the box holding them: div#dd\.searchbox-dropdown/.test(d) && /… 2 more/.test(d), '… the list\'s outline (' + (d.match(/the box holding them:[^|]*/) || [''])[0] + ')');
    ok(!/old search one|bake bread|piano nocturne/.test(d), '… without the searches\' texts (lengths only)');
    q.value = 'pia';
    q.dispatchEvent(new t.win.Event('input', { bubbles: true }));
    await sleep(800);
    ok(/search list: recorded 2x/.test(t.win.__detox.diagnose()), 'typing: recorded again');
    ok(/site style from the filters: none/.test(d), 'no "style" in the filters: no style added');
  }
  {
    const f2 = clone(FILTERS);
    f2.youtube.style = ['.sbsb_c{padding:12px 16px!important}', '.sbqs_c{font-size:16px!important}'];
    const t = setup(f2);
    await sleep(200);
    const st = t.doc.getElementById('detox-site-style');
    ok(st && st.parentElement === t.doc.documentElement && /\.sbsb_c\{padding:12px 16px!important\}\n\.sbqs_c/.test(st.textContent), '"style" in the filters: added to the page as it is');
    ok(/site style from the filters: in page, \d+ chars/.test(t.win.__detox.diagnose()), '… and named in the diagnostics');
  }

  {
    // the filters' own search-list style (v34): rows like YouTube's app
    const t = setup();
    await sleep(200);
    const st = t.doc.getElementById('detox-site-style');
    const css = st ? st.textContent : '';
    ok(/\.ytSuggestionComponentSuggestion\.ytSuggestionComponentMweb\{min-height:52px/.test(css) && /a\.ytSuggestionComponentRemoveLink::before/.test(css) &&
      /ytSuggestionComponentPersonalizedSuggestion/.test(css), 'the filters\' YouTube style: 52 px rows, icons, the remove link as an x (' + css.length + ' chars)');
    const row = t.doc.createElement('div');
    row.className = 'ytSuggestionComponentSuggestion ytSuggestionComponentMweb';
    t.doc.body.appendChild(row);
    ok(t.win.getComputedStyle(row).minHeight === '52px', '… and jsdom applies it to a row of YouTube\'s markup');
    ok(/@media \(prefers-color-scheme: dark\)\{[^]*\.ytSuggestionComponentSuggestion\.ytSuggestionComponentMweb\{color:#f1f1f1!important\}/.test(css),
      'v35: in dark mode the list\'s text is light (YouTube\'s colour variable gave black)');
  }

  {
    // a filter update reaches an open page: the style is put again, changed or taken away (since 611)
    const t = setup();
    await sleep(200);
    const f2 = clone(FILTERS);
    f2.youtube.style = '.x{color:red}';
    t.win.__detox.update(f2, null);
    const all = t.doc.querySelectorAll('#detox-site-style');
    ok(all.length === 1 && all[0].textContent === '.x{color:red}', 'update(): the new style replaces the old one, one style element');
    const f3 = clone(FILTERS);
    delete f3.youtube.style;
    t.win.__detox.update(f3, null);
    ok(!t.doc.getElementById('detox-site-style'), 'update() with no "style": the style goes');
    t.win.__detox.update(clone(FILTERS), null);
    const back = t.doc.getElementById('detox-site-style');
    ok(back && back.parentElement === t.doc.documentElement && /min-height:52px/.test(back.textContent), 'update() with it again: back on the page');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
