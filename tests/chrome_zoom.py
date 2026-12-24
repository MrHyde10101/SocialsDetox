# Build 711: pinching a photo on Instagram, with real two-finger touches in headless Chrome on a
# mock feed: a photo with a layer over it in a box that crops it, a carousel that scrolls, a
# carousel moved by the site's own touch code, a video, and a small picture. Prints what happened
# in both of the engine's modes (iPhone: its listeners can't hold the scrolling, the app does;
# Android: they can) and saves pictures to /tmp/chk/zoom_*.png.
# Run: python3 tests/chrome_zoom.py SocialsDetox/Web/detox.js filters/filters.json
import json, sys, os, subprocess
os.makedirs('/tmp/chk', exist_ok=True)
if not os.path.exists('/tmp/chk/vid.webm'):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x400:rate=10', '-t', '20',
                    '-c:v', 'libvpx', '-b:v', '200k', '-g', '10', '/tmp/chk/vid.webm'], check=True)
for name, src in [('a', 'testsrc2=size=640x800'), ('a_big', 'testsrc2=size=1440x1800'), ('b', 'smptebars=size=640x640'), ('c', 'rgbtestsrc=size=640x640')]:
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', src, '-frames:v', '1', '/tmp/chk/%s.jpg' % name], check=True)
from playwright.sync_api import sync_playwright
ENGINE = open(sys.argv[1], encoding='utf-8').read()
FILTERS = json.load(open(sys.argv[2], encoding='utf-8'))
ICONS = ('<section><div role="button" class="like"><svg aria-label="Like" width=24 height=24><circle cx=12 cy=12 r=9 fill=#888 /></svg></div></section>')
def post(i, media):
    return ('<article id="p%d"><header>friend_%d</header>%s%s<div class="cap">a caption <a href="/friend_%d/p/POSTCODE%d/">2h</a></div></article>') % (i, i, media, ICONS, i, i)
def page(platform):
    return ('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style>'
      'body{margin:0;font:14px Arial;background:#fff}#top{position:fixed;top:0;left:0;right:0;height:44px;background:#fff;z-index:5;border-bottom:1px solid #ddd}'
      '#tabs{position:fixed;bottom:0;left:0;right:0;height:50px;background:#fff;z-index:5;border-top:1px solid #ddd}main{padding-top:44px;overflow:hidden}'
      'header{height:54px;line-height:54px;padding:0 12px;font-weight:bold}section{padding:10px}.cap{padding:0 12px 24px}'
      '.crop{position:relative;height:420px;overflow:hidden}.crop img{position:absolute;left:0;top:-35px;width:100%%;height:491px;object-fit:cover}.layer{position:absolute;inset:0}'
      '.car{display:flex;overflow-x:scroll;scroll-snap-type:x mandatory}.car img,.js img{flex:0 0 393px;width:393px;height:393px;object-fit:cover;scroll-snap-align:start}'
      '.js{overflow:hidden}.js>div{display:flex}video{display:block;width:393px;height:491px;object-fit:cover}</style>'
      '<script>window.webkit={messageHandlers:{detox:{postMessage:function(m){(window.__posts=window.__posts||[]).push(m)}}}};'
      'window.__detoxConfig=Object.assign(' + json.dumps({'site': 'instagram', 'rules': FILTERS, 'prefs': {}}) + ',' + json.dumps({'platform': platform} if platform else {}) + ');window.__log=[];</script>'
      '<script src="/__engine.js"></script></head><body><div id="top">Instagram</div><main>' +
      post(1, '<div class="crop"><img id="i1" src="/a.jpg" srcset="/a.jpg 640w, /a_big.jpg 1440w" sizes="200px"><div class="layer"></div></div>') +
      post(2, '<div class="car" id="car"><img id="i2" src="/b.jpg"><img src="/c.jpg"></div>') +
      post(3, '<div class="js" id="js"><div id="track"><img id="i3" src="/c.jpg"><img src="/b.jpg"></div></div>') +
      post(4, '<div style="position:relative"><video id="v" src="/v.webm" muted loop autoplay playsinline></video><div class="layer" id="vl"></div></div>') +
      '<img id="small" src="/b.jpg" width="130" height="130"><div style="height:900px"></div></main><div id="tabs"></div><script>'
      'var js=document.getElementById("js"),x0=null;js.addEventListener("touchstart",function(e){x0=e.touches[0].clientX;__log.push("js start "+e.touches.length)});'
      'js.addEventListener("touchmove",function(e){if(x0!==null){track.style.transform="translateX("+(e.touches[0].clientX-x0)+"px)";__log.push("js move")}});'
      '["touchend","touchcancel"].forEach(function(t){js.addEventListener(t,function(){x0=null;track.style.transform="";__log.push("js "+t)})});'
      'document.addEventListener("click",function(e){__log.push("click "+(e.target.id||e.target.className||e.target.tagName))});</script></body></html>').replace('100%%', '100%')

