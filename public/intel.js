// Empire dashboard: an intel sidebar for the operator's corporation and New
// Eden at large (trade routes, mining, combat, wars, kills, structures), map
// overlays, and orders that send the corporation's bots to a system.

const INTEL_MS = 20000;
const STORE_KEY = "territoryMap.corporation";
const TABS = [["corp", "My corp"], ["threats", "Threats"], ["trade", "Trade"], ["mining", "Mining"], ["conflict", "Conflict"], ["structures", "Structures"]];
const STATE_LABELS = { 2: "Anchoring", 100: "Online", 101: "Fitting", 102: "Onlining", 110: "Online", 111: "Armor reinforced",
  112: "Armor vulnerable", 113: "Hull reinforced", 114: "Hull vulnerable", 115: "Anchor vulnerable", 116: "Deploying", 118: "Invulnerable" };
const ACTIVITY_LABELS = { mine: "Mining", sell: "Selling", "trade-run": "Trade runs", haul: "Hauling", combat: "Combat", "pi-collect": "Planetary collection",
  colony: "Planetary setup", industry: "Industry", upgrade: "Ship upgrades", fit: "Fitting", relocate: "Relocating", sovereignty: "Sovereignty",
  "agent-mission": "Missions", "alliance-courier": "Alliance courier", "structure-procurement": "Buying structures",
  "structure-deployment": "Anchoring structures", "structure-core-install": "Installing cores", "structure-service-provision": "Fuelling structures",
  "fleet-follow": "Fleet", "fleet-duty": "Fleet", "fleet-attack": "Fleet attack", "threat-retreat": "Retreating" };
// One colour per kind of work, used for routes, chips, the Activity map mode
// and legends, so a task looks the same everywhere.
const TASK_COLORS = {
  mine: "#4ade80", combat: "#f87171", sell: "#facc15", "trade-run": "#fb923c", haul: "#a78bfa",
  "alliance-courier": "#f472b6", "structure-procurement": "#e879f9", "pi-collect": "#22d3ee", colony: "#22d3ee",
  industry: "#60a5fa", sovereignty: "#c084fc", "agent-mission": "#fde68a", upgrade: "#94a3b8", fit: "#94a3b8",
  relocate: "#64748b", "structure-deployment": "#e879f9", "structure-core-install": "#e879f9",
  "structure-service-provision": "#e879f9", "fleet-follow": "#fca5a5", "fleet-duty": "#fca5a5", "fleet-attack": "#ef4444",
};
const taskColor = (kind) => TASK_COLORS[kind] || "#9ca3af";
const swatch = (kind) => `<i class="swatch" style="background:${taskColor(kind)}"></i>`;

let ctx = null;
const ui = { tab: "corp", corporationID: 0, intel: null, myRoutesOnly: false, routes: false, order: { message: "", error: false, count: 5 }, corporations: [] };
let routeLines = null;

const storage = {
  get() { try { return Number(localStorage.getItem(STORE_KEY)) || 0; } catch (_) { return 0; } },
  set(value) { try { localStorage.setItem(STORE_KEY, String(value)); } catch (_) { /* private mode */ } },
};

// ---------------------------------------------------------------- helpers

