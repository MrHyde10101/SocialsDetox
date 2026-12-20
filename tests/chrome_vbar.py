# Build 671: the Instagram video bar with real touches in headless Chrome (a mock feed post with a
# real video, Instagram-like action buttons under it and fixed top and bottom bars). Prints where
# the video got to after drags just below the line, on it and above it, a tap below on the comment
# button (passed on: "click cmt", the video stays at 1) and on nothing (moves the video), a
# vertical drag from below (the page moves), and the strip stopping at the bottom bar.
# Run: python3 tests/chrome_vbar.py SocialsDetox/Web/detox.js filters/filters.json new [--overlay]
# (--overlay: a see-through layer of Instagram's over the video, above a z-index 10 bar: build 681)
# (needs /usr/bin/google-chrome, Python Playwright and ffmpeg; writes /tmp/chk/vbar_<name>.png)
import json, sys, os, subprocess
os.makedirs('/tmp/chk', exist_ok=True)
if not os.path.exists('/tmp/chk/vid.webm'):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x400:rate=10', '-t', '20',
                    '-c:v', 'libvpx', '-b:v', '200k', '-g', '10', '/tmp/chk/vid.webm'], check=True)
from playwright.sync_api import sync_playwright
ENGINE = open(sys.argv[1]).read()
FILTERS = json.load(open(sys.argv[2]))
VID = open('/tmp/chk/vid.webm', 'rb').read()
HTML = ('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">'
  '<style>body{margin:0;background:#000;color:#fff;font:14px -apple-system}#top{position:fixed;top:0;left:0;right:0;height:50px;background:#000;z-index:5}'
  '#tabs{position:fixed;bottom:0;left:0;right:0;height:50px;background:#111;z-index:5}main{padding-top:50px}'
  'article header{height:54px}video{display:block;width:393px;height:491px;object-fit:cover;background:#333}'
  'section{display:flex;padding:4px 4px 0;height:44px}section [role=button]{width:40px;height:40px;display:flex;align-items:center;justify-content:center}'
  'section svg{width:24px;height:24px}.sp{flex:1}</style>'
  '<script>window.webkit={messageHandlers:{detox:{postMessage:function(m){(window.__posts=window.__posts||[]).push(m)}}}};'
  'window.__detoxConfig=' + json.dumps({'site': 'instagram', 'rules': FILTERS, 'prefs': {}}) + ';window.__log=[];</script>'
  '<script src="/__engine.js"></script></head><body><div id="top">Instagram</div><main>'
  '<div style="height:400px">spacer</div><article><header>someone</header><div id="media" style="position:relative"><video id="v" muted playsinline preload="auto"></video>'
  + ('<div id="ovl" role="button" style="position:absolute;left:0;top:0;right:0;bottom:0;z-index:20"></div>' if '--overlay' in sys.argv else '')
  + '<div id="mute" role="button" style="position:absolute;right:12px;bottom:12px;width:28px;height:28px;border-radius:14px;background:rgba(0,0,0,.6);z-index:30"></div></div>'
  '<section><div role="button" id="like"><svg aria-label="Like"><circle cx=12 cy=12 r=9 fill=#fff /></svg></div>'
  '<div role="button" id="cmt"><svg aria-label="Comment"><circle cx=12 cy=12 r=9 fill=#fff /></svg></div>'
  '<div role="button" id="shr"><svg aria-label="Share"><circle cx=12 cy=12 r=9 fill=#fff /></svg></div><div class="sp"></div>'
  '<div role="button" id="save"><svg aria-label="Save"><circle cx=12 cy=12 r=9 fill=#fff /></svg></div></section>'
  '<div style="height:900px">caption</div></article></main><div id="tabs"></div>'
  '<script>["ovl","mute"].forEach(function(id){var e=document.getElementById(id);if(e)e.addEventListener("click",function(){__log.push("click "+id)})});fetch("/v.webm").then(function(r){return r.blob()}).then(function(b){document.getElementById("v").src=URL.createObjectURL(b)});["like","cmt","shr","save"].forEach(function(id){document.getElementById(id).addEventListener("click",function(){__log.push("click "+id)})});</script>'
  '</body></html>')
