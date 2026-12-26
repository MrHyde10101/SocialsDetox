# Build 721: Facebook's feed with real layout and real touches in headless Chrome. The page is a
# stand-in for m.facebook.com's list, which places its rows itself: it keeps the rows around the
# screen on the page, takes the others off and keeps their room in a filler on top and one below, by
# adding up the height written on each row (what the app's hidden posts must not upset). Half the
# posts are from Pages not followed ("Follow"), so the app hides them.
# 1. scrolls down and up again: every move of a post on screen that isn't the scroll is a jump;
# 2. blank stretches seen on the way; 3. sound icon, video bar, double tap, one tap, two fingers.
# Run: python3 tests/chrome_fb.py SocialsDetox/Web/detox.js filters/filters.json new
# (needs /usr/bin/google-chrome, Python Playwright and ffmpeg; writes /tmp/chk/fb_<name>_*.png)
import json, sys, os, subprocess
os.makedirs('/tmp/chk', exist_ok=True)
if not os.path.exists('/tmp/chk/vid.webm'):
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x400:rate=10', '-t', '20',
                    '-c:v', 'libvpx', '-b:v', '200k', '-g', '10', '/tmp/chk/vid.webm'], check=True)
from playwright.sync_api import sync_playwright
ENGINE = open(sys.argv[1], encoding='utf-8').read()
FILTERS = json.load(open(sys.argv[2], encoding='utf-8'))
NAME = sys.argv[3] if len(sys.argv) > 3 else 'new'
VID = open('/tmp/chk/vid.webm', 'rb').read()
PAGE = r'''<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{margin:0;background:#c9ccd1;font:15px -apple-system,Arial}.m{box-sizing:border-box;position:relative}.post{background:#fff;overflow:hidden}.gap{background:#c9ccd1}
.hd{height:60px;padding:8px;display:flex;gap:8px}.hd i{width:40px;height:40px;border-radius:20px;background:#88a}.tx{height:30px;padding:0 8px}
.md{height:380px;position:relative;background:#222}.md video{width:100%;height:100%;object-fit:cover;display:block}.md img{width:100%;height:100%;object-fit:cover;display:block}
.inline-video-icon{position:absolute;right:0;bottom:0;width:48px;height:48px;background:rgba(0,0,0,.4)}.inline-video-icon.sound-on{background:rgba(0,160,0,.7)}
.bar{display:flex;height:43px}.bar>div{flex:1;height:41px;color:rgb(75,76,79);text-align:center;line-height:41px}#top{height:56px;background:#fff}</style>
<script>window.webkit={messageHandlers:{detox:{postMessage:function(m){(window.__posts=window.__posts||[]).push(m)}}}};
window.__detoxConfig=__CFG__;window.__log=[];</script><script src="/__engine.js"></script></head><body>
<div id="screen-root"><div data-screen-id="1"><div id="top">facebook</div><div id="list" data-pull-to-refresh-action-id="9" data-type="vscroller"></div></div></div>
<script>
var list=document.getElementById('list'),M=[],vidURL=null,IMG='';
(function(){var c=document.createElement('canvas');c.width=393;c.height=380;var x=c.getContext('2d');for(var i=0;i<8;i++){x.fillStyle='hsl('+i*45+',60%,55%)';x.fillRect(i*50,0,50,380)}IMG=c.toDataURL()})();
for(var i=0;i<80;i++){M.push({k:'gap',h:8,i:i});M.push({k:'post',h:529,i:i})}
function html(m){var follow=m.i%2===1,video=m.i%6===0;
 return '<div class="hd"><i></i><div><span>'+(follow?'Page ':'Friend ')+m.i+'</span>'+(follow?'<span> · </span><span>Follow</span>':'')+'<br><span>7h</span></div></div><div class="tx"><span>Post number '+m.i+'</span></div>'+
 (video?'<div class="md" data-type="video" data-action-id="1"><div class="inline-video-container" style="height:100%"><video muted playsinline preload="auto"></video><div class="inline-video-icon sound sound-off"></div></div></div>':'<div class="md" data-action-id="1"><img src="'+IMG+'"></div>')+
 '<div class="bar"><div data-action-id="2" data-long-click-action-id="3" class="lk"><span>like 67</span></div><div data-action-id="4"><span>comment 5</span></div><div data-action-id="5"><span>share 2</span></div></div>'}
function make(m){var d=document.createElement('div');d.className='m displayed '+m.k;d.style.height=m.h+'px';d.setAttribute('data-actual-height',m.h);d.__m=m;
 if(m.k==='post'){d.setAttribute('data-tracking-duration-id',m.i+1);d.innerHTML=html(m);var v=d.querySelector('video');if(v&&vidURL)v.src=vidURL;
  d.querySelector('.md').addEventListener('click',function(){__log.push('open '+m.i)});d.querySelector('.lk').addEventListener('click',function(){__log.push('like '+m.i)});
  var s=d.querySelector('.sound');if(s)s.addEventListener('click',function(e){e.stopPropagation();v.muted=!v.muted;s.classList.toggle('sound-on',!v.muted);s.classList.toggle('sound-off',v.muted);__log.push('icon '+m.i)})}
 return d}
var A=document.createElement('div'),B=document.createElement('div');A.className=B.className='m filler';list.appendChild(A);list.appendChild(B);
function layout(){ // Facebook's part: the heights written on the rows, added up
 for(var r=A.nextSibling;r!==B;r=r.nextSibling)r.__m.h=parseFloat(r.style.height)||0;
 var y=scrollY-56,y0=y-900,y1=y+innerHeight+900,t=0,from=-1,to=-1,topH=0,all=0;
 for(var i=0;i<M.length;i++){var b=t+M[i].h;if(from<0&&b>=y0){from=i;topH=t}if(t<=y1)to=i;t=b}all=t;
 var have={};for(var r=A.nextSibling;r!==B;){var n=r.nextSibling,ix=M.indexOf(r.__m);if(ix<from||ix>to)r.remove();else have[ix]=r;r=n}
 A.style.height=topH+'px';var used=topH,prev=A;
 for(var i=from;i<=to;i++){var el=have[i]||make(M[i]);if(!have[i])list.insertBefore(el,prev.nextSibling);prev=el;used+=M[i].h}
 B.style.height=Math.max(0,all-used)+'px'}
addEventListener('scroll',function(){layout()});
fetch('/v.webm').then(function(r){return r.blob()}).then(function(b){vidURL=URL.createObjectURL(b);layout()});
</script></body></html>'''.replace('__CFG__', json.dumps({'site': 'facebook', 'rules': FILTERS, 'prefs': {'blockAds': True}, 'launch': 'T1'}))

