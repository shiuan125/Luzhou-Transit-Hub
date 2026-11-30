// Vercel Serverless Function：/api/bikes
// 本機開發由 server.js 處理同一個網址，兩邊共用 lib/youbike.js。
const { bikesApiResponse, SECURITY_HEADERS } = require("../lib/youbike");

module.exports = async (req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { ...SECURITY_HEADERS, "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD" });
    res.end("Method Not Allowed");
    return;
  }
  const { status, headers, body, stale } = await bikesApiResponse();
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...headers,
    // 函式閒置後會被回收、記憶體快取跟著消失，所以另外讓 Vercel 的 CDN 快取新鮮資料 60 秒，
    // 減少打到新北市 API 的次數。這個標頭只有 Vercel 的 CDN 會讀，不會送到瀏覽器。
    // 舊資料和錯誤不讓 CDN 快取。
    ...(status === 200 && !stale ? { "Vercel-CDN-Cache-Control": "max-age=60" } : {}),
    "Content-Length": body.length,
  });
  res.end(req.method === "HEAD" ? undefined : body);
};
