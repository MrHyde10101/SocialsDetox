#!/usr/bin/env python3
"""App Store Connect helper for the GitHub Actions TestFlight pipeline.

Commands:
  write-key        normalise the ASC_KEY_P8 secret into an AuthKey_<id>.p8 file
  setup-signing    create a temporary distribution certificate + App Store profile,
                   import them into a temporary keychain, write ExportOptions.plist
  finish           wait for TestFlight processing, make sure an internal tester group exists
  cleanup-signing  revoke the temporary certificate, delete the profile and keychain

Nothing personal (names, e-mails, key ids) is printed: the repo is public.

The distribution certificate is created once and reused: its .p12 is stored on the
`ci-signing` branch, AES-GCM encrypted with a key derived from the ASC_KEY_P8 secret.
Anyone holding that secret could create certificates anyway, so this adds no exposure.
Delete the branch to force a fresh certificate.
"""
import base64
import json
import os
import plistlib
import re
import secrets
import shutil
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://api.appstoreconnect.apple.com"
BUNDLE_ID = os.environ.get("BUNDLE_ID", "com.yali.SocialsDetox")
# the Share-sheet extension ("Socials" in the share sheet), signed with its own profile
EXT_BUNDLE_ID = os.environ.get("EXT_BUNDLE_ID", BUNDLE_ID + ".Share")
# opens Instagram's encrypted notifications before they're shown (since 741), its own profile too
NOTIFY_BUNDLE_ID = os.environ.get("NOTIFY_BUNDLE_ID", BUNDLE_ID + ".Notify")
TEAM_ID = os.environ.get("TEAM_ID", "MAYMH8P9BH")
TMP = Path(os.environ.get("RUNNER_TEMP", "/tmp"))
STATE = TMP / "asc_state.json"
LOG = TMP / "asc.log"
SCRUB = TMP / "scrub.txt"


def log(msg):
    print(msg, flush=True)
    with LOG.open("a") as f:
        f.write(msg + "\n")


def die(msg):
    log("ERROR: " + msg)
    sys.exit(1)


def mask(value):
    """Hide a value in GitHub logs and in the status report."""
    if value:
        print(f"::add-mask::{value}", flush=True)
        with SCRUB.open("a") as f:
            f.write(value + "\n")


def gh_env(name, value):
    path = os.environ.get("GITHUB_ENV")
    if path:
        with open(path, "a") as f:
            f.write(f"{name}={value}\n")


def key_id():
    v = os.environ.get("ASC_KEY_ID", "").strip()
    if not v:
        die("ASC_KEY_ID secret is empty or missing")
    return v


def issuer_id():
    v = os.environ.get("ASC_ISSUER_ID", "").strip()
    if not v:
        die("ASC_ISSUER_ID secret is empty or missing")
    return v


def key_path():
    return Path.home() / ".appstoreconnect" / "private_keys" / f"AuthKey_{key_id()}.p8"


def load_state():
    return json.loads(STATE.read_text()) if STATE.exists() else {}


def save_state(**kw):
    s = load_state()
    s.update(kw)
    STATE.write_text(json.dumps(s))


# ---------------------------------------------------------------- API access

def token():
    import jwt
    now = int(time.time())
    return jwt.encode(
        {"iss": issuer_id(), "iat": now, "exp": now + 1100, "aud": "appstoreconnect-v1"},
        key_path().read_text(),
        algorithm="ES256",
        headers={"kid": key_id(), "typ": "JWT"},
    )


