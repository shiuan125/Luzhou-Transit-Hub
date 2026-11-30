const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { bikesApiResponse, SECURITY_HEADERS } = require("./lib/youbike");

function parsePort(value) {
  const trimmed = String(value).trim();
  const port = Number(trimmed);
  if (!/^\d+$/.test(trimmed) || !Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`PORT 必須是 0 到 65535 之間的整數，目前為「${value}」`);
    process.exit(1);
  }
  return port;
}

const HOST = process.env.HOST || "0.0.0.0";
const HAS_EXPLICIT_PORT = Boolean(process.env.PORT);
const DEFAULT_PORT = 4173;
const INITIAL_PORT = HAS_EXPLICIT_PORT ? parsePort(process.env.PORT) : DEFAULT_PORT;
const MAX_PORT_RETRIES = 20;
const PUBLIC_DIR = path.join(__dirname, "public");
const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function sendResponse(res, status, headers, body, isHead) {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...headers,
    ...(body ? { "Content-Length": body.length } : {}),
  });
  res.end(isHead ? undefined : body);
}

async function handleBikesApi(req, res) {
  const { status, headers, body } = await bikesApiResponse();
  sendResponse(res, status, headers, body, req.method === "HEAD");
}

function cacheControlFor(relPath) {
  // Windows／macOS 的檔案系統不分大小寫，/INDEX.HTML 也會拿到同一個檔案，所以比對時一律轉小寫。
  const name = relPath.toLowerCase();
  if (name === "index.html") return "no-store";
  if (name === "sw.js" || name === "bikes.js") return "no-cache";
  return "public, max-age=3600";
}

function handleStatic(req, res, pathname) {
  const isHead = req.method === "HEAD";
  const decoded = (() => {
    try {
      return decodeURIComponent(pathname);
    } catch {
      return null;
    }
  })();
  if (decoded === null || decoded.includes("\0")) {
    sendResponse(
      res,
      400,
      { "Content-Type": "text/plain; charset=utf-8" },
      Buffer.from("Bad Request"),
      isHead
    );
    return;
  }

  const normalized = decoded === "/" ? "index.html" : decoded.replace(/^\/+/, "");
  const filePath = path.resolve(PUBLIC_DIR, normalized);
  const publicPrefix = PUBLIC_DIR.endsWith(path.sep) ? PUBLIC_DIR : PUBLIC_DIR + path.sep;
  if (filePath !== PUBLIC_DIR && !filePath.startsWith(publicPrefix)) {
    sendResponse(
      res,
      403,
      { "Content-Type": "text/plain; charset=utf-8" },
      Buffer.from("Forbidden"),
      isHead
    );
    return;
  }

  fs.stat(filePath, (statErr, stats) => {
    if (statErr || !stats.isFile()) {
      sendResponse(
        res,
        404,
        { "Content-Type": "text/plain; charset=utf-8" },
        Buffer.from("Not Found"),
        isHead
      );
      return;
    }

    fs.readFile(filePath, (readErr, content) => {
      if (readErr) {
        sendResponse(
          res,
          500,
          { "Content-Type": "text/plain; charset=utf-8" },
          Buffer.from("Internal Server Error"),
          isHead
        );
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      const relPath = path.relative(PUBLIC_DIR, filePath).replace(/\\/g, "/");
      sendResponse(
        res,
        200,
        {
          "Content-Type": MIME_TYPES[ext] || "application/octet-stream",
          "Cache-Control": cacheControlFor(relPath),
        },
        content,
        isHead
      );
    });
  });
}

const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    sendResponse(
      res,
      405,
      {
        "Content-Type": "text/plain; charset=utf-8",
        Allow: "GET, HEAD",
      },
      Buffer.from("Method Not Allowed"),
      false
    );
    return;
  }

  let url;
  try {
    // 固定 base，不使用 Host header：格式錯誤的 Host 會讓 new URL 丟出例外。
    url = new URL(req.url || "/", "http://localhost");
  } catch {
    sendResponse(
      res,
      400,
      { "Content-Type": "text/plain; charset=utf-8" },
      Buffer.from("Bad Request"),
      req.method === "HEAD"
    );
    return;
  }
  if (url.pathname === "/api/bikes") {
    handleBikesApi(req, res);
    return;
  }
  handleStatic(req, res, url.pathname);
});

let currentPort = INITIAL_PORT;
let attempts = 0;

server.on("error", (error) => {
  if (
    !HAS_EXPLICIT_PORT &&
    (error.code === "EADDRINUSE" || error.code === "EACCES") &&
    attempts < MAX_PORT_RETRIES
  ) {
    attempts += 1;
    currentPort += 1;
    server.listen(currentPort, HOST);
    return;
  }
  console.error(`無法在 ${HOST}:${currentPort} 啟動伺服器（${error.code || error.message}）`);
  process.exit(1);
});

server.on("listening", () => {
  const { port } = server.address();
  const isWildcard = HOST === "0.0.0.0" || HOST === "::";
  const displayHost = isWildcard ? "localhost" : HOST.includes(":") ? `[${HOST}]` : HOST;
  console.log(`Luzhou Transit Hub listening on http://${displayHost}:${port}`);
  if (isWildcard) console.log(`（也接受區網連線，綁定 ${HOST}:${port}）`);
});

server.listen(currentPort, HOST);
