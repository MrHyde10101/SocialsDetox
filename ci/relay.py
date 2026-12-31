#!/usr/bin/env python3
"""Puts the relay (relay/worker.js) on Cloudflare and tells the app where it is.

Needs three repo secrets: CLOUDFLARE_API_TOKEN (made with the "Edit Cloudflare Workers" template),
APNS_KEY_P8 (the whole .p8 file of an Apple key with "Apple Push Notifications service"), APNS_KEY_ID.

Prints "waiting" (secrets missing: nothing to do yet), "unchanged" or "changed" (filters.json now has the
relay's address, bump included) on stdout; everything else goes to stderr. No secret is ever printed.
"""
import base64
import datetime
import json
import os
import re
import secrets
import sys
import time
import urllib.error
import urllib.request
import uuid

API = os.environ.get("CLOUDFLARE_API", "https://api.cloudflare.com/client/v4")
NAME = "socials-relay"
TEAM_ID = os.environ.get("TEAM_ID", "MAYMH8P9BH")
TOPIC = os.environ.get("BUNDLE_ID", "com.yali.SocialsDetox")
COMPATIBILITY = "2026-12-01"
MIGRATION = "v1"


def say(msg):
    print(msg, file=sys.stderr, flush=True)


def die(msg):
    say("ERROR: " + msg)
    print(f"::error::{msg}", file=sys.stderr)
    sys.exit(1)


def clean_token(raw):
    """The token alone, also when "Bearer …" or the page's whole test command was pasted."""
    raw = raw.strip()
    found = re.search(r"Bearer\s+([A-Za-z0-9_\-.]+)", raw)
    return found.group(1) if found else raw.strip("\"' \n")


def clean_key_id(raw):
    """The 10 characters, also when the file's name was pasted (AuthKey_XXXXXXXXXX.p8)."""
    found = re.search(r"(?:^|AuthKey_|[^A-Z0-9])([A-Z0-9]{10})(?:$|[^A-Z0-9])", raw.strip())
    return found.group(1) if found else raw.strip()


def clean_key(raw):
    """The .p8's own base64, whatever happened to its line breaks. None if it isn't a P-256 key."""
    body = re.sub(r"-*\s*(BEGIN|END)\s+(EC\s+)?PRIVATE\s+KEY\s*-*", "", raw)
    body = re.sub(r"[^A-Za-z0-9+/=]", "", body)
    try:
        der = base64.b64decode(body, validate=True)
    except ValueError:
        return None
    # PKCS#8 with the P-256 curve's identifier in it
    if len(der) < 60 or bytes.fromhex("2a8648ce3d030107") not in der:
        return None
    return body


