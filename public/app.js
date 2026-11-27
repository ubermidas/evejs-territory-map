// Territory Map: a 3D starmap of New Eden from EveJS's own static data, with
// the Playerbots pilots in each system and live sovereignty.
import * as THREE from "./vendor/three.module.min.js";
import { OrbitControls } from "./vendor/OrbitControls.js";
import { initIntel, intelColor, intelLegendRows, intelTooltip, intelDrawerHTML, bindIntelDrawer } from "./intel.js";

const SCALE = 1e-15;            // EVE metres to scene units (New Eden is about 200 units across)
const KSPACE_MAX_ID = 31000000; // wormhole and abyssal systems are not on the starmap
const LIVE_MS = 15000;

const $ = (id) => document.getElementById(id);
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const state = { mode: "security", systems: [], byID: new Map(), byName: new Map(), live: null, selected: null, hovered: -1 };
const adjacency = new Map();
const neighbours = (id) => adjacency.get(Number(id)) || new Set();

// ---------------------------------------------------------------- scene

const canvas = $("map");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(css("--bg") || "#000");
const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 5000);
camera.position.set(0, 160, 220);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.zoomSpeed = 1.2;

function dotTexture() {
  const size = 64;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const gradient = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  gradient.addColorStop(0, "rgba(255,255,255,1)");
  gradient.addColorStop(0.35, "rgba(255,255,255,.9)");
  gradient.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = gradient;
  g.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

let points = null;
let selection = null;
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

function resize() {
  const { clientWidth: width, clientHeight: height } = canvas;
  renderer.setSize(width, height, false);
  camera.aspect = width / Math.max(1, height);
  camera.updateProjectionMatrix();
}

function frame() {
  controls.update();
  renderer.render(scene, camera);
  placeLabels();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- colours

function securityColor(sec) {
  if (sec >= 0.5) return new THREE.Color(css("--sec-high")).lerp(new THREE.Color(css("--accent")), (sec - 0.5) * 2);
  if (sec > 0) return new THREE.Color(css("--sec-low"));
  return new THREE.Color(css("--sec-null"));
}

// Distinct colours: owners get evenly spread hues (golden angle) in the order
// first seen, so neighbours on the map rarely look alike.
const ownerIndex = new Map();
function ownerColor(id) {
  if (!ownerIndex.has(id)) ownerIndex.set(id, ownerIndex.size);
  const index = ownerIndex.get(id);
  const lightness = [0.6, 0.48, 0.72][Math.floor(index / 9) % 3];
  return new THREE.Color().setHSL(((index * 137.508) % 360) / 360, 0.85, lightness);
}

// Give owners their colours in a stable order (by ID) the first time they appear.
function assignOwnerColors() {
  const keys = new Set();
  for (const [allianceID, corporationID] of Object.values(state.live?.sovereignty || {})) {
    keys.add(allianceID ? `a${allianceID}` : `c${corporationID}`);
    if (corporationID) keys.add(`c${corporationID}`);
  }
  for (const corporationID of Object.keys(state.live?.claims || {})) keys.add(`c${corporationID}`);
  [...keys].filter((key) => !ownerIndex.has(key)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .forEach((key) => ownerColor(key));
}

function ownerOf(id) {
  const sov = state.live?.sovereignty?.[id];
  if (!sov) return null;
  const [allianceID, corporationID] = sov;
  return allianceID
    ? { id: `a${allianceID}`, name: state.live.alliances[allianceID] || `Alliance ${allianceID}` }
    : { id: `c${corporationID}`, name: state.live.corporations[corporationID] || `Corporation ${corporationID}` };
}

function claimantsOf(id) {
  const out = [];
  for (const [corporationID, systems] of Object.entries(state.live?.claims || {})) {
    const index = systems.indexOf(id);
    if (index >= 0) out.push({ corporationID: Number(corporationID), hq: index === 0 });
  }
  return out;
}

// The corporation holding a system's sovereignty, if any.
const holderOf = (id) => Number(state.live?.sovereignty?.[id]?.[1]) || 0;

const corpName = (id) => state.live?.corporations?.[id] || (id ? `Corporation ${id}` : "");

function colorFor(system) {
  const dim = new THREE.Color(css("--faint"));
  if (state.mode === "security") return securityColor(system.sec);
  if (state.mode === "mining" || state.mode === "kills" || state.mode === "activity") return intelColor(system, dim);
  if (state.mode === "territory") {
    if (state.live?.contested?.[system.id]) return new THREE.Color(css("--bad"));
    const holder = holderOf(system.id);
    if (holder) return ownerColor(`c${holder}`);
    const claim = claimantsOf(system.id)[0];
    if (claim) return ownerColor(`c${claim.corporationID}`).multiplyScalar(0.6); // claimed, not yet captured
    return dim.multiplyScalar(system.sec > 0 ? 0.25 : 0.55); // claimable null-sec stands out a little
  }
  if (state.mode === "sovereignty") {
    const owner = ownerOf(system.id);
    return owner ? ownerColor(owner.id) : dim.multiplyScalar(0.3);
  }
  const count = state.live?.bots?.[system.id]?.length || 0;
  if (!count) return dim.multiplyScalar(0.5);
  return new THREE.Color(css("--accent")).lerp(new THREE.Color(css("--warn")), Math.min(1, Math.log10(count) / 2));
}

function recolor() {
  if (!points) return;
  const colors = points.geometry.getAttribute("color");
  state.systems.forEach((system, index) => {
    const c = colorFor(system);
    colors.setXYZ(index, c.r, c.g, c.b);
  });
  colors.needsUpdate = true;
  drawBubbles();
  renderLegend();
}

// ---------------------------------------------------------------- territory bubbles

// Soft 3D bubbles around every held or claimed system, in the holder's
// colour (red where contested). Overlapping bubbles of one corporation merge
// into one territory with a bright rim, like borders on the in-game map.
let bubbles = null;
const bubbleMaterial = new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  uniforms: {},
  vertexShader: `
    varying vec3 vColor; varying float vRim;
    void main() {
      vColor = vec3(1.0);
      #ifdef USE_INSTANCING_COLOR
        vColor = instanceColor;
      #endif
      vec4 local = vec4(position, 1.0);
      vec3 n = normal;
      #ifdef USE_INSTANCING
        local = instanceMatrix * local;
        n = mat3(instanceMatrix) * n;
      #endif
      vec4 view = modelViewMatrix * local;
      vec3 viewNormal = normalize(normalMatrix * n);
      vRim = 1.0 - abs(dot(viewNormal, normalize(-view.xyz)));
      gl_Position = projectionMatrix * view;
    }`,
  fragmentShader: `
    varying vec3 vColor; varying float vRim;
    void main() {
      float alpha = 0.06 + pow(vRim, 2.5) * 0.45;
      gl_FragColor = vec4(vColor * alpha, alpha);
    }`,
});

function territorySystems() {
  const out = new Map(); // systemID -> { corporationID, held, contested }
  for (const [id, pair] of Object.entries(state.live?.sovereignty || {})) {
    if (pair[1]) out.set(Number(id), { corporationID: Number(pair[1]), held: true });
  }
  for (const [corporationID, systems] of Object.entries(state.live?.claims || {})) {
    for (const id of systems) if (!out.has(id)) out.set(id, { corporationID: Number(corporationID), held: false });
  }
  for (const id of Object.keys(state.live?.contested || {})) {
    const entry = out.get(Number(id));
    if (entry) entry.contested = true;
  }
  return out;
}

function bubbleRadius(system) {
  let nearest = Infinity;
  for (const id of neighbours(system.id)) {
    const other = state.byID.get(id);
    if (other) nearest = Math.min(nearest, system.position.distanceTo(other.position));
  }
  return Math.min(4, Math.max(0.8, Number.isFinite(nearest) ? nearest * 0.65 : 1.5));
}

// Territory owners: their systems, a centre for the name tag, a colour key.
function territoryGroups() {
  const groups = new Map();
  for (const [id, entry] of territorySystems()) {
    const system = state.byID.get(id);
    if (!system || (state.mode === "sovereignty" && !entry.held)) continue;
    const owner = state.mode === "sovereignty" ? ownerOf(id) : null;
    const key = owner ? owner.id : `c${entry.corporationID}`;
    const name = owner ? owner.name : corpName(entry.corporationID);
    if (!groups.has(key)) groups.set(key, { key, name, systems: [], center: new THREE.Vector3() });
    groups.get(key).systems.push(system);
  }
  for (const group of groups.values()) {
    for (const system of group.systems) group.center.add(system.position);
    group.center.divideScalar(group.systems.length);
  }
  return groups;
}

let markers = null;
let labelGroups = [];
function drawLabels(groups) {
  const layer = $("labels");
  labelGroups = [...groups.values()];
  layer.innerHTML = labelGroups.map((group, index) =>
    `<button type="button" class="map-label" data-owner="${esc(group.key)}" data-index="${index}"><i style="background:#${ownerColor(group.key).getHexString()}"></i>${esc(group.name)}<small>${group.systems.length}</small></button>`).join("");
}

const projected = new THREE.Vector3();
function placeLabels() {
  const layer = $("labels");
  if (!labelGroups.length || !layer) return;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const nodes = layer.children;
  // Biggest territories first; a tag that would overlap one already placed waits
  // until zooming in separates them.
  const placed = [];
  const order = labelGroups.map((group, index) => index).sort((a, b) => labelGroups[b].systems.length - labelGroups[a].systems.length);
  for (const index of order) {
    const node = nodes[index];
    if (!node) continue;
    projected.copy(labelGroups[index].center).project(camera);
    let visible = projected.z < 1 && Math.abs(projected.x) < 1.05 && Math.abs(projected.y) < 1.05;
    const x = ((projected.x + 1) / 2) * width;
    const y = ((1 - projected.y) / 2) * height;
    if (visible) {
      const w = node._w || (node._w = node.offsetWidth || 120);
      const box = [x - w / 2, y - 30, x + w / 2, y - 8];
      visible = !placed.some((other) => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1]);
      if (visible) placed.push(box);
    }
    node.style.visibility = visible ? "visible" : "hidden";
    if (visible) node.style.transform = `translate(${x}px, ${y}px) translate(-50%, -140%)`;
  }
}

