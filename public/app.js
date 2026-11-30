// Territory Map: a 3D starmap of New Eden from EveJS's own static data, with
// the Playerbots pilots in each system and live sovereignty.
import * as THREE from "./vendor/three.module.min.js";
import { OrbitControls } from "./vendor/OrbitControls.js";
import { initIntel, redrawIntelOverlays, intelColor, intelLegendRows, intelTooltip, intelDrawerHTML, bindIntelDrawer } from "./intel.js";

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

// Systems are drawn as crisp icons a fixed number of pixels wide: a solid
// disc with a dark outline. Territory markers add a ring (held: filled disc
// with a light rim; claimed: hollow ring; contested: thick red ring).
const ICON = { STAR: 0, HELD: 1, CLAIMED: 2, CONTESTED: 3 };
const iconUniforms = { uZoom: { value: 1 }, uPixelRatio: { value: renderer.getPixelRatio() } };
function iconMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: iconUniforms,
    vertexShader: `
      attribute vec3 iconColor; attribute float iconSize; attribute float iconShape;
      uniform float uZoom; uniform float uPixelRatio;
      varying vec3 vColor; varying float vShape; varying float vPx;
      void main() {
        vColor = iconColor; vShape = iconShape;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        vPx = iconSize * uZoom * uPixelRatio;
        gl_PointSize = vPx;
      }`,
    fragmentShader: `
      varying vec3 vColor; varying float vShape; varying float vPx;
      void main() {
        float r = length(gl_PointCoord * 2.0 - 1.0);
        float aa = 2.0 / max(vPx, 1.0);
        float edge = 1.0 - smoothstep(1.0 - aa, 1.0, r);
        if (edge <= 0.0) discard;
        vec3 color = vColor; float alpha = edge;
        if (vShape < 0.5) {            // star: disc with a dark outline
          float core = 1.0 - smoothstep(0.62 - aa, 0.62, r);
          color = mix(vColor * 0.18, vColor, core);
        } else if (vShape < 1.5) {     // held: filled disc, light rim
          float rim = smoothstep(0.7 - aa, 0.7, r);
          color = mix(vColor, mix(vColor, vec3(1.0), 0.75), rim);
        } else {                       // claimed / contested: ring only
          float inner = vShape < 2.5 ? 0.62 : 0.45;
          float ring = smoothstep(inner - aa, inner, r);
          alpha *= ring;
          if (alpha <= 0.01) discard;
        }
        gl_FragColor = vec4(color, alpha);
      }`,
  });
}

function iconGeometry(positions, count) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("iconColor", new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  geometry.setAttribute("iconSize", new THREE.BufferAttribute(new Float32Array(count).fill(6), 1));
  geometry.setAttribute("iconShape", new THREE.BufferAttribute(new Float32Array(count), 1));
  return geometry;
}

let points = null;
let gateLines = null;
let territoryLinks = null;
let selection = null;
let homeDistance = 300;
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
  // Icons grow a little as you zoom in, within limits, and stay sharp.
  const distance = camera.position.distanceTo(controls.target);
  iconUniforms.uZoom.value = Math.min(2.4, Math.max(0.75, Math.sqrt(homeDistance / Math.max(1, distance))));
  renderer.render(scene, camera);
  placeLabels();
  placeNames();
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- colours

function securityColor(sec) {
  if (sec >= 0.5) return new THREE.Color(css("--sec-high")).lerp(new THREE.Color(css("--accent")), (sec - 0.5) * 2);
  if (sec > 0) return new THREE.Color(css("--sec-low"));
  return new THREE.Color(css("--sec-null"));
}

// Main-sequence star classes from the system's sun type (O hottest to M coolest).
const STAR_CLASSES = [["O", "#7d97ff", 1.35], ["B", "#9db7ff", 1.25], ["A", "#dbe5ff", 1.15], ["F", "#fff7df", 1.05],
  ["G", "#ffd966", 1], ["K", "#ffa040", 0.92], ["M", "#ff5f3c", 0.85]];