BOX = '(s)=>{var r=document.querySelector(s).getBoundingClientRect();return [r.left,r.top,r.width,r.height].map(Math.round)}'
COPY = '''()=>{var o=document.querySelector("#detox-iz");if(!o)return null;var c=o.lastElementChild,r=c.getBoundingClientRect(),h=document.querySelector("[data-detox-iz]");
return {tag:c.tagName,src:(c.currentSrc||"").split("/").pop(),box:[r.left,r.top,r.width,r.height].map(Math.round),dark:+o.firstElementChild.style.opacity,clip:c.style.clipPath,hidden:h?h.id+" "+getComputedStyle(h).opacity:null}}'''
bad = 0
def ck(ok, what):
    global bad
    bad += 0 if ok else 1
    print('   ' + ('ok  ' if ok else 'BAD ') + what)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])
    for platform in ['', 'android']:
        print(platform or 'iphone')
        ctx = b.new_context(viewport={'width': 393, 'height': 760}, device_scale_factor=2, has_touch=True, is_mobile=True)
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: print('pageerror:', str(e)[:300]))
        def serve(r):
            path = r.request.url.split('instagram.com')[1]
            if path == '/': r.fulfill(body=page(platform), content_type='text/html; charset=utf-8')
            elif path == '/__engine.js': r.fulfill(body=ENGINE, content_type='application/javascript; charset=utf-8')
            elif path == '/v.webm': r.fulfill(body=open('/tmp/chk/vid.webm', 'rb').read(), content_type='video/webm')
            elif path.endswith('.jpg'): r.fulfill(body=open('/tmp/chk' + path, 'rb').read(), content_type='image/jpeg')
            else: r.fulfill(status=404, body='')
        pg.route('**/*', serve)
        pg.goto('https://www.instagram.com/')
        pg.wait_for_timeout(1500)
        cdp = ctx.new_cdp_session(pg)
        def touch(kind, pts):
            cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in pts.items()]})
        def pinch(cx, cy, d0, d1, dx=0, dy=0, steps=10):
            touch('touchStart', {0: (cx - d0 / 2, cy)}); pg.wait_for_timeout(20)
            touch('touchStart', {0: (cx - d0 / 2, cy), 1: (cx + d0 / 2, cy)}); pg.wait_for_timeout(20)
            for i in range(1, steps + 1):
                k = i / steps; d = d0 + (d1 - d0) * k
                touch('touchMove', {0: (cx + dx * k - d / 2, cy + dy * k), 1: (cx + dx * k + d / 2, cy + dy * k)}); pg.wait_for_timeout(16)
        def up(): touch('touchEnd', {}); pg.wait_for_timeout(450)
        def to(sel):
            pg.evaluate('(s)=>{var r=document.querySelector(s).getBoundingClientRect();window.scrollBy(0,r.top-150)}', sel); pg.wait_for_timeout(400)
            pg.evaluate('__posts=[];__log=[]'); return pg.evaluate(BOX, sel)
        for sel, name in [('#i1', 'cropped photo'), ('#i2', 'carousel that scrolls'), ('#i3', 'carousel moved by script'), ('#v', 'video')]:
            x, y, w, h = to(sel); y0 = pg.evaluate('scrollY')
            if sel == '#v': pg.evaluate('v.play()'); pg.wait_for_timeout(300); print('       playing before:', pg.evaluate('!v.paused'))
            pinch(x + w / 2, y + h / 2, 80, 200, 30, -40)
            if not platform:   # Chrome gives a page that's scrolling its touches late (iOS doesn't): once more
                pg.wait_for_timeout(260); touch('touchMove', {0: (x + w / 2 - 70, y + h / 2 - 40), 1: (x + w / 2 + 130.5, y + h / 2 - 40)}); pg.wait_for_timeout(60)
            c = pg.evaluate(COPY); print(' ', name, c)
            pg.screenshot(path='/tmp/chk/zoom_%s_%s.png' % (platform or 'iphone', sel[1:]))
            ck(bool(c) and c['hidden'] == sel[1:] + ' 0', 'lifted off, the one in the post see-through')
            if not c: up(); continue
            s = c['box'][2] / w
            ck(2 < s < 2.7, 'about 2.5x (%.2f)' % s)
            # the point that was between the fingers is still between them
            ck(abs(c['box'][0] + c['box'][2] / 2 - (x + w / 2 + 30)) < 12 and abs(c['box'][1] + c['box'][3] / 2 - (y + h / 2 - 40)) < 12, 'follows the fingers')
            ck(c['dark'] > 0.5, 'page darkened')
            if sel == '#i1':
                ck(c['src'] == 'a_big.jpg', 'the largest picture'); ck(c['clip'].startswith('inset(35'), 'cropped as in its post')
            if platform: ck(pg.evaluate('scrollY') == y0, 'the page stayed put')
            else: print('       page moved', pg.evaluate('scrollY') - y0, 'px (the app holds it on the phone)')
            if sel == '#i3': ck(pg.evaluate('__log').count('js touchcancel') == 1 and pg.evaluate('track.style.transform') == '', 'the carousel was told it was over'); print('      ', pg.evaluate('__log'))
            if sel == '#v': ck(not pg.evaluate('v.paused'), 'video plays on')
            # one finger up: home, and the other one does nothing
            touch('touchEnd', {0: (120, 300)}); pg.wait_for_timeout(110)
            pg.screenshot(path='/tmp/chk/zoom_%s_%s_back.png' % (platform or 'iphone', sel[1:]))
            pg.wait_for_timeout(350)
            y1 = pg.evaluate('scrollY')
            ck(pg.evaluate('!document.querySelector("#detox-iz, #detox-iz-done, [data-detox-iz]")'), 'back in its post')
            if platform:
                for i in range(1, 8): touch('touchMove', {0: (120, 300 - 20 * i)}); pg.wait_for_timeout(16)
                ck(pg.evaluate('scrollY') == y1, 'the finger left over scrolls nothing')
            up()
            hold = [m['on'] for m in pg.evaluate('__posts.filter(function(m){return m.type==="holdScroll"})')]
            ck(hold[:1] == [True] and hold[-1:] == [False], 'scrolling held, then let go: %s' % hold)
            ck(not [l for l in pg.evaluate('__log') if l.startswith('click')], 'no tap')
        # pinching in, a small picture, one finger
        x, y, w, h = to('#i2'); pinch(x + w / 2, y + h / 2, 200, 90)
        ck(pg.evaluate(COPY) is None, 'fingers together: nothing'); up()
        pinch(x + w / 2, y + h / 2, 80, 900 / 2.4, steps=12); c = pg.evaluate(COPY); ck(c['box'][2] <= w * 5 + 2, 'never over 5x: %s' % c['box']); up()
        x, y, w, h = to('#small'); pinch(x + w / 2, y + h / 2, 40, 120); ck(pg.evaluate(COPY) is None, 'a small picture: nothing'); up()
        x, y, w, h = to('#i2'); y0 = pg.evaluate('scrollY')
        touch('touchStart', {0: (200, 400)})
        for i in range(1, 11): touch('touchMove', {0: (200, 400 - 20 * i)}); pg.wait_for_timeout(16)
        up(); ck(pg.evaluate('scrollY') > y0 + 100, 'one finger scrolls as before')
        x, y, w, h = to('#i2')
        for i in range(2): touch('touchStart', {0: (200, 300)}); pg.wait_for_timeout(40); touch('touchEnd', {}); pg.wait_for_timeout(80)
        pg.wait_for_timeout(500); ck('click like' in pg.evaluate('__log') or 'click DIV' in pg.evaluate('__log'), 'double tap still likes: %s' % pg.evaluate('__log'))
        d = pg.evaluate('__detox.diagnose()'); print('  ', [l for l in (d if isinstance(d, str) else json.dumps(d)).split('\n') if 'photo zoom' in l])
        ck('photoZoom' not in str(d).replace('setupPhotoZoom', ''), 'no caught errors')
        ctx.close()
    b.close()
print('bad:', bad)
