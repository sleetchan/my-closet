/* My Closet Service Worker — バージョン管理付き。
   自アプリのキャッシュ（my-closet- プレフィックス）だけを管理し、
   同一オリジンの他アプリのキャッシュには触れない。エラー応答はキャッシュしない。 */
const VERSION = 'v3';
const CACHE_PREFIX = 'my-closet-';
const CACHE = CACHE_PREFIX + VERSION;
const ASSETS = ['./', './index.html', './styles.css', './app.js', './manifest.webmanifest',
  './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png',
  './assets/room-ivory.webp', './assets/room-ivory-storage.webp',
  './assets/room-paris.webp', './assets/room-greige.webp',
  './assets/mannequin.webp'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys
      .filter(k => k.startsWith(CACHE_PREFIX) && k !== CACHE)
      .map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // API等は素通し
  if (e.request.mode === 'navigate') {
    // ページ遷移はネットワーク優先。成功応答だけをキャッシュし、オフライン時は本体を表示
    e.respondWith(fetch(e.request).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put('./index.html', copy));
      }
      return res;
    }).catch(() => caches.match('./index.html')));
    return;
  }
  e.respondWith(
    caches.match(e.request).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => new Response('', { status: 504, statusText: 'Offline' })))
    // 画像/APIの代わりにHTMLを返さない
  );
});
