// Service worker of the desktop mode. The interface's files (/desktop/s/<session>/...) are not on
// this site: the page that holds the connection gets them from the computer (loader.js). Anything
// else goes to the network as usual.
const FILE = /\/s\/([\w-]+)\/(.+)$/;
const TIMEOUT_MS = 90000;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (ev) => ev.waitUntil(self.clients.claim()));

async function ask(session, path) {
  const scope = new URL(self.registration.scope).pathname;
  const pages = (await self.clients.matchAll({ type: 'window', includeUncontrolled: true })).filter((c) => {
    const at = new URL(c.url).pathname;
    return at === scope || at === `${scope}index.html`;
  });
  if (!pages.length) return null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), TIMEOUT_MS);
    // Each tab has its own session: only the right one answers.
    for (const page of pages) {
      const { port1, port2 } = new MessageChannel();
      port1.onmessage = (e) => {
        clearTimeout(timer);
        resolve(e.data);
      };
      page.postMessage({ type: 'file', session, path }, [port2]);
    }
  });
}

self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (url.origin !== location.origin) return;
  const at = url.pathname.startsWith(new URL(self.registration.scope).pathname) && url.pathname.match(FILE);
  if (!at) return;
  ev.respondWith(
    ask(at[1], decodeURIComponent(at[2])).then(
      (file) =>
        file?.body
          ? new Response(file.body, { headers: { 'Content-Type': file.type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })
          : new Response('Not found', { status: file ? 404 : 504 }),
      () => new Response('Failed', { status: 502 }),
    ),
  );
});