function flyToOwner(key) {
  const group = territoryGroups().get(key);
  if (!group) return;
  let radius = 6;
  for (const system of group.systems) radius = Math.max(radius, system.position.distanceTo(group.center) * 2.2);
  const offset = camera.position.clone().sub(controls.target).setLength(radius + 10);
  controls.target.copy(group.center);
  camera.position.copy(group.center).add(offset);
}

function drawBubbles() {
  if (bubbles) { scene.remove(bubbles); bubbles.geometry.dispose(); bubbles = null; }
  if (markers) { scene.remove(markers); markers.geometry.dispose(); markers.material.dispose(); markers = null; }
  const showTerritory = state.mode === "territory" || state.mode === "sovereignty";
  if (!showTerritory) { labelGroups = []; $("labels").innerHTML = ""; return; }
  assignOwnerColors();
  drawLabels(territoryGroups());
  // Sovereignty mode shows held space only, coloured like its legend.
  const entries = [...territorySystems()].map(([id, entry]) => [state.byID.get(id), entry])
    .filter(([system, entry]) => system && (state.mode === "territory" || entry.held));
  if (!entries.length) return;
  const geometry = new THREE.SphereGeometry(1, 24, 16);
  bubbles = new THREE.InstancedMesh(geometry, bubbleMaterial, entries.length);
  const matrix = new THREE.Matrix4();
  const bad = new THREE.Color(css("--bad"));
  entries.forEach(([system, entry], index) => {
    const radius = Math.max(2.5, bubbleRadius(system)) * (entry.held ? 1 : 0.8);
    matrix.makeScale(radius, radius, radius).setPosition(system.position);
    bubbles.setMatrixAt(index, matrix);
    const key = state.mode === "sovereignty" ? ownerOf(system.id)?.id || `c${entry.corporationID}` : `c${entry.corporationID}`;
    const color = entry.contested && state.mode === "territory" ? bad.clone() : ownerColor(key);
    bubbles.setColorAt(index, entry.held ? color : color.multiplyScalar(0.55));
  });
  bubbles.instanceMatrix.needsUpdate = true;
  if (bubbles.instanceColor) bubbles.instanceColor.needsUpdate = true;
  bubbles.renderOrder = 2;
  bubbles.frustumCulled = false;
  scene.add(bubbles);
  // Bright, larger dots on territory systems so they stand out at any zoom.
  const positions = new Float32Array(entries.length * 3);
  const colors = new Float32Array(entries.length * 3);
  entries.forEach(([system, entry], index) => {
    system.position.toArray(positions, index * 3);
    const key = state.mode === "sovereignty" ? ownerOf(system.id)?.id || `c${entry.corporationID}` : `c${entry.corporationID}`;
    const color = entry.contested && state.mode === "territory" ? bad.clone() : ownerColor(key);
    color.toArray(colors, index * 3);
  });
  const geometry2 = new THREE.BufferGeometry();
  geometry2.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry2.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  markers = new THREE.Points(geometry2, new THREE.PointsMaterial({
    size: 7, sizeAttenuation: true, vertexColors: true, map: dotTexture(), transparent: true, depthWrite: false,
  }));
  markers.renderOrder = 3;
  scene.add(markers);
}

