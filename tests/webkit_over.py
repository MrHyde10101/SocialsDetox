#!/usr/bin/env python3
"""Build 731: a video over the page it was tapped on, in a real WebKit (WebKitGTK) with real pages.

A stand-in for YouTube on localhost gives different videos each time its home page loads. This script
does what WebViewStore does (openVideo, swapToMini, closeVideo) with WebKit's own web views, and checks
what that relies on: home keeps its videos and its place while it's out of the window; a video's page
opened from the spare web view has nothing to go back to; it starts with sound; thrown into the mini
player before its page has even arrived, it still starts.
Needs: apt-get install gir1.2-webkit2-4.1 python3-gi python3-gi-cairo gstreamer1.0-plugins-good xvfb, and ffmpeg.
Run: WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 xvfb-run -a /usr/bin/python3.12 tests/webkit_over.py [detox.js] [filters.json] [folder for pictures]
"""
import http.server, json, os, random, subprocess, sys, tempfile, threading, time, urllib.parse
import gi
gi.require_version('WebKit2', '4.1'); gi.require_version('Gtk', '3.0')
from gi.repository import GLib, Gtk, WebKit2

ENGINE = open(sys.argv[1] if len(sys.argv) > 1 else 'SocialsDetox/Web/detox.js', encoding='utf-8').read()
FILTERS = json.load(open(sys.argv[2] if len(sys.argv) > 2 else 'filters/filters.json', encoding='utf-8'))
OUT = sys.argv[3] if len(sys.argv) > 3 else tempfile.mkdtemp()
os.makedirs(OUT, exist_ok=True)
clip = os.path.join(OUT, 'over.webm')
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=s=640x360:r=15:d=40', '-c:v', 'libvpx', '-b:v', '200k', clip], check=True)
VIDEO = open(clip, 'rb').read()
loads, slow = {'home': 0, 'watch': 0}, {'s': 0.0}


def home():
    loads['home'] += 1
    ids = [''.join(random.choice('abcdefghijkmnpqrstuvwxyz') for _ in range(11)) for _ in range(30)]
    tiles = ''.join('<div class="t"><a class="pic" href="/watch?v=%s"><div class="im"></div></a><a href="/watch?v=%s"><h3>Video %s</h3></a></div>' % (i, i, i) for i in ids)
    return ('<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:#fff}.t{height:280px}'
            '.im{height:221px;background:#446}h3{margin:8px}</style></head><body>' + tiles + '</body></html>')


def watch(vid):
    loads['watch'] += 1
    return ('<!DOCTYPE html><html><head><style>body{margin:0;background:#fff}#player-container-id{position:absolute;top:48px;left:0;width:100%%;height:221px;background:#000}'
            'video{width:100%%;height:100%%}h2{margin:290px 12px 1500px}</style></head><body><div id="player-container-id"><div id="movie_player" class="html5-video-player"></div></div>'
            '<h2>Video %s</h2><script>setTimeout(function(){var v=document.createElement("video");v.muted=true;v.src="/clip.webm";v.preload="auto";'
            'document.getElementById("movie_player").appendChild(v);},300);</script></body></html>') % vid


class Site(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        try:
            if u.path == '/clip.webm':
                r = self.headers.get('Range')
                a = int(r.split('=')[1].split('-')[0]) if r else 0
                body = VIDEO[a:]
                self.send_response(206 if r else 200)
                self.send_header('Accept-Ranges', 'bytes')
                if r: self.send_header('Content-Range', 'bytes %d-%d/%d' % (a, len(VIDEO) - 1, len(VIDEO)))
                self.send_header('Content-Type', 'video/webm')
            elif u.path in ('/', '/watch'):
                if u.path == '/watch' and slow['s']: time.sleep(slow['s'])
                body = (home() if u.path == '/' else watch(urllib.parse.parse_qs(u.query)['v'][0])).encode()
                self.send_response(200); self.send_header('Content-Type', 'text/html; charset=utf-8')
            else:
                body = b''; self.send_response(404)
            self.send_header('Content-Length', str(len(body))); self.end_headers(); self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass


srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Site)
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = 'http://127.0.0.1:%d' % srv.server_port
posts = []
CFG = json.dumps({'site': 'youtube', 'rules': FILTERS, 'mini': False, 'openOver': True, 'insetBottom': 0,
                  'prefs': {'miniPlayer': True, 'pip': True, 'blockAds': False, 'autoplayNext': False}})


def spin(until, limit=8.0):
    end = time.time() + limit
    while time.time() < end:
        while Gtk.events_pending(): Gtk.main_iteration_do(False)
        got = until()
        if got: return got
        time.sleep(0.01)
    return None


def pause(s): spin(lambda: False, s)


def make():
    m = WebKit2.UserContentManager()
    view = WebKit2.WebView(user_content_manager=m, website_policies=WebKit2.WebsitePolicies(autoplay=WebKit2.AutoplayPolicy.ALLOW))
    m.connect('script-message-received::detox', lambda _m, r: posts.append((view, json.loads(r.get_js_value().to_json(0)))))
    m.register_script_message_handler('detox')
    m.add_script(WebKit2.UserScript.new('window.__detoxConfig=%s;\n%s' % (CFG, ENGINE), WebKit2.UserContentInjectedFrames.TOP_FRAME,
                                        WebKit2.UserScriptInjectionTime.START, None, None))
    view.show()
    return view


