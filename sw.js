// 信長野望之吞食天地 — 離線快取
const CACHE_NAME = 'tenka-fubu-v34';
const NAV_TIMEOUT_MS = 2500;
// v19: with no cache at all, also cap the network wait; on timeout serve a waiting page
// (auto-retries) while the real download continues in the background into the cache.
const NAV_NOCACHE_TIMEOUT_MS = 20000;
const FALLBACK_HTML = '<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>fallback</title></head>'
  + '<body style="margin:0;background:#171310;color:#e7e5e4;font-family:sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center">'
  + '<div style="padding:24px;max-width:340px"><div style="font-size:56px">&#127983;</div>'
  + '<h1 style="font-size:20px;color:#f59e0b;margin:12px 0 8px">信長野望之吞食天地</h1>'
  + '<p style="font-size:14px;line-height:1.7;color:#d6d3d1">網路連線較慢，遊戲還在下載中。<br>下載會在背景繼續，完成後將自動重新開啟；<br>也可以保持這個畫面，稍候點下方按鈕。</p>'
  + '<button onclick="location.reload()" style="margin-top:10px;background:#b45309;color:#fff;border:0;border-radius:10px;padding:12px 22px;font-size:15px">重新載入</button>'
  + '<p style="font-size:12px;color:#a8a29e;margin-top:14px">若已連上穩定 Wi-Fi，請稍候片刻再試。</p></div>'
  + '<script>setTimeout(function(){location.reload();},45000);</' + 'script></body></html>';
const CORE_ASSETS = ['./', './index.html', './manifest.webmanifest', './icon.svg'];
// Progressive loading: portraits live in assets.js, the three music tracks in music.js
// (v25 split), both precached best-effort in the background so install/activation never
// wait on the multi-MB downloads. The page also loads both files itself; the fetch
// handler below dedupes against these promises and caches the responses, so
// offline-after-first-online-visit still gets full assets.
const BG_ASSETS = ['./assets.js', './music.js'];
let bgPrecache = {};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(CORE_ASSETS);
        // Tailwind CDN 一併預快取，離線首次開啟版面才不會跑掉（失敗不影響安裝）
        try { await cache.add('https://cdn.tailwindcss.com'); } catch (e) {}
        BG_ASSETS.forEach((p) => { bgPrecache[p] = cache.add(p).catch(() => {}); });
        event.waitUntil(Promise.all(Object.values(bgPrecache)));
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cached = await caches.match('./index.html');
      // v19-fix: respond with the network response as soon as headers arrive (body streams
      // progressively to the page); write the cache copy in parallel via waitUntil.
      // The old chain awaited cache.put() inside .then(), so the navigate response was
      // held hostage until the full ~5MB body had downloaded - the actual splash hang.
      const network = fetch(request).then((response) => {
        if (response && response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put('./index.html', copy)).catch(() => {}));
        }
        return response;
      });
      // 慢網路逾時先用快取開啟，網路在背景跑完後更新快取，下次開啟即新版
      event.waitUntil(network.catch(() => {}));
      if (!cached) {
        try {
          return await Promise.race([
            network,
            new Promise((resolve) => setTimeout(() => resolve(new Response(FALLBACK_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })), NAV_NOCACHE_TIMEOUT_MS))
          ]);
        } catch (e) {
          return new Response(FALLBACK_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        }
      }
      try {
        return await Promise.race([
          network,
          new Promise((resolve) => setTimeout(() => resolve(cached), NAV_TIMEOUT_MS))
        ]);
      } catch (e) {
        return cached;
      }
    })());
    return;
  }
  const bgAsset = BG_ASSETS.find((p) => new URL(request.url).pathname.endsWith(p.slice(1)));
  if (bgAsset) {
    // Cache-first, no background revalidation: assets only change with a cache-version
    // bump, and re-downloading MBs every visit would saturate a slow link.
    event.respondWith((async () => {
      let hit = await caches.match(bgAsset);
      if (!hit && bgPrecache[bgAsset]) { try { await bgPrecache[bgAsset]; } catch (e) {} hit = await caches.match(bgAsset); }
      if (hit) return hit;
      const response = await fetch(request);
      if (response && response.ok) {
        const copy = response.clone();
        event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(bgAsset, copy)).catch(() => {}));
      }
      return response;
    })());
    return;
  }
  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok || response.type === 'opaque') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    })
  );
});
