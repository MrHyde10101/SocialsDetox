#!/usr/bin/env python3
"""Writes the Android app's ad-block host list: the plain domain rules of EasyList + EasyPrivacy
(||example.com^, optionally $third-party), minus their @@ exceptions. One host per line, after a
first line with the day it was made (for the app's Settings).

Usage: adhosts.py <output.txt>

Never fails the build: on any problem it writes an empty list and says why.
"""
import datetime
import re
import sys
import urllib.request
from pathlib import Path

OUT = Path(sys.argv[1])
LISTS = [
    "https://easylist.to/easylist/easylist.txt",
    "https://easylist.to/easylist/easyprivacy.txt",
]
RULE = re.compile(r"^(@@)?\|\|([a-z0-9][a-z0-9.-]*\.[a-z]{2,})\^(\$third-party)?$")


def main():
    blocked, allowed = set(), set()
    for url in LISTS:
        req = urllib.request.Request(url, headers={"User-Agent": "SocialsDetox-CI"})
        with urllib.request.urlopen(req, timeout=90) as r:
            text = r.read().decode("utf-8", "replace")
        n = 0
        for line in text.splitlines():
            m = RULE.match(line.strip().lower())
            if not m:
                continue
            (allowed if m.group(1) else blocked).add(m.group(2))
            n += 1
        print(f"{url.rsplit('/', 1)[-1]}: {n} host rules")
    hosts = sorted(blocked - allowed)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(f"# made {datetime.date.today().isoformat()}\n" + "\n".join(hosts) + "\n")
    print(f"{len(hosts)} hosts written to {OUT}")


try:
    main()
except Exception as e:  # never break the build over the ad list
    print(f"ad host list failed ({e}); writing an empty list")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("")