with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--autoplay-policy=no-user-gesture-required'])
    ctx = b.new_context(viewport={'width': 393, 'height': 760}, device_scale_factor=2, has_touch=True, is_mobile=True)
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: print('pageerror:', str(e)[:300]))
    base = 'https://m.facebook.com/'
    pg.route(base + '__engine.js', lambda r: r.fulfill(body=ENGINE, content_type='application/javascript; charset=utf-8'))
    pg.route(base + 'v.webm', lambda r: r.fulfill(body=VID, content_type='video/webm'))
    pg.route(base, lambda r: r.fulfill(body=PAGE, content_type='text/html; charset=utf-8'))
    pg.goto(base)
    pg.wait_for_function('document.querySelectorAll(".post").length > 2')
    pg.wait_for_timeout(2600)
    # ---- 1 + 2: scrolling, and what the posts on screen do meanwhile
    res = pg.evaluate('''async () => {
      const raf = () => new Promise(r => requestAnimationFrame(r)), jumps = [];
      let blank = 0, frames = 0;
      function mid() { for (const y of [380, 300, 460, 220, 540]) { const e = document.elementFromPoint(196, y), p = e && e.closest('.post'); if (p) return p; } return null; }
      function gone() { let n = 0; for (let y = 60; y < 760; y += 20) { const e = document.elementFromPoint(20, y); if (!e || !e.closest('.post,#top,#detox-vbar')) n++; } return n * 20; }
      let el = mid(), id = el && el.__m.i, top = el && el.getBoundingClientRect().top;
      for (const dir of [1, -1]) for (let i = 0; i < 260; i++) {
        const step = 45 * dir;
        const y0 = scrollY;
        window.__step = true; document.scrollingElement.scrollTop = y0 + step; window.__step = false;
        const want = scrollY - y0;
        await raf(); await raf();
        const now = el && [...document.querySelectorAll('.post')].find(p => p.__m.i === id);
        if (now && now.getBoundingClientRect().height) {
          const off = now.getBoundingClientRect().top - (top - want);
          if (Math.abs(off) > 3) jumps.push([id, Math.round(off)]);
        }
        el = mid(); id = el && el.__m.i; top = el && el.getBoundingClientRect().top;
        frames++; blank = Math.max(blank, gone());
      }
      return { jumps: jumps.length, biggest: jumps.reduce((m, j) => Math.max(m, Math.abs(j[1])), 0), frames, blank };
    }''')
    print('scrolling down and up:', res)
    d = pg.evaluate('__detox.diagnose()')
    print('  ' + '\n  '.join([l for l in d.split('\n') if l.startswith(('hidden posts', 'post held', 'engine errors', 'sound:', 'photo zoom', 'double tap'))]))
    follow = pg.evaluate('''[...document.querySelectorAll('.post')].filter(p => p.__m.i % 2 && p.getBoundingClientRect().height > 1).length''')
    print('posts from Pages not followed still showing:', follow)
    pg.screenshot(path='/tmp/chk/fb_%s_feed.png' % NAME)
    if NAME == 'old':
        b.close(); sys.exit()
    # ---- 3: fingers
    cdp = ctx.new_cdp_session(pg)
    def touch(kind, *pts):
        cdp.send('Input.dispatchTouchEvent', {'type': kind, 'touchPoints': [{'x': x, 'y': y, 'id': i} for i, (x, y) in enumerate(pts)]})
    def tap(x, y):
        touch('touchStart', (x, y)); pg.wait_for_timeout(40); touch('touchEnd')
    log = lambda: pg.evaluate('__log.splice(0)')
    def show(i, at=150):   # post i with its top at `at`
        pg.evaluate('''([i, at]) => { for (let k = 0; k < 40; k++) { const p = [...document.querySelectorAll('.post')].find(p => p.__m.i === i); if (p) { scrollBy(0, p.getBoundingClientRect().top - at); layout(); }
          else { scrollBy(0, (i - (([...document.querySelectorAll('.post')][0] || {__m:{i:0}}).__m.i)) * 200); layout(); } } }''', [i, at])
        pg.wait_for_timeout(700)
        return pg.evaluate('''i => { const p = [...document.querySelectorAll('.post')].find(p => p.__m.i === i).querySelector('.md').getBoundingClientRect(); return [p.left, p.top, p.width, p.height]; }''', i)
    l, t, w, h = show(6)
    pg.evaluate('''() => { window.V = [...document.querySelectorAll('.post')].find(p => p.__m.i === 6).querySelector('video'); return V.play(); }''')
    pg.wait_for_timeout(500)
    print('video: muted at the start:', pg.evaluate('V.muted'), log())
    tap(l + w - 24, t + h - 24); pg.wait_for_timeout(600)
    print('tap on the sound icon: muted', pg.evaluate('V.muted'), log(), pg.evaluate("localStorage.getItem('detox-fb-sound')"))
    pg.evaluate('V.pause()'); pg.wait_for_timeout(200)
    pg.evaluate('V.currentTime = 1'); pg.wait_for_timeout(400)
    y = t + h + 6
    touch('touchStart', (60, y))
    for k in range(1, 11):
        touch('touchMove', (60 + 20 * k, y)); pg.wait_for_timeout(20)
    pg.screenshot(path='/tmp/chk/fb_%s_bar.png' % NAME)
    touch('touchEnd'); pg.wait_for_timeout(500)
    print('slide along the video\'s bottom line to 260 of 393: at %.1f s of 20 (13.2 expected)' % pg.evaluate('V.currentTime'), log())
    l, t, w, h = show(8)
    tap(200, t + 150); pg.wait_for_timeout(100); a = log(); pg.wait_for_timeout(500)
    print('one tap on a photo: at once', a, 'then', log())
    tap(200, t + 150); pg.wait_for_timeout(70); tap(202, t + 152); pg.wait_for_timeout(250)
    pg.screenshot(path='/tmp/chk/fb_%s_like.png' % NAME)
    pg.wait_for_timeout(700)
    print('two taps on it:', log())
    y0 = pg.evaluate('scrollY')
    touch('touchStart', (150, t + 150), (240, t + 190))
    for k in range(1, 12):
        touch('touchMove', (150 - 6 * k, t + 150 - 5 * k), (240 + 6 * k, t + 190 + 5 * k)); pg.wait_for_timeout(20)
    print('two fingers: copy', pg.evaluate('!!document.querySelector("#detox-iz img")'), 'photo see-through', pg.evaluate('document.querySelectorAll("[data-detox-iz]").length'))
    pg.screenshot(path='/tmp/chk/fb_%s_zoom.png' % NAME)
    touch('touchEnd'); pg.wait_for_timeout(600)
    print('let go: copy gone', pg.evaluate('!document.querySelector("#detox-iz")'), 'nothing opened', log())
    print('\n'.join('  ' + x for x in pg.evaluate('__detox.diagnose()').split('\n') if 'engine errors' in x or 'video bar:' in x or 'feed list' in x or 'like button' in x or 'sound icon' in x))
    b.close()
