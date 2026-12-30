const CACHE = 'intercom-v4-' + Date.now();

self.addEventListener('install', e => {
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys().then(keys =>
      Promise.all(keys.map(k => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Network-first: sempre tenta buscar da rede, cai pro cache só se offline
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    fetch(e.request).then(res => {
      const clone = res.clone();
      caches.open('intercom-runtime').then(c => c.put(e.request, clone));
      return res;
    }).catch(() => caches.match(e.request))
  );
});
