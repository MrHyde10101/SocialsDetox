// Build 701: captions iOS draws itself (fullscreen) go in the middle instead of starting there
// (Yali, Dec 23: "When turning on captions they end up on the side").
// The caption tracks below behave as WebKit's: a cue from YouTube's stream comes 2 s early, its old
// place is written back when the next one comes in, and after a seek a cue is taken as new unless
// text, start, position, size and align are those of one already there (VTTCue::cueContentsMatch).
// How it looks in a real WebKit: tests/webkit_captions.py.
// Run: NODE_PATH=/tmp/jstest/node_modules node tests/test48.js <detox.js> <filters.json>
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

// where WebKit (iOS 27's newest branch) puts a caption: left edge and width, % of the picture
function box(c) {
  const p = c.position !== 'auto' ? c.position : c.align === 'left' ? 0 : c.align === 'right' ? 100 : 50;
  let a = c.positionAlign;
  if (a === 'auto') a = c.align === 'center' ? 'center' : /left|start/.test(c.align) ? 'line-left' : 'line-right';
  const max = a === 'line-left' ? 100 - p : a === 'line-right' ? p : 2 * Math.min(p, 100 - p), w = Math.min(c.size, max);
  return { left: a === 'line-left' ? p : a === 'line-right' ? p - w : p - w / 2, w };
}
const centred = (c) => { const b = box(c); return c.align === 'center' && Math.abs(b.left + b.w / 2 - 50) < 1 && b.w > 60; };

function setup(opts) {
  opts = opts || {};
  const dom = new JSDOM('<!DOCTYPE html><html><head></head><body><div id="player"><video></video></div></body></html>',
    { url: opts.url || 'https://m.youtube.com/watch?v=first', runScripts: 'outside-only', pretendToBeVisual: true });
  const win = dom.window, doc = win.document;
  const origErr = win.console.error;
  win.console.error = function (m) { if (!/Not implemented/.test(String(m && m.message || m))) origErr.apply(win.console, arguments); };
  win.webkit = { messageHandlers: { detox: { postMessage() {} } } };
  win.matchMedia = () => ({ matches: false, addEventListener() {}, addListener() {} });
  win.scrollTo = () => {};
  doc.elementFromPoint = () => doc.body;
  const st = { t: 0, paused: false, writes: 0 }, v = doc.querySelector('video');
  Object.defineProperty(v, 'currentTime', { get: () => st.t, set: (x) => { st.t = x; } });
  Object.defineProperty(v, 'paused', { get: () => st.paused });
  Object.defineProperty(v, 'ended', { get: () => false });
  win.HTMLMediaElement.prototype.play = () => Promise.resolve();
  win.HTMLMediaElement.prototype.pause = () => {};
  class Cue {
    constructor(start, end, text, o) {
      this.startTime = start; this.endTime = end; this.text = text; this.track = null;
      const s = Object.assign({ position: 'auto', positionAlign: 'auto', align: 'center', size: 100, line: 'auto', snapToLines: true, vertical: '', region: null }, o);
      Object.keys(s).forEach((k) => Object.defineProperty(this, k, { enumerable: true, get: () => s[k], set: (x) => { if (s[k] !== x) { s[k] = x; st.writes++; } } }));
    }
  }
  class Track extends win.EventTarget {
    constructor(kind, mode) { super(); this.kind = kind; this.mode = mode; this.language = 'en'; this.cues = []; }
    get activeCues() { return this.cues.filter((c) => c.startTime <= st.t && c.endTime > st.t); }
    add(c) { c.track = this; this.cues.push(c); this.cues.sort((a, b) => a.startTime - b.startTime); return c; }
  }
  const list = new win.EventTarget(); list.length = 0;
  const addTrack = (kind, mode) => { const t = new Track(kind, mode); list[list.length++] = t; return t; };
  Object.defineProperty(v, 'textTracks', { get: () => list });
  const rules = clone(FILTERS);
  if (opts.rules) opts.rules(rules);
  win.__detoxConfig = { site: opts.site || 'youtube', rules, prefs: {}, mini: !!opts.mini, insetBottom: 0 };
  win.eval(ENGINE);
  const fire = (n) => v.dispatchEvent(new win.Event(n));
  return { win, st, v, Cue, addTrack, list, fire, diag: () => (win.__detox.diagnose().match(/captions drawn by iOS: .*/) || [''])[0], close: () => win.close() };
}
const STREAM = { positionAlign: 'line-left', align: 'start', line: 80, snapToLines: false };