function renderLegend() {
  const rows = [];
  if (state.mode === "security") {
    rows.push([css("--accent"), "1.0 high security"], [css("--sec-high"), "0.5 high security"],
      [css("--sec-low"), "0.1–0.4 low security"], [css("--sec-null"), "0.0 and below, null security"]);
  } else if (state.mode === "sovereignty") {
    const counts = new Map();
    for (const system of state.systems) {
      const owner = ownerOf(system.id);
      if (owner) counts.set(owner.id, { name: owner.name, n: (counts.get(owner.id)?.n || 0) + 1 });
    }
    const top = [...counts].sort((a, b) => b[1].n - a[1].n).slice(0, 24);
    if (!top.length) rows.push([css("--faint"), "No sovereignty held"]);
    for (const [id, owner] of top) rows.push([`#${ownerColor(id).getHexString()}`, `${owner.name} (${owner.n})`, id]);
  } else if (state.mode === "mining" || state.mode === "kills" || state.mode === "activity") {
    rows.push(...intelLegendRows(state.mode));
  } else if (state.mode === "territory") {
    const claims = Object.entries(state.live?.claims || {}).sort((a, b) => corpName(a[0]).localeCompare(corpName(b[0])));
    if (Object.keys(state.live?.contested || {}).length) rows.push([css("--bad"), `Contested (${Object.keys(state.live.contested).length})`]);
    if (!claims.length && !Object.keys(state.live?.sovereignty || {}).length) rows.push([css("--faint"), "No territory yet"]);
    const heldCount = new Map();
    for (const [, pair] of Object.entries(state.live?.sovereignty || {})) if (pair[1]) heldCount.set(pair[1], (heldCount.get(pair[1]) || 0) + 1);
    const parties = [...new Set([...claims.map(([id]) => Number(id)), ...heldCount.keys()])]
      .sort((a, b) => corpName(a).localeCompare(corpName(b)));
    for (const id of parties.slice(0, 14)) {
      const open = (state.live?.claims?.[id] || []).length;
      rows.push([`#${ownerColor(`c${id}`).getHexString()}`, `${corpName(id)}: ${heldCount.get(id) || 0} held, ${open}/5 claims`, `c${id}`]);
    }
    rows.push([css("--faint"), "Bright: held by sovereignty · dim: claimed · bubbles mark territory"]);
  } else {
    rows.push([css("--accent"), "1 pilot"], [css("--warn"), "100+ pilots"], [css("--faint"), "No pilots"]);
  }
  $("legend").innerHTML = rows.map(([color, label, key]) => key
    ? `<button type="button" class="legend-row" data-owner="${esc(key)}" title="Fly to this territory"><i style="background:${esc(color)}"></i>${esc(label)}</button>`
    : `<div><i style="background:${esc(color)}"></i>${esc(label)}</div>`).join("");
}

