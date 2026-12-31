// The relay between Instagram and Socials (a Cloudflare Worker).
//
// Instagram's website can send notifications to a browser: it posts each one, encrypted, to an address
// the browser gave it. Socials gives it this relay's address, with the phone's push token in it:
//
//   Instagram --POST /to/<token>--> relay --signed with the app's key--> Apple --> the phone
//   Instagram --> Mozilla's push service --> Listener (below) --signed--> Apple --> the phone
//
// The relay can't read a message: only the phone holds the key (made there, never sent anywhere but to
// Instagram in its public half). It keeps no messages, and logs only what Apple answered.
//
// Settings (set by ci/relay.py): APNS_KEY (the .p8, secret), APNS_KEY_ID (secret), TEAM_ID, TOPIC, LISTENER.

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
function notification({ encoding, encryption, cryptoKey, route }, bytes) {
  const aps = { alert: { title: "Instagram", body: "New notification" }, sound: "default", "mutable-content": 1 };
  if (!bytes.length) return JSON.stringify({ aps, w: { v: 1, r: route, x: "empty" } });
  const e = (encoding || "").trim().toLowerCase();
  const w = { v: 1, r: route, e, b: b64(bytes) };
  if (e === "aesgcm") {
    w.s = field(encryption, "salt");
    w.k = field(cryptoKey, "dh");
  }
  const full = JSON.stringify({ aps, w });
  return utf8(full).length <= MAX_APNS ? full : JSON.stringify({ aps, w: { v: 1, r: route, e, x: "too big", n: bytes.length } });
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

/** Has Apple deliver it, trying again when Apple is busy or finds the signature too old. */
async function deliver(env, token, payload, { ttl = 0, urgency = "", type = "alert" } = {}) {
  // how long Apple keeps trying while the phone is off or has no connection: a day at least
  const keep = Math.min(Math.max(parseInt(ttl, 10) || 0, 86400), 28 * 86400);
  const headers = {
    "apns-topic": env.TOPIC,
    "apns-push-type": type,
    "apns-priority": type === "background" || /^(very-)?low$/i.test(urgency) ? "5" : "10",
    "apns-expiration": String(Math.floor(Date.now() / 1000) + keep),
    "content-type": "application/json",
  };
  let result = { status: 0, reason: "" };
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      result = await send(env, token, payload, headers);
    } catch (error) {
      result = { status: 0, reason: String((error && error.name) || "error") };
    }
    if (result.reason === "ExpiredProviderToken") { cached = null; continue; }
    if (result.status !== 0 && result.status !== 429 && result.status < 500) break;
    await new Promise((done) => setTimeout(done, 300 * (attempt + 1)));
  }
  return result;
}

/** The phone's token is no longer good (Socials was deleted, or iOS gave it a new one). */
const gone = (result) => result.status === 410 || ["BadDeviceToken", "DeviceTokenNotForTopic", "Unregistered"].includes(result.reason);
const passing = (result) => result.status === 0 || result.status === 429 || result.status >= 500;

const answer = (status, body, headers = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });

const lookKey = async (key) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8("look " + key))), (b) => b.toString(16).padStart(2, "0")).join("");

export default {
  async fetch(request, env) {
    const { pathname: path, searchParams: query } = new URL(request.url);
    const ready = !!(env.APNS_KEY && env.APNS_KEY_ID && env.TEAM_ID && env.TOPIC);
    if (request.method === "GET" && path === "/") return answer(200, { relay: "socials", version: 2, ready });

    const listen = /^\/listen(?:\/([0-9a-f]{64,200}))?$/i.exec(path);
    if (listen) {
      if (!ready || !env.LISTENER) return answer(503, { error: "not set up" }, { "retry-after": "3600" });
      // without a token: how it's going altogether, for ci/relay_look.py only
      if (!listen[1] && request.headers.get("x-look") !== (await lookKey(env.APNS_KEY))) return answer(404, { error: "not found" });
      const key = (query.get("key") || "").replace(/[^\w-]/g, "").slice(0, 100);
      return env.LISTENER.get(env.LISTENER.idFromName("one")).fetch(`https://listener/${(listen[1] || "").toLowerCase()}?key=${key}`, { method: request.method });
    }

    const match = /^\/to\/([0-9a-f]{64,200})$/i.exec(path);
    if (!match) return answer(404, { error: "not found" });
    if (request.method !== "POST") return answer(405, { error: "POST only" }, { allow: "POST" });
    if (!ready) return answer(503, { error: "not set up" }, { "retry-after": "3600" });

    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > MAX_BODY) return answer(413, { error: "too big" });
    const get = (name) => request.headers.get(name) || "";
    // which sign-up the address was given out for (MessageAlerts.swift), so it can be told which one works
    const sign = (query.get("d") || "").replace(/[^a-z0-9-]/g, "").slice(0, 16);
    const payload = notification({ encoding: get("content-encoding"), encryption: get("encryption"), cryptoKey: get("crypto-key"), route: "direct" + (sign ? "-" + sign : "") }, bytes);
    const result = await deliver(env, match[1].toLowerCase(), payload, { ttl: get("ttl"), urgency: get("urgency") });
    console.log(`direct, apple: ${result.status} ${result.reason} (${bytes.length} bytes)`);

    const seen = { apple: result.status, reason: result.reason };
    if (result.status === 200) return answer(201, seen);
    if (gone(result)) return answer(410, seen);   // Instagram may forget this address (what 410 means to it)
    return answer(passing(result) ? 503 : 502, seen, { "retry-after": "60" });
  },
};