(async () => {
  console.log('captions from the stream');
  let p = setup(), t = p.addTrack('captions', 'showing');
  const a = t.add(new p.Cue(1, 1e9, 'one', STREAM));
  ok(box(a).left === 50 && box(a).w === 50, 'the bug: the box starts at 50% and has half the picture (as in the screenshot)');
  p.st.t = 0.2; p.fire('playing');
  ok(centred(a), 'centred before it is shown (iOS sends it 2 s early)');
  ok(a.line === 80 && a.snapToLines === false && a.size === 100, 'its height and size are left alone');
  p.st.t = 3;
  // the next one comes in: iOS writes the first one's own place back, 2 s before it ends
  a.endTime = 5; a.positionAlign = 'line-left'; a.align = 'start';
  const b = t.add(new p.Cue(5, 1e9, 'two', STREAM));
  await sleep(300);
  ok(centred(a), 'put back by iOS while showing: centred again');
  ok(centred(b), 'the next one is centred ahead of time');
  const w = p.st.writes; await sleep(400);
  ok(p.st.writes === w, 'nothing is touched while all is in place');
  p.st.t = 6; await sleep(300);
  ok(a.align === 'start' && a.positionAlign === 'line-left' && a.position === 'auto', 'once past, it has its own values again');
  ok(centred(b), 'the one showing stays centred');
  p.st.t = 2; p.fire('seeking');
  ok(b.align === 'start' && b.positionAlign === 'line-left', 'skipping: all have their own values, so iOS knows them again');
  p.fire('seeked');
  ok(centred(a), 'after skipping back the caption there is centred at once');
  ok(/centred 4 \(put back by iOS and centred again 1x\)/.test(p.diag()) && /last centred: position auto, box line-left, text start/.test(p.diag()), 'diagnostics: ' + p.diag().slice(0, 150));
  p.close();

  console.log('captions as a file, or added by YouTube\'s script');
  p = setup(); t = p.addTrack('subtitles', 'showing');
  const zero = t.add(new p.Cue(0, 9, 'x', { position: 0, align: 'start' })), start = t.add(new p.Cue(0, 9, 'y', { align: 'start' })),
    fifty = t.add(new p.Cue(0, 9, 'z', { position: 50, align: 'start' })), end = t.add(new p.Cue(0, 9, 'e', { align: 'end' })),
    left = t.add(new p.Cue(0, 9, 'left', { position: 10, align: 'start', size: 35 })), right = t.add(new p.Cue(0, 9, 'right', { position: 63, positionAlign: 'line-left', align: 'start' })),
    mid = t.add(new p.Cue(0, 9, 'm')), vert = t.add(new p.Cue(0, 9, 'v', { vertical: 'rl', align: 'start' })), late = t.add(new p.Cue(60, 70, 'late', { align: 'start' }));
  p.st.t = 1; const w0 = p.st.writes; p.fire('playing');
  ok(centred(zero), 'position 0%, start: centred'); ok(centred(start), 'no position, start: centred');
  ok(centred(fifty), 'position 50%, start: centred'); ok(centred(end), 'no position, end: centred');
  ok(left.position === 10 && left.align === 'start', 'one put to the left stays there');
  ok(right.position === 63 && right.align === 'start', 'one put to the right stays there');
  ok(mid.positionAlign === 'auto' && mid.position === 'auto', 'one already in the middle is not touched');
  ok(vert.align === 'start', 'vertical ones are not touched');
  ok(late.align === 'start', 'one far ahead is not touched yet');
  ok(p.st.writes > w0 && /left at a side 2,/.test(p.diag()), 'the diagnostics count the two at a side');
  p.st.t = 58; await sleep(300);
  ok(centred(late), 'centred when its time comes near');
  p.close();

  console.log('when it works and when it rests');
  p = setup(); t = p.addTrack('subtitles', 'disabled');
  const meta = p.addTrack('metadata', 'showing'), m1 = meta.add(new p.Cue(0, 9, 'data', { align: 'start' }));
  const c1 = t.add(new p.Cue(0, 9, 'x', STREAM));
  p.st.t = 1; p.fire('playing'); await sleep(200);
  ok(c1.align === 'start', 'captions off: nothing touched'); ok(m1.align === 'start', 'other kinds of track: nothing touched');
  ok(/watching no/.test(p.diag()), 'not watching with captions off');
  p.st.paused = true; t.mode = 'showing'; p.list.dispatchEvent(new p.win.Event('change'));
  ok(centred(c1), 'turned on while paused: centred');
  ok(/watching no/.test(p.diag()), 'rests while paused');
  const c2 = t.add(new p.Cue(1, 9, 'y', STREAM)); t.dispatchEvent(new p.win.Event('cuechange'));
  ok(centred(c2), 'a caption that changes while paused is centred too');
  p.st.paused = false; p.fire('timeupdate');
  ok(/watching now/.test(p.diag()), 'playing again: watching');
  t.mode = 'disabled'; await sleep(300);
  ok(c1.align === 'start' && /watching no/.test(p.diag()), 'turned off: own values back, resting');
  p.close();

  p = setup(); t = p.addTrack('subtitles', 'showing');
  for (let i = 0; i < 3000; i++) t.add(new p.Cue(i, i + 1, 'n' + i, STREAM));
  p.st.t = 1500.5; const w1 = p.st.writes; p.fire('playing');
  ok(centred(t.cues[1500]) && centred(t.cues[1503]) && !centred(t.cues[1510]) && p.st.writes - w1 < 20, 'a long list: only the ones near are looked at');
  p.close();

  p = setup({ mini: true }); t = p.addTrack('captions', 'showing');
  const c3 = t.add(new p.Cue(0, 9, 'x', STREAM)); p.st.t = 1; p.fire('playing');
  ok(centred(c3), 'the mini player\'s page too'); p.close();

  p = setup({ rules: (r) => { delete r.youtube.captions; } }); t = p.addTrack('captions', 'showing');
  const c4 = t.add(new p.Cue(0, 9, 'x', STREAM)); p.st.t = 1; p.fire('playing');
  ok(c4.align === 'start' && /captions drawn by iOS: off/.test(p.diag()), 'not in the filters: off'); p.close();

  p = setup({ site: 'instagram', url: 'https://www.instagram.com/' }); t = p.addTrack('captions', 'showing');
  const c5 = t.add(new p.Cue(0, 9, 'x', STREAM)); p.st.t = 1; p.fire('playing');
  ok(c5.align === 'start', 'YouTube only'); p.close();

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})();
