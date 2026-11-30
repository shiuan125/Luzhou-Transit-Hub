# 蘆洲站班次與 YouBike 車況（Luzhou Transit Hub）

一個零第三方相依套件、支援離線安裝（PWA）的通勤小工具，提供臺北捷運中和新蘆線（蘆洲 ↔ 忠孝新生）下一班列車倒數，以及捷運蘆洲站周邊 5 個指定 YouBike 2.0 站點的即時車況與地圖。

## 功能特色

### 捷運班次倒數
- **雙向時刻表**：支援「蘆洲 → 南勢角」與「忠孝新生 → 蘆洲」，可顯示下一班、後續班次與完整時刻表。
- **蘆洲站專屬「進站緩衝」與警示**：
  - 預設提前 2 分鐘進站（提供 `0 / 1 / 2 / 3 / 5 分` 快捷與 `0–30 分` 自訂並記住於瀏覽器），將主視覺直接換算成「建議最晚進站時間」，同時對照表定發車時間。
  - 依剩餘時間動態變色提醒：大於 5 分鐘（金黃色，時間充裕）、2–5 分鐘（橘色，請準備進站）、小於等於 2 分鐘（紅色，即將發車）。
  - 當最近一班已不足進站緩衝時間時，自動跳推薦下一班可搭列車，並在卡片上方提示原班次剩餘發車倒數。
- **智慧日期與營運日判斷**：內建 2026–2029 臺灣國定假日與補假清單（自動套用假日時刻表），並以凌晨 03:00 作為營運日換日點，跨午夜末班車歸屬不誤判。
- **行動端體驗**：支援 GPS 定位自動切換最近車站、手機版卡片左右滑動切換發車方向、底部浮動導覽列。

### YouBike 2.0 即時車況與地圖
- **5 個指定站點**：捷運蘆洲站、捷運蘆洲站(1號出口)、捷運蘆洲站(蘆洲捷運公園)、永平公園、永平公園(東南側)。
- **分車型數量與步行導航**：清楚列出一般車、電輔車與可還空位，點擊站點可直接開啟 Google 地圖步行導航，取得定位後自動依距離排序。
- **Leaflet 地圖標記自動避讓**：針對相距過近的相鄰站點自動依縮放倍率錯開標記並繪製引線指向真實座標，避免數量互相遮蓋。
- **過期資料防護**：每 5 分鐘自動更新，上游異常時最多沿用 30 分鐘內的快取並提示取得時間，超過 30 分鐘自動清除避免顯示過舊車況。

### 離線 PWA 支援
- 內建 `manifest.webmanifest` 與 Service Worker（`public/sw.js`），可加入手機主畫面以全螢幕獨立 App 模式開啟。
- 捷運時刻表與倒數在離線狀態下仍可使用，弱網導航超過 4 秒會優先顯示快取首頁並在背景更新。

## 本機啟動

### 環境需求
- Node.js `>= 18.0.0`（完全使用內建模組，無需 `npm install`）

### 啟動指令

```bash
npm start
```

啟動後於瀏覽器開啟 `http://localhost:4173`。

### 環境變數（選用）
| 變數 | 預設值 | 說明 |
| --- | --- | --- |
| `PORT` | `4173` | 伺服器監聽埠口。未指定時若遇埠口被佔用，會自動往後嘗試最多 20 個埠口 |
| `HOST` | `0.0.0.0` | 綁定主機位址 |

## 部署到 Vercel

專案已內建 `vercel.json` 與 Serverless Function（`api/bikes.js`），零建置步驟即可直接部署：

1. 將專案推送至 GitHub、GitLab 或 Bitbucket。
2. 在 Vercel 匯入此 Repository，維持預設設定直接部署即可（區域預設為東京 `hnd1`，靜態檔案輸出目錄為 `public`）。

> 提醒：瀏覽器規定 PWA 安裝、Service Worker 與 GPS 定位需在 `https://` 或本機 `http://localhost` 環境下運作。部署至 Vercel 後即可直接透過 HTTPS 在手機 Safari（分享 → 加入主畫面）或 Chrome（安裝應用程式）安裝使用。

## 專案結構

```text
.
├── api/
│   └── bikes.js              # Vercel Serverless Function（/api/bikes）
├── lib/
│   └── youbike.js            # YouBike 資料抓取、地理篩選、快取與退避（本機與 Vercel 共用）
├── public/
│   ├── icons/                # PWA 與 iOS 主畫面圖示（192px、512px、apple-touch-icon）
│   ├── index.html            # 主頁面、樣式、捷運時刻表、進站緩衝與定位邏輯
│   ├── bikes.js              # YouBike 車況卡片、Leaflet 地圖與標記碰撞避讓
│   ├── sw.js                 # Service Worker 離線快取與弱網逾時回退
│   └── manifest.webmanifest  # PWA 設定檔
├── server.js                 # 本機 HTTP 靜態與 API 伺服器
├── vercel.json               # Vercel 區域、安全標頭與快取標頭設定
└── package.json
```

## `/api/bikes` 介面說明

本機由 `server.js` 提供、線上由 `api/bikes.js` 提供，兩者共用 `lib/youbike.js`：

- **資料篩選**：向新北市政府交通局開放資料抓取後，只保留以鷺江國中周邊為中心、半徑 1,000 公尺內的站點，將單次回應由 ~655 KB 縮減至 ~10 KB。
- **快取與容錯**：新鮮資料快取 60 秒（Vercel 端同步設定 `Vercel-CDN-Cache-Control: max-age=60`）。上游失敗時進入 30 秒退避，若有 30 分鐘內的舊資料會先回傳並停用瀏覽器／CDN 快取，超過 30 分鐘或無舊資料則回傳 `502`。
- **自訂回應標頭**：
  - `X-Data-Age`：資料距離上次成功取得已過秒數
  - `X-Data-Stale`：`0` 代表新鮮資料，`1` 代表目前為過期回退資料

## 後續維護備忘

1. **每年更新國定假日清單**：編輯 `public/index.html` 中的 `PUBLIC_HOLIDAYS` 與 `MAKEUP_WORKDAYS`（目前已涵蓋至 `2029-01-01`）。
2. **北捷改點更新時刻表**：修改 `public/index.html` 中的 `weekday`、`holiday`、`zhongxiaoWeekday`、`zhongxiaoHoliday`。
3. **增減 YouBike 指定站點**：修改 `public/bikes.js` 的 `FEATURED_NAMES`，並確認新站點落在 `lib/youbike.js` 的 `STATION_CENTER` 半徑 1,000 公尺內。
4. **更新前端腳本後同步版本號**：若修改了 `public/bikes.js` 或需強制刷新 PWA 快取，請同步更新 `public/index.html` 的 `/bikes.js?v=...` 與 `public/sw.js` 的 `CACHE_NAME` 與 `ASSETS`。

## 資料來源與說明

- **捷運時刻表**：臺北捷運官方時刻表（忠孝新生站 2026 年 8 月 30 日生效版本）與蘆洲站表定時刻整理。實際到離站時間請以車站現場公告為準。
- **YouBike 2.0 車況**：[新北市政府交通局開放資料（政府資料開放平臺 #146969）](https://data.gov.tw/dataset/146969)。
- **地圖圖磚與元件**：OpenStreetMap contributors / Leaflet。
