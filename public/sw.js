const CACHE_NAME = "luzhou-timetable-v42";
const ASSETS = ["/", "/index.html", "/bikes.js?v=19", "/manifest.webmanifest", "/icons/icon-192.png", "/icons/icon-512.png", "/icons/apple-touch-icon.png"];

const BIKES_CACHE_KEY = "/bikes.js";
const NAVIGATION_TIMEOUT_MS = 4000;

function offlineResponse() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>離線中</title><p style="font-family:sans-serif;padding:24px">目前離線，且尚未儲存離線版本。請連上網路後重新整理。</p>',
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } }
  );
}

self.addEventListener("install", event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith("luzhou-timetable-") && key !== CACHE_NAME).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (request.mode === "navigate") {
    let saveHome = Promise.resolve();
    const network = fetch(request).then(response => {
      // 只有首頁的 HTML 才能存成離線首頁，避免直接開啟圖示或 manifest 時蓋掉它。
      const isHome = url.pathname === "/" || url.pathname === "/index.html";
      const isHtml = (response.headers.get("content-type") || "").includes("text/html");
      if (response.ok && isHome && isHtml) {
        const copy = response.clone();
        saveHome = caches.open(CACHE_NAME).then(cache => cache.put("/", copy));
      }
      return response;
    });
    // 同步登記：就算已經先回了快取，service worker 也會撐到網路回來、寫完快取。
    event.waitUntil(network.then(() => saveHome, () => {}));
    const cachedHome = () => caches.match("/").then(response => response || caches.match("/index.html"));
    // 訊號很差時不要一直白畫面：網路 4 秒內沒回應就先用快取的首頁。
    // 這個 promise 只會在「逾時且有快取」時 resolve，其他情況永遠不結束、也不會 reject；
    // 網路一有結果就清掉計時器，避免之後再查快取或產生沒人處理的 rejection。
    let timer;
    const cacheAfterTimeout = new Promise(resolve => {
      timer = setTimeout(() => {
        cachedHome().then(response => { if (response) resolve(response); }, () => {});
      }, NAVIGATION_TIMEOUT_MS);
    });
    network.then(() => clearTimeout(timer), () => clearTimeout(timer));
    event.respondWith(
      Promise.race([network, cacheAfterTimeout])
        .catch(() => cachedHome().then(response => response || offlineResponse()))
    );
    return;
  }
  if (url.pathname === "/bikes.js") {
    event.respondWith(fetch(request, { cache: "no-store" }).then(response => {
      if (!response.ok) throw new Error(`Bike script status ${response.status}`);
      const copy = response.clone();
      // 固定存在 /bikes.js 這個 key，每次覆蓋，不會累積各個 ?v= 版本。
      event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put(BIKES_CACHE_KEY, copy)));
      return response;
    }).catch(() => caches.match(BIKES_CACHE_KEY)
      // 安裝時預先快取的是含 ?v= 的網址，還沒被覆蓋過時用它。
      .then(response => response || caches.match(request, { ignoreSearch: true }))
      .then(response => response || Response.error())));
    return;
  }
  event.respondWith(caches.match(request).then(cached => cached || fetch(request)));
});
