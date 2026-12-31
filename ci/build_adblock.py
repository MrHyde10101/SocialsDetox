#!/usr/bin/env python3
"""Builds the app's ad-block list: EasyList + EasyPrivacy (the lists AdBlock/uBlock use),
converted to WebKit content-blocker JSON with AdGuard's open-source SafariConverterLib.

Usage: build_adblock.py <output.json>

Writes the list's date and size to adblock-info.json next to it, for the app's Settings.
Never fails the build: on any problem it leaves an empty list ("[]") and logs why. (A build made
just for a fresh list does fail then: --must.)
"""
import datetime
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path

OUT = Path(sys.argv[1])
MUST = "--must" in sys.argv[2:]
INFO = OUT.with_name("adblock-info.json")
LOG = Path(os.environ.get("RUNNER_TEMP", "/tmp")) / "adblock.log"
TOOL_DIR = Path.home() / "safari-converter"
LISTS = [
    "https://easylist.to/easylist/easylist.txt",
    "https://easylist.to/easylist/easyprivacy.txt",
]
NOW = datetime.datetime.now(datetime.timezone.utc)
MADE = []         # when each list was last changed, by its own header
LIMIT = 150_000  # WebKit's maximum number of rules per content-rule list


def log(msg):
    print(msg, flush=True)
    with LOG.open("a") as f:
        f.write(msg + "\n")


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "SocialsDetox-CI"})
    with urllib.request.urlopen(req, timeout=90) as r:
        return r.read().decode("utf-8", "replace")


def made(text):
    """The list's own date ("! Last modified: 31 Dec 2026 04:30 UTC" in its first lines), else now."""
    m = re.search(r"^! Last modified: (\d{1,2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}) UTC", "\n".join(text.splitlines()[:30]), re.M)
    try:
        when = datetime.datetime.strptime(m.group(1), "%d %b %Y %H:%M").replace(tzinfo=datetime.timezone.utc)
    except (AttributeError, ValueError):
        return NOW
    return min(when, NOW)


def write_info(rules):
    date = min(MADE).strftime("%Y-%m-%dT%H:%M:%SZ") if rules and MADE else ""
    INFO.write_text(json.dumps({"date": date, "rules": rules}) + "\n")
    log(f"ad-block list: {rules} rules, made {date or 'never'}")


def load_rules(urls):
    rules = []
    for url in urls:
        count = 0
        text = fetch(url)
        MADE.append(made(text))
        for line in text.splitlines():
            line = line.strip()
            if not line or line.startswith("!") or line.startswith("["):
                continue
            rules.append(line)
            count += 1
        log(f"{url.rsplit('/', 1)[-1]}: {count} filter rules")
    return rules


def build_tool():
    tool = TOOL_DIR / ".build" / "release" / "ConverterTool"
    if tool.exists():
        log("ConverterTool: using cached build")
        return tool
    if not (TOOL_DIR / "Package.swift").exists():
        subprocess.run(["git", "clone", "--depth", "1", "https://github.com/AdguardTeam/SafariConverterLib", str(TOOL_DIR)],
                       check=True, capture_output=True, text=True)
    res = subprocess.run(["swift", "build", "-c", "release", "--product", "ConverterTool"],
                         cwd=TOOL_DIR, capture_output=True, text=True, timeout=1200)
    if res.returncode != 0 or not tool.exists():
        raise RuntimeError("ConverterTool build failed: " + (res.stderr or res.stdout)[-600:])
    log("ConverterTool: built")
    return tool


def find_rules(obj):
    """Finds the Safari rules array in whatever structure the converter printed."""
    if isinstance(obj, list):
        return obj if obj and isinstance(obj[0], dict) and "trigger" in obj[0] else None
    if isinstance(obj, str):
        s = obj.strip()
        if s.startswith("["):
            try:
                return find_rules(json.loads(s))
            except ValueError:
                return None
        return None
    if isinstance(obj, dict):
        for key in ("converted", "safariRulesJSON", "safariRules", "rules"):
            if key in obj:
                found = find_rules(obj[key])
                if found:
                    return found
        for value in obj.values():
            found = find_rules(value)
            if found:
                return found
    return None


def parse_output(out):
    out = out.strip()
    for start_char in ("{", "["):
        i = out.find(start_char)
        if i >= 0:
            try:
                return json.loads(out[i:])
            except ValueError:
                pass
    for line in reversed(out.splitlines()):
        line = line.strip()
        if line[:1] in ("{", "["):
            try:
                return json.loads(line)
            except ValueError:
                continue
    return None


def convert(tool, rules):
    text = "\n".join(rules) + "\n"
    attempts = [
        ["convert", "--safari-version", "16", "--advanced-blocking", "false"],
        ["--safari-version", "16", "--optimize", "false", "--advanced-blocking", "false"],
        ["-safariVersion=16", "-optimize=false", "-advancedBlocking=false"],
    ]
    for args in attempts:
        try:
            res = subprocess.run([str(tool), *args], input=text, capture_output=True, text=True, timeout=1200)
        except subprocess.TimeoutExpired:
            log(f"converter {' '.join(args)}: timed out")
            continue
        parsed = parse_output(res.stdout) if res.returncode == 0 else None
        found = find_rules(parsed) if parsed is not None else None
        if found:
            log(f"converter {' '.join(args)}: {len(found)} WebKit rules")
            return found
        log(f"converter {' '.join(args)}: no rules (exit {res.returncode}) {res.stderr.strip()[:300]}")
    raise RuntimeError("no converter invocation produced rules")


def main():
    OUT.parent.mkdir(parents=True, exist_ok=True)
    try:
        tool = build_tool()
        result = convert(tool, load_rules(LISTS))
        if len(result) > LIMIT:
            log(f"{len(result)} rules is over WebKit's limit; using EasyList only")
            result = convert(tool, load_rules(LISTS[:1]))
        if len(result) > LIMIT:
            result = result[:LIMIT]
            log(f"truncated to {LIMIT} rules")
        result = [r for r in result if isinstance(r, dict) and "trigger" in r and "action" in r]
        OUT.write_text(json.dumps(result, separators=(",", ":")))
        write_info(len(result))
        log(f"ad-block list written: {len(result)} rules, {OUT.stat().st_size // 1024} KB")
    except Exception as e:  # noqa: BLE001
        log(f"ad-block list skipped: {e}")
        if not OUT.exists():
            OUT.write_text("[]")
        write_info(0)
        if MUST:
            sys.exit(1)


if __name__ == "__main__":
    main()
