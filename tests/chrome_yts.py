# Build 671 (filters v40): YouTube's search list in headless Chrome, a mock of its markup with a
# YouTube-like grey arrow column. Prints, for each row, the arrow's box, background, colour and
# centre: no grey, the same colour as the app's icons, and past searches' arrows (marked page)
# lined up with YouTube's own. Screenshot at the given path.
# Run: python3 tests/chrome_yts.py SocialsDetox/Web/detox.js filters/filters.json dark /tmp/chk/yts.png
import json, sys
from playwright.sync_api import sync_playwright
ENGINE = open(sys.argv[1]).read()
FILTERS = json.load(open(sys.argv[2]))
dark = sys.argv[3] == 'dark'
out = sys.argv[4]
ARROW_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" style="fill:currentColor"><path d="M16 17H7.4L17.7 6.7l-1.4-1.4L6 15.6V7H4v12h12z"/></svg>'
def row(text, typed, personal):
    rest = text[len(typed):]
    cls = 'ytSuggestionComponentSuggestion' + (' ytSuggestionComponentPersonalizedSuggestion' if personal else '') + ' ytSuggestionComponentMweb'
    right = ('<a class="ytSuggestionComponentRemoveLink" role="button" aria-label="Remove">Remove</a>' if personal else
             '<button class="ytSuggestionComponentFill" aria-label="Append suggestion to search field">' + ARROW_SVG + '</button>')
    return ('<div class="%s" role="presentation"><div class="ytSuggestionComponentText" role="option" aria-label="%s">'
            '<div class="ytSuggestionComponentLeftContainer"><span role="button"><span>%s</span><span class="ytSuggestionComponentBold">%s</span></span></div></div>'
            '<div class="ytSuggestionComponentRightContainer">%s</div></div>') % (cls, text, typed, rest, right)
rows = [row('iphone 18 pro glacier', 'iphone 18 pro glac', True), row('iphone 18 pro glacier blue', 'iphone 18 pro glac', False),
        row('iphone 18 pro glacier unboxing', 'iphone 18 pro glac', False), row('piano nocturne op 48', '', True)]
# YouTube-like own styles for the list (what the filters fight)
YT_CSS = '''
body{margin:0;background:%s;font-family:Roboto,Arial}
header.mobile-topbar-header{position:fixed;top:0;left:0;right:0;height:48px;background:#fff}
#i0{position:fixed;top:48px;left:0;right:0;bottom:0;overflow:auto}
.ytSuggestionComponentSuggestion{display:flex;border-bottom:1px solid #eee;font-size:14px}
.ytSuggestionComponentText{flex:1;padding:10px 8px}
.ytSuggestionComponentRightContainer{display:flex}
.ytSuggestionComponentFill{width:40px;height:100%%;border:0;background:%s;color:inherit;display:flex;align-items:center;justify-content:center}
.ytSuggestionComponentFill:hover{background:%s}
.ytSuggestionComponentRemoveLink{color:#065fd4;padding:10px}
''' % ('#0f0f0f' if dark else '#fff', '#272727' if dark else '#f2f2f2', '#3f3f3f' if dark else '#e5e5e5')
HTML = ('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width"><style>' + YT_CSS + '</style>'
        '<script>window.webkit={messageHandlers:{detox:{postMessage:function(m){(window.__posts=window.__posts||[]).push(m)}}}};'
        'window.__detoxConfig=' + json.dumps({'site': 'youtube', 'rules': FILTERS, 'prefs': {}}) + ';</script>'
        '<script src="/__engine.js"></script></head><body>'
        '<header class="mobile-topbar-header" role="dialog"><div class="ytSearchboxComponentHost" role="search"><input id="q" type="text" value="iphone 18 pro glac"></div></header>'
        '<div id="i0" class="ytSearchboxComponentSuggestionsContainer" role="listbox">' + ''.join(rows) + '</div></body></html>')
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    ctx = b.new_context(viewport={'width': 393, 'height': 500}, device_scale_factor=2, color_scheme='dark' if dark else 'light', has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: print('pageerror:', str(e)[:300]))
    pg.route('https://m.youtube.com/__engine.js', lambda r: r.fulfill(body=ENGINE, content_type='application/javascript; charset=utf-8'))
    pg.route('https://m.youtube.com/', lambda r: r.fulfill(body=HTML, content_type='text/html; charset=utf-8'))
    pg.goto('https://m.youtube.com/')
    pg.wait_for_timeout(400)
    info = pg.evaluate('''() => {
      const R = e => { const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; };
      const res = {marked: document.documentElement.hasAttribute('data-detox-ysfill'), rows: []};
      document.querySelectorAll('.ytSuggestionComponentSuggestion').forEach(row => {
        const btn = row.querySelector('.ytSuggestionComponentFill'), link = row.querySelector('.ytSuggestionComponentRemoveLink');
        const el = btn || link, cs = getComputedStyle(el), bcs = getComputedStyle(el, '::before');
        let iconCx = null;
        if (btn) { const s = btn.querySelector('svg').getBoundingClientRect(); iconCx = s.left + s.width/2; }
        else { const r = link.getBoundingClientRect(); iconCx = r.left + parseFloat(bcs.left) + parseFloat(bcs.width)/2; }
        res.rows.push({kind: btn ? 'typed' : 'past', box: R(el), bg: cs.backgroundColor, color: cs.color, iconCx, mask: (bcs.webkitMaskImage||bcs.maskImage||'').slice(0,60), rowH: R(row)[3]});
      });
      return res;
    }''')
    print(json.dumps(info, indent=1))
    pg.screenshot(path=out)
    b.close()
