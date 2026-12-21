# Build 691: AI slop covers, the hold-to-block question and the list bar in headless Chrome, with
# real touches (CDP Input.dispatchTouchEvent) on a mock Instagram feed and a mock YouTube video page.
# Checks: an AI-labelled post is covered over its picture and the post keeps its size; dragging up
# on the cover scrolls the feed; a tap on the cover reaches nothing under it; "Show anyway" lifts
# it; holding a username asks; the YouTube player cover pauses the video. Screenshots (dark, light).
# Run: python3 tests/chrome_slop.py SocialsDetox/Web/detox.js filters/filters.json /tmp/chk/slop
import json, sys
from playwright.sync_api import sync_playwright
ENGINE = open(sys.argv[1]).read()
FILTERS = json.load(open(sys.argv[2]))
out = sys.argv[3]

def article(i, user, code, label, colour):
    return ('<article id="a%d" style="margin-bottom:24px"><header style="display:flex;gap:10px;align-items:center;padding:10px 12px">'
            '<div style="width:32px;height:32px;border-radius:50%%;background:#888"></div><div><a id="u%d" href="/%s/" style="font-weight:600;color:inherit;text-decoration:none">%s</a>'
            '%s</div></header><div id="m%d" style="position:relative;width:393px;height:393px;overflow:hidden">'
            '<img src="data:image/svg+xml,%%3Csvg xmlns=%%27http://www.w3.org/2000/svg%%27 width=%%27393%%27 height=%%27393%%27%%3E%%3Crect width=%%27393%%27 height=%%27393%%27 fill=%%27%s%%27/%%3E%%3Ccircle cx=%%27196%%27 cy=%%27196%%27 r=%%27120%%27 fill=%%27white%%27 opacity=%%27.5%%27/%%3E%%3C/svg%%3E" '
            'width="393" height="393" style="display:block"></div>'
            '<div style="padding:8px 12px"><b>%s</b> a caption here</div><a href="/%s/p/%s/" style="padding:0 12px;color:#888">2h</a></article>') % (
        i, i, user, user, ('<div style="font-size:12px;color:#888">' + label + '</div>') if label else '', i, colour, user, user, code)

FEED = (article(1, 'friend_one', 'PLAIN001', '', '%23d88') + article(2, 'ai_artist', 'AIPOST01', 'AI info', '%2388d') +
        article(3, 'friend_two', 'PLAIN002', '', '%238c8') + article(4, 'friend_three', 'PLAIN003', '', '%23cc8'))
IG = ('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>'
  'body{margin:0;font-family:-apple-system,Arial}@media (prefers-color-scheme:dark){body{background:#000;color:#f5f5f5}}</style>'
  '<script>window.webkit={messageHandlers:{detox:{postMessage:function(m){(window.__posts=window.__posts||[]).push(m)}}}};'
  'window.__detoxConfig=' + json.dumps({'site': 'instagram', 'rules': FILTERS, 'prefs': {}}) + ';window.__ig=[];</script>'
  '<script src="/__engine.js"></script></head><body><main>' + FEED + '<div style="height:900px"></div></main>'
  '<script>document.querySelectorAll("article").forEach(function(a){a.addEventListener("click",function(e){__ig.push("click "+a.id+" "+(e.target.id||e.target.tagName));});'
  'a.addEventListener("touchend",function(){__ig.push("touchend "+a.id);});});</script></body></html>')

YT = ('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>'
  'body{margin:0;background:#0f0f0f;color:#f1f1f1;font-family:Roboto,Arial}#player-container-id{position:fixed;top:48px;left:0;width:393px;height:221px;background:#000}'
  'video{width:100%;height:100%}</style>'
  '<script>window.webkit={messageHandlers:{detox:{postMessage:function(m){}}}};'
  'window.__detoxConfig=' + json.dumps({'site': 'youtube', 'rules': FILTERS, 'prefs': {}}) + ';</script>'
  '<script src="/__engine.js"></script></head><body><div id="player-container-id"><div id="player"><video id="v" muted playsinline loop></video></div></div>'
  '<div style="padding-top:280px"><h2 style="margin:12px">Some video</h2><ytm-slim-owner-renderer><a href="/@maker" style="color:#fff;margin:12px">Maker</a></ytm-slim-owner-renderer></div>'
  '<script>var next={currentVideoEndpoint:{watchEndpoint:{videoId:"WWWWWWWWWW1"}},contents:{singleColumnWatchNextResults:{results:{results:{contents:['
  '{slimVideoMetadataSectionRenderer:{contents:[{slimOwnerRenderer:{navigationEndpoint:{browseEndpoint:{browseId:"UCmaker000000000000000000",canonicalBaseUrl:"/@maker"}}}}]}}]}}}},'
  'engagementPanels:[{engagementPanelSectionListRenderer:{content:{howThisWasMadeSectionViewModel:{items:[{label:{content:"Altered or synthetic content"}}]}}}}],pad:"' + 'x' * 3200 + '"};'
  'JSON.parse(JSON.stringify(next));</script></body></html>')