const starClass = (system) => STAR_CLASSES.find(([letter]) => letter === system.star) || null;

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
  if (state.mode === "stars") {
    const star = starClass(system);
    return star ? new THREE.Color(star[1]) : dim.multiplyScalar(0.6);
  }
  if (state.mode === "mining" || state.mode === "kills" || state.mode === "activity") return intelColor(system, dim);
  if (state.mode === "simulated") {
    // Jobs done on paper out of sight (no player near): more jobs, warmer.
    const count = state.live?.simulated?.[system.id]?.n || 0;
    if (!count) return dim;
    return new THREE.Color(css("--accent")).lerp(new THREE.Color(css("--warn")), Math.min(1, Math.log10(count + 1) / 1.7));
  }
  if (state.mode === "territory") {
    if (state.live?.contested?.[system.id]) return new THREE.Color(css("--bad"));
    const holder = holderOf(system.id);
    if (holder) return ownerColor(`c${holder}`);
    const claim = claimantsOf(system.id)[0];
    if (claim) return ownerColor(`c${claim.corporationID}`).multiplyScalar(0.6); // claimed, not yet captured
    return system.sec > 0 ? dim : new THREE.Color(css("--muted")); // claimable null-sec stands out a little
  }
  if (state.mode === "sovereignty") {
    const owner = ownerOf(system.id);
    return owner ? ownerColor(owner.id) : dim;
  }
  const count = state.live?.bots?.[system.id]?.length || 0;
  if (!count) return dim;
  return new THREE.Color(css("--accent")).lerp(new THREE.Color(css("--warn")), Math.min(1, Math.log10(count) / 2));
}

function iconSizeFor(system) {
  if (state.mode === "stars") return 6 * (starClass(system)?.[2] || 0.8);
  return 5.5;
}