def api(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        API + path, data=data, method=method,
        headers={"Authorization": "Bearer " + token(), "Content-Type": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            raw = r.read()
            return r.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as e:
        raw = e.read().decode(errors="replace")
        try:
            return e.code, json.loads(raw)
        except ValueError:
            return e.code, {"raw": raw[:500]}


def errors(resp):
    out = []
    for e in resp.get("errors", []):
        out.append(f"{e.get('status')} {e.get('code')}: {e.get('title')} — {e.get('detail')}")
    return "; ".join(out) or json.dumps(resp)[:500]


def require(status, resp, what):
    if status not in (200, 201, 204):
        die(f"{what} failed (HTTP {status}): {errors(resp)}")
    return resp


def app_id():
    st, r = api("GET", f"/v1/apps?filter[bundleId]={BUNDLE_ID}&limit=10")
    require(st, r, "look up app")
    for a in r.get("data", []):
        if a["attributes"].get("bundleId") == BUNDLE_ID:
            return a["id"]
    die(f"No App Store Connect app with bundle ID {BUNDLE_ID}")


# ---------------------------------------------------------------- commands

def write_key():
    raw = os.environ.get("ASC_KEY_P8", "")
    if not raw.strip():
        die("ASC_KEY_P8 secret is empty or missing")
    body = re.sub(r"-*\s*(BEGIN|END)\s+(EC\s+)?PRIVATE\s+KEY\s*-*", "", raw)
    body = re.sub(r"[^A-Za-z0-9+/=]", "", body)
    lines = [body[i:i + 64] for i in range(0, len(body), 64)]
    pem = "-----BEGIN PRIVATE KEY-----\n" + "\n".join(lines) + "\n-----END PRIVATE KEY-----\n"
    from cryptography.hazmat.primitives import serialization
    try:
        serialization.load_pem_private_key(pem.encode(), None)
    except Exception as e:  # noqa: BLE001
        die(f"ASC_KEY_P8 does not look like a valid .p8 key ({type(e).__name__}). Re-paste the whole file.")
    p = key_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(pem)
    p.chmod(0o600)
    gh_env("ASC_KEY_PATH", str(p))
    # quick auth check
    st, r = api("GET", f"/v1/apps?filter[bundleId]={BUNDLE_ID}&limit=1")
    if st != 200:
        die(f"API key rejected by App Store Connect (HTTP {st}): {errors(r)}")
    log("API key OK")


SIGNING_BRANCH = "ci-signing"


def bundle_key():
    from cryptography.hazmat.primitives import hashes
    h = hashes.Hash(hashes.SHA256())
    h.update(b"socialsdetox-ci-signing|" + key_path().read_bytes())
    return h.finalize()


def load_saved_signing():
    try:
        subprocess.run(["git", "fetch", "-q", "--depth=1", "origin",
                        f"+{SIGNING_BRANCH}:refs/remotes/origin/{SIGNING_BRANCH}"],
                       check=True, capture_output=True)
        blob = subprocess.run(["git", "show", f"origin/{SIGNING_BRANCH}:signing.enc"],
                              check=True, capture_output=True).stdout
    except subprocess.CalledProcessError:
        log("No saved CI certificate yet")
        return None
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    try:
        raw = base64.b64decode(blob)
        return json.loads(AESGCM(bundle_key()).decrypt(raw[:12], raw[12:], None))
    except Exception:  # noqa: BLE001
        log("Saved CI certificate could not be decrypted (API key changed?)")
        return None


def save_signing(bundle):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    token, repo = os.environ.get("GH_TOKEN", ""), os.environ.get("GITHUB_REPOSITORY", "")
    if not token or not repo:
        log("Cannot save CI certificate (no GitHub token)")
        return False
    nonce = secrets.token_bytes(12)
    blob = base64.b64encode(nonce + AESGCM(bundle_key()).encrypt(nonce, json.dumps(bundle).encode(), None))
    d = TMP / "signing-branch"
    shutil.rmtree(d, ignore_errors=True)
    d.mkdir()
    (d / "signing.enc").write_bytes(blob)
    (d / "README.md").write_text(
        "Encrypted CI signing certificate (AES-GCM; key derived from the App Store Connect API key secret).\n"
        "Safe to delete: the pipeline will create a new certificate.\n")
    ident = ["-c", "user.name=ci", "-c", "user.email=ci@users.noreply.github.com"]
    steps = [["git", "init", "-q", "-b", SIGNING_BRANCH],
             ["git", *ident, "add", "-A"],
             ["git", *ident, "commit", "-qm", "Update CI signing certificate"],
             ["git", "push", "-qf", f"https://x-access-token:{token}@github.com/{repo}.git", SIGNING_BRANCH]]
    for cmd in steps:
        res = subprocess.run(cmd, cwd=d, capture_output=True, text=True)
        if res.returncode != 0:
            log(f"Saving CI certificate failed ({res.stderr.strip()[:200].replace(token, '***')})")
            return False
    log("Saved CI certificate for future builds")
    return True


def run(cmd, secret=False):
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0:
        shown = cmd[0] + " " + cmd[1] if secret else " ".join(cmd)
        die(f"command failed: {shown}\n{res.stdout}\n{res.stderr}")
    return res.stdout


def find_bundle(identifier):
    st, r = api("GET", f"/v1/bundleIds?filter[identifier]={identifier}&limit=200")
    require(st, r, "look up bundle ID")
    return next((b for b in r.get("data", []) if b["attributes"]["identifier"] == identifier), None)


def ensure_bundle(identifier, name, what):
    """An extension's bundle ID, registered on first use."""
    found = find_bundle(identifier)
    if found:
        return found
    st, r = api("POST", "/v1/bundleIds", {
        "data": {"type": "bundleIds", "attributes": {"identifier": identifier, "name": name, "platform": "IOS"}}})
    require(st, r, f"register the {what}'s bundle ID")
    log(f"Registered the {what}'s bundle ID")
    return r["data"]


def ensure_push(bundle_resource_id):
    """Push notifications switched on for the app's bundle ID (its profile then carries aps-environment)."""
    st, r = api("GET", f"/v1/bundleIds/{bundle_resource_id}/bundleIdCapabilities")
    require(st, r, "look up the app's capabilities")
    if any(c["attributes"].get("capabilityType") == "PUSH_NOTIFICATIONS" for c in r.get("data", [])):
        return
    st, r = api("POST", "/v1/bundleIdCapabilities", {
        "data": {"type": "bundleIdCapabilities",
                 "attributes": {"capabilityType": "PUSH_NOTIFICATIONS", "settings": []},
                 "relationships": {"bundleId": {"data": {"type": "bundleIds", "id": bundle_resource_id}}}}})
    require(st, r, "switch on push notifications for the app's bundle ID")
    log("Switched on push notifications for the app's bundle ID")


# Notifications that look like a message from someone, with their picture ("Communication Notifications").
# Apple's API can't switch this on (its list of capabilities doesn't have it), only the website can: so
# the build goes by whether the app's fresh profile has it (LOOK=yes/no, used by "Generate project").
COMMUNICATION = b"com.apple.developer.usernotifications.communication"
profile_text = {}


def make_profile(name, bundle_resource_id, cert_id):
    """Create an App Store profile for one bundle ID, install it, return its id."""
    st, r = api("POST", "/v1/profiles", {
        "data": {"type": "profiles",
                 "attributes": {"name": name, "profileType": "IOS_APP_STORE"},
                 "relationships": {
                     "bundleId": {"data": {"type": "bundleIds", "id": bundle_resource_id}},
                     "certificates": {"data": [{"type": "certificates", "id": cert_id}]}}}})
    require(st, r, f"create provisioning profile '{name}'")
    attrs = r["data"]["attributes"]
    content = profile_text[name] = base64.b64decode(attrs["profileContent"])
    for d in (Path.home() / "Library/MobileDevice/Provisioning Profiles",
              Path.home() / "Library/Developer/Xcode/UserData/Provisioning Profiles"):
        d.mkdir(parents=True, exist_ok=True)
        (d / f"{attrs['uuid']}.mobileprovision").write_bytes(content)
    return r["data"]["id"]


def setup_signing():
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
    from cryptography.hazmat.primitives.serialization import pkcs12
    from cryptography.x509.oid import NameOID

    # 1. bundle id resources (the extension's is registered on first use)
    bundle = find_bundle(BUNDLE_ID)
    if not bundle:
        die(f"Bundle ID {BUNDLE_ID} is not registered in the developer portal")
    ext_bundle = ensure_bundle(EXT_BUNDLE_ID, "SocialsDetox Share", "share extension")
    notify_bundle = ensure_bundle(NOTIFY_BUNDLE_ID, "SocialsDetox Notify", "notification extension")
    ensure_push(bundle["id"])

    # 2. distribution certificate: reuse the saved one, or create (and save) a new one
    cert_id, p12_bytes, p12_pw = None, None, None
    saved = load_saved_signing()
    if saved and saved.get("cert_id"):
        st, r = api("GET", f"/v1/certificates/{saved['cert_id']}")
        if st == 200:
            exp = r["data"]["attributes"].get("expirationDate") or ""
            try:
                expires = datetime.fromisoformat(exp.replace("Z", "+00:00"))
            except ValueError:
                expires = None
            if expires and expires > datetime.now(timezone.utc) + timedelta(days=14):
                cert_id = saved["cert_id"]
                p12_bytes = base64.b64decode(saved["p12"])
                p12_pw = saved["p12_pw"]
                log("Reusing saved CI certificate")
            else:
                log("Saved CI certificate expires soon; creating a new one")
        else:
            log("Saved CI certificate is no longer valid; creating a new one")

    if not cert_id:
        pkey = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        csr = (
            x509.CertificateSigningRequestBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "SocialsDetox CI")]))
            .sign(pkey, hashes.SHA256())
        )
        csr_pem = csr.public_bytes(serialization.Encoding.PEM).decode()
        st, r = api("POST", "/v1/certificates", {
            "data": {"type": "certificates",
                     "attributes": {"certificateType": "DISTRIBUTION", "csrContent": csr_pem}}})
        require(st, r, "create distribution certificate")
        cert_id = r["data"]["id"]
        new_cert = x509.load_der_x509_certificate(base64.b64decode(r["data"]["attributes"]["certificateContent"]))
        p12_pw = secrets.token_hex(16)
        enc = (
            serialization.PrivateFormat.PKCS12.encryption_builder()
            .kdf_rounds(50000)
            .key_cert_algorithm(pkcs12.PBES.PBESv1SHA1And3KeyTripleDESCBC)
            .hmac_hash(hashes.SHA1())
            .build(p12_pw.encode())
        )
        p12_bytes = pkcs12.serialize_key_and_certificates(b"ci", pkey, new_cert, None, enc)
        log("Created CI distribution certificate")
        if not save_signing({"cert_id": cert_id, "p12": base64.b64encode(p12_bytes).decode(), "p12_pw": p12_pw}):
            save_state(revoke_cert=cert_id)  # could not keep it: revoke after this build

    _, cert, _ = pkcs12.load_key_and_certificates(p12_bytes, p12_pw.encode())
    cn = cert.subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value
    m = re.match(r"^(.*?):\s*(.*?)\s*\(", cn)
    if m:
        mask(m.group(2))  # developer name
    mask(cn)

    # 3. keychain
    kc = TMP / "ci.keychain-db"
    kc_pw = secrets.token_hex(16)
    p12 = TMP / "ci.p12"
    p12.write_bytes(p12_bytes)
    run(["security", "create-keychain", "-p", kc_pw, str(kc)], secret=True)
    save_state(keychain=str(kc))
    run(["security", "set-keychain-settings", "-lut", "21600", str(kc)])
    run(["security", "unlock-keychain", "-p", kc_pw, str(kc)], secret=True)
    run(["security", "import", str(p12), "-P", p12_pw, "-A", "-t", "cert", "-f", "pkcs12", "-k", str(kc)], secret=True)
    try:
        wwdr = TMP / "wwdr.cer"
        urllib.request.urlretrieve("https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer", wwdr)
        subprocess.run(["security", "import", str(wwdr), "-k", str(kc)], capture_output=True)
    except Exception as e:  # noqa: BLE001
        log(f"(WWDR download skipped: {e})")
    run(["security", "set-key-partition-list", "-S", "apple-tool:,apple:,codesign:", "-s", "-k", kc_pw, str(kc)], secret=True)
    existing = [x.strip().strip('"') for x in
                subprocess.run(["security", "list-keychains", "-d", "user"], capture_output=True, text=True).stdout.split()]
    run(["security", "list-keychains", "-d", "user", "-s", str(kc), *[e for e in existing if e]])
    p12.unlink()
    ids = run(["security", "find-identity", "-v", "-p", "codesigning", str(kc)])
    n = len(re.findall(r"^\s*\d+\)", ids, re.M))
    log(f"Keychain ready, valid signing identities: {n}")
    if n == 0:
        die("Certificate imported but no valid signing identity found")

    # 4. App Store provisioning profiles (app + its two extensions)
    run_id = os.environ.get('GITHUB_RUN_ID', int(time.time()))
    name = f"SocialsDetox CI {run_id}"
    ext_name = f"SocialsDetox Share CI {run_id}"
    notify_name = f"SocialsDetox Notify CI {run_id}"
    save_state(profile_id=make_profile(name, bundle["id"], cert_id))
    save_state(ext_profile_id=make_profile(ext_name, ext_bundle["id"], cert_id))
    save_state(notify_profile_id=make_profile(notify_name, notify_bundle["id"], cert_id))
    log("Installed provisioning profiles")

    # 5. export options
    opts = {
        "method": "app-store-connect",
        "destination": "export",
        "signingStyle": "manual",
        "teamID": TEAM_ID,
        "signingCertificate": "Apple Distribution",
        "provisioningProfiles": {BUNDLE_ID: name, EXT_BUNDLE_ID: ext_name, NOTIFY_BUNDLE_ID: notify_name},
        "manageAppVersionAndBuildNumber": False,
        "uploadSymbols": True,
    }
    with (TMP / "ExportOptions.plist").open("wb") as f:
        plistlib.dump(opts, f)

    gh_env("PROFILE_NAME", name)
    gh_env("EXT_PROFILE_NAME", ext_name)
    gh_env("NOTIFY_PROFILE_NAME", notify_name)
    look = COMMUNICATION in profile_text[name]
    gh_env("LOOK", "yes" if look else "no")
    log("Communication notifications: " + ("on" if look else "off for this bundle ID (developer.apple.com, Identifiers)"))
    gh_env("KEYCHAIN_PATH", str(kc))


