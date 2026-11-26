"use strict";
// The map server relays Playerbots map data with the add-on token and serves only its own files.
const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

test("relays map data with the token and keeps files inside public/", async () => {
  const seen = [];
  const api = http.createServer((request, response) => {
    seen.push([request.url, request.headers.authorization]);
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(request.url === "/v1/map/static"
      ? { systems: [[30000142, "Jita", 1, 2, 3, 0.95, 10000002, 20000020]], links: [], names: {} }
      : { bots: { 30000142: [[1, "Pilot", 98000001, 1]] }, sovereignty: {}, corporations: {}, alliances: {} }));
  }).listen(0);
  await new Promise((resolve) => api.once("listening", resolve));
  process.env.EVEJS_PLAYER_BOTS_ADDON_URL = `http://127.0.0.1:${api.address().port}`;
  process.env.EVEJS_PLAYER_BOTS_ADDON_TOKEN = "secret";
  const { server } = require("../server.js");
  server.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const map = await (await fetch(`${base}/api/map/static`)).json();
  assert.equal(map.systems[0][1], "Jita");
  const live = await (await fetch(`${base}/api/map/live`)).json();
  assert.equal(live.bots[30000142][0][1], "Pilot");
  await fetch(`${base}/api/map/static`);
  assert.equal(seen.filter(([url]) => url === "/v1/map/static").length, 1, "the static map is fetched once");
  assert.ok(seen.every(([, auth]) => auth === "Bearer secret"));
  assert.match(await (await fetch(`${base}/`)).text(), /Territory Map/);
  assert.equal((await fetch(`${base}/..%2fserver.js`)).status, 404);
  assert.equal((await fetch(`${base}/api/map/live`, { method: "POST" })).status, 405);
  server.close(); api.close();
});
