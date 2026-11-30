(() => {
  const API = "/api/bikes";
  const CENTER = [25.091637, 121.464031];
  const FEATURED_NAMES = ["捷運蘆洲站", "捷運蘆洲站(1號出口)", "捷運蘆洲站(蘆洲捷運公園)", "永平公園", "永平公園(東南側)"];
  const $ = id => document.getElementById(id);
  const safe = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const count = value => { const n = Number(value); return Number.isFinite(n) ? Math.max(0, n) : 0; };
  const nameOf = value => String(value ?? "").replace(/^YouBike\s*2\.0\s*[_＿-]?\s*/i, "").trim();
  const directions = station => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(`${station.lat},${station.lng}`)}&travelmode=walking`;
  // 新北市資料的更新時間（mday）轉成 yyyymmddhhmm 方便比較，格式不對就略過。
  const updatedDigits = value => {
    const digits = String(value ?? "").replace(/\D/g, "");
    return digits.length >= 12 ? digits.slice(0, 12) : "";
  };
  const todayDigits = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).replace(/\D/g, "");
  const distance = (a, b) => {
    const rad = Math.PI / 180;
    const dLat = (a[0] - b[0]) * rad;
    const dLng = (a[1] - b[1]) * rad;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.sin(dLng / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
  };
  const normalize = row => {
    const lat = Number(row.lat);
    const lng = Number(row.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return {
      id: String(row.sno || `${lat}-${lng}`),
      name: nameOf(row.sna),
      address: String(row.ar || ""),
      area: String(row.sarea || ""),
      lat, lng,
      bikes: count(row.sbi_quantity),
      regular: count(row.yb2_quantity),
      electric: count(row.eyb_quantity),
      docks: count(row.bemp),
      active: String(row.act) !== "0",
      updated: row.mday,
      distance: distance(CENTER, [lat, lng]),
    };
  };

  // 車況資料最多顯示 30 分鐘；超過就清掉，不顯示太舊的車數。
  const MAX_STALE_MS = 30 * 60 * 1000;
  const clockFormat = new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const staleText = reason => `${reason}，以下為 ${clockFormat.format(stationsFetchedAt)} 的車況`;

  let stations = [];
  let stationsFetchedAt = 0;
  let staleNotice = "";
  let visibleStations = [];
  let fetching = false;
  let lastAttemptAt = 0;
  let map = null;
  let markers = [];
  let hasFittedBounds = false;
  let isFitting = false;
  let userPosition = Array.isArray(window.luzhouLocation) ? window.luzhouLocation : null;

  const MARKER_W = 58;
  const MARKER_H = 44;
  const MARKER_GAP = 8;

  function resolveMarkerOffsets(visible, zoom) {
    const minDx = MARKER_W + MARKER_GAP;
    const minDy = MARKER_H + MARKER_GAP;
    const nodes = visible.map((station, index) => {
      const origin = map.project([station.lat, station.lng], zoom);
      return { index, ox: origin.x, oy: origin.y, x: origin.x, y: origin.y };
    });

    for (let iter = 0; iter < 60; iter++) {
      let moved = false;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const overlapX = minDx - Math.abs(dx);
          const overlapY = minDy - Math.abs(dy);
          if (overlapX > 0 && overlapY > 0) {
            moved = true;
            if (overlapX < overlapY) {
              const dir = dx === 0 ? (b.ox >= a.ox ? 1 : -1) : Math.sign(dx);
              const shift = overlapX / 2 + 0.5;
              a.x -= dir * shift;
              b.x += dir * shift;
            } else {
              const dir = dy === 0 ? (b.oy >= a.oy ? 1 : -1) : Math.sign(dy);
              const shift = overlapY / 2 + 0.5;
              a.y -= dir * shift;
              b.y += dir * shift;
            }
          }
        }
      }
      if (!moved) break;
    }

    return nodes.map(node => ({
      dx: Math.round(node.x - node.ox),
      dy: Math.round(node.y - node.oy),
      x: node.x,
      y: node.y,
    }));
  }

  function initMap() {
    if (!window.L) {
      $("bike-map").innerHTML = '<div class="bike-map-fallback">地圖暫時無法載入，仍可使用上方車況卡查詢站點。</div>';
      return;
    }
    map = L.map("bike-map", { scrollWheelZoom: false }).setView(CENTER, 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: "&copy; OpenStreetMap contributors",
    }).addTo(map);
    map.on("zoomend", () => {
      if (!isFitting && visibleStations.length) drawMarkers(visibleStations, false);
    });
  }

  function clearMarkerLayers() {
    markers.forEach(layer => map.removeLayer(layer));
    markers = [];
  }

  function drawMarkers(visible, shouldFit = !hasFittedBounds) {
    if (!map) return;
    visibleStations = visible;
    // YouBike 分頁隱藏時地圖尺寸是 0×0：調整視野會縮到世界尺度、標記位置也會算錯，
    // 所以先不畫，等「luzhou:bikes-shown」事件觸發 resizeMapAfterShowing 再畫。
    map.invalidateSize({ pan: false });
    const size = map.getSize();
    if (size.x === 0 || size.y === 0) return;
    clearMarkerLayers();
    if (!visible.length) return;

    if (shouldFit) {
      const bounds = L.latLngBounds(visible.map(station => [station.lat, station.lng]));
      bounds.extend(CENTER);
      isFitting = true;
      try {
        map.fitBounds(bounds.pad(0.35), { maxZoom: 17, animate: false });
      } finally {
        isFitting = false;
      }
      hasFittedBounds = true;
    }

    const zoom = map.getZoom();
    const offsets = resolveMarkerOffsets(visible, zoom);

    visible.forEach((station, idx) => {
      const { dx, dy, x, y } = offsets[idx];
      const isMain = station.name === "捷運蘆洲站";
      const isEmpty = !station.active || station.regular + station.electric === 0;
      const shifted = Math.hypot(dx, dy) >= 4;

      if (shifted) {
        const cardLatLng = map.unproject(L.point(x, y), zoom);
        const dotColor = isMain ? "#172b48" : isEmpty ? "#ad5b54" : "#1d5b3b";
        const line = L.polyline([[station.lat, station.lng], cardLatLng], {
          color: "#172b48",
          weight: 1.5,
          opacity: 0.55,
          interactive: false,
        }).addTo(map);
        const dot = L.circleMarker([station.lat, station.lng], {
          radius: 4.5,
          color: "#ffffff",
          weight: 2,
          fillColor: dotColor,
          fillOpacity: 1,
          interactive: false,
        }).addTo(map);
        markers.push(line, dot);
      }

      const icon = L.divIcon({
        className: "",
        html: `<div class="bike-marker ${isMain ? "main" : isEmpty ? "empty" : ""}"><span>一般 <b>${station.active ? station.regular : "—"}</b></span><span>電輔 <b>${station.active ? station.electric : "—"}</b></span></div>`,
        iconSize: [MARKER_W, MARKER_H],
        iconAnchor: [MARKER_W / 2 - dx, MARKER_H / 2 - dy],
        popupAnchor: [dx, dy - MARKER_H / 2],
      });
      const marker = L.marker([station.lat, station.lng], {
        icon,
        title: station.name,
        riseOnHover: true,
        zIndexOffset: isMain ? 100 : 0,
      }).addTo(map);
      marker.bindPopup(`<strong>${safe(station.name)}</strong><br>一般車 ${station.active ? station.regular : "—"} 台 · 電輔車 ${station.active ? station.electric : "—"} 台<br>可還 ${station.active ? station.docks : "—"} 格<br><a href="${directions(station)}" target="_blank" rel="noopener">步行導航</a>`);
      markers.push(marker);
    });
  }

  function resizeMapAfterShowing() {
    if (!map) return;
    requestAnimationFrame(() => {
      map.invalidateSize();
      const byName = new Map(stations.map(station => [station.name, station]));
      drawMarkers(FEATURED_NAMES.map(name => byName.get(name)).filter(Boolean), true);
    });
  }

  // 五個站的更新時間相同，統一顯示在標題下方；取最新的一筆，不是今天就加上日期。
  function renderUpdated(byName) {
    const latest = FEATURED_NAMES.map(name => updatedDigits(byName.get(name)?.updated)).filter(Boolean).sort().pop();
    let text = "--:--";
    if (latest) {
      const time = `${latest.slice(8, 10)}:${latest.slice(10, 12)}`;
      text = latest.slice(0, 8) === todayDigits() ? time : `${latest.slice(4, 6)}/${latest.slice(6, 8)} ${time}`;
    }
    $("bike-updated").textContent = text;
  }

  function renderFeatured() {
    const byName = new Map(stations.map(station => [station.name, station]));
    renderUpdated(byName);
    const names = [...FEATURED_NAMES];
    if (userPosition) names.sort((a, b) => {
      const first = byName.get(a), second = byName.get(b);
      if (!first) return second ? 1 : 0;
      if (!second) return -1;
      return distance(userPosition, [first.lat, first.lng]) - distance(userPosition, [second.lat, second.lng]);
    });
    const notice = staleNotice ? `<p class="bike-stale">${safe(staleNotice)}</p>` : "";
    $("bike-featured-list").innerHTML = notice + names.map(name => {
      const station = byName.get(name);
      if (!station) return `<div class="bike-nearby-row bike-featured-row unavailable"><div class="bike-nearby-top"><strong>${safe(name)}</strong></div><p class="bike-featured-meta">站點資料暫時無法取得</p><div class="bike-mobile-types" aria-hidden="true"><span><small>一般車</small><strong>—</strong></span><span><small>電輔車</small><strong>—</strong></span></div></div>`;
      const regular = station.active ? station.regular : "—";
      const electric = station.active ? station.electric : "—";
      const docks = station.active ? station.docks : "—";
      return `<a class="bike-nearby-row bike-featured-row${station.active ? "" : " unavailable"}" href="${directions(station)}" target="_blank" rel="noopener" aria-label="${safe(name)}，一般車 ${regular} 台，電輔車 ${electric} 台，可還 ${docks} 格，開啟步行導航">
        <div class="bike-nearby-top"><strong>${safe(name)}</strong><span>步行導航 ↗</span></div>
        <p class="bike-featured-address">${safe(station.address || station.area)}${station.active ? "" : " · 暫停營運"}</p>
        <div class="bike-nearby-counts"><span>一般車 <b>${regular}</b> 台</span><span>電輔車 <b>${electric}</b> 台</span></div>
        <p class="bike-featured-meta">可還 ${docks} 格</p>
        <div class="bike-mobile-types" aria-hidden="true"><span><small>一般車</small><strong>${regular}</strong></span><span><small>電輔車</small><strong>${electric}</strong></span></div>
      </a>`;
    }).join("");
    drawMarkers(FEATURED_NAMES.map(name => byName.get(name)).filter(Boolean));
  }

  function showError(message) {
    // 已有 30 分鐘內的資料時保留畫面與地圖，只加上「更新失敗」提示；太舊就清掉。
    if (stations.length && Date.now() - stationsFetchedAt <= MAX_STALE_MS) {
      staleNotice = staleText(message);
      renderFeatured();
      return;
    }
    stations = [];
    staleNotice = "";
    $("bike-featured-list").innerHTML = `<div class="bike-empty">${safe(message)}，請稍後按「更新車況」重試。</div>`;
    renderUpdated(new Map());
    drawMarkers([]);
  }

  async function refresh() {
    if (fetching) return;
    fetching = true;
    lastAttemptAt = Date.now();
    $("bike-refresh").disabled = true;
    $("bike-refresh").textContent = "更新中…";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      // 不加時間戳參數：cache:"no-store" 已經避開瀏覽器快取，而固定網址才能讓 Vercel 的 CDN 快取共用。
      const response = await fetch(API, { cache: "no-store", signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = await response.json();
      const rows = Array.isArray(payload) ? payload : Array.isArray(payload.data) ? payload.data : Array.isArray(payload.records) ? payload.records : [];
      const fresh = rows.map(normalize).filter(Boolean);
      if (!fresh.length) throw new Error("沒有站點資料");
      // 伺服器回報的是資料年齡（秒），換算成手機時鐘上的取得時間。
      // 回應若是從 CDN 快取送出，Age 標頭是它在快取裡放了幾秒，也要加進去。
      const seconds = name => { const n = Number(response.headers.get(name)); return Number.isFinite(n) && n > 0 ? n : 0; };
      const fetchedAt = Date.now() - (seconds("X-Data-Age") + seconds("Age")) * 1000;
      if (Date.now() - fetchedAt > MAX_STALE_MS) throw new Error("資料超過 30 分鐘");
      stations = fresh;
      stationsFetchedAt = fetchedAt;
      staleNotice = response.headers.get("X-Data-Stale") === "1" ? staleText("新北市資料暫時無法更新") : "";
      renderFeatured();
    } catch (error) {
      console.error("YouBike data request failed:", error);
      showError(error.name === "AbortError" ? "連線逾時，請重試" : "資料暫時無法取得");
    } finally {
      clearTimeout(timer);
      fetching = false;
      $("bike-refresh").disabled = false;
      $("bike-refresh").textContent = "更新車況";
    }
  }

  $("bike-refresh").addEventListener("click", refresh);
  window.addEventListener("luzhou:location", event => {
    userPosition = [event.detail.lat, event.detail.lng];
    if (stations.length) renderFeatured();
  });
  window.addEventListener("luzhou:bikes-shown", resizeMapAfterShowing);
  initMap();
  refresh();
  setInterval(refresh, 300000);
  // 自動更新每 5 分鐘才跑一次，另外每分鐘檢查一次，資料一超過 30 分鐘就清掉。
  setInterval(() => {
    if (stations.length && Date.now() - stationsFetchedAt > MAX_STALE_MS) showError("資料已超過 30 分鐘未更新");
  }, 60000);
  window.addEventListener("online", refresh);
  // 手機鎖螢幕或切到別的 App 時計時器會暫停；切回來時資料超過 1 分鐘就馬上重抓。
  // 10 秒內剛抓過就不再抓，避免快速切換時重複發請求。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    const dataOld = !stations.length || Date.now() - stationsFetchedAt > 60000;
    if (dataOld && Date.now() - lastAttemptAt > 10000) refresh();
  });
})();