function recolor() {
  if (!points) return;
  const colors = points.geometry.getAttribute("iconColor");
  const sizes = points.geometry.getAttribute("iconSize");
  state.systems.forEach((system, index) => {
    const c = colorFor(system);
    colors.setXYZ(index, c.r, c.g, c.b);
    sizes.setX(index, iconSizeFor(system));
  });
  colors.needsUpdate = true;
  sizes.needsUpdate = true;
  // Gate lines step back when territory lines are on top of them.
  if (gateLines) gateLines.material.opacity = state.mode === "territory" || state.mode === "sovereignty" ? 0.12 : 0.22;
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

// System names appear once you zoom in far enough to tell systems apart: the
// nearest ones to the centre of the view, never overlapping each other.
const NAME_POOL = 80;
function placeNames() {
  const layer = $("names");
  if (!layer || !state.systems.length) return;
  const distance = camera.position.distanceTo(controls.target);
  const show = distance < homeDistance * 0.22;
  if (!show) { if (layer.childElementCount) layer.replaceChildren(); return; }
  while (layer.childElementCount < NAME_POOL) {
    const node = document.createElement("span");
    node.className = "map-name";
    layer.append(node);
  }
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const candidates = [];
  for (const system of state.systems) {
    if (system.position.distanceToSquared(controls.target) > distance * distance * 1.6) continue;
    projected.copy(system.position).project(camera);
    if (projected.z >= 1 || Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) continue;
    candidates.push([system, projected.x, projected.y, projected.x * projected.x + projected.y * projected.y]);
  }
  candidates.sort((a, b) => a[3] - b[3]);
  const placed = [];
  let used = 0;
  for (const [system, px, py] of candidates) {
    if (used >= NAME_POOL) break;
    const x = ((px + 1) / 2) * width;
    const y = ((1 - py) / 2) * height;
    const w = system.name.length * 6.5 + 8;
    const box = [x + 6, y - 7, x + 6 + w, y + 7];
    if (placed.some((other) => box[0] < other[2] && box[2] > other[0] && box[1] < other[3] && box[3] > other[1])) continue;
    placed.push(box);
    const node = layer.children[used++];
    if (node.textContent !== system.name) node.textContent = system.name;
    node.style.transform = `translate(${box[0]}px, ${box[1]}px)`;
    node.style.visibility = "visible";
  }
  for (let index = used; index < layer.childElementCount; index += 1) layer.children[index].style.visibility = "hidden";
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
  if (territoryLinks) { scene.remove(territoryLinks); territoryLinks.geometry.dispose(); territoryLinks.material.dispose(); territoryLinks = null; }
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
  // Territory icons: filled for held, a ring for claimed, red ring if contested.
  const positions = new Float32Array(entries.length * 3);
  const geometry2 = iconGeometry(positions, entries.length);
  const keyOf = new Map();
  entries.forEach(([system, entry], index) => {
    system.position.toArray(positions, index * 3);
    const key = state.mode === "sovereignty" ? ownerOf(system.id)?.id || `c${entry.corporationID}` : `c${entry.corporationID}`;
    keyOf.set(system.id, { key, held: entry.held });
    const contested = entry.contested && state.mode === "territory";
    const color = contested ? bad.clone() : ownerColor(key);
    geometry2.getAttribute("iconColor").setXYZ(index, color.r, color.g, color.b);
    geometry2.getAttribute("iconSize").setX(index, entry.held ? 10 : 12);
    geometry2.getAttribute("iconShape").setX(index, contested ? ICON.CONTESTED : entry.held ? ICON.HELD : ICON.CLAIMED);
  });
  markers = new THREE.Points(geometry2, iconMaterial());
  markers.renderOrder = 4;
  scene.add(markers);
  // Lines along the stargates that join one owner's systems, so a territory
  // reads as one connected area (dimmer where a claim isn't captured yet).
  const linkPositions = [];
  const linkColors = [];
  for (const [from, to] of state.links) {
    const a = keyOf.get(from);
    const b = keyOf.get(to);
    if (!a || !b || a.key !== b.key) continue;
    const color = ownerColor(a.key).multiplyScalar(a.held && b.held ? 1 : 0.6);
    for (const id of [from, to]) {
      state.byID.get(id).position.toArray(linkPositions, linkPositions.length);
      linkColors.push(color.r, color.g, color.b);
    }
  }
  if (linkPositions.length) {
    const geometry3 = new THREE.BufferGeometry();
    geometry3.setAttribute("position", new THREE.BufferAttribute(new Float32Array(linkPositions), 3));
    geometry3.setAttribute("color", new THREE.BufferAttribute(new Float32Array(linkColors), 3));
    territoryLinks = new THREE.LineSegments(geometry3, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false }));
    territoryLinks.renderOrder = 3;
    scene.add(territoryLinks);
  }
}

