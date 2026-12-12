// Service worker da página do celular. Busca sempre a versão nova na rede (sem o cache
// de 10 min do GitHub Pages) e só usa a cópia guardada quando está sem internet.
// Também é o que o Chrome do Android pede para instalar a página como app.
const CACHE = 'mini-office-v1';

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (ev) => {
  const req = ev.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  ev.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || Response.error())),
  );
});

// ---------- Notifications (Web Push from the desktop app, see push.js of the Remote extension) ----------

self.addEventListener('push', (ev) => {
  let data = {};
  try {
    data = ev.data ? ev.data.json() : {};
  } catch {}
  const title = data.title || 'Mini Office';
  ev.waitUntil(
    self.registration.showNotification(title, {
      body: data.body || '',
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      tag: data.tag || undefined,
      renotify: !!data.tag,
      data: { agentId: data.agentId || null },
    }),
  );
});

// Tap on the notification: open the page (or bring it to the front) on that agent.
self.addEventListener('notificationclick', (ev) => {
  ev.notification.close();
  const agentId = ev.notification.data?.agentId || null;
  ev.waitUntil(
    (async () => {
      const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const client = open.find((c) => new URL(c.url).pathname.startsWith(new URL(self.registration.scope).pathname));
      if (client) {
        await client.focus();
        if (agentId) client.postMessage({ type: 'open-agent', agentId });
        return;
      }
      const url = new URL('./', self.registration.scope);
      if (agentId) url.searchParams.set('agent', agentId);
      await self.clients.openWindow(url.href);
    })(),
  );
});
