// The relay between Instagram and Socials (a Cloudflare Worker), for one phone.
//
// Instagram's website can send notifications to a browser, at an address the browser gives it. The relay
// has such an address at Mozilla's push service, as Firefox does, and keeps Firefox's connection to it:
//
//   Instagram --> Mozilla's push service --> relay --signed with the app's key--> Apple --> the phone
//
// It knows and keeps as little as it can:
//  - a message is encrypted for the phone, by Instagram; the relay never gets the phone's keys, can't read
//    it and doesn't keep it. Apple gets every one at the same size, with a text that doesn't say from where
//    (one too long for Apple goes in two halves, which the phone puts together);
//  - kept: the phone's token at Apple, and the id, channel and address at Mozilla (and whose messages are
//    let in there: Instagram's public key). No counts, no times, no log;
//  - it answers only Socials (`x-socials`, a word made from the Apple key: ci/relay.py puts it in the app
//    when it's built); to anyone else there's nothing here. The token is never part of an address.
//
//   POST /phone {"token", "key"}  -> {"endpoint"}: the address for Instagram. Takes the place of any other phone
//   GET /phone                    -> whether it's connected
//   DELETE /phone                 -> forgets everything, also at Mozilla
//
// Settings (set by ci/relay.py): APNS_KEY (the .p8, secret), APNS_KEY_ID (secret), TEAM_ID, TOPIC, LISTENER.

const MAX_APNS = 4096;          // Apple's limit for one notification
const SIZE = 4000;              // what each one is filled up to
const KEEP = 24 * 60 * 60;      // how long Apple may try, with the phone off or offline (seconds)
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

/**
 * What Apple gets: a text for if the phone can't read the message, the message as it came, and filling.
 * A long one (Instagram's may be 4096 bytes, of which 2874 fit) goes in two: first its end (`n` 2), without a
 * sound, then its beginning (`n` 1), as long as it can be. Both have the same `id`, by which iOS shows the
 * second in place of the first; the phone has put them together by then (Shared/PushCrypto.swift, PushHalf).
 */
async function notifications({ encoding, encryption, cryptoKey }, bytes) {
  const e = (encoding || "").trim().toLowerCase();
  const bare = (w, quiet) => ({
    aps: { alert: { title: "Socials", body: "New notification" }, ...(quiet ? { "interruption-level": "passive" } : { sound: "default" }), "mutable-content": 1 },
    w: { v: 1, ...w }, p: "",
  });
  const length = (all) => utf8(JSON.stringify(all)).length;
  const pack = (w, quiet = false) => {
    const all = bare(w, quiet);
    all.p = "0".repeat(Math.max(0, SIZE - length(all)));
    return JSON.stringify(all);
  };
  if (!bytes.length) return { payloads: [pack({ x: "empty" })] };
  const head = { e, ...(e === "aesgcm" ? { s: field(encryption, "salt"), k: field(cryptoKey, "dh") } : {}) }, b = b64(bytes);
  const one = pack({ ...head, b });
  if (utf8(one).length <= MAX_APNS) return { payloads: [one] };
  // the same id if Mozilla sends the message once more
  const id = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).subarray(0, 8), (x) => x.toString(16).padStart(2, "0")).join("");
  const half = (n, b) => [{ ...head, id, n, b }, n === 2];
  const cut = Math.floor((SIZE - length(bare(...half(1, "")))) / 4) * 4;   // (four characters are three whole bytes)
  const two = [half(2, b.slice(cut)), half(1, b.slice(0, cut))].map((w) => pack(...w));
  return two.every((p) => utf8(p).length <= MAX_APNS) ? { payloads: two, id } : { payloads: [pack({ x: "too big" })] };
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

