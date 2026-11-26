"use strict";

// Territory Map for EveJS: serves the 3D map and relays read-only map data
// from the Playerbots private API. Runs in its own container next to
// Playerbots; it never talks to the game client or the database directly.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PORT = Number(process.env.TERRITORY_MAP_PORT || 8090);
const HOST = process.env.TERRITORY_MAP_HOST || "0.0.0.0";
const API = String(process.env.EVEJS_PLAYER_BOTS_ADDON_URL || "http://server:26004").replace(/\/+$/, "");
const TOKEN = String(process.env.EVEJS_PLAYER_BOTS_ADDON_TOKEN || "");
const LIVE_CACHE_MS = Math.max(1000, Number(process.env.TERRITORY_MAP_LIVE_CACHE_MS || 5000));
const TIMEOUT_MS = 30_000;
const PUBLIC = path.join(__dirname, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json" };
const HEADERS = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
};

let staticMap = null;
const live = { at: 0, body: null, pending: null };

function log(level, message) {
  console.log(`[territory-map] ${new Date().toISOString()} ${level} ${message}`);
}

async function upstream(pathname) {
  const response = await fetch(`${API}${pathname}`, {
    headers: { authorization: `Bearer ${TOKEN}`, accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Playerbots answered ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

async function readStatic() {
  // The starmap never changes while EveJS runs; keep the first good answer.
  if (!staticMap) staticMap = await upstream("/v1/map/static");
  return staticMap;
}

function readLive() {
  if (live.body && Date.now() - live.at < LIVE_CACHE_MS) return Promise.resolve(live.body);
  if (live.pending) return live.pending;
  live.pending = upstream("/v1/map/live").then((body) => {
    live.body = body;
    live.at = Date.now();
    return body;
  }).finally(() => { live.pending = null; });
  return live.pending;
}

function send(response, status, body, type = "application/json") {
  response.writeHead(status, { ...HEADERS, "content-type": type, "cache-control": "no-store" });
  response.end(body);
}

async function serveApi(response, read) {
  try {
    send(response, 200, await read());
  } catch (error) {
    log("WARN", `map data unavailable: ${error.message}`);
    send(response, 503, JSON.stringify({ error: "EVEJS_BUSY", message: "EveJS did not answer; the map keeps trying." }));
  }
}

function serveFile(response, pathname) {
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const file = path.resolve(PUBLIC, relative);
  if (!file.startsWith(PUBLIC + path.sep)) return send(response, 404, "Not found.", "text/plain");
  fs.readFile(file, (error, data) => {
    if (error) return send(response, 404, "Not found.", "text/plain");
    response.writeHead(200, { ...HEADERS, "content-type": TYPES[path.extname(file)] || "application/octet-stream",
      "cache-control": relative.startsWith("vendor/") ? "public, max-age=86400" : "no-cache" });
    response.end(data);
  });
}

const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  if (request.method !== "GET") return send(response, 405, JSON.stringify({ error: "METHOD_NOT_ALLOWED" }));
  if (pathname === "/api/health") return send(response, 200, JSON.stringify({ ok: true }));
  if (pathname === "/api/map/static") return serveApi(response, readStatic);
  if (pathname === "/api/map/live") return serveApi(response, readLive);
  return serveFile(response, pathname);
});

if (require.main === module) {
  if (!TOKEN) log("WARN", "EVEJS_PLAYER_BOTS_ADDON_TOKEN is empty; Playerbots will refuse map requests.");
  server.listen(PORT, HOST, () => log("INFO", `map on http://${HOST}:${PORT}, data from ${API}`));
}

module.exports = { server, serveFile };