def ensure_testers(aid):
    st, r = api("GET", f"/v1/apps/{aid}/betaGroups?limit=50")
    if st != 200:
        log(f"Could not list tester groups: {errors(r)}")
        return
    internal = [g for g in r.get("data", []) if g["attributes"].get("isInternalGroup")]
    if internal:
        gid = internal[0]["id"]
        log("Internal tester group exists")
    else:
        st, r = api("POST", "/v1/betaGroups", {
            "data": {"type": "betaGroups",
                     "attributes": {"name": "Me", "isInternalGroup": True, "hasAccessToAllBuilds": True},
                     "relationships": {"app": {"data": {"type": "apps", "id": aid}}}}})
        if st not in (200, 201):
            log(f"Could not create tester group: {errors(r)}")
            return
        gid = r["data"]["id"]
        log("Created internal tester group 'Me'")

    st, r = api("GET", "/v1/users?limit=50")
    users = r.get("data", []) if st == 200 else []
    if not users:
        log(f"Could not list team users: {errors(r)}")
        return
    holder = next((u for u in users if "ACCOUNT_HOLDER" in u["attributes"].get("roles", [])), users[0])
    a = holder["attributes"]
    email, first, last = a.get("username", ""), a.get("firstName", ""), a.get("lastName", "")
    for v in (email, first, last):
        mask(v)

    st, r = api("GET", f"/v1/betaGroups/{gid}/betaTesters?limit=200")
    if st == 200 and any(t["attributes"].get("email", "").lower() == email.lower() for t in r.get("data", [])):
        log("Account holder is already a tester")
        return
    st, r = api("POST", "/v1/betaTesters", {
        "data": {"type": "betaTesters",
                 "attributes": {"email": email, "firstName": first, "lastName": last},
                 "relationships": {"betaGroups": {"data": [{"type": "betaGroups", "id": gid}]}}}})
    if st in (200, 201):
        log("Added account holder to tester group")
        return
    st2, r2 = api("GET", f"/v1/betaTesters?filter[email]={urllib.parse.quote(email)}&limit=1")
    if st2 == 200 and r2.get("data"):
        tid = r2["data"][0]["id"]
        st3, r3 = api("POST", f"/v1/betaGroups/{gid}/relationships/betaTesters",
                      {"data": [{"type": "betaTesters", "id": tid}]})
        log("Linked existing tester to group" if st3 in (200, 201, 204) else f"Could not link tester: {errors(r3)}")
    else:
        log(f"Could not add tester: {errors(r)}")