const sys = (id) => ctx.state.byID.get(Number(id));
const corpLabel = (id) => ui.intel?.corporations?.[id] || ctx.state.live?.corporations?.[id] || (id ? `Corporation ${id}` : "Unknown");
const ownerLabel = (id, kind) => (kind === "a" ? ui.intel?.alliances?.[id] || `Alliance ${id}` : corpLabel(id));
function flyLink(id) {
  const system = sys(id);
  if (!system) return `<span class="muted">System ${Number(id)}</span>`;
  return `<a href="#" data-fly="${system.id}">${ctx.esc(system.name)}</a> <span class="${secClass(system.sec)}">${system.sec.toFixed(1)}</span>`;
}
function secClass(sec) { return sec >= 0.5 ? "sec-high" : sec > 0 ? "sec-low" : "sec-null"; }
function ago(ms) {
  if (!ms) return "";
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} d ago`;
}
const section = (title, body) => `<section class="intel-section"><h3>${title}</h3>${body}</section>`;
const empty = (text) => `<p class="muted">${text}</p>`;
const top = (object, limit) => Object.entries(object || {}).sort((a, b) => (Array.isArray(b[1]) ? b[1][0] : b[1]) - (Array.isArray(a[1]) ? a[1][0] : a[1])).slice(0, limit);

// ---------------------------------------------------------------- tabs

function corpTab() {
  const corp = ui.intel?.corporation;
  if (!ui.corporationID) return empty("Choose your corporation above.");
  if (!corp) return empty("Loading…");
  const esc = ctx.esc;
  const allianceName = corp.allianceID ? ui.intel.alliances[corp.allianceID] : "";
  const activity = top(corp.activity, 14).map(([kind, count]) => `<span class="chip">${swatch(kind)}${esc(ACTIVITY_LABELS[kind] || kind)} <b>${count}</b></span>`).join("");
  const owned = corp.owned || [];
  const claims = `${owned.length ? `<p><b>Held by sovereignty (${owned.length})</b></p><ul class="intel-list">${owned.map((id) => `<li>${flyLink(id)}</li>`).join("")}</ul>` : ""}
    ${corp.claims.length
      ? `<p><b>Open claims (${corp.claims.length}/5)</b> <span class="muted">captured when your pilots take their sovereignty hubs</span></p><ul class="intel-list">${corp.claims.map((id) => `<li>${flyLink(id)}${corp.anchors.includes(id) ? ' <span class="muted">station system</span>' : ""}</li>`).join("")}</ul>`
      : corp.anchors.length || owned.length
        ? empty("No open claims. Pick an expansion option below and claim it from the system panel.")
        : empty("No territory. Anchor an Upwell station in null-sec to start claiming.")}`;
  // Expansion: null-sec systems one jump from its claims.
  const claimed = new Set([...corp.claims, ...owned]);
  const options = new Map();
  for (const id of [...corp.claims, ...owned, ...corp.anchors]) for (const next of ctx.neighbours(id)) {
    const system = sys(next);
    if (system && system.sec <= 0 && !claimed.has(next)) options.set(next, system);
  }
  const claimants = (id) => Object.entries(ctx.state.live?.claims || {}).filter(([, list]) => list.includes(id)).map(([c]) => corpLabel(c));
  const expansion = corp.claims.length < 5 && options.size
    ? section("Expansion options", `<ul class="intel-list">${[...options.keys()].sort((a, b) => claimants(a).length - claimants(b).length || a - b).slice(0, 10)
      .map((id) => `<li>${flyLink(id)} <span class="muted">${claimants(id).length ? `claimed by ${esc(claimants(id).join(", "))}` : "unclaimed"}</span></li>`).join("")}</ul>`)
    : "";
  const structures = corp.structures.length
    ? `<table><tbody>${corp.structures.map(([, typeID, systemID, state, name]) =>
      `<tr><td>${esc(name || ui.intel.structureTypes[typeID] || "Structure")}<br><span class="muted">${esc(ui.intel.structureTypes[typeID] || "")}</span></td><td>${flyLink(systemID)}<br><span class="muted">${esc(STATE_LABELS[state] || "Unknown state")}</span></td></tr>`).join("")}</tbody></table>`
    : empty("No structures.");
  const wars = corp.wars.length
    ? `<ul class="intel-list">${ui.intel.wars.filter((war) => corp.wars.includes(war[0])).map((war) => {
      const mine = war[1] === corp.corporationID || war[1] === corp.allianceID;
      return `<li>${mine ? "At war with" : "Attacked by"} <b>${esc(ownerLabel(mine ? war[3] : war[1], mine ? war[4] : war[2]))}</b> <span class="muted">${war[5] ? `since ${ago(war[5])}` : "starting"}${war[6] ? " · mutual" : ""}</span></li>`;
    }).join("")}</ul>`
    : empty("Not at war.");
  const online = corp.online.length
    ? `<ul class="intel-list">${corp.online.map(([, name, , systemID]) => `<li>${esc(name)} <span class="muted">in</span> ${flyLink(systemID)}</li>`).join("")}</ul>`
    : empty("No members online.");
  const threats = corp.threats.filter((t) => t[6] >= 2).length;
  return `
    <div class="intel-corp">
      <h2>${esc(corp.name)}${corp.ticker ? ` <span class="muted">[${esc(corp.ticker)}]</span>` : ""}</h2>
      <p class="muted">${allianceName ? `${esc(allianceName)} · ` : ""}${corp.memberCount} members · ${corp.botCount} bots · ${corp.botRun ? "bot-run" : "player-run"}</p>
      <div class="intel-stats">
        <div><b>${owned.length}</b><span>held</span></div>
        <div><b>${corp.claims.length}/5</b><span>claims</span></div>
        <div><b>${corp.structures.length}</b><span>structures</span></div>
        <div><b>${corp.wars.length}</b><span>wars</span></div>
        <div class="${threats ? "bad" : ""}"><b>${threats}</b><span>threats</span></div>
      </div>
    </div>
    ${section("Online pilots", online)}
    ${section("What its bots are doing", activity || empty("No bot work right now."))}
    ${corp.pendingDispatch ? `<p class="muted">${corp.pendingDispatch} pilot(s) switching to your orders.</p>` : ""}
    ${section("Territory", claims)}
    ${expansion}
    ${section("Structures", structures)}
    ${section("Wars", wars)}`;
}

function threatsTab() {
  const corp = ui.intel?.corporation;
  if (!corp) return empty(ui.corporationID ? "Loading…" : "Choose your corporation above.");
  if (!corp.threats.length) return empty("Nothing hostile in or next to your space: no war targets, no kills in the last hour, no contested claims.");
  return `<p class="muted">Your space is your claims, structures and the systems your pilots are in, plus every system one jump away.</p>
    <table><tbody>${corp.threats.map(([systemID, where, hostiles, hostileCorp, kills, contested, level]) => `
      <tr class="${level >= 3 ? "threat-high" : ""}"><td>${flyLink(systemID)}<br><span class="muted">${where === "home" ? "your space" : "next door"}</span></td>
      <td>${[hostiles ? `${hostiles} war target${hostiles === 1 ? "" : "s"} (${ctx.esc(corpLabel(hostileCorp))})` : "",
        kills ? `${kills} kill${kills === 1 ? "" : "s"} this hour` : "", contested ? "contested claim" : ""].filter(Boolean).join("<br>")}</td></tr>`).join("")}</tbody></table>`;
}

function routeList() {
  if (!ui.intel) return [];
  return ui.myRoutesOnly
    ? (ui.intel.corporation?.routes || []).map(([a, b, n, kind, path]) => [a, b, n, kind, ui.corporationID, path])
    : ui.intel.routes;
}

function tradeTab() {
  if (!ui.intel) return empty("Loading…");
  const routes = routeList();
  const kinds = ui.intel.routeKinds || {};
  return `
    <label class="intel-check"><input type="checkbox" id="routes-mine"${ui.myRoutesOnly ? " checked" : ""}> Only my corporation's routes</label>
    <label class="intel-check"><input type="checkbox" id="routes-map"${ui.routes ? " checked" : ""}> Draw routes on the map</label>
    <p class="muted">Bot cargo runs happening now. Line colours: ${Object.entries(kinds).map(([kind, label]) => `${swatch(kind)}${ctx.esc(label)}`).join(" · ")}.</p>
    ${routes.length ? `<table><tbody>${routes.slice(0, 50).map(([a, b, count, kind, corpID, path]) => `
      <tr><td>${flyLink(a)} → ${flyLink(b)}<br><span class="muted">${swatch(kind)}${ctx.esc(kinds[kind] || kind)} · ${ctx.esc(corpLabel(corpID))}${Array.isArray(path) && path.length > 1 ? ` · ${path.length - 1} jump${path.length === 2 ? "" : "s"}` : ""}</span></td><td>${count}</td></tr>`).join("")}</tbody></table>`
      : empty("No cargo runs right now.")}`;
}

function miningTab() {
  if (!ui.intel) return empty("Loading…");
  const mine = ui.intel.corporation?.mining || {};
  const rows = top(ui.intel.mining, 30);
  const combat = top(ui.intel.combat, 15);
  return `
    ${section("Where bots are mining", rows.length ? `<table><tbody>${rows.map(([id, count]) =>
      `<tr><td>${flyLink(id)}</td><td>${count}${mine[id] ? ` <span class="muted">(${mine[id]} yours)</span>` : ""}</td></tr>`).join("")}</tbody></table>` : empty("Nobody is mining right now."))}
    ${section("Where bots are fighting", combat.length ? `<table><tbody>${combat.map(([id, count]) =>
      `<tr><td>${flyLink(id)}</td><td>${count}</td></tr>`).join("")}</tbody></table>` : empty("No combat patrols right now."))}`;
}

function conflictTab() {
  if (!ui.intel) return empty("Loading…");
  const esc = ctx.esc;
  const wars = ui.intel.wars.slice().sort((a, b) => b[5] - a[5]).slice(0, 30);
  const kills = top(ui.intel.kills, 15);
  return `
    ${section(`Wars (${ui.intel.wars.length})`, wars.length ? `<ul class="intel-list">${wars.map((war) =>
      `<li><b>${esc(ownerLabel(war[1], war[2]))}</b> vs <b>${esc(ownerLabel(war[3], war[4]))}</b> <span class="muted">${war[5] ? ago(war[5]) : "starting"}${war[6] ? " · mutual" : ""}</span></li>`).join("")}</ul>` : empty("No wars."))}
    ${section("Kills in the last 24 hours", kills.length ? `<table><tbody>${kills.map(([id, [day, hour]]) =>
      `<tr><td>${flyLink(id)}</td><td>${day}${hour ? ` <span class="muted">(${hour} this hour)</span>` : ""}</td></tr>`).join("")}</tbody></table>` : empty("No kills."))}
    ${section("Latest kills", ui.intel.recentKills.length ? `<ul class="intel-list">${ui.intel.recentKills.slice(0, 25).map(([at, systemID, victimCorp, shipTypeID, killerCorp]) =>
      `<li>${esc(ui.intel.shipNames[shipTypeID] || "Ship")} of <b>${esc(corpLabel(victimCorp))}</b>, killed by ${esc(corpLabel(killerCorp))} in ${flyLink(systemID)} <span class="muted">${ago(at)}</span></li>`).join("")}</ul>` : empty("No kills."))}`;
}

function structuresTab() {
  if (!ui.intel) return empty("Loading…");
  const owners = new Map();
  const systems = [];
  for (const [systemID, list] of Object.entries(ui.intel.structures)) {
    systems.push([systemID, list.length]);
    for (const entry of list) owners.set(entry[2], (owners.get(entry[2]) || 0) + 1);
  }
  const topOwners = [...owners].sort((a, b) => b[1] - a[1]).slice(0, 15);
  return `
    ${section("Biggest structure owners", topOwners.length ? `<table><tbody>${topOwners.map(([id, count]) =>
      `<tr><td>${ctx.esc(corpLabel(id))}</td><td>${count}</td></tr>`).join("")}</tbody></table>` : empty("No structures."))}
    ${section("Busiest systems", `<table><tbody>${systems.sort((a, b) => b[1] - a[1]).slice(0, 15).map(([id, count]) =>
      `<tr><td>${flyLink(id)}</td><td>${count}</td></tr>`).join("")}</tbody></table>`)}`;
}

const RENDER = { corp: corpTab, threats: threatsTab, trade: tradeTab, mining: miningTab, conflict: conflictTab, structures: structuresTab };

function render() {
  const body = ctx.$("intel-body");
  if (!body) return;
  if (body.contains(document.activeElement) && document.activeElement.tagName === "INPUT" && document.activeElement.type !== "checkbox") return;
  const scroll = body.scrollTop;
  body.innerHTML = RENDER[ui.tab]();
  body.scrollTop = scroll;
  const threats = ui.intel?.corporation?.threats?.filter((t) => t[6] >= 2).length || 0;
  for (const button of document.querySelectorAll("[data-tab]")) {
    button.setAttribute("aria-selected", String(button.dataset.tab === ui.tab));
    if (button.dataset.tab === "threats") button.innerHTML = `Threats${threats ? ` <span class="badge">${threats}</span>` : ""}`;
  }
  const routesMine = ctx.$("routes-mine");
  if (routesMine) routesMine.addEventListener("change", () => { ui.myRoutesOnly = routesMine.checked; drawRoutes(); render(); });
  const routesMap = ctx.$("routes-map");
  if (routesMap) routesMap.addEventListener("change", () => { setRoutes(routesMap.checked); });
}

// ---------------------------------------------------------------- map overlays

function setRoutes(on) {
  ui.routes = on;
  ctx.$("routes-toggle")?.setAttribute("aria-pressed", String(on));
  drawRoutes();
  if (ui.tab === "trade") render();
}

function drawRoutes() {
  const { THREE, scene } = ctx;
  if (routeLines) { scene.remove(routeLines); routeLines.geometry.dispose(); routeLines.material.dispose(); routeLines = null; }
  if (!ui.routes) return;
  const positions = [];
  const colors = [];
  for (const [a, b, count, kind, , path] of routeList()) {
    // Follow the stargate route bots fly (older add-ons send only the ends).
    const stops = (Array.isArray(path) && path.length > 1 ? path : [a, b]).map(sys);
    if (stops.some((stop) => !stop)) continue;
    const color = new THREE.Color(taskColor(kind)).multiplyScalar(0.55 + Math.min(0.45, count / 20));
    for (let index = 1; index < stops.length; index += 1) {
      const from = stops[index - 1].position;
      const to = stops[index].position;
      positions.push(from.x, from.y, from.z, to.x, to.y, to.z);
      colors.push(color.r, color.g, color.b, color.r, color.g, color.b);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(colors), 3));
  routeLines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85, depthWrite: false }));
  scene.add(routeLines);
}

export function intelColor(system, dim) {
  const { THREE, css } = ctx;
  if (ctx.state.mode === "activity") {
    const entry = ui.intel?.activityBySystem?.[system.id];
    if (!entry) return dim.multiplyScalar(0.75);
    return new THREE.Color(taskColor(entry[0])).multiplyScalar(0.55 + Math.min(0.45, Math.log10(entry[1] + 1) / 2));
  }
  if (ctx.state.mode === "mining") {
    const count = ui.intel?.mining?.[system.id] || 0;
    if (!count) return dim.multiplyScalar(0.75);
    return new THREE.Color(css("--good")).lerp(new THREE.Color(css("--warn")), Math.min(1, Math.log10(count + 1) / 1.5));
  }
  const kills = ui.intel?.kills?.[system.id];
  if (!kills) return dim.multiplyScalar(0.75);
  return new THREE.Color(css("--warn")).lerp(new THREE.Color(css("--bad")), Math.min(1, Math.log10(kills[0] + 1) / 1.5));
}

export function intelLegendRows(mode) {
  const { css } = ctx;
  if (mode === "activity") {
    const counts = new Map();
    for (const [kind, n] of Object.values(ui.intel?.activityBySystem || {})) counts.set(kind, (counts.get(kind) || 0) + n);
    const rows = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([kind, n]) => [taskColor(kind), `${ACTIVITY_LABELS[kind] || kind} (${n})`]);
    return [...rows, [css("--faint"), "Colour = the main job in each system"]];
  }
  if (mode === "mining") return [[css("--good"), "A few miners"], [css("--warn"), "30+ miners"], [css("--faint"), "No mining"]];
  return [[css("--warn"), "A kill in the last 24 hours"], [css("--bad"), "30+ kills"], [css("--faint"), "No kills"]];
}

export function intelTooltip(system) {
  const parts = [];
  const mining = ui.intel?.mining?.[system.id];
  const kills = ui.intel?.kills?.[system.id];
  const main = ui.intel?.activityBySystem?.[system.id];
  if (main) parts.push(`${ACTIVITY_LABELS[main[0]] || main[0]}`);
  if (mining) parts.push(`${mining} mining`);
  if (kills) parts.push(`${kills[0]} kills today`);
  return parts.length ? ` · ${parts.join(" · ")}` : "";
}

// ---------------------------------------------------------------- system drawer

export function intelDrawerHTML(system) {
  if (!ui.intel) return "";
  const esc = ctx.esc;
  const mining = ui.intel.mining[system.id] || 0;
  const combat = ui.intel.combat[system.id] || 0;
  const kills = ui.intel.kills[system.id] || [0, 0];
  const structures = ui.intel.structures[system.id] || [];
  const routes = ui.intel.routes.filter(([a, b]) => a === system.id || b === system.id).reduce((sum, r) => sum + r[2], 0);
  const corp = ui.intel.corporation;
  const orders = corp && corp.botCount
    ? `<h3 class="map-section">Orders for ${esc(corp.name)}</h3>
      <div class="map-order">
        <label class="muted" for="order-count">Pilots</label>
        <input class="field" id="order-count" type="number" min="1" max="20" value="${ui.order.count}">
        <button class="btn" type="button" data-order="mine">Mine here</button>
        <button class="btn" type="button" data-order="defend">Gate camp + patrol</button>
      </div>
      <p class="muted map-rule"><b>Mine here</b>: miners work the system's belts and sell or haul home. <b>Gate camp + patrol</b>: half the pilots camp the system's stargates, half patrol its belts and anomalies, engaging legal targets. Idle pilots go first; busy ones drop their current job and follow within two minutes. Both need a station in the system (NPC, or one of your Upwell stations); mining also needs belts.</p>
      ${ui.order.message && ui.order.systemID === system.id ? `<p class="${ui.order.error ? "map-error" : "muted"}" role="status">${esc(ui.order.message)}</p>` : ""}`
    : "";
  return `
    <h3 class="map-section">Intel</h3>
    <dl>
      ${ui.intel.activityBySystem?.[system.id] ? `<dt>Main job</dt><dd>${swatch(ui.intel.activityBySystem[system.id][0])}${esc(ACTIVITY_LABELS[ui.intel.activityBySystem[system.id][0]] || ui.intel.activityBySystem[system.id][0])}</dd>` : ""}
      <dt>Mining</dt><dd>${mining ? `${mining} pilot${mining === 1 ? "" : "s"}` : "None"}</dd>
      <dt>Combat</dt><dd>${combat ? `${combat} pilot${combat === 1 ? "" : "s"}` : "None"}</dd>
      <dt>Kills</dt><dd>${kills[0] ? `${kills[0]} today${kills[1] ? `, ${kills[1]} this hour` : ""}` : "None today"}</dd>
      <dt>Cargo runs</dt><dd>${routes || "None"}</dd>
    </dl>
    ${structures.length ? `<table><tbody>${structures.map(([, typeID, owner, state, name]) =>
      `<tr><td>${esc(name || ui.intel.structureTypes[typeID] || "Structure")}<br><span class="muted">${esc(corpLabel(owner))}</span></td><td>${esc(STATE_LABELS[state] || "")}</td></tr>`).join("")}</tbody></table>` : ""}
    ${orders}`;
}

export function bindIntelDrawer(system) {
  const count = ctx.$("order-count");
  if (count) count.addEventListener("change", () => { ui.order.count = Math.min(20, Math.max(1, Number(count.value) || 5)); });
  for (const button of document.querySelectorAll("[data-order]")) {
    button.addEventListener("click", () => sendOrder(button.dataset.order, system));
  }
}

async function sendOrder(action, system) {
  ui.order = { ...ui.order, systemID: system.id, message: action === "mine" ? "Sending miners…" : "Sending gate campers and patrols…", error: false };
  ctx.renderDrawer();
  try {
    const response = await fetch("/api/map/command", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ corporationID: ui.corporationID, systemID: system.id, action, count: ui.order.count }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.message || `HTTP ${response.status}`);
    ui.order.message = result.message;
    refresh(true);
  } catch (error) {
    ui.order = { ...ui.order, message: error.message, error: true };
  }
  ctx.renderDrawer();
}

// ---------------------------------------------------------------- data

let timer = 0;
async function refresh(soon) {
  clearTimeout(timer);
  if (!document.hidden) {
    try {
      ui.intel = await ctx.getJSON(`/api/map/intel?corp=${ui.corporationID || 0}`);
      if (!ui.corporationID && ui.intel.suggestedCorporationID) {
        chooseCorporation(ui.intel.suggestedCorporationID, false);
        return;
      }
      render();
      if (ui.routes) drawRoutes();
      if (["mining", "kills", "activity"].includes(ctx.state.mode)) ctx.recolor();
      if (ctx.state.selected && !ctx.$("drawer").contains(document.activeElement)) ctx.renderDrawer();
    } catch (_) { /* EveJS busy: keep the last intel */ }
  }
  timer = setTimeout(refresh, soon === true ? 4000 : INTEL_MS);
}

function chooseCorporation(id, remember = true) {
  ui.corporationID = Number(id) || 0;
  if (remember) storage.set(ui.corporationID);
  ctx.onCorporation(ui.corporationID);
  const pick = ctx.$("my-corp");
  if (pick && pick.value !== String(ui.corporationID)) fillCorporations();
  if (ui.intel) ui.intel.corporation = null;
  render();
  refresh();
}

async function fillCorporations() {
  try { ui.corporations = (await ctx.getJSON("/api/map/corporations")).corporations || []; } catch (_) { /* keep */ }
  const pick = ctx.$("my-corp");
  const known = ui.corporations.some(([id]) => id === ui.corporationID);
  pick.innerHTML = `<option value="0">Choose your corporation…</option>${ui.corporationID && !known ? `<option value="${ui.corporationID}">${ctx.esc(corpLabel(ui.corporationID))}</option>` : ""}${
    ui.corporations.map(([id, name, bots]) => `<option value="${id}">${ctx.esc(name)}${bots ? ` (${bots} bots)` : ""}</option>`).join("")}`;
  pick.value = String(ui.corporationID);
}

export function initIntel(context) {
  ctx = context;
  ui.corporationID = storage.get();
  ctx.onCorporation(ui.corporationID);
  const tabs = ctx.$("intel-tabs");
  tabs.innerHTML = TABS.map(([id, label]) => `<button class="tab" type="button" role="tab" data-tab="${id}" aria-selected="${id === ui.tab}">${label}</button>`).join("");
  tabs.addEventListener("click", (event) => {
    const button = event.target.closest("[data-tab]");
    if (!button) return;
    ui.tab = button.dataset.tab;
    ctx.$("intel-body").scrollTop = 0;
    render();
  });
  ctx.$("intel-body").addEventListener("click", (event) => {
    const link = event.target.closest("[data-fly]");
    if (!link) return;
    event.preventDefault();
    const system = sys(link.dataset.fly);
    if (system) ctx.select(system, true);
  });
  ctx.$("my-corp").addEventListener("change", (event) => chooseCorporation(event.target.value));
  ctx.$("routes-toggle").addEventListener("click", () => setRoutes(!ui.routes));
  const panel = ctx.$("intel");
  const toggle = (open) => {
    panel.hidden = !open;
    ctx.$("intel-open").hidden = open;
    document.body.classList.toggle("intel-closed", !open);
  };
  ctx.$("intel-close").addEventListener("click", () => toggle(false));
  ctx.$("intel-open").addEventListener("click", () => toggle(true));
  fillCorporations();
  render();
  refresh();
}

export const intelState = ui;

// Redraw overlays after the map changes between 2D and 3D.
export function redrawIntelOverlays() {
  if (ctx) drawRoutes();
}
