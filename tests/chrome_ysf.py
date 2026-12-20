# Build 681: YouTube's past searches in headless Chrome with real touches (CDP Input.dispatchTouchEvent).
# The search box is a "controlled" input like a framework's: it keeps its own copy of the text,
# takes only trusted input events (real typing) and puts its copy back every frame, so a value set
# from script doesn't stick (what Yali saw on 671: the arrow didn't put the search in the box).
# Checks: the arrow fills the box and it stays; sliding left shows Delete and a tap on it removes;
# a short slide snaps back; sliding far deletes at once; a tap elsewhere only closes an open row;
# an up/down drag scrolls the list and slides nothing. Screenshot of an open row.
# Run: python3 tests/chrome_ysf.py SocialsDetox/Web/detox.js filters/filters.json /tmp/chk/ysf.png
import json, sys
from playwright.sync_api import sync_playwright
ENGINE = open(sys.argv[1]).read()
FILTERS = json.load(open(sys.argv[2]))
out = sys.argv[3]
def row(i, text, past):
    cls = 'ytSuggestionComponentSuggestion' + (' ytSuggestionComponentPersonalizedSuggestion' if past else '') + ' ytSuggestionComponentMweb'
    right = ('<a class="ytSuggestionComponentRemoveLink" role="button" aria-label="Remove">Remove</a>' if past else
             '<button aria-label="Append suggestion to search field">+</button>')
    return ('<div id="r%d" class="%s" role="presentation"><div class="ytSuggestionComponentText" role="option" aria-label="%s">'
            '<div class="ytSuggestionComponentLeftContainer"><span role="button"><span></span><span class="ytSuggestionComponentBold">%s</span></span></div></div>'
            '<div class="ytSuggestionComponentRightContainer">%s</div></div>') % (i, cls, text, text, right)
ROWS = ''.join(row(i, t, True) for i, t in enumerate(['piano nocturne op 48', 'iphone 18 pro glacier', 'schumann papillons', 'gongfu tea',
               'yiwu sheng', 'kant prolegomena', 'si pai shan', 'chopin op 48 no 1', 'tea tray', 'cat videos', 'lisbon', 'hanoi', 'kyoto'] + ['more %d' % k for k in range(12)]))
HTML = ('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>'
  'body{margin:0;background:#0f0f0f;font-family:Roboto,Arial}header.mobile-topbar-header{position:fixed;top:0;left:0;right:0;height:48px;background:#0f0f0f}'
  '#q{margin:8px;width:300px;font-size:16px}#i0{position:fixed;top:48px;left:0;right:0;bottom:0;overflow:auto;background:#0f0f0f}'
  '.ytSuggestionComponentSuggestion{display:flex}.ytSuggestionComponentText{flex:1}</style>'
  '<script>window.webkit={messageHandlers:{detox:{postMessage:function(m){(window.__posts=window.__posts||[]).push(m)}}}};'
  'window.__detoxConfig=' + json.dumps({'site': 'youtube', 'rules': FILTERS, 'prefs': {}}) + ';window.__yt=[];</script>'
  '<script src="/__engine.js"></script></head><body>'
  '<header class="mobile-topbar-header" role="dialog"><yt-searchbox class="ytSearchboxComponentHost"><input id="q" type="text"></yt-searchbox></header>'
  '<div id="i0" class="ytSearchboxComponentSuggestionsContainer" role="listbox">' + ROWS + '</div>'
  '<script>(function(){var q=document.getElementById("q"),model="";'
  'q.addEventListener("input",function(e){if(e.isTrusted)model=q.value;});'
  '(function loop(){if(q.value!==model)q.value=model;requestAnimationFrame(loop);})();'
  'document.querySelectorAll(".ytSuggestionComponentRemoveLink").forEach(function(a){a.addEventListener("click",function(){__yt.push("remove "+a.closest("[id]").id);a.closest(".ytSuggestionComponentSuggestion").remove();});});'
  'document.querySelectorAll("span[role=button]").forEach(function(s){s.addEventListener("click",function(){__yt.push("search "+s.closest(".ytSuggestionComponentSuggestion").id);});});'
  '})();</script></body></html>')
