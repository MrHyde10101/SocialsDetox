#!/usr/bin/env python3
"""SocialsDetox/Web/push-register.js in a page like Instagram's (headless Chrome): what it sends to
Instagram, with the page's own modules, with only the page's scripts to read, and when refused."""
import json, os, urllib.parse
from playwright.sync_api import sync_playwright
here = os.path.dirname(os.path.abspath(__file__))
script = open(os.path.join(here, '..', 'SocialsDetox', 'Web', 'push-register.js'), encoding='utf-8').read()
ARGS = {'path': '/api/v1/web/push/register/', 'endpoint': 'https://socials-relay.x.workers.dev/to/' + 'ab' * 32,
        'p256dh': 'BPublic_-', 'auth': 'Au_-', 'csrf': 'CSRF', 'mid': 'MID',
        'more': {'x-asbd-id': '1', 'X-Requested-With': ''}}
MODULES = """<script>window.require=(n)=>{const m={DTSGInitialData:{token:'NAdtsg:1'},CurrentUserInitialData:{APP_ID:'1217981644879628'},InstagramWebPushInfo:{rollout_hash:'101'}}[n];if(!m)throw new Error('no '+n);return m;}</script>"""
DATA = """<script type="application/json">{"x":[["DTSGInitialData",[],{"token":"NAdtsg:1"},258],["CurrentUserInitialData",[],{"APP_ID":"1217981644879628"}],["InstagramWebPushInfo",[],{"rollout_hash":"101"}],["LSD",[],{"token":"lsd-1"},323]]}</script>"""
fails = passed = 0
def check(ok, name, more=''):
    global fails, passed
    if ok: passed += 1
    else: fails += 1; print('FAILED:', name, more)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for name, head, reply in [('modules', MODULES, (200, '{"status":"ok"}')), ('data only', DATA, (200, '{"status":"ok"}')),
                              ('nothing', '', (200, '{"status":"ok"}')), ('refused', MODULES, (400, '{"message":"bad","status":"fail"}')),
                              ('signed out', MODULES, (200, '<!DOCTYPE html><html>login')), ('no connection', MODULES, None)]:
        page = b.new_page(); got = []
        def route(r):
            if '/push/register/' in r.request.url:
                got.append(r.request)
                return r.abort() if reply is None else r.fulfill(status=reply[0], body=reply[1])
            r.fulfill(content_type='text/html', body='<!DOCTYPE html><html><head>' + head + '</head><body>feed</body></html>')
        page.route('https://www.instagram.com/**', route)
        page.goto('https://www.instagram.com/')
        page.evaluate("sessionStorage.setItem('www-claim-v2','hmac.X')")
        out = json.loads(page.evaluate('([code, a]) => new (Object.getPrototypeOf(async function(){}).constructor)("path","endpoint","p256dh","auth","csrf","mid","more", code)(a.path,a.endpoint,a.p256dh,a.auth,a.csrf,a.mid,a.more)', [script, ARGS]))
        check(len(got) == 1 and got[0].method == 'POST', name + ': one request')
        form = dict(urllib.parse.parse_qsl(got[0].post_data)); h = got[0].headers
        check(form['device_type'] == 'web_vapid' and form['device_token'] == ARGS['endpoint'] and form['mid'] == 'MID', name + ': the address')
        check(json.loads(form['subscription_keys']) == {'p256dh': 'BPublic_-', 'auth': 'Au_-'}, name + ': the keys')
        check(h['x-csrftoken'] == 'CSRF' and h['x-ig-www-claim'] == 'hmac.X', name + ': headers')
        check(h['x-mid'] == 'MID' and h['x-asbd-id'] == '1' and 'x-requested-with' not in h, name + ': headers from the filters', str(h))
        check(h.get('x-fb-lsd') == ('lsd-1' if name == 'data only' else None), name + ': the other token')
        if name == 'nothing':
            check('fb_dtsg' not in form and h['x-ig-app-id'] == '936619743392459', name + ': goes without')
        else:
            check(form.get('fb_dtsg') == 'NAdtsg:1' and form['jazoest'] == '2' + str(sum(map(ord, 'NAdtsg:1'))), name + ': the page token', str(form))
            check(h['x-ig-app-id'] == '1217981644879628' and h.get('x-instagram-ajax') == '101', name + ': the page numbers')
        check(out['ok'] is (reply is not None and reply[1] == '{"status":"ok"}'), name + ': the answer', str(out))
        if name in ('refused', 'signed out', 'no connection'): check(out['text'] != '', name + ': says why', str(out))
        page.close()
    b.close()
print(f'push-register: {passed} passed, {fails} failed')
raise SystemExit(1 if fails else 0)