function renderLegend() {
  const rows = [];
  if (state.mode === "security") {
    rows.push([css("--accent"), "1.0 high security"], [css("--sec-high"), "0.5 high security"],
      [css("--sec-low"), "0.1–0.4 low security"], [css("--sec-null"), "0.0 and below, null security"]);
  } else if (state.mode === "stars") {
    if (!state.systems.some((system) => system.star)) rows.push([css("--faint"), "Star types need the latest playerbots add-on"]);
    else for (const [letter, color] of STAR_CLASSES) rows.push([color, `Class ${letter}${letter === "O" ? " (hottest)" : letter === "M" ? " (coolest)" : ""}`]);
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
  } else if (state.mode === "simulated") {
    const total = Object.values(state.live?.simulated || {}).reduce((sum, row) => sum + (Number(row.n) || 0), 0);
    if (!total) rows.push([css("--faint"), "No jobs simulated right now"]);
    else rows.push([css("--accent"), `A few simulated jobs`], [css("--warn"), `Many (${total} in all)`],
      [css("--faint"), "Bots near players work live, not simulated"]);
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
    rows.push([css("--faint"), "Filled icon: held by sovereignty · ring: claimed · lines join one owner's systems"]);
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
  for (const [id, name, x, y, z, sec, regionID, constellationID, star] of data.systems) {
    if (id >= KSPACE_MAX_ID) continue;
    const base = new THREE.Vector3(x * SCALE, y * SCALE, -z * SCALE);
    const system = { id, name, sec, regionID, constellationID, star: star || "", region: names[regionID] || "", index: state.systems.length,
      base, position: base.clone() };
    state.systems.push(system);
    state.byID.set(id, system);
    state.byName.set(name.toLowerCase(), system);
  }
  const positions = new Float32Array(state.systems.length * 3);
  const geometry = iconGeometry(positions, state.systems.length);
  points = new THREE.Points(geometry, iconMaterial());
  points.renderOrder = 1;
  scene.add(points);

  state.links = [];
  for (const [from, to] of data.links) {
    for (const [x, y] of [[from, to], [to, from]]) {
      if (!adjacency.has(x)) adjacency.set(x, new Set());
      adjacency.get(x).add(y);
    }
    if (state.byID.has(from) && state.byID.has(to)) state.links.push([from, to]);
  }
  const lines = new THREE.BufferGeometry();
  lines.setAttribute("position", new THREE.BufferAttribute(new Float32Array(state.links.length * 6), 3));
  gateLines = new THREE.LineSegments(lines, new THREE.LineBasicMaterial({ color: css("--line-strong"), transparent: true, opacity: 0.22 }));
  scene.add(gateLines);
  applyLayout();

  selection = new THREE.Points(iconGeometry(new Float32Array(3), 1), iconMaterial());
  const ring = new THREE.Color(css("--text"));
  selection.geometry.getAttribute("iconColor").setXYZ(0, ring.r, ring.g, ring.b);
  selection.geometry.getAttribute("iconSize").setX(0, 20);
  selection.geometry.getAttribute("iconShape").setX(0, ICON.CONTESTED);
  selection.renderOrder = 5;
  selection.frustumCulled = false;
  selection.visible = false;
  scene.add(selection);
  // Frame all of New Eden, seen from above at an angle like the in-game map.
  geometry.computeBoundingSphere();
  const { center, radius } = geometry.boundingSphere;
  state.home = { center: center.clone(), radius };
  camera.far = radius * 12;
  camera.updateProjectionMatrix();
  controls.maxDistance = radius * 5;
  homeDistance = radius * 1.7;
  setView(state.flat, true);
  recolor();
}

// ---------------------------------------------------------------- 2D / 3D

// 2D flattens New Eden onto its galactic plane and looks straight down;
// dragging pans instead of rotating.
function applyLayout() {
  state.systems.forEach((system) => {
    system.position.copy(system.base);
    if (state.flat) system.position.y = 0;
  });
  const positions = points.geometry.getAttribute("position");
  state.systems.forEach((system, index) => positions.setXYZ(index, system.position.x, system.position.y, system.position.z));
  positions.needsUpdate = true;
  points.geometry.computeBoundingSphere();
  const linePositions = gateLines.geometry.getAttribute("position");
  state.links.forEach(([from, to], index) => {
    const a = state.byID.get(from).position;
    const b = state.byID.get(to).position;
    linePositions.setXYZ(index * 2, a.x, a.y, a.z);
    linePositions.setXYZ(index * 2 + 1, b.x, b.y, b.z);
  });
  linePositions.needsUpdate = true;
  gateLines.geometry.computeBoundingSphere();
  if (selection && state.selected) selection.position.copy(state.selected.position);
}

function setView(flat, reset = false) {
  state.flat = Boolean(flat);
  try { localStorage.setItem("territoryMap.view", state.flat ? "2d" : "3d"); } catch (_) { /* private mode */ }
  $("view-toggle").textContent = state.flat ? "3D" : "2D";
  $("view-toggle").setAttribute("aria-label", state.flat ? "Switch to the 3D map" : "Switch to the 2D map");
  $("view-toggle").title = state.flat ? "Switch to the 3D map" : "Switch to a flat, top-down map";
  if (!points) return;
  applyLayout();
  const target = reset ? state.home.center.clone() : controls.target.clone();
  if (state.flat) target.y = 0;
  const distance = reset ? homeDistance : camera.position.distanceTo(controls.target);
  controls.target.copy(target);
  if (state.flat) {
    controls.enableRotate = false;
    controls.minPolarAngle = controls.maxPolarAngle = 0.0001;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    camera.position.set(target.x, target.y + distance, target.z + 0.001);
  } else {
    controls.enableRotate = true;
    controls.minPolarAngle = 0;
    controls.maxPolarAngle = Math.PI;
    controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    camera.position.set(target.x, target.y + distance * 0.65, target.z + distance * 0.76);
  }
  camera.lookAt(target);
  $("map-hint").textContent = state.flat
    ? "Drag to pan · scroll to zoom · click a system"
    : "Drag to rotate · right-drag to pan · scroll to zoom · click a system";
  drawBubbles();
  redrawIntelOverlays();
}

$("view-toggle").addEventListener("click", () => setView(!state.flat));
try { state.flat = localStorage.getItem("territoryMap.view") === "2d"; } catch (_) { state.flat = false; }

// ---------------------------------------------------------------- picking

function pick(event) {
  const rect = canvas.getBoundingClientRect();
  pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
  // About 8 px around an icon, whatever the zoom.
  const worldPerPixel = 2 * Math.tan((camera.fov * Math.PI) / 360) * camera.position.distanceTo(controls.target) / Math.max(1, canvas.clientHeight);
  raycaster.params.Points.threshold = Math.max(0.05, worldPerPixel * 8);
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
  tip.innerHTML = `<strong>${esc(system.name)}</strong> <span class="${secClass(system.sec)}">${system.sec.toFixed(1)}</span>${system.region ? ` <span class="muted">${esc(system.region)}</span>` : ""}<small>${system.star ? `Class ${system.star} star · ` : ""}${bots ? `${bots} pilot${bots === 1 ? "" : "s"}` : "No pilots"}${state.live?.simulated?.[system.id]?.n ? ` · ${state.live.simulated[system.id].n} simulated` : ""}${ownerOf(system.id) ? ` · ${esc(ownerOf(system.id).name)}` : ""}${state.live?.contested?.[system.id] ? " · Contested" : ""}${intelTooltip(system)}</small>`;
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

// Jobs this system runs on paper: pilot, job, stage and when it finishes.
function simulatedHTML(system) {
  const row = state.live?.simulated?.[system.id];
  if (!row || !row.n) return "";
  const when = (ms) => {
    if (!ms) return "";
    const minutes = Math.round((ms - Date.now()) / 60_000);
    return minutes > 0 ? `in ${minutes} min` : "finishing";
  };
  return `<h3 class="map-section">Simulated work (${row.n})</h3>
    <table><tbody>${row.jobs.map(([, name, kind, stage, endsAt]) =>
      `<tr><td>${esc(name)}<br><span class="muted">${esc(kind)} · ${esc(stage)}</span></td><td>${esc(when(endsAt))}</td></tr>`).join("")}</tbody></table>
    ${row.n > row.jobs.length ? `<p class="muted">and ${row.n - row.jobs.length} more</p>` : ""}`;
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
        <dt>Star</dt><dd>${starClass(system) ? `Class ${system.star}` : "<span class=\"muted\">Unknown</span>"}</dd>
        <dt>System ID</dt><dd>${system.id}</dd>
        <dt>Sovereignty</dt><dd>${owner ? esc(owner.name) : "<span class=\"muted\">None</span>"}</dd>
        <dt>Pilots</dt><dd>${bots.length}</dd>
      </dl>
      ${simulatedHTML(system)}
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