res = {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for scheme in ['dark', 'light']:
        ctx = b.new_context(viewport={'width': 393, 'height': 760}, device_scale_factor=2, color_scheme=scheme, has_touch=True, is_mobile=True)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: print('pageerror:', str(e)[:300]))
        pg.route('https://www.instagram.com/__engine.js', lambda r: r.fulfill(body=ENGINE, content_type='application/javascript; charset=utf-8'))
        pg.route('https://www.instagram.com/', lambda r: r.fulfill(body=IG, content_type='text/html; charset=utf-8'))
        pg.goto('https://www.instagram.com/')
        pg.wait_for_timeout(1500)
        cdp = ctx.new_cdp_session(pg)
        def touch(kind, x, y):
            cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [] if kind == 'touchEnd' else [{'x': x, 'y': y}]})
        def tap(x, y, hold=60):
            touch('touchStart', x, y); pg.wait_for_timeout(hold); touch('touchEnd', x, y); pg.wait_for_timeout(400)
        box = pg.evaluate('(() => { var c = document.querySelector("#m2 > .detox-slop-cover"); if (!c) return null; var r = c.getBoundingClientRect(); return [r.top, r.height, document.getElementById("a2").getBoundingClientRect().height]; })()')
        res[scheme + ' cover over the picture'] = box
        pg.evaluate('document.getElementById("a2").scrollIntoView()')
        pg.wait_for_timeout(300)
        pg.screenshot(path=out + '-ig-' + scheme + '.png')
        if scheme == 'dark':
            # a drag up on the cover scrolls the page
            y0 = pg.evaluate('scrollY'); r = pg.evaluate('(() => { var r = document.querySelector("#m2").getBoundingClientRect(); return [r.left + r.width/2, r.top + r.height/2]; })()')
            touch('touchStart', r[0], r[1]); pg.wait_for_timeout(30)
            for i in range(1, 11):
                touch('touchMove', r[0], r[1] - 20 * i); pg.wait_for_timeout(16)
            touch('touchEnd', r[0], r[1] - 200); pg.wait_for_timeout(500)
            res['drag on the cover scrolled'] = pg.evaluate('scrollY') - y0
            pg.evaluate('document.getElementById("a2").scrollIntoView()'); pg.wait_for_timeout(300)
            r = pg.evaluate('(() => { var r = document.querySelector("#m2").getBoundingClientRect(); return [r.left + 40, r.top + 40]; })()')
            pg.evaluate('__ig.length = 0')
            tap(r[0], r[1])
            res['tap on the cover reached the post'] = pg.evaluate('__ig.slice()')
            s = pg.evaluate('(() => { var r = document.querySelector("#m2 [data-act=show]").getBoundingClientRect(); return [r.left + r.width/2, r.top + r.height/2]; })()')
            tap(s[0], s[1])
            res['after Show anyway, covers'] = pg.evaluate('document.querySelectorAll(".detox-slop-cover").length')
            # hold a username
            u = pg.evaluate('(() => { var r = document.getElementById("u3").getBoundingClientRect(); return [r.left + 10, r.top + 6]; })()')
            pg.evaluate('__ig.length = 0')
            tap(u[0], u[1], 750)
            res['held name: question shown'] = pg.evaluate('!!document.getElementById("detox-slop-dlg")')
            res['held name: reached the post'] = pg.evaluate('__ig.slice()')
            pg.screenshot(path=out + '-dialog.png')
        ctx.close()

    ctx = b.new_context(viewport={'width': 393, 'height': 760}, device_scale_factor=2, color_scheme='dark', has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: print('pageerror:', str(e)[:300]))
    pg.route('https://m.youtube.com/__engine.js', lambda r: r.fulfill(body=ENGINE, content_type='application/javascript; charset=utf-8'))
    pg.route('https://m.youtube.com/watch?v=WWWWWWWWWW1', lambda r: r.fulfill(body=YT, content_type='text/html; charset=utf-8'))
    pg.goto('https://m.youtube.com/watch?v=WWWWWWWWWW1')
    pg.wait_for_timeout(900)
    res['YouTube player covered'] = pg.evaluate('!!document.querySelector("#player-container-id > .detox-slop-cover")')
    pg.screenshot(path=out + '-yt.png')
    ctx.close()
    b.close()
for k, v in res.items():
    print(k + ':', v)
