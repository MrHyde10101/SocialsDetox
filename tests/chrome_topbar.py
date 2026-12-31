#!/usr/bin/env python3
"""The colour behind the clock on a YouTube video page (filters v51; Yali, Dec 31: "youtube black bar on
top has reappeared"). YouTube's dark top bar lets touches through everywhere but on its buttons, so what
the engine finds at the very top (elementFromPoint) was the white page under it: a white strip over the
black bar. Headless Chrome, a page laid out like m.youtube.com's."""
import json, os, sys
from playwright.sync_api import sync_playwright
here = os.path.dirname(os.path.abspath(__file__))
engine = open(os.path.join(here, '..', 'SocialsDetox', 'Web', 'detox.js'), encoding='utf-8').read()
rules = json.load(open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, '..', 'filters', 'filters.json'), encoding='utf-8'))
PAGE = """<!DOCTYPE html><html class="%s"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<script>window.said=[];window.webkit={messageHandlers:{detox:{postMessage:m=>said.push(m)}}};window.__detoxConfig=%s;</script>
<script>%s</script><style>
body{margin:0;background:#fff;height:3000px} #header-bar{position:fixed;top:0;left:0;right:0;height:48px;z-index:4;%s;pointer-events:none}
#header-bar a,#header-bar button{pointer-events:auto} #player-container-id{position:fixed;top:48px;width:100%%;height:221px;background:#000;z-index:3}
#page{background:#fff;height:3000px;padding-top:269px}</style></head><body><ytm-app><div id="page"><h2>Title</h2><p>text</p></div>
<ytm-mobile-topbar-renderer id="header-bar"><header class="mobile-topbar-header"><a href="/">YouTube</a><button id="search" style="float:right" onclick="window.searched=1">s</button></header></ytm-mobile-topbar-renderer>
<div id="player-container-id"></div></ytm-app></body></html>"""
fails = passed = 0
def check(ok, name, more=''):
    global fails, passed
    if ok: passed += 1
    else: fails += 1; print('FAILED:', name, more)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for name, path, cls, look, want in [('a video', '/watch?v=abc', 'watch-scroll', 'background:#0f0f0f', 'rgb(15, 15, 15)'),
                                        ('a video, its class gone', '/watch?v=abc', '', 'background:#0f0f0f', 'rgb(15, 15, 15)'),
                                        ('home', '/', '', 'background:#fff', 'rgb(255, 255, 255)')]:
        page = b.new_context(viewport={'width': 393, 'height': 793}, has_touch=True, is_mobile=True).new_page()
        cfg = json.dumps({'site': 'youtube', 'rules': rules, 'prefs': {'edgeToEdge': True, 'pip': True}}).replace('</', '<\\/')
        body = PAGE % (cls, cfg, engine.replace('</script', '<\\/script'), look)
        def answer(r): r.fulfill(content_type='text/html; charset=utf-8', body=body)
        page.route('**/*', answer)
        page.goto('https://m.youtube.com' + path); page.wait_for_timeout(1500)
        tops = page.evaluate("said.filter(m=>m&&m.type==='edges').map(m=>m.top)")
        check(tops and tops[-1] == want, name + ': the colour at the top', str(tops))
        page.evaluate('scrollTo(0,600)'); page.wait_for_timeout(500)
        tops = page.evaluate("said.filter(m=>m&&m.type==='edges').map(m=>m.top)")
        check(tops[-1] == want, name + ': scrolled', str(tops))
        page.tap('#search'); check(page.evaluate('window.searched') == 1, name + ': its buttons work')
        page.close()
    b.close()
print(f'top bar: {passed} passed, {fails} failed')
raise SystemExit(1 if fails else 0)
