// Runs in Instagram's own page, signed in (MessageAlerts.swift, build 741): asks Instagram to send this
// account's web notifications to `endpoint` (the relay), as its website does for a browser when you allow
// notifications there. The body of an async function; arguments: path, endpoint, p256dh, auth, csrf, mid,
// more (headers from the filters; an empty value takes one out).
const module = (name, key) => {
  try {
    const m = window.require(name);
    const value = m && (m[key] || (m.default && m.default[key]));
    return value ? String(value) : '';
  } catch (e) { return ''; }
};
let html = null;
const inPage = (re) => {
  if (html === null) html = Array.from(document.scripts, (s) => (s.src ? '' : s.textContent)).join('\n');
  const found = re.exec(html);
  return found ? found[1] : '';
};
const dtsg = module('DTSGInitialData', 'token') || module('DTSGInitData', 'token')
  || inPage(/"DTSGInit(?:ial)?Data",\[\],\{"token":"([^"]+)"/);
const app = module('CurrentUserInitialData', 'APP_ID') || inPage(/"APP_ID":"(\d+)"/) || '936619743392459';
const ajax = module('InstagramWebPushInfo', 'rollout_hash') || inPage(/"rollout_hash":"([^"]+)"/);
const lsd = module('LSD', 'token') || inPage(/"LSD",\[\],\{"token":"([^"]+)"/);
let claim = '';
try { claim = sessionStorage.getItem('www-claim-v2') || ''; } catch (e) {}

const form = new URLSearchParams();
form.set('device_token', endpoint);
form.set('device_type', 'web_vapid');
if (mid) form.set('mid', mid);
form.set('subscription_keys', JSON.stringify({ p256dh: p256dh, auth: auth }));
if (dtsg) {
  form.set('fb_dtsg', dtsg);
  form.set('jazoest', '2' + Array.from(dtsg).reduce((sum, c) => sum + c.charCodeAt(0), 0));
}
const headers = {
  'content-type': 'application/x-www-form-urlencoded',
  'x-csrftoken': csrf,
  'x-ig-app-id': app,
  'x-requested-with': 'XMLHttpRequest'
};
if (ajax) headers['x-instagram-ajax'] = ajax;
if (claim) headers['x-ig-www-claim'] = claim;
if (lsd) headers['x-fb-lsd'] = lsd;
if (mid) headers['x-mid'] = mid;
for (const [name, value] of Object.entries(more || {})) {
  if (value) headers[name.toLowerCase()] = String(value); else delete headers[name.toLowerCase()];
}

const had = 'token ' + (dtsg ? 'yes' : 'no') + ', ajax ' + (ajax ? 'yes' : 'no') + ', app ' + app;
const stop = new AbortController();
const timer = setTimeout(() => stop.abort(), 20000);
try {
  const response = await fetch(path, { method: 'POST', credentials: 'include', headers: headers, body: form.toString(), signal: stop.signal });
  const text = await response.text();
  let status = '';
  try { status = String(JSON.parse(text).status || ''); } catch (e) {}
  return JSON.stringify({ ok: response.ok && status === 'ok', http: response.status, status: status, text: status === 'ok' ? '' : text.slice(0, 160), had: had });
} catch (e) {
  return JSON.stringify({ ok: false, http: 0, status: '', text: String((e && e.name) || e), had: had });
} finally {
  clearTimeout(timer);
}
