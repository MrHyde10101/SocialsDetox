// The relay between Instagram and Socials (a Cloudflare Worker).
//
// Instagram's website can send notifications to a browser: it posts each one, encrypted, to an address
// the browser gave it. Socials gives it this relay's address, with the phone's push token in it:
//
//   Instagram --POST /to/<token>--> relay --signed with the app's key--> Apple --> the phone
//
// The relay can't read a message: only the phone holds the key (made there, never sent anywhere but to
// Instagram in its public half). It keeps nothing, and logs only what Apple answered.
//
// Settings (set by ci/relay.py): APNS_KEY (the .p8, secret), APNS_KEY_ID (secret), TEAM_ID, TOPIC.

const MAX_BODY = 8192;          // web push allows 4096 bytes; a little room
const MAX_APNS = 4096;          // Apple's limit for one notification
const JWT_AGE = 45 * 60 * 1000; // Apple wants a new one at least every hour, at most every 20 minutes

let cached = null;              // { key, jwt, at }

const b64 = (bytes) => {
  let s = "";
  for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode(...bytes.subarray(i, i + 4096));
  return btoa(s);
};
const b64url = (bytes) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const utf8 = (s) => new TextEncoder().encode(s);

async function providerToken(env) {
  const keyId = (env.APNS_KEY_ID || "").trim();
  if (cached && cached.key === keyId && Date.now() - cached.at < JWT_AGE) return cached.jwt;
  const body = (env.APNS_KEY || "").replace(/-----[^-]*-----/g, "").replace(/[^A-Za-z0-9+/=]/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64url(utf8(JSON.stringify({ alg: "ES256", kid: keyId })));
  const claims = b64url(utf8(JSON.stringify({ iss: env.TEAM_ID, iat: Math.floor(Date.now() / 1000) })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, utf8(`${head}.${claims}`));
  cached = { key: keyId, jwt: `${head}.${claims}.${b64url(new Uint8Array(sig))}`, at: Date.now() };
  return cached.jwt;
}

/** One value out of a header like `dh=AAA;p256ecdsa=BBB` or `salt=CCC`. */
function field(header, name) {
  for (const part of (header || "").split(/[;,]/)) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim().toLowerCase() === name) return part.slice(at + 1).trim().replace(/^"|"$/g, "");
  }
  return "";
}

/** What Apple gets: a plain text for if the phone can't read the message, and the message as it came. */
function notification(request, bytes) {
  const aps = { alert: { title: "Instagram", body: "New notification" }, sound: "default", "mutable-content": 1 };
  const encoding = (request.headers.get("content-encoding") || "").trim().toLowerCase();
  if (!bytes.length) return JSON.stringify({ aps, w: { v: 1, x: "empty" } });
  const w = { v: 1, e: encoding, b: b64(bytes) };
  if (encoding === "aesgcm") {
    w.s = field(request.headers.get("encryption"), "salt");
    w.k = field(request.headers.get("crypto-key"), "dh");
  }
  const full = JSON.stringify({ aps, w });
  return utf8(full).length <= MAX_APNS ? full : JSON.stringify({ aps, w: { v: 1, e: encoding, x: "too big", n: bytes.length } });
}

async function send(env, token, payload, headers) {
  const host = env.APNS_HOST || "https://api.push.apple.com";
  const response = await fetch(`${host}/3/device/${token}`, {
    method: "POST",
    headers: { ...headers, authorization: `bearer ${await providerToken(env)}` },
    body: payload,
  });
  let reason = "";
  if (response.status !== 200) reason = (await response.json().catch(() => ({}))).reason || "";
  return { status: response.status, reason };
}

const answer = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    const ready = !!(env.APNS_KEY && env.APNS_KEY_ID && env.TEAM_ID && env.TOPIC);
    if (request.method === "GET" && path === "/") return answer(200, { relay: "socials", version: 1, ready });

    const match = /^\/to\/([0-9a-f]{64,200})$/i.exec(path);
    if (!match) return answer(404, { error: "not found" });
    if (request.method !== "POST") return answer(405, { error: "POST only" }, { allow: "POST" });
    if (!ready) return answer(503, { error: "not set up" }, { "retry-after": "3600" });

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > MAX_BODY) return answer(413, { error: "too big" });

    // how long Apple keeps trying while the phone is off or has no connection: a day at least
    const ttl = Math.min(Math.max(parseInt(request.headers.get("ttl") || "0", 10) || 0, 86400), 28 * 86400);
    const urgency = (request.headers.get("urgency") || "").toLowerCase();
    const headers = {
      "apns-topic": env.TOPIC,
      "apns-push-type": "alert",
      "apns-priority": urgency === "low" || urgency === "very-low" ? "5" : "10",
      "apns-expiration": String(Math.floor(Date.now() / 1000) + ttl),
      "content-type": "application/json",
    };
    const payload = notification(request, bytes);

    let result = { status: 0, reason: "" };
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        result = await send(env, match[1].toLowerCase(), payload, headers);
      } catch (error) {
        result = { status: 0, reason: String((error && error.name) || "error") };
      }
      if (result.reason === "ExpiredProviderToken") { cached = null; continue; }
      if (result.status !== 0 && result.status !== 429 && result.status < 500) break;
      await new Promise((done) => setTimeout(done, 300 * (attempt + 1)));
    }
    console.log(`apple: ${result.status} ${result.reason} (${bytes.length} bytes)`);

    const seen = { apple: result.status, reason: result.reason };
    if (result.status === 200) return answer(201, seen);
    // the phone's token is no longer good: Instagram may forget this address (what 410 means to it)
    if (result.status === 410 || ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"].includes(result.reason)) return answer(410, seen);
    return answer(result.status === 0 || result.status === 429 || result.status >= 500 ? 503 : 502, seen, { "retry-after": "60" });
  },
};
