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

async function upstream(pathname, options = {}) {
  const response = await fetch(`${API}${pathname}`, {
    method: options.method || "GET",
    headers: { authorization: `Bearer ${TOKEN}`, accept: "application/json",
      ...(options.body ? { "content-type": "application/json" } : {}) },
    body: options.body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok && !options.passStatus) throw new Error(`Playerbots answered ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  return options.passStatus ? { status: response.status, body } : body;
}

let staticMapAt = 0;
async function readStatic() {
  // The starmap rarely changes; refresh it hourly so an updated add-on (new
  // fields such as star classes) shows up without restarting the map.
  if (!staticMap || Date.now() - staticMapAt > 3_600_000) {
    try {
      staticMap = await upstream("/v1/map/static");
      staticMapAt = Date.now();
    } catch (error) {
      if (!staticMap) throw error;
    }
  }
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

// Intel per corporation, cached briefly and shared between open tabs.
const intel = new Map();
function readIntel(corp) {
  const entry = intel.get(corp) || {};
  if (entry.body && Date.now() - entry.at < LIVE_CACHE_MS * 2) return Promise.resolve(entry.body);
  if (entry.pending) return entry.pending;
  entry.pending = upstream(`/v1/map/intel?corp=${corp}`).then((body) => {
    if (intel.size > 20) intel.clear();
    intel.set(corp, { body, at: Date.now() });
    return body;
  }).finally(() => { entry.pending = null; });
  intel.set(corp, entry);
  return entry.pending;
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

function readRequestBody(request, limit = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) { request.removeAllListeners("data"); request.resume(); reject(new Error("TOO_LARGE")); return; }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

// Claim management. The map listens on 127.0.0.1 by default, so whoever can
// open it is the operator; a cross-site page must not be able to post here.
async function serveClaim(request, response, action) {
  const origin = request.headers.origin;
  if (origin && origin !== `http://${request.headers.host}`) {
    return send(response, 403, JSON.stringify({ error: "FORBIDDEN", message: "Cross-site request refused." }));
  }
  if (!String(request.headers["content-type"] || "").startsWith("application/json")) {
    return send(response, 415, JSON.stringify({ error: "JSON_REQUIRED", message: "Send JSON." }));
  }
  let input;
  try { input = JSON.parse(await readRequestBody(request) || "{}"); } catch (error) {
    if (error.message === "TOO_LARGE") {
      response.setHeader("connection", "close");
      return send(response, 413, JSON.stringify({ error: "TOO_LARGE", message: "Request too large." }));
    }
    return send(response, 400, JSON.stringify({ error: "BAD_REQUEST", message: "Invalid JSON." }));
  }
  if (!input || typeof input !== "object") return send(response, 400, JSON.stringify({ error: "BAD_REQUEST", message: "Send a JSON object." }));
  const body = JSON.stringify({ corporationID: Number(input.corporationID) || 0, systemID: Number(input.systemID) || 0,
    ...(action === "command" ? { action: String(input.action || "").slice(0, 20), count: Number(input.count) || 0 } : {}) });
  try {
    const result = await upstream(`/v1/map/${action}`, { method: "POST", body, passStatus: true });
    live.at = 0; // show the change on the next refresh
    intel.clear();
    send(response, result.status, result.body);
  } catch (error) {
    log("WARN", `${action} failed: ${error.message}`);
    send(response, 503, JSON.stringify({ error: "EVEJS_BUSY", message: "EveJS did not answer; try again." }));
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
  const { pathname, search } = new URL(request.url, "http://localhost");
  if (request.method === "POST" && (pathname === "/api/map/claim" || pathname === "/api/map/unclaim" || pathname === "/api/map/command")) {
    return serveClaim(request, response, pathname.slice(9));
  }
  if (request.method !== "GET") return send(response, 405, JSON.stringify({ error: "METHOD_NOT_ALLOWED" }));
  if (pathname === "/api/health") return send(response, 200, JSON.stringify({ ok: true }));
  if (pathname === "/api/map/static") return serveApi(response, readStatic);
  if (pathname === "/api/map/live") return serveApi(response, readLive);
  if (pathname === "/api/map/intel") {
    const corp = Math.trunc(Number(new URLSearchParams(search).get("corp"))) || 0;
    return serveApi(response, () => readIntel(corp));
  }
  if (pathname === "/api/map/corporations") {
    const q = new URLSearchParams(search).get("q") || "";
    return serveApi(response, () => upstream(`/v1/map/corporations?q=${encodeURIComponent(q.slice(0, 80))}`));
  }
  return serveFile(response, pathname);
});

if (require.main === module) {
  if (!TOKEN) log("WARN", "EVEJS_PLAYER_BOTS_ADDON_TOKEN is empty; Playerbots will refuse map requests.");
  server.listen(PORT, HOST, () => log("INFO", `map on http://${HOST}:${PORT}, data from ${API}`));
}

module.exports = { server, serveFile };
