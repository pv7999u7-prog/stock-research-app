// 離線快取：只快取 App 本身的檔案；Apps Script 的資料一律不經過快取。改程式後把 VERSION 改一下。
const PREFIX = 'sr-';
const VERSION = PREFIX + 'v11';
const FILES = ['./', 'index.html', 'lock.js', 'app.js', 'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// 先用網路拿最新版，沒網路才用快取
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  if (e.request.destination === 'image') return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then(res => { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
// 推播：每日摘要（tag sr-daily-…）與突發事件（sr-event-…）；點通知打開 App 到指定頁
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (err) { m = { body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(m.title || 'HK 研究', {
    body: m.body || '打開看今天的研究結果', tag: m.tag || 'sr', data: { url: m.url || './' },
    icon: 'icons/icon-192.png', badge: 'icons/icon-192.png'
  }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope);
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const c = list.find(x => x.url.startsWith(self.registration.scope));
    if (c) { c.postMessage({ type: 'open', hash: url.hash }); return c.focus(); }
    return self.clients.openWindow(url.href);
  }));
});
