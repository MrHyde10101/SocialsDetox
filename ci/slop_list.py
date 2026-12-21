#!/usr/bin/env python3
"""Writes the community list of YouTube AI-slop channels into filters/filters.json.

The list is youtube.slop.community.list in the filters: handles without the @, lower case,
separated by spaces (ids: channel ids, the same way). The engine takes those channels out of
YouTube's recommendations (never Subscriptions or a channel's own page). Run by the "Slop list"
workflow every week, or by hand: python3 ci/slop_list.py [filters.json]. Edits the file as text
(only the list's lines, the community's date and the version), so its formatting stays as it is.
Prints "changed" or "unchanged".
"""
import datetime
import json
import re
import sys
import urllib.parse
import urllib.request

SOURCES = [
    # AI Block for YouTube (Firefox add-on): reports are checked by hand before they go in
    "https://raw.githubusercontent.com/echosintherain/aiblockyoutube/main/block.txt",
]
MIN_ENTRIES = 500   # a source that suddenly gives fewer is left out this time (a broken download)


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "SocialsDetox slop list"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read().decode("utf-8", "replace")


def parse(text):
    handles, ids = set(), set()
    for line in text.replace("\r", "").split("\n"):
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        line = line.split()[0]
        m = re.search(r"/channel/(UC[\w-]{10,})", line) or re.match(r"^(UC[\w-]{20,})$", line)
        if m:
            ids.add(m.group(1).lower())
            continue
        m = re.search(r"(?:^|/)@([^/?#\s]+)", line)
        if not m:
            continue
        h = urllib.parse.unquote(m.group(1)).strip().lower()
        if h and '"' not in h and "\\" not in h:
            handles.add(h)
    return handles, ids


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "filters/filters.json"
    handles, ids = set(), set()
    for url in SOURCES:
        try:
            h, i = parse(fetch(url))
        except Exception as e:  # noqa: BLE001
            print("could not read", url, e, file=sys.stderr)
            continue
        if len(h) + len(i) < MIN_ENTRIES:
            print("too few entries from", url, len(h) + len(i), file=sys.stderr)
            continue
        handles |= h
        ids |= i
    if not handles and not ids:
        print("no source read: the list stays as it is", file=sys.stderr)
        print("unchanged")
        return

    text = open(path, encoding="utf-8").read()
    data = json.loads(text)
    com = data["youtube"]["slop"]["community"]
    new_list, new_ids = " ".join(sorted(handles)), " ".join(sorted(ids))
    if com.get("list", "") == new_list and com.get("ids", "") == new_ids:
        print("unchanged")
        return

    def put(key, value, t):
        pat = re.compile(r'^(\s*)"' + key + r'": ".*?"(,?)$', re.M)
        found = pat.findall(t)
        assert len(found) == 1, (key, len(found))
        return pat.sub(lambda m: m.group(1) + '"' + key + '": ' + json.dumps(value, ensure_ascii=False) + m.group(2), t)

    today = datetime.date.today().isoformat()
    text = put("list", new_list, text)
    text = put("ids", new_ids, text)
    # the community's own date (its line comes right before ids)
    text = re.sub(r'("source": "[^"]*",\n\s*"updated": )"[^"]*"', lambda m: m.group(1) + json.dumps(today), text, count=1)
    v = data["version"]
    text = re.sub(r'^  "version": \d+,', '  "version": %d,' % (v + 1), text, count=1, flags=re.M)
    text = re.sub(r'^  "updated": "[^"]*",', '  "updated": "%s",' % today, text, count=1, flags=re.M)
    check = json.loads(text)
    assert check["version"] == v + 1 and check["youtube"]["slop"]["community"]["list"] == new_list
    open(path, "w", encoding="utf-8").write(text)
    print("changed")
    print("%d handles, %d ids; filters v%d" % (len(handles), len(ids), v + 1), file=sys.stderr)


if __name__ == "__main__":
    main()
