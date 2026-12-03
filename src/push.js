// Web Push to the phone page. The desktop app keeps a VAPID key pair and the phones'
// push subscriptions in push.json (data dir), and sends each push straight to the browser's
// push service (Google, Apple or Mozilla). The payload is encrypted for the phone, so the
// push service can't read it. The phone page's service worker (src/remote/sw.js) shows it.
const fs = require('fs');
const path = require('path');
const webpush = require('web-push');

const MAX_SUBS = 10;
const TTL_SECONDS = 60 * 60; // an old alert is no use: drop it after one hour
const SUBJECT = 'https://leandrocoder.github.io/mini-office/';

// Only the fields a push needs, and only https endpoints.
function cleanSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const endpoint = String(sub.endpoint || '');
  const p256dh = String(sub.keys?.p256dh || '');
  const auth = String(sub.keys?.auth || '');
  if (!/^https:\/\/[^\s]{1,2000}$/.test(endpoint)) return null;
  if (!/^[\w-]{20,200}$/.test(p256dh) || !/^[\w-]{8,100}$/.test(auth)) return null;
  return { endpoint, keys: { p256dh, auth } };
}

// send(subscription, payload, options) defaults to web-push; tests pass their own.
// subject: a contact URL for the push services (VAPID asks for one).
function createPush({ file, subject = SUBJECT, send = webpush.sendNotification } = {}) {
  let data = null; // { vapid: { publicKey, privateKey }, subs: [{ endpoint, keys, at }] }

  function save() {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(data, null, 2), { mode: 0o600 });
  }

  function load() {
    if (data) return data;
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8')) || {};
    } catch {}
    const vapid = saved.vapid?.publicKey && saved.vapid?.privateKey ? saved.vapid : webpush.generateVAPIDKeys();
    data = { vapid, subs: Array.isArray(saved.subs) ? saved.subs.filter((s) => cleanSubscription(s)) : [] };
    if (vapid !== saved.vapid) save();
    return data;
  }

  const publicKey = () => load().vapid.publicKey;
  const has = (endpoint) => load().subs.some((s) => s.endpoint === endpoint);
  const count = () => load().subs.length;

  function subscribe(sub) {
    const clean = cleanSubscription(sub);
    if (!clean) return false;
    const d = load();
    d.subs = [{ ...clean, at: new Date().toISOString() }, ...d.subs.filter((s) => s.endpoint !== clean.endpoint)].slice(0, MAX_SUBS);
    save();
    return true;
  }

  function unsubscribe(endpoint) {
    const d = load();
    const before = d.subs.length;
    d.subs = d.subs.filter((s) => s.endpoint !== endpoint);
    if (d.subs.length !== before) save();
    return d.subs.length !== before;
  }

  // The phone access was revoked: its subscriptions go too.
  function clear() {
    const d = load();
    if (!d.subs.length) return;
    d.subs = [];
    save();
  }

  // payload: { title, body, agentId, tag }. only: send to this endpoint alone (test button).
  // Resolves to the number of phones that took it. A subscription the push service says is
  // gone (404/410) is removed.
  async function notify(payload, { only } = {}) {
    const d = load();
    const targets = only ? d.subs.filter((s) => s.endpoint === only) : d.subs;
    if (!targets.length) return 0;
    const body = JSON.stringify({
      title: String(payload.title || '').slice(0, 80),
      body: String(payload.body || '').slice(0, 300),
      agentId: payload.agentId ? String(payload.agentId) : null,
      tag: payload.tag ? String(payload.tag).slice(0, 80) : null,
    });
    const options = {
      TTL: TTL_SECONDS,
      urgency: 'high',
      vapidDetails: { subject, publicKey: d.vapid.publicKey, privateKey: d.vapid.privateKey },
    };
    const results = await Promise.all(
      targets.map((s) =>
        Promise.resolve()
          .then(() => send({ endpoint: s.endpoint, keys: s.keys }, body, options))
          .then(
            () => true,
            (err) => {
              if (err?.statusCode === 404 || err?.statusCode === 410) unsubscribe(s.endpoint);
              else console.warn('[push] send failed', err?.statusCode || '', err?.message || err);
              return false;
            },
          ),
      ),
    );
    return results.filter(Boolean).length;
  }

  return { publicKey, has, count, subscribe, unsubscribe, clear, notify };
}

module.exports = { createPush, cleanSubscription };
