#!/usr/bin/env python3
"""Build 701: captions in a real WebKit (WebKitGTK), drawn by its own code as in iOS's fullscreen player.

Needs: apt-get install gir1.2-webkit2-4.1 python3-gi python3-gi-cairo gstreamer1.0-plugins-good xvfb, and ffmpeg.
Run (with the system's python that has gi):
  WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1 xvfb-run -a /usr/bin/python3.12 tests/webkit_captions.py [detox.js] [filters.json] [folder for pictures]
Measures where the caption's box is in a picture of the page. WebKit up to 2.54 starts a caption with
no position at 0%; iOS 27's newest branch at 50%, so "ios27" says 50 outright.
"""
import base64, json, os, subprocess, sys, tempfile
import cairo, gi
gi.require_version('WebKit2', '4.1'); gi.require_version('Gtk', '3.0')
from gi.repository import GLib, Gtk, WebKit2

ENGINE = open(sys.argv[1] if len(sys.argv) > 1 else 'SocialsDetox/Web/detox.js', encoding='utf-8').read()
FILTERS = json.load(open(sys.argv[2] if len(sys.argv) > 2 else 'filters/filters.json', encoding='utf-8'))
OUT = sys.argv[3] if len(sys.argv) > 3 else tempfile.mkdtemp()
os.makedirs(OUT, exist_ok=True)
W, H = 960, 540
clip = os.path.join(OUT, 'clip.webm')
subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x305080:s=%dx%d:r=10:d=30' % (W, H), '-c:v', 'libvpx', '-b:v', '100k', clip], check=True)
VIDEO = base64.b64encode(open(clip, 'rb').read()).decode()
TEXT = 'I also thought this way until I actually\\nstarted to explore it. It took some'
VTT = 'WEBVTT\n\n00:00.000 --> 00:20.000 align:start position:0%\n' + TEXT.replace('\\n', '\n') + '\n'
CASES = [  # name, the caption's own settings, centred?
    ('ios27', "{snapToLines:false,line:80,position:50,positionAlign:'line-left',align:'start'}", True),
    ('stream', "{snapToLines:false,line:80,positionAlign:'line-left',align:'start'}", True),
    ('start', "{align:'start'}", True),
    ('zero', "{align:'start',position:0}", True),
    ('file', None, True),
    ('normal', '{}', True),
    ('side', "{align:'start',position:10,size:35,line:10,snapToLines:false}", False),
]
PAGE = '''<!DOCTYPE html><html><head><meta charset="utf-8"><script>window.__detoxConfig=%s;</script><script>%s</script>
<style>html,body{margin:0;background:#000}video{width:%dpx;height:%dpx;display:block}</style></head><body>
<video id="v" muted autoplay src="data:video/webm;base64,%s">%s</video><script>
var v=document.getElementById('v'),o=%s,t=o?v.addTextTrack('subtitles','English','en'):v.textTracks[0];
if(o){var c=new VTTCue(0,20,'%s');for(var k in o)c[k]=o[k];t.addCue(c);}t.mode='showing';v.play();
</script></body></html>'''


def page(own):
    cfg = json.dumps({'site': 'youtube', 'rules': FILTERS, 'prefs': {}, 'mini': False, 'insetBottom': 0}).replace('</', '<\\/')
    track = '' if own else '<track kind="subtitles" srclang="en" default src="data:text/vtt;base64,%s">' % base64.b64encode(VTT.encode()).decode()
    return PAGE % (cfg, ENGINE.replace('</script', '<\\/script'), W, H, VIDEO, track, own or 'null', TEXT)


def dark_span(surface):
    """left and right edge (0..100 %) of the caption's black box"""
    data, stride, xs = surface.get_data(), surface.get_stride(), []
    for y in range(0, H, 2):
        for x in range(0, W):
            i = y * stride + x * 4
            if data[i] < 40 and data[i + 1] < 40 and data[i + 2] < 40:
                xs.append(x)
    return (100.0 * min(xs) / W, 100.0 * (max(xs) + 1) / W) if xs else None


def show(name, own, after):
    win = Gtk.Window(); win.set_default_size(W, H)
    view = WebKit2.WebView(); s = view.get_settings()
    s.set_media_playback_requires_user_gesture(False)
    s.set_hardware_acceleration_policy(WebKit2.HardwareAccelerationPolicy.NEVER)
    win.add(view); win.show_all()
    got = []

    def shot(then):
        def done(_, res):
            pic = view.get_snapshot_finish(res)
            flat = cairo.ImageSurface(cairo.FORMAT_RGB24, W, H); cr = cairo.Context(flat); cr.set_source_surface(pic, 0, 0); cr.paint(); flat.flush()
            flat.write_to_png(os.path.join(OUT, '%s_%d.png' % (name, len(got) + 1)))
            got.append(dark_span(flat)); then()
        view.get_snapshot(WebKit2.SnapshotRegion.VISIBLE, WebKit2.SnapshotOptions.NONE, None, done)
        return False

    def seek():   # skip, and look again
        view.evaluate_javascript('v.currentTime=1;1', -1, None, None, None, None)
        GLib.timeout_add(1500, lambda: shot(end))

    def end():
        win.destroy(); after(got); Gtk.main_quit()
    view.load_html(page(own), 'https://m.youtube.com/watch?v=abcdefghijk')
    GLib.timeout_add(3500, lambda: shot(seek))
    Gtk.main()


bad = 0
for name, own, middle in CASES:
    res = []
    show(name, own, res.extend)
    for when, span in zip(('playing', 'after skipping back'), res):
        good = span is not None and (abs((span[0] + span[1]) / 2 - 50) < 1.5) == middle
        bad += not good
        print('  %s %-7s %s: %s' % ('ok  ' if good else 'FAIL', name, when, 'no caption seen' if span is None else 'from %.1f%% to %.1f%%' % span))
print('pictures in ' + OUT + (', all fine' if not bad else ', %d wrong' % bad))
sys.exit(1 if bad else 0)
