// オフラインでも開けるようにアプリ本体をキャッシュする
const CACHE = 'sake-report-v24';
const ASSETS = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'icon.svg?v=23',
  'js/app.js', 'js/invoice-parser.js', 'js/csv-parser.js', 'js/product-csv.js', 'js/normalize.js', 'js/master.js', 'js/local-store.js', 'js/cloud-store.js', 'js/account.js', 'js/firebase.js', 'js/firebase-config.js', 'js/aggregate.js',
  'js/dom.js', 'js/style.js', 'js/mix.js', 'js/infomart.js', 'js/deliveries.js', 'js/purchases.js', 'js/progress.js', 'js/derived.js', 'js/view-month.js', 'js/view-analysis.js', 'js/view-purchases.js', 'js/originals.js', 'js/zip.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});
// ネットワーク優先、オフライン時はキャッシュ
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  // Firebase の認証・データ通信はSDKに任せる（キャッシュしない）
  if (/googleapis\.com|firebaseapp\.com|identitytoolkit|securetoken|127\.0\.0\.1:(9099|8080|9199)/.test(url.href) || url.pathname.startsWith('/__/')) return;
  e.respondWith(
    // 自サイトのファイルは毎回更新を確認する（古いJSと新しいHTMLが混ざるのを防ぐ）
    fetch(e.request, url.origin === location.origin ? { cache: 'no-cache' } : undefined)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      .catch(() => caches.match(e.request)),
  );
});
