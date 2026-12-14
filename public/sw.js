const scope = new URL(self.registration.scope);
const prefix = 'man-dat:' + scope.pathname + ':';
const version = prefix + 'shell-3';
const shell = new URL('index.html', scope).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    const response = await fetch(shell, { cache: 'reload' });
    if (!response.ok) throw Error('Game shell unavailable');
    const html = await response.clone().text();
    const entries = [...html.matchAll(/(?:src|href)="([^"]*assets\/[^"]+)"/g)]
      .map(([, path]) => new URL(path, scope).href);
    await cache.addAll([...new Set(entries)]);
    await cache.put(shell, response);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith(prefix) && name !== version) await caches.delete(name);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  const asset = url.pathname.startsWith(scope.pathname + 'assets/');
  if (request.mode !== 'navigate' && !asset) return;
  event.respondWith((async () => {
    const cache = await caches.open(version);
    if (asset) {
      const cached = await cache.match(request);
      if (cached) return cached;
    }
    try {
      const response = await fetch(request, asset ? undefined : { cache: 'reload' });
      if (response.ok) {
        await cache.put(asset ? request : shell, response.clone());
      }
      return response;
    } catch {
      return (await cache.match(asset ? request : shell)) ?? Response.error();
    }
  })());
});