res = {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    ctx = b.new_context(viewport={'width': 393, 'height': 700}, device_scale_factor=2, color_scheme='dark', has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: print('pageerror:', str(e)[:300]))
    pg.route('https://m.youtube.com/__engine.js', lambda r: r.fulfill(body=ENGINE, content_type='application/javascript; charset=utf-8'))
    pg.route('https://m.youtube.com/', lambda r: r.fulfill(body=HTML, content_type='text/html; charset=utf-8'))
    pg.goto('https://m.youtube.com/')
    pg.wait_for_timeout(300)
    pg.focus('#q')
    cdp = ctx.new_cdp_session(pg)
    def touch(kind, x, y):
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [] if kind == 'touchEnd' else [{'x': x, 'y': y}]})
    def slide(x0, y0, x1, y1, steps=10, ms=16, hold_end=60):
        touch('touchStart', x0, y0); pg.wait_for_timeout(30)
        for i in range(1, steps + 1):
            touch('touchMove', x0 + (x1 - x0) * i / steps, y0 + (y1 - y0) * i / steps); pg.wait_for_timeout(ms)
        pg.wait_for_timeout(hold_end)
        touch('touchEnd', x1, y1); pg.wait_for_timeout(400)
    def tap(x, y):
        touch('touchStart', x, y); pg.wait_for_timeout(60); touch('touchEnd', x, y); pg.wait_for_timeout(400)
    def rowmid(i):
        return pg.evaluate('(() => { const r = document.getElementById("r%d"); if (!r) return null; const b = r.getBoundingClientRect(); return [b.top + b.height / 2, b.right]; })()' % i)
    st = lambda: pg.evaluate('({q: document.getElementById("q").value, yt: __yt.slice(), t: [...document.querySelectorAll(".ytSuggestionComponentSuggestion")].map(r => r.style.transform).filter(Boolean), '
                              'box: (() => { const b = document.getElementById("detox-ysw"); return b && b.style.display !== "none" ? Math.round(b.getBoundingClientRect().width) : 0; })(), '
                              'diag: (window.__detox.diagnose().match(/past searches. arrow:[^\\n]*/) || [""])[0]})')
    y, right = rowmid(1)
    tap(right - 28, y)
    pg.wait_for_timeout(400)
    s = st(); res['arrow tap: the box says'] = s['q']; res['arrow tap: what YouTube heard'] = s['yt']
    y, _ = rowmid(0)
    slide(300, y, 260, y)
    s = st(); res['slide 40 px: snaps back (transforms, red width)'] = [s['t'], s['box'], s['yt']]
    slide(300, y, 200, y)
    s = st(); res['slide 100 px: open (transforms, red width)'] = [s['t'], s['box'], s['yt']]
    pg.screenshot(path=out)
    y2, _ = rowmid(3)
    tap(150, y2)
    s = st(); res['tap another row while open: closed, no search'] = [s['t'], s['box'], s['yt']]
    slide(300, y, 200, y)
    tap(393 - 40, y)
    pg.wait_for_timeout(300)
    s = st(); res['open, tap Delete: removed'] = [s['yt'], rowmid(0)]
    y, _ = rowmid(2)
    slide(360, y, 60, y, steps=14)
    pg.wait_for_timeout(300)
    s = st(); res['slide far: removed at once'] = [s['yt'][-1:], rowmid(2), [m for m in pg.evaluate('window.__posts||[]') if m.get('type') == 'haptic'][:1]]
    sc0 = pg.evaluate('document.getElementById("i0").scrollTop')
    y, _ = rowmid(5)
    slide(200, y + 60, 205, y - 120, steps=12)
    s = st(); res['up/down drag: list scrolled by, transforms'] = [pg.evaluate('document.getElementById("i0").scrollTop') - sc0, s['t'], s['yt'][-1:]]
    res['diagnostics'] = st()['diag']
    b.close()
for k, v in res.items(): print(k, '=>', v)
