// Offline-Cache: holt immer zuerst die neueste Version aus dem Netz,
// fÃ¤llt nach 4 Sekunden oder ohne Netz auf die gespeicherte Kopie zurÃ¼ck.
const C = 'backyard-v19';
const PCFG = 'byu-push-cfg'; // Push-Einstellungen von der Seite (Worker-URL, Team-Hash, Rolle)
const CORE = ['./', './index.html', './config.js', './manifest.webmanifest', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(C).then(c => c.addAll(CORE)));
  self.skipWaiting();
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x !== C && x !== PCFG).map(x => caches.delete(x)))));
  self.clients.claim();
});

self.addEventListener('fetch', e => {
  const r = e.request;
  if (r.method !== 'GET') return;
  const u = new URL(r.url);
  if (u.hostname === 'firestore.googleapis.com') return; // Firebase regelt das selbst
  if (u.pathname.endsWith('/brief.html')) return; // Briefseite immer frisch aus dem Netz
  const fromCache = () => caches.match(r, { ignoreSearch: true });
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => fromCache())); return; }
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

// Web Push: kommt auch bei gesperrtem Handy. Inhalt ist verschlÃ¼sselt dabei;
// falls nicht, wird die letzte Nachricht beim Push-Worker abgeholt.
self.addEventListener('push', e => {
  e.waitUntil((async () => {
    let m = null;
    try { m = e.data ? e.data.json() : null; } catch (x) {}
    if (!m || !m.title) {
      try {
        const r = await caches.open(PCFG).then(c => c.match('./__push_cfg'));
        const c = r && await r.json();
        if (c && c.url) m = await fetch(c.url + '/last?team=' + encodeURIComponent(c.team) + '&role=' + encodeURIComponent(c.role), { cache: 'no-store' }).then(x => x.json());
      } catch (x) {}
    }
    if (!m || !m.title) m = { title: 'Backyard', body: 'Neue Nachricht in der App' };
    return self.registration.showNotification(m.title, {
      body: m.body || '', icon: 'icon-192.png', badge: 'icon-192.png', tag: m.tag || 'byu', renotify: true,
      vibrate: [300, 120, 300, 120, 300], data: { url: self.registration.scope }
    });
  })());
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const w = cs.find(c => c.url.startsWith(self.registration.scope));
    return w ? w.focus() : self.clients.openWindow(self.registration.scope);
  }));
});