res = {}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 393, 'height': 793}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: print('pageerror:', str(e)[:300]))
    pg.route('https://www.instagram.com/__engine.js', lambda r: r.fulfill(body=ENGINE, content_type='application/javascript; charset=utf-8'))
    pg.route('https://www.instagram.com/v.webm', lambda r: r.fulfill(body=VID, content_type='video/webm'))
    pg.route('https://www.instagram.com/', lambda r: r.fulfill(body=HTML, content_type='text/html; charset=utf-8'))
    pg.goto('https://www.instagram.com/')
    pg.wait_for_function('document.getElementById("v").readyState >= 1 && isFinite(document.getElementById("v").duration)')
    pg.evaluate('document.getElementById("v").currentTime = 1; window.scrollTo(0, 430)')
    pg.wait_for_timeout(700)
    cdp = ctx.new_cdp_session(pg)
    def touch(kind, x, y):
        pts = [] if kind == 'touchEnd' else [{'x': x, 'y': y}]
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': pts})
    def drag(x0, y0, x1, steps=8):
        touch('touchStart', x0, y0)
        pg.wait_for_timeout(30 if steps > 4 else 5)
        for i in range(1, steps + 1):
            touch('touchMove', x0 + (x1 - x0) * i / steps, y0)
            pg.wait_for_timeout(20 if steps > 4 else 8)
        touch('touchEnd', x1, y0)
        pg.wait_for_timeout(300)
    def tap(x, y):
        touch('touchStart', x, y); pg.wait_for_timeout(60); touch('touchEnd', x, y); pg.wait_for_timeout(300)
    def state():
        return pg.evaluate('''() => { const v = document.getElementById('v'), r = v.getBoundingClientRect(), g = document.getElementById('detox-vbar');
          const gr = g && g.style.display !== 'none' ? g.getBoundingClientRect() : null; const grip = g && g.lastElementChild ? g.lastElementChild.getBoundingClientRect() : null;
          return {vb: Math.round(r.bottom), t: +v.currentTime.toFixed(2), d: +v.duration.toFixed(2), bar: gr && [Math.round(gr.top), Math.round(gr.bottom)],
                  grip: grip && [Math.round(grip.left), Math.round(grip.top), Math.round(grip.right), Math.round(grip.bottom)], log: __log.slice(), cmt: (() => { const c = document.getElementById('cmt').getBoundingClientRect(); return [Math.round(c.left), Math.round(c.top), Math.round(c.right), Math.round(c.bottom)]; })() }; }''')
    s = state(); print('start', s)
    L = s['vb']
    # 1: a finger 8 px below the line, dragged across
    pg.evaluate('document.getElementById("v").currentTime = 1'); pg.wait_for_timeout(200)
    drag(150, L + 8, 300)
    s1 = state(); res['drag 8 px below the line'] = s1['t']; print('drag below', s1)
    # 2: a finger right on the line (2 px below the video's edge), dragged
    pg.evaluate('document.getElementById("v").currentTime = 1'); pg.wait_for_timeout(200)
    drag(150, L + 2, 100)
    s2 = state(); res['drag 2 px below the line'] = s2['t']; print('drag on line', s2)
    # 3: 20 px above the line (inside the video), dragged
    pg.evaluate('document.getElementById("v").currentTime = 1'); pg.wait_for_timeout(200)
    drag(150, L - 20, 250)
    s3 = state(); res['drag 20 px above'] = s3['t']; print('drag above', s3)
    # 4: a tap 12 px below on the comment button
    pg.evaluate('document.getElementById("v").currentTime = 1; __log.length = 0'); pg.wait_for_timeout(200)
    cx = (s['cmt'][0] + s['cmt'][2]) / 2
    tap(cx, L + 12)
    s4 = state(); res['tap below on the comment button'] = [s4['t'], s4['log']]; print('tap comment', s4)
    # 5: a tap 6 px below on nothing (between share and save)
    pg.evaluate('document.getElementById("v").currentTime = 1; __log.length = 0'); pg.wait_for_timeout(200)
    tap(250, L + 6)
    s5 = state(); res['tap below on nothing at x 250'] = [s5['t'], s5['log']]; print('tap nothing', s5)
    # 5b: a quick slide (4 moves, 8 ms apart) 10 px over the line
    pg.evaluate('document.getElementById("v").currentTime = 1; __log.length = 0'); pg.wait_for_timeout(200)
    drag(150, L - 10, 300, steps=4)
    res['quick slide over the line'] = [state()['t'], state()['log']]
    # 5c: a slide that starts 30 px from the left edge of the screen
    pg.evaluate('document.getElementById("v").currentTime = 10'); pg.wait_for_timeout(200)
    drag(30, L - 5, 120)
    res['slide from x 30'] = state()['t']
    # 5d: a tap on the mute button in the video's corner
    pg.evaluate('document.getElementById("v").currentTime = 1; __log.length = 0'); pg.wait_for_timeout(200)
    tap(367, L - 20)
    res['tap on the mute button'] = [state()['t'], state()['log']]
    # 6: a vertical drag starting below the line scrolls the page
    y0 = pg.evaluate('scrollY')
    touch('touchStart', 200, L + 8); pg.wait_for_timeout(30)
    for i in range(1, 9): touch('touchMove', 200, L + 8 - i * 12); pg.wait_for_timeout(20)
    touch('touchEnd', 200, L - 88); pg.wait_for_timeout(500)
    res['vertical drag from below: page moved'] = pg.evaluate('scrollY') - y0
    pg.evaluate('window.scrollTo(0, 430)'); pg.wait_for_timeout(300)
    # 7: the video's bottom 8 px above the tab bar: the strip stops at the bar
    vb = pg.evaluate('document.getElementById("v").getBoundingClientRect().bottom + scrollY')
    pg.evaluate('window.scrollTo(0, %d)' % (vb - (793 - 50 - 8)))
    pg.wait_for_timeout(500)
    s7 = state(); res['near the tab bar: strip bottom vs tab bar top (743)'] = s7['grip']; print('near tabs', s7)
    pg.evaluate('window.scrollBy(0, -16)'); pg.wait_for_timeout(500)
    s8 = state(); res['video bottom 6 px above the tab bar: video bottom, strip'] = [s8['vb'], s8['grip']]
    pg.evaluate('window.scrollBy(0, -10)'); pg.wait_for_timeout(500)
    s9 = state(); res['video bottom under the tab bar: bar'] = [s9['vb'], s9['bar']]
    pg.evaluate('window.scrollTo(0, 430)'); pg.wait_for_timeout(400)
    L2 = state()['vb']
    touch('touchStart', 120, L2 + 8); pg.wait_for_timeout(30)
    for i in range(1, 6): touch('touchMove', 120 + i * 20, L2 + 8); pg.wait_for_timeout(30)
    pg.wait_for_timeout(200)
    pg.screenshot(path='/tmp/chk/vbar_' + sys.argv[3] + '.png', clip={'x': 0, 'y': L2 - 120, 'width': 393, 'height': 200})
    touch('touchEnd', 220, L2 + 8)
    b.close()
print(json.dumps(res, indent=1))