// ---------------------------------------------------------------- map build

function build(data) {
  const names = data.names || {};
  for (const [id, name, x, y, z, sec, regionID, constellationID] of data.systems) {
    if (id >= KSPACE_MAX_ID) continue;
    const system = { id, name, sec, regionID, constellationID, region: names[regionID] || "", index: state.systems.length,
      position: new THREE.Vector3(x * SCALE, y * SCALE, -z * SCALE) };
    state.systems.push(system);
    state.byID.set(id, system);
    state.byName.set(name.toLowerCase(), system);
  }
  const positions = new Float32Array(state.systems.length * 3);
  state.systems.forEach((system, index) => system.position.toArray(positions, index * 3));
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("color", new THREE.BufferAttribute(new Float32Array(positions.length), 3));
  points = new THREE.Points(geometry, new THREE.PointsMaterial({
    size: 2.6, sizeAttenuation: true, vertexColors: true, map: dotTexture(), transparent: true, depthWrite: false,
  }));
  scene.add(points);

  const segments = [];
  for (const [from, to] of data.links) {
    const a = state.byID.get(from);
    const b = state.byID.get(to);
    for (const [x, y] of [[from, to], [to, from]]) {
      if (!adjacency.has(x)) adjacency.set(x, new Set());
      adjacency.get(x).add(y);
    }
    if (a && b) segments.push(a.position.x, a.position.y, a.position.z, b.position.x, b.position.y, b.position.z);
  }
  const lines = new THREE.BufferGeometry();
  lines.setAttribute("position", new THREE.BufferAttribute(new Float32Array(segments), 3));
  scene.add(new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: css("--line-strong"), transparent: true, opacity: 0.22 })));

  selection = new THREE.Sprite(new THREE.SpriteMaterial({ map: dotTexture(), color: css("--text"), transparent: true, depthWrite: false }));
  selection.scale.setScalar(4);
  selection.visible = false;
  scene.add(selection);
  // Frame all of New Eden, seen from above at an angle like the in-game map.
  geometry.computeBoundingSphere();
  const { center, radius } = geometry.boundingSphere;
  controls.target.copy(center);
  camera.far = radius * 12;
  camera.position.set(center.x, center.y + radius * 1.1, center.z + radius * 1.3);
  camera.updateProjectionMatrix();
  controls.maxDistance = radius * 5;
  recolor();
}

