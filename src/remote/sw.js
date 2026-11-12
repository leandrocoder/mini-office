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
