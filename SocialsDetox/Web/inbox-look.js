// Runs in Instagram's own page, signed in (MessageAlerts.swift, build 771): the latest chats, from the
// address Instagram's website reads its inbox from. The app needs them to know which chat a notification
// is about, whose picture goes on it, and what a message says that comes while you're in Instagram.
// The body of an async function; arguments: path, csrf. Nothing is marked as read by this.
const read = (name, key) => {
  try {
    const m = window.require(name);
    const value = m && (m[key] || (m.default && m.default[key]));
    return value ? String(value) : '';
  } catch (e) { return ''; }
};
const fromPage = (re) => {
  for (const s of document.scripts) {
    const found = s.src ? null : re.exec(s.textContent);
    if (found) return found[1];
  }
  return '';
};
const app = read('CurrentUserInitialData', 'APP_ID') || fromPage(/"APP_ID":"(\d+)"/) || '936619743392459';
const word = (v) => (v === null || v === undefined ? '' : String(v));
const sent = {
  media: 'Sent a photo or video', raven_media: 'Sent a photo or video', voice_media: 'Sent a voice message', animated_media: 'Sent a GIF or sticker',
  media_share: 'Shared a post', clip: 'Shared a reel', felix_share: 'Shared a video', story_share: 'Shared a story', xma_media_share: 'Shared a post',
  xma_clip: 'Shared a reel', xma_reel_share: 'Replied to your story', xma_story_share: 'Shared a story', like: '❤️', profile: 'Shared a profile',
  xma_profile: 'Shared a profile', location: 'Shared a location', video_call_event: 'Video call'
};
const says = (item) => {
  const inside = item.text || (item.reel_share && item.reel_share.text) || (item.link && item.link.text) || (item.story_share && item.story_share.text)
    || (item.action_log && item.action_log.description);
  return word(inside).slice(0, 600) || sent[item.item_type] || 'New message';
};
const stop = new AbortController();
const timer = setTimeout(() => stop.abort(), 12000);
const out = { http: 0, problem: '', threads: [] };
try {
  const response = await fetch(path, {
    credentials: 'include', signal: stop.signal,
    headers: { 'x-csrftoken': csrf, 'x-ig-app-id': app, 'x-requested-with': 'XMLHttpRequest' }
  });
  out.http = response.status;
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { out.problem = 'not data: ' + text.replace(/\s+/g, ' ').slice(0, 60); }
  const list = data && data.inbox && data.inbox.threads;
  if (data && !Array.isArray(list)) out.problem = 'no chats in it: ' + Object.keys(data).slice(0, 8).join(',') + ' ' + word(data.message).slice(0, 60);
  for (const thread of Array.isArray(list) ? list : []) {
    const people = (thread.users || []).map((u) => ({
      id: word(u.pk || u.pk_id || u.id), name: word(u.username), full: word(u.full_name), picture: word(u.profile_pic_url)
    }));
    // (long numbers come as text; a number too long for JavaScript would have lost its end)
    const ids = [thread.thread_v2_id, thread.thread_id].filter((id) => typeof id === 'string' || Number.isSafeInteger(id)).map(String).filter((id) => /^\d+$/.test(id));
    const item = (thread.items || [])[0] || thread.last_permanent_item || null;
    out.threads.push({
      ids: Array.from(new Set(ids)), title: word(thread.thread_title), group: !!thread.is_group || people.length > 1, people: people,
      last: item ? { user: word(item.user_id), mine: !!item.is_sent_by_viewer, text: says(item), at: Number(item.timestamp) / 1e6 || 0 } : null
    });
  }
} catch (e) {
  out.problem = word((e && e.name) || e);
} finally {
  clearTimeout(timer);
}
return JSON.stringify(out);