// ---------------------------------------------------------------- picking

function pick(event) {
  const rect = canvas.getBoundingClientRect();
  pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.params.Points.threshold = Math.max(0.4, camera.position.distanceTo(controls.target) / 220);
  raycaster.setFromCamera(pointer, camera);
  const hit = points && raycaster.intersectObject(points)[0];
  return hit ? state.systems[hit.index] : null;
}

function secClass(sec) {
  return sec >= 0.5 ? "sec-high" : sec > 0 ? "sec-low" : "sec-null";
}

canvas.addEventListener("pointermove", (event) => {
  const system = pick(event);
  const tip = $("tooltip");
  if (!system) { tip.hidden = true; canvas.style.cursor = ""; return; }
  const bots = state.live?.bots?.[system.id]?.length || 0;
  tip.innerHTML = `<strong>${esc(system.name)}</strong> <span class="${secClass(system.sec)}">${system.sec.toFixed(1)}</span><small>${bots ? `${bots} pilot${bots === 1 ? "" : "s"}` : "No pilots"}${ownerOf(system.id) ? ` · ${esc(ownerOf(system.id).name)}` : ""}${state.live?.contested?.[system.id] ? " · Contested" : ""}${intelTooltip(system)}</small>`;
  tip.style.left = `${event.offsetX}px`;
  tip.style.top = `${event.offsetY}px`;
  tip.hidden = false;
  canvas.style.cursor = "pointer";
});

let downAt = null;
canvas.addEventListener("pointerdown", (event) => { downAt = [event.clientX, event.clientY]; });
canvas.addEventListener("pointerup", (event) => {
  // A click, not the end of a drag.
  if (!downAt || Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 4) return;
  const system = pick(event);
  if (system) select(system, false);
});

function select(system, fly) {
  if (state.selected !== system) { territoryUI.message = ""; state.showAllPilots = false; }
  state.selected = system;
  selection.position.copy(system.position);
  selection.visible = true;
  if (fly) {
    const offset = camera.position.clone().sub(controls.target).setLength(28);
    controls.target.copy(system.position);
    camera.position.copy(system.position).add(offset);
  }
  renderDrawer();
}

