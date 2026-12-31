#!/usr/bin/env python3
"""YouTube's top bar on a video page (runTopBar, build 801). YouTube's mobile site draws it black, lets
touches through it everywhere but on its buttons, and so the app took the white page under it for the
colour at the top: white behind the clock, black below. On a light page the bar is white now, its letters
and icons dark; in dark mode it stays as it is, black up to the top or not at all changed. Headless Chrome,
a page laid out like m.youtube.com's; the pixels are looked at too."""
import io, json, os, sys
from PIL import Image
from playwright.sync_api import sync_playwright
here = os.path.dirname(os.path.abspath(__file__))
engine = open(os.path.join(here, '..', 'SocialsDetox', 'Web', 'detox.js'), encoding='utf-8').read()
rules = json.load(open(sys.argv[1] if len(sys.argv) > 1 else os.path.join(here, '..', 'filters', 'filters.json'), encoding='utf-8'))
PAGE = """<!DOCTYPE html><html class="watch-scroll"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="color-scheme" content="light dark"><script>window.said=[];window.webkit={messageHandlers:{detox:{postMessage:m=>said.push(m)}}};window.__detoxConfig=%s;</script>
<script>%s</script><style>
:root{--page:#fff;--ink:#0f0f0f;--bar:#fff;--barink:#0f0f0f} @media (prefers-color-scheme:dark){:root{--page:#0f0f0f;--ink:#f1f1f1;--bar:#0f0f0f;--barink:#fff}}
html.watch-scroll{--bar:#0f0f0f;--barink:#fff} html.watch-scroll body{background:#000}
body{margin:0;color:var(--ink);height:3000px;font:14px sans-serif} #header-bar{position:fixed;top:0;left:0;right:0;height:48px;z-index:4;pointer-events:none}
#header-bar header{height:48px;background:var(--bar);color:var(--barink);display:flex;gap:12px;align-items:center;padding-left:12px;%s}
#header-bar a,#header-bar button{pointer-events:auto;color:inherit;background:none;border:0;padding:0} #player-container-id{position:fixed;top:48px;width:100%%;height:221px;background:#000;z-index:3}
#page{background:var(--page);height:2700px;padding:290px 12px 0} .letters{fill:var(--barink)} .m{width:24px;height:24px;background:var(--barink);-webkit-mask:linear-gradient(#000,#000)}</style></head>
<body><ytm-app><div id="page"><h2>Title</h2><p>text</p></div><ytm-mobile-topbar-renderer id="header-bar"><header class="mobile-topbar-header">
<a href="/" id="logo"><svg width="90" height="20" viewBox="0 0 90 20"><g><path id="red" d="M0 0h28v20H0z" fill="#ff0033"/><path id="play" d="M11 5l8 5-8 5z" fill="white"/></g><g class="letters"><path id="letters" d="M32 4h50v12H32z"/></g></svg></a>
<button id="search"><svg width="24" height="24" style="fill:currentColor"><path id="icon" d="M2 2h20v20H2z"/></svg></button>
<button><svg width="24" height="24" fill="none" stroke="currentColor"><circle id="line" cx="12" cy="12" r="8" stroke-width="4"/></svg></button>
<div class="m" id="mask"></div><a id="words">Sign in</a></header></ytm-mobile-topbar-renderer><div id="player-container-id"></div></ytm-app>
<script>document.getElementById('search').addEventListener('click',()=>window.searched=1)</script></body></html>"""
fails = passed = 0
def check(ok, name, more=''):
    global fails, passed
    if ok: passed += 1
    else: fails += 1; print('FAILED:', name, more)
WHITE, INK = (255, 255, 255), (15, 15, 15)
old = 'topBar' not in rules['youtube']
with sync_playwright() as p:
    b = p.chromium.launch(executable_path='/usr/bin/google-chrome')
    for scheme, extra in [('light', ''), ('light', 'pointer-events:none'), ('dark', '')]:
        name = scheme + (', touches through the header too' if extra else '')
        page = b.new_context(viewport={'width': 393, 'height': 793}, has_touch=True, is_mobile=True, color_scheme=scheme).new_page()
        cfg = json.dumps({'site': 'youtube', 'rules': rules, 'prefs': {'edgeToEdge': True, 'pip': True}}).replace('</', '<\\/')
        body = PAGE % (cfg, engine.replace('</script', '<\\/script'), extra)
        def answer(r): r.fulfill(content_type='text/html; charset=utf-8', body=body)
        page.route('**/*', answer)
        def tops(): return page.evaluate("said.filter(m=>m&&m.type==='edges').map(m=>m.top)")
        def pixel(where):
            x, y = page.evaluate("(id)=>{const r=document.getElementById(id).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]}", where) if isinstance(where, str) else where
            return Image.open(io.BytesIO(page.screenshot(clip={'x': x, 'y': y, 'width': 1, 'height': 1}))).convert('RGB').getpixel((0, 0))
        def near(a, b): return max(abs(x - y) for x, y in zip(a, b)) < 14
        page.goto('https://m.youtube.com/watch?v=abc'); page.wait_for_timeout(1500)
        bar, ink = (WHITE, INK) if scheme == 'light' else (INK, WHITE)
        top = 'rgb(255, 255, 255)' if scheme == 'light' else 'rgb(15, 15, 15)'
        check(near(pixel((380, 4)), bar), name + ': the bar', str(pixel((380, 4))))
        check(tops() and tops()[-1] == top, name + ': the colour behind the clock', str(tops()))
        for part in ('letters', 'icon', 'mask'): check(near(pixel(part), ink), f'{name}: {part}', str(pixel(part)))
        check(page.evaluate("getComputedStyle(document.getElementById('line')).stroke") == f'rgb({ink[0]}, {ink[1]}, {ink[2]})', name + ': a line icon')
        check(page.evaluate("getComputedStyle(document.getElementById('words')).color") == f'rgb({ink[0]}, {ink[1]}, {ink[2]})', name + ': words')
        check(near(pixel('play'), WHITE) and near(pixel((14, 24)), (255, 0, 51)), name + ': the logo keeps its colours')
        page.evaluate('scrollTo(0,900)'); page.wait_for_timeout(500)
        check(tops()[-1] == top and near(pixel((380, 4)), bar), name + ': scrolled', str(tops()))
        page.tap('#search'); check(page.evaluate('window.searched') == 1, name + ': its buttons work')
        page.evaluate("scrollTo(0,0);document.documentElement.className='';history.pushState({},'','/')"); page.wait_for_timeout(1500)
        check(page.evaluate("!document.documentElement.hasAttribute('data-detox-topbar')") and near(pixel('letters'), ink) and near(pixel((380, 4)), bar), name + ": home's own bar is left alone")
        page.close()
    # the phone goes dark with the video open
    page = b.new_context(viewport={'width': 393, 'height': 793}, color_scheme='light').new_page()
    body = PAGE % (cfg, engine.replace('</script', '<\\/script'), '')
    page.route('**/*', answer); page.goto('https://m.youtube.com/watch?v=abc'); page.wait_for_timeout(1200)
    was = page.evaluate("document.documentElement.hasAttribute('data-detox-topbar')")
    page.emulate_media(color_scheme='dark'); page.wait_for_timeout(1200)
    check(was and page.evaluate("!document.documentElement.hasAttribute('data-detox-topbar')"), 'the phone goes dark: the bar too')
    b.close()
print(f'top bar: {passed} passed, {fails} failed')
raise SystemExit(1 if fails else 0)