/** Has Apple deliver it, trying again when Apple is busy or finds the signature too old. `id`: see notifications. */
async function deliver(env, token, payload, { silent = false, id = "" } = {}) {
  const headers = {
    "apns-topic": env.TOPIC,
    "apns-push-type": silent ? "background" : "alert",
    "apns-priority": silent ? "5" : "10",
    "apns-expiration": String(Math.floor(Date.now() / 1000) + KEEP),
    "content-type": "application/json",
    ...(id ? { "apns-collapse-id": id } : {}),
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

const answer = (status, body) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** The word only Socials knows (the same as ci/relay.py's app_key). */
const word = async (env) =>
  Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", utf8("socials app " + env.APNS_KEY))), (b) => b.toString(16).padStart(2, "0")).join("");

async function known(request, env) {
  const said = request.headers.get("x-socials") || "", right = await word(env);
  let off = said.length ^ right.length;
  for (let i = 0; i < right.length; i++) off |= right.charCodeAt(i) ^ (said.charCodeAt(i) || 0);
  return off === 0;
}

export default {
  async fetch(request, env) {
    const ready = env.APNS_KEY && env.APNS_KEY_ID && env.TEAM_ID && env.TOPIC && env.LISTENER;
    if (!ready || new URL(request.url).pathname !== "/phone" || !(await known(request, env))) return new Response(null, { status: 404 });
    return env.LISTENER.get(env.LISTENER.idFromName("one")).fetch(request);
  },
};

const PING = 59 * 1000;         // a silent connection is cut after about 2 minutes; Mozilla wants a minute between pings
const LOOK = 30 * 1000;         // how often it's checked that the connection is there

export class Listener {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.line = null;           // the connection: { ws, alive, pinged, since, ready, done, failed }
    this.ended = "";            // why the last one ended (in memory only)
    state.blockConcurrencyWhile(() => this.tidy());
  }

  /** Up to version 2 there was an entry for each phone, with counts and times: the latest stays, without them. */
  async tidy() {
    const old = [...(await this.state.storage.list({ prefix: "t:" })).entries()].sort((a, b) => (b[1].since || 0) - (a[1].since || 0));
    if (!old.length) return;
    const [name, last] = old[0];
    if (!(await this.state.storage.get("phone"))) await this.keep({ token: name.slice(2), uaid: last.uaid, channel: last.channel, endpoint: last.endpoint, key: last.key || "" });
    await this.state.storage.delete(old.map(([key]) => key));
    for (const [, entry] of old.slice(1)) this.state.waitUntil(this.letGo(entry));
  }

  phone() { return this.state.storage.get("phone"); }

  keep({ token, uaid, channel, endpoint, key }) { return this.state.storage.put("phone", { token, uaid, channel, endpoint, key }); }

  async fetch(request) {
    if (request.method === "GET") {
      const phone = await this.phone(), line = this.line;
      return answer(200, { listening: !!(line && line.alive), address: !!(phone && phone.endpoint), seconds: line ? Math.round((Date.now() - line.since) / 1000) : 0, before: this.ended });
    }
    if (request.method === "DELETE") {
      await this.forget();
      return answer(200, { gone: true });
    }
    if (request.method !== "POST") return answer(405, { error: "GET, POST or DELETE" });
    const said = await request.json().catch(() => ({}));
    const token = /^[0-9a-f]{64,200}$/i.test(said.token || "") ? said.token.toLowerCase() : "";
    const key = /^[\w-]{0,100}$/.test(said.key || "") ? said.key || "" : "";
    if (!token) return answer(400, { error: "no token" });
    let phone = await this.phone();
    if (!phone || phone.token !== token || phone.key !== key) {
      if (!phone || phone.token !== token) {
        // a phone that has Socials: Apple knows its token (a silent notification, which shows nothing)
        const result = await deliver(this.env, token, JSON.stringify({ aps: { "content-available": 1 } }), { silent: true });
        if (result.status !== 200) return answer(gone(result) ? 410 : 503, { apple: result.status, reason: result.reason });
      }
      await this.forget();
      await this.keep({ token, uaid: "", channel: crypto.randomUUID(), endpoint: "", key });
    }
    await this.state.storage.setAlarm(Date.now() + LOOK);
    try {
      await this.connect();
    } catch (error) {
      return answer(503, { error: "Mozilla: " + String((error && error.message) || error) });
    }
    phone = await this.phone();
    return phone && phone.endpoint ? answer(200, { endpoint: phone.endpoint }) : answer(503, { error: "no address yet" });
  }

  async alarm() {
    if (!(await this.phone())) return;
    await this.state.storage.setAlarm(Date.now() + LOOK);
    try {
      const line = await this.connect();
      if (Date.now() - line.pinged > PING) { line.pinged = Date.now(); line.ws.send("{}"); }
    } catch { /* tried again at the next look */ }
  }

  async open() {
    const response = await fetch(this.env.MOZILLA || "https://push.services.mozilla.com/", {
      headers: { Upgrade: "websocket", "Sec-WebSocket-Protocol": "push-notification" } });
    if (!response.webSocket) throw new Error("HTTP " + response.status);
    response.webSocket.accept();
    return response.webSocket;
  }

  async connect() {
    const old = this.line;
    if (old && old.alive) { await old.ready; return old; }
    const line = { ws: null, alive: true, pinged: Date.now(), since: Date.now() };
    line.ready = new Promise((done, failed) => { line.done = done; line.failed = failed; });
    line.ready.catch(() => {});
    this.line = line;
    const end = async (why) => {
      if (!line.alive) return;
      line.alive = false;
      if (this.line === line) this.line = null;
      this.ended = why;
      line.failed(new Error(why));
      try { line.ws && line.ws.close(); } catch {}
      // one that worked is made again at once
      if (Date.now() - line.since > 10000) await this.state.storage.setAlarm(Date.now() + 500);
    };
    const timer = setTimeout(() => end("no answer"), 12000);
    line.ready.then(() => clearTimeout(timer), () => clearTimeout(timer));
    try {
      line.ws = await this.open();
      line.ws.addEventListener("message", (event) => this.heard(line, event.data).catch((error) => end(String(error && error.message))));
      line.ws.addEventListener("close", (event) => end("closed " + event.code));
      line.ws.addEventListener("error", () => end("connection lost"));
      const phone = await this.phone();
      line.ws.send(JSON.stringify({ messageType: "hello", use_webpush: true, uaid: (phone && phone.uaid) || "", broadcasts: {} }));
    } catch (error) {
      await end(String((error && error.message) || error));
    }
    await line.ready;
    return line;
  }

  async heard(line, data) {
    const said = JSON.parse(data);
    const phone = await this.phone();
    if (!phone || this.line !== line) return line.ws.close();
    if (said.messageType === "hello") {
      if (said.status !== 200) throw new Error("hello " + said.status);
      if (said.uaid !== phone.uaid) {   // the first time, or Mozilla has forgotten us: a new address
        phone.uaid = said.uaid;
        phone.endpoint = "";
        await this.keep(phone);
      }
      if (phone.endpoint) line.done();
      else line.ws.send(JSON.stringify({ messageType: "register", channelID: phone.channel, ...(phone.key ? { key: phone.key } : {}) }));
    } else if (said.messageType === "register") {
      if (said.status !== 200 || !said.pushEndpoint) throw new Error("register " + said.status);
      await this.keep({ ...phone, endpoint: said.pushEndpoint });
      line.done();
    } else if (said.messageType === "notification") {
      const h = said.headers || {};
      const bytes = said.data ? Uint8Array.from(atob(said.data.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) : new Uint8Array();
      const { payloads, id } = await notifications({ encoding: h.encoding || h.content_encoding, encryption: h.encryption, cryptoKey: h.crypto_key }, bytes);
      for (const payload of payloads) {
        const result = await deliver(this.env, phone.token, payload, { id });
        if (gone(result)) return this.forget();
        if (passing(result)) return;    // not acknowledged: Mozilla sends it again on the next connection
      }
      line.ws.send(JSON.stringify({ messageType: "ack", updates: [{ channelID: said.channelID, version: said.version, code: 100 }] }));
    }
  }

  async forget() {
    const phone = await this.phone(), line = this.line;
    await this.state.storage.delete("phone");
    this.line = null;
    if (line) { line.alive = false; line.failed(new Error("replaced")); try { line.ws.close(); } catch {} }
    if (phone) await this.letGo(phone);
  }

  /** Tells Mozilla an address isn't used any more: Instagram is then told so too, the next time it sends. */
  async letGo({ uaid, channel }) {
    if (!uaid || !channel) return;
    try {
      const ws = await this.open();
      await new Promise((done) => {
        const timer = setTimeout(done, 8000);
        const finish = () => { clearTimeout(timer); done(); };
        ws.addEventListener("close", finish);
        ws.addEventListener("message", (event) => {
          const said = JSON.parse(event.data);
          if (said.messageType === "hello") {
            if (said.uaid !== uaid) return finish();
            ws.send(JSON.stringify({ messageType: "unregister", channelID: channel, code: 200 }));
          } else if (said.messageType === "unregister") finish();
        });
        ws.send(JSON.stringify({ messageType: "hello", use_webpush: true, uaid, broadcasts: {} }));
      });
      ws.close();
    } catch { /* it isn't used any more in any case, and ends by itself */ }
  }
}