function renderDrawer() {
  const system = state.selected;
  const drawer = $("drawer");
  if (!system) { drawer.hidden = true; return; }
  const bots = (state.live?.bots?.[system.id] || []).slice().sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const owner = ownerOf(system.id);
  const corp = corpName;
  drawer.innerHTML = `
    <div class="panel-head"><div><h2>${esc(system.name)}</h2><p><span class="${secClass(system.sec)}">${system.sec.toFixed(1)}</span>${system.region ? ` · ${esc(system.region)}` : ""}</p></div>
      <button class="btn" type="button" id="drawer-close" aria-label="Close">Close</button></div>
    <div class="panel-body">
      <dl>
        <dt>System ID</dt><dd>${system.id}</dd>
        <dt>Sovereignty</dt><dd>${owner ? esc(owner.name) : "<span class=\"muted\">None</span>"}</dd>
        <dt>Pilots</dt><dd>${bots.length}</dd>
      </dl>
      ${intelDrawerHTML(system)}
      ${territoryHTML(system)}
      <h3 class="map-section">Pilots (${bots.length})</h3>
      ${bots.length ? `<table><tbody>${(state.showAllPilots ? bots : bots.slice(0, 12)).map(([, name, corporationID, docked]) =>
        `<tr><td>${esc(name)}<br><span class="muted">${esc(corp(corporationID))}</span></td><td>${docked ? "Docked" : "In space"}</td></tr>`).join("")}</tbody></table>
        ${bots.length > 12 && !state.showAllPilots ? `<button class="btn" type="button" id="all-pilots">Show all ${bots.length} pilots</button>` : ""}`
        : `<p class="muted">No Playerbots pilots here.</p>`}
    </div>`;
  drawer.hidden = false;
  $("drawer-close").addEventListener("click", () => { state.selected = null; selection.visible = false; drawer.hidden = true; });
  $("all-pilots")?.addEventListener("click", () => { state.showAllPilots = true; renderDrawer(); });
  bindTerritory(system);
  bindIntelDrawer(system);
}

// ---------------------------------------------------------------- territory

const territoryUI = { corporations: [], loadedAt: 0, query: "", chosen: "", message: "", error: false };

function warLabel(left, right) {
  const key = left < right ? `${left}:${right}` : `${right}:${left}`;
  const war = state.live?.territoryWars?.[key];
  if (!war) return "";
  if (war.warID) return `At war (war ${war.warID}, declared by ${esc(corpName(war.declaredByID))})`;
  const reasons = {
    waiting: "War will be declared on the next director pass.",
    "no-bot-run-claimant-with-war-headquarters": "No war yet: neither side is a bot corporation with a structure to declare from.",
    "same-alliance": "No war: both corporations are in the same alliance.",
    "no-corporation-war-director": "No war yet: no bot pilot can declare war for the corporation.",
    "war-treasury-below-reserve": "No war yet: the corporation can't afford the war bill.",
  };
  return reasons[war.pending] || `No war yet: ${esc(war.pending)}`;
}

