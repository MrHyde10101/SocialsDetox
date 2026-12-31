#!/usr/bin/env python3
"""SocialsDetox/Web/inbox-look.js in a page like Instagram's (headless Chrome): what the app gets to know
of the latest chats, and what it says when Instagram answers something else."""
import json, os
from playwright.sync_api import sync_playwright
here = os.path.dirname(os.path.abspath(__file__))
script = open(os.path.join(here, '..', 'SocialsDetox', 'Web', 'inbox-look.js'), encoding='utf-8').read()
PATH = json.load(open(os.path.join(here, '..', 'filters', 'filters.json'), encoding='utf-8'))['instagram']['push']['inbox']
LONG = '340282366841710300949128123456789012345'
maya = {'pk': '77', 'username': 'maya_c', 'full_name': 'Maya Cohen', 'profile_pic_url': 'https://scontent.cdninstagram.com/m.jpg'}
leo = {'pk': 78, 'username': 'leo', 'full_name': '', 'profile_pic_url': 'https://scontent.cdninstagram.com/l.jpg'}
INBOX = {'inbox': {'threads': [
    {'thread_id': LONG, 'thread_v2_id': '17842000000000001', 'thread_title': 'maya_c', 'is_group': False, 'users': [maya],
     'items': [{'user_id': 77, 'item_type': 'text', 'text': 'שלום 🙂', 'timestamp': '1700000000000000', 'is_sent_by_viewer': False}]},
    {'thread_id': LONG[:-1] + '9', 'thread_v2_id': '17842000000000002', 'thread_title': 'Trip', 'is_group': True, 'users': [maya, leo],
     'items': [{'user_id': 1, 'item_type': 'media', 'timestamp': 1700000001000000, 'is_sent_by_viewer': True}]},
    {'thread_id': LONG[:-1] + '8', 'thread_v2_id': 1e30, 'thread_title': '', 'users': [], 'last_permanent_item': {'user_id': '78', 'item_type': 'something_new', 'timestamp': '1700000002000000'}},
]}, 'status': 'ok'}
fails = passed = 0
def check(ok, name, more=''):
    global fails, passed
    if ok: passed += 1
    else: fails += 1; print('FAILED:', name, more)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    def ask(reply):
        page = b.new_page(); got = []
        def route(r):
            if '/direct_v2/inbox/' in r.request.url:
                got.append(r.request)
                return r.abort() if reply is None else r.fulfill(status=reply[0], body=reply[1])
            r.fulfill(content_type='text/html', body='<!DOCTYPE html><html><head><script type="application/json">{"APP_ID":"1217981644879628"}</script></head><body>feed</body></html>')
        page.route('https://www.instagram.com/**', route)
        page.goto('https://www.instagram.com/')
        out = json.loads(page.evaluate('([code, a, b]) => new (Object.getPrototypeOf(async function(){}).constructor)("path","csrf", code)(a, b)', [script, PATH, 'CSRF']))
        page.close()
        return out, got
    out, got = ask((200, json.dumps(INBOX)))
    h = got[0].headers
    check(len(got) == 1 and got[0].method == 'GET' and h['x-ig-app-id'] == '1217981644879628' and h['x-csrftoken'] == 'CSRF', 'one request', str(h))
    a, t, c = out['threads']
    check(out['http'] == 200 and out['problem'] == '', 'no problem', str(out))
    check(a['ids'] == ['17842000000000001', LONG], "both numbers, the website's first", str(a))
    check(a['people'] == [{'id': '77', 'name': 'maya_c', 'full': 'Maya Cohen', 'picture': 'https://scontent.cdninstagram.com/m.jpg'}], 'who')
    check(a['last'] == {'user': '77', 'mine': False, 'text': 'שלום 🙂', 'at': 1700000000}, 'the last message', str(a['last']))
    check(t['group'] is True and t['title'] == 'Trip' and t['last']['mine'] is True and t['last']['text'] == 'Sent a photo or video', 'a group, a photo', str(t))
    check(c['ids'] == [LONG[:-1] + '8'] and c['last']['text'] == 'New message', "a number that lost its end isn't used; an unknown kind", str(c))
    for name, reply, word in [('signed out', (200, '<!DOCTYPE html><html>login'), 'not data'), ('refused', (400, '{"message":"useragent mismatch","status":"fail"}'), 'useragent mismatch'),
                              ('no connection', None, 'TypeError'), ('empty', (200, '{"inbox":{"threads":[]}}'), '')]:
        out, _ = ask(reply)
        check(out['threads'] == [] and word in out['problem'], name, str(out))
    b.close()
print(f'inbox-look: {passed} passed, {fails} failed')
raise SystemExit(1 if fails else 0)