def js(view, code):
    box = []
    view.evaluate_javascript(code, -1, None, None, None, lambda v, r: box.append(v.evaluate_javascript_finish(r)))
    spin(lambda: box)
    return json.loads(box[0].to_json(0)) if box and not box[0].is_undefined() else None


def said(view, kind): return [m for v, m in posts if v is view and isinstance(m, dict) and m.get('type') == kind]


failed = 0


def ok(cond, what):
    global failed
    failed += 0 if cond else 1
    print('  ' + ('ok   ' if cond else 'FAIL ') + what)


win = Gtk.Window(); win.set_default_size(393, 793)
area = Gtk.Overlay(); win.add(area); win.show_all()


def put(view):
    if view.get_parent() is None: area.add_overlay(view)


def out(view):
    if view.get_parent() is not None: area.remove(view)


def spare():
    v = make(); v.load_html('<!DOCTYPE html><html><body></body></html>', BASE + '/detox-spare'); pause(0.4)
    return v


FEED = '[...document.querySelectorAll("h3")].map(h => h.textContent).join()'
VID = '(() => { const v = document.querySelector("video"); return v ? {paused: v.paused, muted: v.muted, t: v.currentTime} : null; })()'

print('a video over home')
a = make(); put(a); a.load_uri(BASE + '/')
spin(lambda: said(a, 'page')); pause(0.6)
feed = js(a, FEED)
js(a, 'window.scrollTo(0, 1400); 1'); pause(0.3)
js(a, 'document.elementFromPoint(150, 300).click(); 1')
m = (spin(lambda: said(a, 'openVideo')) or [{}])[0]
ok(m.get('id') and m['title'] == 'Video ' + m['id'], 'a tapped video goes to the app: %s' % m.get('title'))
p = spare()
ok(js(p, 'typeof window.__detox') == 'undefined', 'the spare page runs nothing')
put(p); area.reorder_overlay(p, 0)              # behind home, as WebHostView.attach(_:behind:)
t0 = time.time(); p.load_uri(m['url'])
up = spin(lambda: said(p, 'videoUp'))
ok(up, 'its page says it\'s up (%.1f s here)' % (time.time() - t0))
out(a)                                          # endOpening: home is out of the window now
pause(1.5)
v = js(p, VID)
ok(v and not v['paused'] and not v['muted'] and v['t'] > 0.3, 'it plays, with sound: %s' % v)
ok(not p.can_go_back(), 'nothing to go back to in its page (the spare page isn\'t in its history)')
js(p, 'history.pushState({}, "", "/watch?v=anothervid1"); 1'); pause(0.2)
ok(p.can_go_back(), 'a video tapped under it: something to go back to')
js(p, 'history.back(); 1'); pause(0.3)
ok(not p.can_go_back(), 'and back again: nothing')

print('minimized')
r = js(p, '__detox.minimize(false)')
mm = said(p, 'minimize')
ok(r == 'mini' and mm and mm[-1]['swap'] and not mm[-1]['paused'], 'back on the playing video: to the mini player')
before = js(p, VID)['t']
put(a); js(p, '__detox.enterMini()'); pause(1.0)
ok(js(a, FEED) == feed, 'home: the same videos')
ok(js(a, 'Math.round(window.scrollY)') == 1400, 'in the same place')
ok(loads['home'] == 1, 'home was loaded once in all this (%d)' % loads['home'])
v = js(p, VID)
ok(not v['paused'] and v['t'] > before + 0.6, 'the video never stopped')

print('thrown down before its page has arrived')
slow['s'] = 1.2
js(a, 'document.elementFromPoint(150, 600).click(); 1')
m = (spin(lambda: len(said(a, 'openVideo')) > 1 and said(a, 'openVideo')) or [{}])[-1]
q = spare(); put(q); area.reorder_overlay(q, 0)
state = {'committed': False}


def changed(view, event):
    if event == WebKit2.LoadEvent.COMMITTED: state['committed'] = True; view.evaluate_javascript('__detox.enterMini()', -1, None, None, None, None)


q.connect('load-changed', changed)
q.load_uri(m['url']); pause(0.4)
ok(not state['committed'], 'its page is still on its way')
js(q, 'window.__detox && window.__detox.enterMini()')
ok(spin(lambda: said(q, 'miniPlaying'), 8), 'it starts in the mini player')
pause(0.6)
v = js(q, VID)
ok(not v['paused'] and not v['muted'], 'with sound: %s' % v)
ok(js(q, 'document.querySelector("video").getBoundingClientRect().top') == 0, 'and fills it')
ok(js(a, FEED) == feed and js(a, 'Math.round(window.scrollY)') == 1400 and loads['home'] == 1, 'home still as it was')

print(('%d FAILED' % failed) if failed else 'all ok')
sys.stdout.flush()
os._exit(1 if failed else 0)