function territoryHTML(system) {
  const claimants = claimantsOf(system.id);
  const contested = Boolean(state.live?.contested?.[system.id]);
  const holder = holderOf(system.id);
  const rows = claimants.map(({ corporationID }) => {
    const held = state.live.claims[corporationID].length;
    const rivals = [...claimants.filter((c) => c.corporationID !== corporationID), ...(holder && holder !== corporationID ? [{ corporationID: holder }] : [])];
    const wars = rivals.map((rival) => warLabel(corporationID, rival.corporationID)).filter(Boolean);
    return `<tr><td>${esc(corpName(corporationID))}<br><span class="muted">Claim · ${held}/5 open claims · captured when its sovereignty is taken</span>
      ${wars.length ? `<br><span class="muted">${wars[0]}</span>` : ""}</td>
      <td><button class="btn danger" type="button" data-unclaim="${corporationID}">Unclaim</button></td></tr>`;
  }).join("");
  const options = optionsHTML(system);
  return `
    <h3 class="map-section">Territory${contested ? ` <span class="map-contested">Contested</span>` : ""}</h3>
    ${holder ? `<p>Held by <b>${esc(corpName(holder))}</b> (sovereignty).</p>` : ""}
    ${rows ? `<table><tbody>${rows}</tbody></table>` : `<p class="muted">No corporation claims this system.</p>`}
    ${system.sec > 0 || system.id >= 31000000 ? `<p class="muted map-rule">Only null-sec systems can be claimed.</p>` : `<div class="map-claim">
      <input class="field" id="corp-search" type="search" placeholder="Find a corporation by name or ID" value="${esc(territoryUI.query)}" aria-label="Find a corporation">
      <select class="field" id="corp-pick" aria-label="Corporation">${options || "<option value=\"\">No corporations found</option>"}</select>
      <button class="btn primary" type="button" id="claim-btn"${options ? "" : " disabled"}>Claim system</button>
    </div>
    <p class="muted map-rule" id="corp-hint"></p>
    <p class="muted map-rule">Territory starts at an Upwell station anchored in null-sec. A corporation has up to 5 open claims, each a stargate jump from its station or a system it claims or holds. Capturing a claimed system's sovereignty spends the claim and frees the slot. Bot corporations claim on their own.</p>`}
    ${territoryUI.message ? `<p class="${territoryUI.error ? "map-error" : "muted"}" role="status">${esc(territoryUI.message)}</p>` : ""}`;
}

function optionsHTML(system) {
  const claimants = claimantsOf(system.id);
  const query = territoryUI.query.toLowerCase();
  return territoryUI.corporations
    .filter(([id]) => !claimants.some((c) => c.corporationID === id))
    .filter(([id, name]) => !query || String(id) === query || name.toLowerCase().includes(query))
    .map(([id, name, bots]) => `<option value="${id}"${String(id) === territoryUI.chosen ? " selected" : ""}>${esc(name)}${bots ? ` (${bots} bots)` : ""}</option>`).join("");
}

// Where the chosen corporation can claim next.
function renderHint() {
  const hint = $("corp-hint");
  if (!hint) return;
  const id = Number($("corp-pick")?.value);
  const entry = territoryUI.corporations.find(([corporationID]) => corporationID === id);
  if (!entry) { hint.innerHTML = ""; return; }
  const held = state.live?.claims?.[id] || [];
  const link = (systemID) => {
    const system = state.byID.get(Number(systemID));
    return system ? `<a href="#" data-fly="${system.id}">${esc(system.name)}</a>` : `system ${Number(systemID)}`;
  };
  const owned = Object.entries(state.live?.sovereignty || {}).filter(([, pair]) => Number(pair[1]) === id).map(([systemID]) => Number(systemID));
  if (held.length || owned.length) {
    hint.innerHTML = `${owned.length ? `Holds ${owned.length} by sovereignty. ` : ""}${held.length}/5 open claims${held.length ? `: ${held.map(link).join(", ")}` : ""}.`;
  } else {
    const hq = entry[3] || [];
    hint.innerHTML = hq.length ? `No claims yet. The first goes where it has an Upwell station in null-sec: ${hq.map(link).join(", ")}.`
      : "No claims yet. It needs an anchored Upwell station in null-sec first.";
  }
  for (const anchor of hint.querySelectorAll("[data-fly]")) {
    anchor.addEventListener("click", (event) => {
      event.preventDefault();
      const system = state.byID.get(Number(anchor.dataset.fly));
      if (system) select(system, true);
    });
  }
}

async function loadCorporations(force) {
  if (!force && Date.now() - territoryUI.loadedAt < 60000) return;
  try {
    const data = await getJSON(`/api/map/corporations?q=${encodeURIComponent(territoryUI.query)}`);
    territoryUI.corporations = data.corporations || [];
    territoryUI.loadedAt = Date.now();
    // Update the picker in place, so typing in the search box keeps focus.
    const pick = $("corp-pick");
    if (state.selected && pick) {
      const options = optionsHTML(state.selected);
      pick.innerHTML = options || "<option value=\"\">No corporations found</option>";
      $("claim-btn").disabled = !options;
      renderHint();
    }
  } catch (_) { /* keep the last list */ }
}

async function postClaim(action, corporationID, systemID) {
  territoryUI.message = action === "claim" ? "Claiming…" : "Removing claim…";
  territoryUI.error = false;
  renderDrawer();
  try {
    const response = await fetch(`/api/map/${action}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ corporationID, systemID }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result.success) throw new Error(result.message || `HTTP ${response.status}`);
    territoryUI.message = action === "claim"
      ? `${corpName(corporationID) || "The corporation"} now holds ${result.systems.length}/5.`
      : result.removed?.length > 1 ? `Removed ${result.removed.length} claims no longer linked to the station system.` : "Claim removed.";
    state.live = await getJSON("/api/map/live");
    recolor();
  } catch (error) {
    territoryUI.message = error.message;
    territoryUI.error = true;
  }
  renderDrawer();
}