def finish():
    aid = app_id()
    build_no = os.environ.get("BUILD_NUMBER", "")
    try:
        ensure_testers(aid)
    except Exception as e:  # noqa: BLE001
        log(f"Tester setup error: {e}")
    state, deadline = None, time.time() + 35 * 60
    while time.time() < deadline:
        try:
            st, r = api("GET", f"/v1/builds?filter[app]={aid}&filter[version]={build_no}&limit=1")
        except OSError as e:  # a timeout or dropped connection (run 37): ask again on the next round
            log(f"Build {build_no}: no answer from App Store Connect ({e}), asking again")
            time.sleep(30)
            continue
        if st == 200 and r.get("data"):
            state = r["data"][0]["attributes"].get("processingState")
            log(f"Build {build_no}: {state}")
            if state in ("VALID", "FAILED", "INVALID"):
                break
        else:
            log(f"Build {build_no}: not visible yet")
        time.sleep(30)
    if state == "VALID":
        log(f"BUILD {build_no} IS READY IN TESTFLIGHT")
    else:
        die(f"Build {build_no} ended in state {state}")


def cleanup_signing():
    s = load_state()
    for key in ("profile_id", "ext_profile_id", "notify_profile_id"):
        if s.get(key):
            st, r = api("DELETE", f"/v1/profiles/{s[key]}")
            log("Deleted temporary profile" if st in (200, 204) else f"Profile delete failed: {errors(r)}")
    if s.get("revoke_cert"):
        st, r = api("DELETE", f"/v1/certificates/{s['revoke_cert']}")
        log("Revoked unsaved certificate" if st in (200, 204) else f"Certificate revoke failed: {errors(r)}")
    if s.get("keychain"):
        subprocess.run(["security", "delete-keychain", s["keychain"]], capture_output=True)


if __name__ == "__main__":
    cmds = {"write-key": write_key, "setup-signing": setup_signing,
            "finish": finish, "cleanup-signing": cleanup_signing}
    if len(sys.argv) != 2 or sys.argv[1] not in cmds:
        die(f"usage: asc.py {{{'|'.join(cmds)}}}")
    cmds[sys.argv[1]]()
