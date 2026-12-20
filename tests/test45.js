// Build 671: YouTube's past searches get the fill-in arrow (Yali, Dec 20: the × "hides these
// fill-in arrows"). With "searchFill" in the filters the page is marked, a tap on a past search's
// Remove link puts the search in the box instead of removing it, and a long press on a past search
// asks, then removes it with YouTube's own link. A click with no finger (VoiceOver) still removes.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test45.js <detox.js> <filters.json>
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

function row(id, text, typed, past) {
  const cls = 'ytSuggestionComponentSuggestion' + (past ? ' ytSuggestionComponentPersonalizedSuggestion' : '') + ' ytSuggestionComponentMweb';
  const right = past ? '<a id="' + id + '-x" class="ytSuggestionComponentRemoveLink" role="button" aria-label="Remove">Remove</a>'
    : '<button id="' + id + '-fill" aria-label="Append suggestion to search field"><svg></svg></button>';
  return '<div id="' + id + '" class="' + cls + '" role="presentation"><div class="ytSuggestionComponentText" role="option" aria-label="' + text + '">' +
    '<div class="ytSuggestionComponentLeftContainer"><span id="' + id + '-t" role="button"><span>' + typed + '</span>' +
    '<span class="ytSuggestionComponentBold">' + text.slice(typed.length) + '</span></span></div></div>' +
    '<div class="ytSuggestionComponentRightContainer">' + right + '</div></div>';
}