function bindTerritory(system) {
  for (const button of document.querySelectorAll("[data-unclaim]")) {
    button.addEventListener("click", () => postClaim("unclaim", Number(button.dataset.unclaim), system.id));
  }
  const search = $("corp-search");
  if (!search) return; // not null-sec: nothing to claim here
  loadCorporations(false);
  let timer = 0;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => { territoryUI.query = search.value.trim(); loadCorporations(true); }, 350);
  });
  $("corp-pick").addEventListener("change", (event) => { territoryUI.chosen = event.target.value; renderHint(); });
  renderHint();
  $("claim-btn").addEventListener("click", () => {
    const corporationID = Number($("corp-pick").value);
    if (corporationID) postClaim("claim", corporationID, system.id);
  });
}

// ---------------------------------------------------------------- controls

for (const container of [$("legend"), $("labels")]) {
  container.addEventListener("click", (event) => {
    const target = event.target.closest("[data-owner]");
    if (target) flyToOwner(target.dataset.owner);
  });
}

for (const button of document.querySelectorAll("[data-mode]")) {
  button.addEventListener("click", () => {
    state.mode = button.dataset.mode;
    for (const other of document.querySelectorAll("[data-mode]")) other.setAttribute("aria-pressed", String(other === button));
    recolor();
  });
}

$("search").addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const text = event.target.value.trim().toLowerCase();
  const system = state.byName.get(text) || state.systems.find((s) => s.name.toLowerCase().startsWith(text));
  if (system) select(system, true);
});

// ---------------------------------------------------------------- data

async function getJSON(url) {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).message || `HTTP ${response.status}`);
  return response.json();
}

function setStatus(ok, text) {
  $("live-dot").className = `live-dot${ok ? "" : " down"}`;
  $("live-state").textContent = ok ? "Live" : "EveJS is busy";
  $("live-time").textContent = text;
}

async function refreshLive() {
  if (!document.hidden) {
    try {
      state.live = await getJSON("/api/map/live");
      setStatus(true, `Updated ${new Date().toLocaleTimeString()}`);
      if (state.mode !== "security") recolor();
      // Don't redraw the drawer under the operator while they use its controls.
      if (state.selected && !$("drawer").contains(document.activeElement)) renderDrawer();
    } catch (error) {
      setStatus(false, state.live ? "Showing the last data" : error.message);
    }
  }
  setTimeout(refreshLive, LIVE_MS);
}

async function start() {
  resize();
  window.addEventListener("resize", resize);
  requestAnimationFrame(frame);
  for (;;) {
    try {
      build(await getJSON("/api/map/static"));
      break;
    } catch (error) {
      setStatus(false, `Waiting for EveJS: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  }
  $("search").setAttribute("list", "system-names");
  const list = document.createElement("datalist");
  list.id = "system-names";
  list.innerHTML = state.systems.map((s) => `<option value="${esc(s.name)}">`).join("");
  document.body.append(list);
  refreshLive();
  initIntel({ THREE, scene, state, $, css, esc, getJSON, select, recolor, renderDrawer, neighbours,
    // Your corporation is the default in the claim picker.
    onCorporation: (id) => { if (id && !territoryUI.chosen) territoryUI.chosen = String(id); } });
}

start();