def call(token, method, path, body=None, headers=None):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(API + path, data=data, method=method, headers={
        "Authorization": "Bearer " + token, "Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except ValueError:
            return e.code, {}


def why(resp):
    return "; ".join(f"{e.get('code')} {e.get('message')}" for e in resp.get("errors") or []) or "no reason given"


def account(token):
    st, r = call(token, "GET", "/accounts?per_page=5")
    if st in (400, 401, 403):
        die(f"Cloudflare doesn't accept CLOUDFLARE_API_TOKEN ({why(r)}). Make it with the \"Edit Cloudflare Workers\" template and paste it again.")
    found = r.get("result") or []
    if not found:
        die("the Cloudflare token sees no account: under Account Resources choose your account (or All accounts)")
    if len(found) > 1:
        say(f"(the token sees {len(found)} accounts, using the first)")
    return found[0]["id"]


def subdomain(token, acc):
    """The account's part of the address (<name>.workers.dev); a new account has none yet."""
    st, r = call(token, "GET", f"/accounts/{acc}/workers/subdomain")
    name = (r.get("result") or {}).get("subdomain")
    if name:
        return name
    for _ in range(3):
        name = "socials-" + secrets.token_hex(4)
        st, r = call(token, "PUT", f"/accounts/{acc}/workers/subdomain", {"subdomain": name})
        if st in (200, 201):
            say("made the account's workers.dev name")
            return name
    die(f"couldn't make a workers.dev name ({why(r)}). Open Workers & Pages once in Cloudflare's dashboard, then run this again.")


def upload(token, acc, key, key_id):
    code = open(os.path.join(os.path.dirname(__file__), "..", "relay", "worker.js"), "rb").read()
    meta = {
        "main_module": "worker.js",
        "compatibility_date": COMPATIBILITY,
        "bindings": [
            {"type": "secret_text", "name": "APNS_KEY", "text": key},
            {"type": "secret_text", "name": "APNS_KEY_ID", "text": key_id},
            {"type": "plain_text", "name": "TEAM_ID", "text": TEAM_ID},
            {"type": "plain_text", "name": "TOPIC", "text": TOPIC},
            {"type": "durable_object_namespace", "name": "LISTENER", "class_name": "Listener"},
        ],
    }
    # the class that keeps the connection to Mozilla has to be announced once ("migration")
    st, r = call(token, "GET", f"/accounts/{acc}/workers/scripts")
    tag = next((s.get("migration_tag") for s in r.get("result") or [] if s.get("id") == NAME), None)
    if tag != MIGRATION:
        meta["migrations"] = {"new_tag": MIGRATION, "new_sqlite_classes": ["Listener"], **({"old_tag": tag} if tag else {})}
    line = uuid.uuid4().hex
    parts = [
        ('name="metadata"; filename="metadata.json"', "application/json", json.dumps(meta).encode()),
        ('name="worker.js"; filename="worker.js"', "application/javascript+module", code),
    ]
    body = b"".join(b"--%s\r\nContent-Disposition: form-data; %s\r\nContent-Type: %s\r\n\r\n%s\r\n"
                    % (line.encode(), disp.encode(), kind.encode(), data) for disp, kind, data in parts)
    body += b"--%s--\r\n" % line.encode()
    st, r = call(token, "PUT", f"/accounts/{acc}/workers/scripts/{NAME}", body,
                 {"Content-Type": f"multipart/form-data; boundary={line}"})
    if st not in (200, 201):
        die(f"Cloudflare didn't take the relay (HTTP {st}: {why(r)})")
    st, r = call(token, "POST", f"/accounts/{acc}/workers/scripts/{NAME}/subdomain", {"enabled": True})
    if st not in (200, 201):
        die(f"couldn't switch the relay's address on (HTTP {st}: {why(r)})")
    say("the relay is on Cloudflare")


def try_out(url):
    """The relay answers, and Apple knows the key: a push to a made-up phone must fail for that reason only."""
    last = ""
    for attempt in range(18):   # a brand-new workers.dev name takes a minute or two
        if attempt:
            time.sleep(float(os.environ.get("RELAY_WAIT", "10")))
        try:
            req = urllib.request.Request(url + "/to/" + "0" * 64, data=b"", method="POST",
                                         headers={"TTL": "0", "User-Agent": "socials-ci"})
            with urllib.request.urlopen(req, timeout=20) as r:
                status, raw = r.status, r.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        except OSError as e:
            last = type(e).__name__
            continue
        try:
            seen = json.loads(raw)
        except ValueError:
            last = f"HTTP {status}"
            continue
        if not isinstance(seen, dict) or "apple" not in seen:
            last = f"HTTP {status}"
            continue
        if seen["reason"] == "BadDeviceToken":
            say("tried it: the relay answers and Apple accepts the key")
            return
        if seen["reason"] in ("InvalidProviderToken", "MissingProviderToken"):
            die("Apple doesn't accept the key: check that APNS_KEY_ID belongs to the file in APNS_KEY_P8")
        if seen["reason"] == "BadEnvironmentKeyInToken":
            die("the Apple key is for Sandbox only: make one for Production (or Sandbox & Production)")
        if seen["reason"] in ("TopicDisallowed", "BadTopic"):
            die(f"the Apple key isn't allowed for {TOPIC}: make a team-scoped one")
        last = f"Apple said {seen['apple']} {seen['reason']}"
    die(f"the relay doesn't work yet ({last}): run this workflow again in a few minutes")


def try_listener(url):
    """The part that listens at Mozilla is there: for a made-up phone it must say no, after asking Apple."""
    status = None
    for attempt in range(6):
        if attempt:
            time.sleep(float(os.environ.get("RELAY_WAIT", "10")))
        try:
            req = urllib.request.Request(url + "/listen/" + "0" * 64, data=b"", method="POST", headers={"User-Agent": "socials-ci"})
            with urllib.request.urlopen(req, timeout=30) as r:
                status = r.status
        except urllib.error.HTTPError as e:
            status = e.code
        except OSError as e:
            status = type(e).__name__
        if status == 410:
            say("tried it: the listener answers")
            return
    die(f"the listener doesn't work (HTTP {status})")


def tell_app(path, url):
    """Puts the address in the filters (instagram.push.relay), which the app reads by itself."""
    text = open(path, encoding="utf-8").read()
    data = json.loads(text)
    if (data["instagram"].get("push") or {}).get("relay") == url:
        return False
    text, n = re.subn(r'("push": \{[^{}]*?"relay": )"[^"]*"', lambda m: m.group(1) + json.dumps(url), text, count=1)
    if n != 1:
        die('no "relay" in the filters\' instagram.push')
    v = data["version"]
    text = re.sub(r'^  "version": \d+,', '  "version": %d,' % (v + 1), text, count=1, flags=re.M)
    text = re.sub(r'^  "updated": "[^"]*",', '  "updated": "%s",' % datetime.date.today().isoformat(), text, count=1, flags=re.M)
    check = json.loads(text)
    assert check["version"] == v + 1 and check["instagram"]["push"]["relay"] == url
    open(path, "w", encoding="utf-8").write(text)
    say(f"filters v{v + 1} have the relay's address")
    return True


def main(path):
    raw = {k: os.environ.get(k, "") for k in ("CLOUDFLARE_API_TOKEN", "APNS_KEY_P8", "APNS_KEY_ID")}
    missing = [k for k, v in raw.items() if not v.strip()]
    if missing:
        say("not set up yet, missing: " + ", ".join(missing))
        print("waiting")
        return
    token, key, key_id = clean_token(raw["CLOUDFLARE_API_TOKEN"]), clean_key(raw["APNS_KEY_P8"]), clean_key_id(raw["APNS_KEY_ID"])
    if key is None:
        die("APNS_KEY_P8 doesn't look like a .p8 key: paste the whole file, with its BEGIN and END lines")
    if not re.fullmatch(r"[A-Z0-9]{10}", key_id):
        die("APNS_KEY_ID should be the key's 10 letters and digits (they're in the file's name: AuthKey_XXXXXXXXXX.p8)")
    if key_id == os.environ.get("ASC_KEY_ID", "").strip():
        die("APNS_KEY_ID is the App Store Connect key: notifications need their own key (Keys, Apple Push Notifications service)")
    acc = account(token)
    name = subdomain(token, acc)
    upload(token, acc, key, key_id)
    url = os.environ.get("RELAY_URL") or f"https://{NAME}.{name}.workers.dev"
    try_out(url)
    try_listener(url)
    print("changed" if tell_app(path, url) else "unchanged")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "filters/filters.json")