// ---------------------------------------------------------------------------------------------------
// The other way in: an address at Mozilla's push service, the one Firefox uses. Instagram said ok to the
// relay's own address and then never sent anything there (Dec 31, 2026); at Mozilla's it's known to send.
// Mozilla passes notifications on over a connection that Firefox keeps open; this keeps it open instead,
// and hands what comes to Apple like the rest. POST /listen/<token> -> {"endpoint": "https://updates.push…"}
// (the same one each time, unless Mozilla gives a new one), GET -> how it's going. ?key=<Instagram's public
// key> makes an address that only Instagram can send to, as a browser does.

const PING = 59 * 1000;         // a silent connection is cut after about 2 minutes; Mozilla wants a minute between pings
const LOOK = 30 * 1000;         // how often it's checked that the connection is there
const MOST = 3;                 // phones listened for at the same time

export class Listener {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.born = Date.now();
    this.lines = new Map();     // token -> { ws, alive, pinged, ready, done, failed }
  }

  async fetch(request) {
    const url = new URL(request.url), token = url.pathname.slice(1), key = url.searchParams.get("key") || "";
    if (!token) {
      const all = [...(await this.state.storage.list({ prefix: "t:" })).entries()];
      return answer(200, { phones: all.map(([name, e]) => ({ listening: !!this.lines.get(name.slice(2))?.alive, address: !!e.endpoint, received: e.received, drops: e.drops || 0, ends: e.ends || [], up: this.lines.has(name.slice(2)) ? Math.round((Date.now() - this.lines.get(name.slice(2)).since) / 1000) : 0, object: Math.round((Date.now() - this.born) / 1000), age: Math.round((Date.now() - e.since) / 60000) })) });
    }
    let entry = await this.state.storage.get("t:" + token);
    if (request.method === "GET") {
      const line = this.lines.get(token);
      return answer(200, { listening: !!(line && line.alive), address: !!(entry && entry.endpoint), received: (entry && entry.received) || 0, last: (entry && entry.last) || "", drops: (entry && entry.drops) || 0 });
    }
    if (request.method !== "POST") return answer(405, { error: "GET or POST" });
    if (!entry) {
      // only for a phone that has Socials: Apple knows its token (a silent notification, which shows nothing)
      const result = await deliver(this.env, token, JSON.stringify({ aps: { "content-available": 1 } }), { type: "background" });
      if (result.status !== 200) return answer(gone(result) ? 410 : 503, { apple: result.status, reason: result.reason });
      entry = { uaid: "", channel: crypto.randomUUID(), endpoint: "", key, since: Date.now(), received: 0 };
      await this.state.storage.put("t:" + token, entry);
      const all = [...(await this.state.storage.list({ prefix: "t:" })).entries()].sort((a, b) => b[1].since - a[1].since);
      for (const [name] of all.slice(MOST)) await this.forget(name.slice(2));
    } else if (key && key !== entry.key) {   // another sender's key: a new address, on a new connection
      await this.state.storage.put("t:" + token, { ...entry, key, uaid: "", channel: crypto.randomUUID(), endpoint: "" });
      const line = this.lines.get(token);
      this.lines.delete(token);
      if (line) { line.alive = false; try { line.ws.close(); } catch {} }
    }
    await this.state.storage.setAlarm(Date.now() + LOOK);
    try {
      await this.connect(token);
    } catch (error) {
      return answer(503, { error: "Mozilla: " + String((error && error.message) || error) }, { "retry-after": "60" });
    }
    entry = await this.state.storage.get("t:" + token);
    return entry && entry.endpoint ? answer(200, { endpoint: entry.endpoint }) : answer(503, { error: "no address yet" });
  }

  async alarm() {
    const all = await this.state.storage.list({ prefix: "t:" });
    if (!all.size) return;
    await this.state.storage.setAlarm(Date.now() + LOOK);
    for (const key of all.keys()) {
      const token = key.slice(2);
      try {
        const line = await this.connect(token);
        if (Date.now() - line.pinged > PING) { line.pinged = Date.now(); line.ws.send("{}"); }
      } catch (error) {
        console.log("mozilla: " + String((error && error.message) || error));
      }
    }
  }

  async connect(token) {
    const old = this.lines.get(token);
    if (old && old.alive) { await old.ready; return old; }
    const line = { ws: null, alive: true, pinged: Date.now(), since: Date.now() };
    line.ready = new Promise((done, failed) => { line.done = done; line.failed = failed; });
    line.ready.catch(() => {});
    this.lines.set(token, line);
    const end = async (why) => {
      if (!line.alive) return;
      line.alive = false;
      if (this.lines.get(token) === line) this.lines.delete(token);
      line.failed(new Error(why));
      try { line.ws && line.ws.close(); } catch {}
      // one that worked is made again at once
      if (Date.now() - line.since > 10000) await this.state.storage.setAlarm(Date.now() + 500);
      const entry = await this.state.storage.get("t:" + token);
      const ends = [...((entry && entry.ends) || []), `${why} after ${Math.round((Date.now() - line.since) / 1000)} s`].slice(-8);
      if (entry) await this.state.storage.put("t:" + token, { ...entry, drops: (entry.drops || 0) + 1, ends });
    };
    const timer = setTimeout(() => end("no answer"), 12000);
    line.ready.then(() => clearTimeout(timer), () => clearTimeout(timer));
    try {
      const response = await fetch(this.env.MOZILLA || "https://push.services.mozilla.com/", {
        headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "push-notification" } });
      line.ws = response.webSocket;
      if (!line.ws) throw new Error("HTTP " + response.status);
      line.ws.accept();
      line.ws.addEventListener("message", (event) => this.heard(token, line, event.data).catch((error) => end(String(error && error.message))));
      line.ws.addEventListener("close", (event) => end("closed " + event.code));
      line.ws.addEventListener("error", () => end("connection lost"));
      const entry = await this.state.storage.get("t:" + token);
      line.ws.send(JSON.stringify({ messageType: "hello", use_webpush: true, uaid: (entry && entry.uaid) || "", broadcasts: {} }));
    } catch (error) {
      await end(String((error && error.message) || error));
    }
    await line.ready;
    return line;
  }

  async heard(token, line, data) {
    const said = JSON.parse(data);
    const key = "t:" + token;
    const entry = await this.state.storage.get(key);
    if (!entry) return line.ws.close();
    if (said.messageType === "hello") {
      if (said.status !== 200) throw new Error("hello " + said.status);
      if (said.uaid !== entry.uaid) {   // the first time, or Mozilla has forgotten us: a new address
        entry.uaid = said.uaid;
        entry.endpoint = "";
        await this.state.storage.put(key, entry);
      }
      if (entry.endpoint) line.done();
      else line.ws.send(JSON.stringify({ messageType: "register", channelID: entry.channel, ...(entry.key ? { key: entry.key } : {}) }));
    } else if (said.messageType === "register") {
      if (said.status !== 200 || !said.pushEndpoint) throw new Error("register " + said.status);
      await this.state.storage.put(key, { ...entry, endpoint: said.pushEndpoint });
      line.done();
    } else if (said.messageType === "notification") {
      const h = said.headers || {};
      const bytes = said.data ? Uint8Array.from(atob(said.data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) : new Uint8Array();
      const payload = notification({ encoding: h.encoding || h.content_encoding, encryption: h.encryption, cryptoKey: h.crypto_key, route: "mozilla" }, bytes);
      const result = await deliver(this.env, token, payload, { ttl: said.ttl });
      console.log(`mozilla, apple: ${result.status} ${result.reason} (${bytes.length} bytes)`);
      if (gone(result)) return this.forget(token);
      if (passing(result)) return;      // not acknowledged: Mozilla sends it again on the next connection
      line.ws.send(JSON.stringify({ messageType: "ack", updates: [{ channelID: said.channelID, version: said.version, code: 100 }] }));
      const now = await this.state.storage.get(key);
      if (now) await this.state.storage.put(key, { ...now, received: (now.received || 0) + 1, last: new Date().toISOString() });
    }
  }

  async forget(token) {
    const entry = await this.state.storage.get("t:" + token);
    await this.state.storage.delete("t:" + token);
    const line = this.lines.get(token);
    this.lines.delete(token);
    if (!line) return;
    line.alive = false;
    try {
      if (entry) line.ws.send(JSON.stringify({ messageType: "unregister", channelID: entry.channel, code: 200 }));
      line.ws.close();
    } catch {}
  }
}