function setup(filters, engine) {
  const body = '<header class="mobile-topbar-header" role="dialog"><yt-searchbox class="ytSearchboxComponentHost">' +
    '<input id="q" type="text" class="ytSearchboxComponentInput"></yt-searchbox></header>' +
    '<div id="i0" class="ytSearchboxComponentSuggestionsContainer" role="listbox">' +
    row('p1', 'piano nocturne op 48', '', true) + row('p2', 'iphone 18 pro glacier', '', true) +
    row('s1', 'iphone 18 pro glacier blue', 'iphone 18 pro glac', false) + '</div>';
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body>' + body + '</body></html>',
    { url: 'https://m.youtube.com/', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.matchMedia = () => ({ matches: true, addEventListener() {}, addListener() {} });
  Object.defineProperty(win, 'innerHeight', { get: () => VH });
  Object.defineProperty(win, 'innerWidth', { get: () => VW });
  const posts = [];
  win.webkit = { messageHandlers: { detox: { postMessage: (m) => posts.push(m) } } };
  win.scrollTo = () => {};
  let hit = null;
  doc.elementFromPoint = () => hit || doc.body;
  // YouTube's own handlers
  const yt = [];
  doc.querySelectorAll('.ytSuggestionComponentRemoveLink').forEach((a) => {
    a.addEventListener('click', () => { yt.push('remove ' + a.id); a.closest('.ytSuggestionComponentSuggestion').remove(); });
    ['pointerdown', 'pointerup', 'mousedown', 'mouseup'].forEach((t) => a.addEventListener(t, () => yt.push(t + ' on ' + a.id)));
  });
  doc.querySelectorAll('span[role="button"]').forEach((s) => s.addEventListener('click', () => yt.push('search ' + s.id)));
  doc.getElementById('q').addEventListener('input', (e) => yt.push('input ' + e.target.value));
  win.__detoxConfig = { site: 'youtube', rules: filters || FILTERS, prefs: {} };
  win.eval(engine || ENGINE);
  const $ = (id) => doc.getElementById(id);
  function ev(type, el, x, y, ended, extra) {
    const e = new win.Event(type, { bubbles: true, cancelable: true });
    const p = { clientX: x || 200, clientY: y || 100, target: el };
    e.touches = ended ? [] : [p];
    e.changedTouches = [p];
    Object.assign(e, extra || {});
    el.dispatchEvent(e);
    return e;
  }
  // a finger as iOS sends it: pointerdown, touchstart, (hold), pointerup, touchend, then the
  // mouse events and a click unless the touchend was prevented
  async function finger(el, hold, moveTo) {
    ev('pointerdown', el, 200, 100, false, { pointerType: 'touch' });
    const start = ev('touchstart', el, 200, 100);
    await sleep(hold || 40);
    if (moveTo) ev('touchmove', el, 200, moveTo);
    ev('pointerup', el, 200, moveTo || 100, false, { pointerType: 'touch' });
    const end = ev('touchend', el, 200, moveTo || 100, true);
    let click = null;
    if (!end.defaultPrevented) {
      ev('mousedown', el); ev('mouseup', el);
      click = new win.MouseEvent('click', { bubbles: true, cancelable: true });
      el.dispatchEvent(click);
    }
    return { start, end, click };
  }
  // a tap in the app's dialog: what's under the finger is the element tapped
  async function dlgTap(el) {
    hit = el;
    ev('touchstart', el);
    await sleep(30);
    const end = ev('touchend', el, 200, 100, true);
    hit = null;
    return end;
  }
  return { win, doc, $, yt, posts, finger, dlgTap, html: doc.documentElement };
}

(async function main() {
  console.log('the page is marked only with "searchFill" in the filters');
  {
    const t = setup();
    await sleep(50);
    ok(t.html.hasAttribute('data-detox-ysfill'), 'filters with searchFill: html[data-detox-ysfill]');
    const f = clone(FILTERS);
    delete f.youtube.searchFill;
    t.win.__detox.update(f);
    ok(!t.html.hasAttribute('data-detox-ysfill'), 'update() without it: the mark goes (the × is back)');
    t.win.__detox.update(clone(FILTERS));
    ok(t.html.hasAttribute('data-detox-ysfill'), 'update() with it again: marked again');
    const t2 = setup(f);
    await sleep(50);
    ok(!t2.html.hasAttribute('data-detox-ysfill'), 'filters without searchFill: not marked');
    const t3 = setup();
    t3.html.removeAttribute('data-detox-ysfill');
    t3.$('q').focus();
    ok(t3.html.hasAttribute('data-detox-ysfill'), 'the mark comes back when the search box is focused');
  }

  console.log('a tap on a past search\'s arrow puts it in the box');
  {
    const t = setup();
    t.$('q').focus();
    const r = await t.finger(t.$('p1-x'));
    ok(r.start.defaultPrevented && r.end.defaultPrevented && !r.click, 'touchstart and touchend taken: no blur, no click');
    ok(t.$('q').value === 'piano nocturne op 48', 'the box now says "' + t.$('q').value + '"');
    ok(t.yt.includes('input piano nocturne op 48'), 'YouTube heard an input event with it (it suggests from it)');
    ok(!t.yt.some((e) => /^remove/.test(e)) && t.$('p1'), 'not removed');
    ok(!t.yt.some((e) => /^(pointer|mouse)/.test(e)), 'YouTube\'s pointer handlers never saw the finger (' + (t.yt.filter((e) => /^(pointer|mouse)/.test(e)).join(', ') || 'none') + ')');
    ok(t.doc.activeElement === t.$('q'), 'the box keeps its focus (keyboard stays up)');
    ok(!t.doc.getElementById('detox-ysf'), 'no dialog');
    ok(/past searches' arrow: on \(page marked\), filled 1x/.test(t.win.__detox.diagnose()), 'diagnostics: "' + (t.win.__detox.diagnose().match(/past searches' arrow:[^\n]*/) || [''])[0].slice(0, 110) + '"');
    const r2 = await t.finger(t.$('p2-x'), 40, 160);
    ok(t.$('q').value === 'piano nocturne op 48' && t.$('p2'), 'a drag that starts on the arrow: nothing put in, nothing removed');
  }

  console.log('VoiceOver (a click with no finger) still removes');
  {
    const t = setup();
    t.$('p2-x').dispatchEvent(new t.win.MouseEvent('click', { bubbles: true, cancelable: true }));
    ok(t.yt.includes('remove p2-x') && !t.$('p2'), 'removed by YouTube\'s own link');
  }

  console.log('a tap on a past search\'s text searches, as before');
  {
    const t = setup();
    const r = await t.finger(t.$('p1-t'), 80);
    ok(r.click && t.yt.includes('search p1-t'), 'the click reached YouTube');
    ok(!t.doc.getElementById('detox-ysf') && !t.posts.some((m) => m.type === 'haptic'), 'no dialog, no haptic');
    const r2 = await t.finger(t.$('s1-t'));
    ok(r2.click && t.yt.includes('search s1-t'), 'a typed suggestion: the same');
  }

  console.log('a long press on a past search asks, then removes');
  {
    const t = setup();
    t.$('q').focus();
    const r = await t.finger(t.$('p2-t'), 650);
    const dlg = t.doc.getElementById('detox-ysf');
    ok(!!dlg, 'the dialog shows');
    ok(dlg && /iphone 18 pro glacier/.test(dlg.textContent) && /Remove from search history\?/.test(dlg.textContent), '… with the search and "Remove from search history?"');
    ok(t.posts.some((m) => m.type === 'haptic'), '… and a haptic');
    ok(r.end.defaultPrevented && !r.click && !t.yt.includes('search p2-t'), 'the press didn\'t search');
    ok(!t.yt.some((e) => /^pointerup/.test(e)), 'YouTube didn\'t get the pointerup');
    const btns = Array.from(dlg ? dlg.querySelectorAll('[role="button"]') : []);
    const removeBtn = btns.find((b) => b.textContent === 'Remove'), cancelBtn = btns.find((b) => b.textContent === 'Cancel');
    ok(!!removeBtn && !!cancelBtn, 'buttons: Cancel and Remove');
    const end = removeBtn ? await t.dlgTap(removeBtn) : {};
    ok(end.defaultPrevented, 'the dialog\'s touch is its own (no click, no blur)');
    ok(t.yt.includes('remove p2-x') && !t.$('p2'), 'Remove: YouTube\'s own link removed it');
    ok(!t.doc.getElementById('detox-ysf'), 'the dialog is gone');
    ok(t.doc.activeElement === t.$('q'), 'the box kept its focus');
    await sleep(600);
    ok(/remove: gone from the list/.test(t.win.__detox.diagnose()), 'diagnostics: "remove: gone from the list"');
  }
  {
    const t = setup();
    await t.finger(t.$('p1-t'), 650);
    const dlg = t.doc.getElementById('detox-ysf');
    const cancelBtn = Array.from(dlg ? dlg.querySelectorAll('[role="button"]') : []).find((b) => b.textContent === 'Cancel');
    if (cancelBtn) await t.dlgTap(cancelBtn);
    ok(!t.doc.getElementById('detox-ysf') && t.$('p1') && !t.yt.some((e) => /^remove/.test(e)), 'Cancel: kept');
    await t.finger(t.$('p1-t'), 650);
    if (t.doc.getElementById('detox-ysf')) await t.dlgTap(t.doc.getElementById('detox-ysf'));
    ok(!t.doc.getElementById('detox-ysf') && t.$('p1'), 'a tap outside the dialog: kept');
    await t.finger(t.$('p1-x'), 650);
    ok(!!t.doc.getElementById('detox-ysf') && t.$('q').value === '', 'a long press on the arrow asks too (and doesn\'t fill)');
  }
  {
    const t = setup();
    const r = await t.finger(t.$('s1-t'), 650);
    ok(!t.doc.getElementById('detox-ysf') && r.click && t.yt.includes('search s1-t'), 'a typed suggestion held: no dialog (it searches, as on YouTube\'s site)');
  }
  {
    const f = clone(FILTERS);
    f.youtube.searchFill.confirm = false;
    const t = setup(f);
    await t.finger(t.$('p1-t'), 650);
    ok(!t.doc.getElementById('detox-ysf') && t.yt.includes('remove p1-x'), '"confirm": false: removed at once');
  }

  console.log('without "searchFill": the × removes, as before');
  {
    const f = clone(FILTERS);
    delete f.youtube.searchFill;
    const t = setup(f);
    const r = await t.finger(t.$('p1-x'));
    ok(r.click && t.yt.includes('remove p1-x') && t.$('q').value === '', 'tap on the link: YouTube removes');
    await t.finger(t.$('p2-t'), 650);
    ok(!t.doc.getElementById('detox-ysf'), 'a long press: nothing of the app\'s');
  }

  console.log('\n' + passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
