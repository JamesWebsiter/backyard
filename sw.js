// Offline-Cache: holt immer zuerst die neueste Version aus dem Netz,
// fÃ¤llt nach 4 Sekunden oder ohne Netz auf die gespeicherte Kopie zurÃ¼ck.
const C = 'backyard-v2';
const CORE = ['./', './index.html', './config.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(CORE)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C).map(x => caches.delete(x)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.hostname === 'firestore.googleapis.com') return; // Firebase regelt das selbst
  const fromCache = () => caches.match(r, { ignoreSearch: true });
  const net = fetch(r).then(res => {
    if (res.ok || res.type === 'opaque') { const cp = res.clone(); caches.open(C).then(c => c.put(r, cp)); }
    return res;
  });
  e.respondWith(
    Promise.race([net, new Promise(ok => setTimeout(ok, 4000))])
      .then(res => res || fromCache().then(m => m || net))
      .catch(() => fromCache())
  );
});
