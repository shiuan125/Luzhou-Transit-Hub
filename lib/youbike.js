// 新北市 YouBike 2.0 即時車況：抓取、篩選、快取，以及組出 /api/bikes 的回應。
// 本機的 server.js 和 Vercel 的 api/bikes.js 共用這個模組。

const NTPC_YOUBIKE_API =
  "https://data.ntpc.gov.tw/api/datasets/010E5B15-3823-4B20-B401-B1CF000550C5/json?page=0&size=5000";
const CACHE_TTL_MS = 60 * 1000;
const UPSTREAM_TIMEOUT_MS = 12 * 1000;
// 上游失敗後，這段時間內不再重試：有舊資料就直接回傳，沒有就立刻回 502（避免每個請求都卡到逾時）。
const UPSTREAM_RETRY_BACKOFF_MS = 30 * 1000;
// 舊資料最多保留 30 分鐘；超過就回 502，不讓使用者看到太舊的車數。
const MAX_STALE_MS = 30 * 60 * 1000;
// 前端只顯示蘆洲站附近的 5 個指定站點，只把這個範圍內的站點傳給手機（全量約 655 KB）。
// 中心點是 YouBike「鷺江國中(長興路298巷)」站（sno 500233030），大致位於 5 站中間：
// 5 站距離它 165–424 m。若在 bikes.js 的 FEATURED_NAMES 新增站點，要確認仍在半徑內。
const STATION_CENTER = { lat: 25.09005, lng: 121.46106 };
const STATION_RADIUS_M = 1000;

function distanceMeters(lat, lng) {
  const rad = Math.PI / 180;
  const dLat = (lat - STATION_CENTER.lat) * rad;
  const dLng = (lng - STATION_CENTER.lng) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(STATION_CENTER.lat * rad) * Math.cos(lat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

function nearbyStations(rows) {
  return rows.filter(row => {
    const lat = Number(row?.lat);
    const lng = Number(row?.lng);
    return Number.isFinite(lat) && Number.isFinite(lng) && distanceMeters(lat, lng) <= STATION_RADIUS_M;
  });
}

// 記憶體快取：本機伺服器一直有效；在 Vercel 上只在同一個函式實例還沒被回收時有效。
let bikeCache = {
  body: null,
  fetchedAt: 0,
  retryAt: 0,
  lastError: null,
};
let inflightFetch = null;

function hasUsableStaleBody(now) {
  return Boolean(bikeCache.body) && now - bikeCache.fetchedAt <= MAX_STALE_MS;
}

function snapshot(stale) {
  return { body: bikeCache.body, fetchedAt: bikeCache.fetchedAt, stale };
}

// 回傳 { body, fetchedAt, stale }；stale 表示上游失敗、改用 30 分鐘內的舊資料。
async function fetchYouBikePayload() {
  const now = Date.now();
  if (bikeCache.body && now - bikeCache.fetchedAt < CACHE_TTL_MS) {
    return snapshot(false);
  }
  if (now < bikeCache.retryAt) {
    if (hasUsableStaleBody(now)) return snapshot(true);
    throw bikeCache.lastError;
  }
  if (inflightFetch) {
    return inflightFetch;
  }
  // 先存進區域變數、由 promise 結束時清掉，且只清自己那一個：
  // 若在第一個 await 之前就同步丟出例外，finally 會比外層賦值更早執行，
  // 用舊寫法會讓 inflightFetch 永遠卡著那個失敗的 promise。
  const pending = (async () => {
    try {
      const response = await fetch(NTPC_YOUBIKE_API, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Upstream HTTP ${response.status}`);
      }
      const data = await response.json();
      if (!Array.isArray(data) || data.length === 0) {
        throw new Error("Upstream returned empty bike payload");
      }
      const nearby = nearbyStations(data);
      if (nearby.length === 0) {
        throw new Error("Upstream payload has no stations near Luzhou");
      }
      const body = Buffer.from(JSON.stringify(nearby), "utf8");
      bikeCache = { body, fetchedAt: Date.now(), retryAt: 0, lastError: null };
      return snapshot(false);
    } catch (error) {
      bikeCache.retryAt = Date.now() + UPSTREAM_RETRY_BACKOFF_MS;
      bikeCache.lastError = error;
      if (hasUsableStaleBody(Date.now())) {
        console.error("NTPC YouBike fetch failed, serving stale data:", error);
        return snapshot(true);
      }
      throw error;
    }
  })();
  inflightFetch = pending;
  pending.then(
    () => { if (inflightFetch === pending) inflightFetch = null; },
    () => { if (inflightFetch === pending) inflightFetch = null; }
  );
  return pending;
}

// 組出 /api/bikes 的回應：{ status, headers, body }，由各平台的 handler 送出。
async function bikesApiResponse() {
  try {
    const { body, fetchedAt, stale } = await fetchYouBikePayload();
    // 用「資料年齡（秒）」而不是時間戳，避免伺服器和手機時鐘不同步。
    const ageSeconds = Math.max(0, Math.round((Date.now() - fetchedAt) / 1000));
    return {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": stale ? "no-store" : "public, max-age=60",
        "X-Data-Age": String(ageSeconds),
        "X-Data-Stale": stale ? "1" : "0",
      },
      body,
      stale,
    };
  } catch (error) {
    console.error("Failed to fetch NTPC YouBike data:", error);
    return {
      status: 502,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      },
      body: Buffer.from(JSON.stringify({ error: "Failed to fetch YouBike station data" }), "utf8"),
      stale: false,
    };
  }
}

// 所有回應都加上的基礎安全標頭（Vercel 上的靜態檔案由 vercel.json 設定同樣的標頭）。
const SECURITY_HEADERS = {
  // 禁止瀏覽器猜測檔案類型，只依 Content-Type 處理。
  "X-Content-Type-Options": "nosniff",
  // 連到外部網站（例如 Google 地圖導航）時只送出網域，不送完整網址。
  "Referrer-Policy": "strict-origin-when-cross-origin",
};

module.exports = { bikesApiResponse, SECURITY_HEADERS };
