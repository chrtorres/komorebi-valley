// Region two: the Kiri Terrace, a small test region south of the valley. Simple terrain and
// placeholder props only (real kits and layouts come later); it exists so the region system
// can be shown across a real boundary. Height is pure data (always available to physics);
// props, textures, camera volumes, parkour solids and the spawn list stream in by distance.
import { createKitPlacer, loadShrineKit } from "../shrine-kit.js";
import { placeTravelShrine, travelShrineCollision } from "./shrine.js";

const softRamp = (v, k = 4) => (v + Math.sqrt(v * v + k * k)) / 2;
/** The terrace's own ground (m): low rolling ground rising toward the far southern hills. */
export const terraceHeight = (x, z) =>
  1.25 + .55 * Math.sin(x * .09 + .8) + .4 * Math.sin(z * .11 - .4) * Math.cos(x * .05) +
  .09 * softRamp(z - 60);

const SHRINE = Object.freeze({ id: "terrace-shrine", label: "Terrace Shrine", x: 8, z: 60, landing: Object.freeze([8, 58]) });
// Mantle block straddling the boundary (z = 50): the parkour check climbs it from the valley side.
const PLINTH = Object.freeze({ x: -4, z: 50, hx: 1.3, hz: .9, rise: 1.3 });
const STONES = Object.freeze([[-10, 56, 2.6], [-14, 61, 3.4], [20, 55, 2.2], [24, 62, 3.1], [2, 66, 2.8], [15, 68, 3.6]]);

export const TERRACE_REGION = Object.freeze({
  id: "terrace",
  label: "Kiri Terrace",
  // Owned area (x, z). It runs past the walkable box so the far ground matches it.
  footprint: Object.freeze({ minX: -36, maxX: 46, minZ: 50, maxZ: 130 }),
  // Assets load when the traveler is within `near` metres of the footprint, release beyond `far`.
  stream: Object.freeze({ near: 24, far: 34 }),
  height: terraceHeight,
  // Placeholder spawn list: drifting spirit wisps, instantiated on load and removed on release.
  spawns: Object.freeze([
    { kind: "wisp", x: 4, z: 55 }, { kind: "wisp", x: 12, z: 57 }, { kind: "wisp", x: -6, z: 60 },
    { kind: "wisp", x: 18, z: 63 }, { kind: "wisp", x: 6, z: 66 }, { kind: "wisp", x: -12, z: 66 },
  ].map(Object.freeze)),
  shrine: SHRINE,
  plinth: PLINTH,
  // Drier grass and stone dust: tints the shared far-field ground inside the footprint.
  groundTint: "#8a8160",
  createAssets,
  warmAssets,
});

// Seeded, so every load builds the same props.
function seeded(seed) {
  return () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
}

// Written as pixels (no per-speck canvas calls) so a load costs about a millisecond.
function stoneTexture(T) {
  const rand = seeded(53), c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d"), image = g.createImageData(256, 256), px = image.data;
  for (let i = 0; i < px.length; i += 4) {
    const n = rand(), moss = rand() > .8 ? 1 : 0, v = 168 + (n - .5) * 46;
    px[i] = v - moss * 52; px[i + 1] = v - moss * 30; px[i + 2] = v - 14 - moss * 60; px[i + 3] = 255;
  }
  g.putImageData(image, 0, 0);
  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.name = "Kiri Terrace stone";
  return tex;
}

// The region's two materials live for the session: their shader programs are compiled once
// (see warmAssets) so a load never compiles on the frame it happens. Textures, geometry and
// instance buffers are what stream: each load creates them and each release disposes them.
let palette = null;
let stubTexture = null;
function getStubTexture(T) {
  if (!stubTexture) {
    stubTexture = new T.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1, T.RGBAFormat);
    stubTexture.colorSpace = T.SRGBColorSpace;
    stubTexture.name = "Kiri Terrace stone stub";
    stubTexture.needsUpdate = true;
  }
  return stubTexture;
}
function materials(T) {
  palette ??= {
    stone: new T.MeshStandardMaterial({ color: "#8d8b7c", roughness: .95, map: getStubTexture(T) }),
    wisp: new T.MeshStandardMaterial({ color: "#e9f2ff", emissive: "#bfe0ff", emissiveIntensity: 2.2, roughness: .4 }),
  };
  palette.stone.map.colorSpace = T.SRGBColorSpace;
  return palette;
}

/** One instanced mesh per region material, for the hub to compile programs ahead of a load. */
export function warmAssets(T) {
  const { stone, wisp } = materials(T), box = new T.BoxGeometry(.01, .01, .01), group = new T.Group();
  for (const m of [stone, wisp]) {
    const mesh = new T.InstancedMesh(box, m, 1);
    mesh.castShadow = mesh.receiveShadow = m === stone;
    group.add(mesh);
  }
  return { group, dispose() { box.dispose(); group.children.forEach((m) => m.dispose()); } };
}

function plinthSpan(height) {
  const p = PLINTH, corners = [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]].map(([a, b]) => height(p.x + a * p.hx, p.z + b * p.hz));
  return { base: Math.min(...corners) - .2, top: Math.max(...corners) + p.rise };
}

/** Camera boxes and parkour solids of the terrace's props (pure; streamed with the assets). */
export function terraceCollision(height) {
  const boxes = [], solids = [];
  for (const [x, z, h] of STONES) {
    const y = height(x, z);
    boxes.push({ min: { x: x - .45, y, z: z - .45 }, max: { x: x + .45, y: y + h, z: z + .45 } });
    solids.push({ kind: "cyl", cx: x, cz: z, r: .45, y0: y, top: y + h, standable: false, name: "terrace stone" });
  }
  const p = PLINTH, { base, top } = plinthSpan(height);
  boxes.push({ min: { x: p.x - p.hx, y: base, z: p.z - p.hz }, max: { x: p.x + p.hx, y: top, z: p.z + p.hz } });
  solids.push({ kind: "box", cx: p.x, cz: p.z, hx: p.hx, hz: p.hz, y0: base, top, name: "terrace plinth" });
  const shrine = travelShrineCollision(SHRINE, height);
  return { boxes: [...boxes, ...shrine.boxes], solids: [...solids, ...shrine.solids] };
}

/**
 * Builds the terrace's streamed assets. Returns { group, boxes, solids, ready, update, dispose }.
 * `ready` resolves once the kit shrine is attached (the kit's GLB is shared and cached, so its
 * geometry and materials are never disposed here; only this region's instance buffers are).
 */
function createAssets(T, { height }) {
  const group = new T.Group();
  group.name = "Region Kiri Terrace";
  const owned = { geometries: [], textures: [] };
  const own = (list, item) => (owned[list].push(item), item);
  const { boxes, solids } = terraceCollision(height);
  const rand = seeded(907);
  const { stone, wisp: wispMaterial } = materials(T);
  const ownedStoneTexture = own("textures", stoneTexture(T));
  stone.map = ownedStoneTexture;
  const dummy = new T.Object3D();

  // Standing stones (camera volumes and body solids).
  const pillar = own("geometries", new T.CylinderGeometry(.34, .5, 1, 6));
  const stones = new T.InstancedMesh(pillar, stone, STONES.length);
  STONES.forEach(([x, z, h], i) => {
    const y = height(x, z);
    dummy.position.set(x, y + h / 2 - .1, z);
    dummy.rotation.set(0, rand() * 3, (rand() - .5) * .08);
    dummy.scale.set(1, h, 1);
    dummy.updateMatrix();
    stones.setMatrixAt(i, dummy.matrix);
  });
  stones.name = "Terrace standing stones";
  group.add(stones);

  // The boundary plinth: a standable block the parkour check mantles onto.
  const p = PLINTH, { base, top } = plinthSpan(height);
  const block = new T.InstancedMesh(own("geometries", new T.BoxGeometry(p.hx * 2, top - base, p.hz * 2)), stone, 1);
  block.setMatrixAt(0, new T.Matrix4().makeTranslation(p.x, (top + base) / 2, p.z));
  block.name = "Terrace plinth";
  group.add(block);

  // Boulders and a paver walk from the boundary to the shrine (render only).
  const rock = own("geometries", new T.IcosahedronGeometry(1, 1));
  const rocks = new T.InstancedMesh(rock, stone, 18);
  let rockCount = 0;
  for (let i = 0; i < 18; i++) {
    const x = -30 + rand() * 72, z = 53 + rand() * 17, s = .3 + rand() * .7;
    // Render-only, so keep them off the walk, the shrine and the plinth.
    if (Math.hypot(x - SHRINE.x, z - SHRINE.z) < 5 || Math.abs(x - 8.5) < 2.5 || Math.hypot(x - PLINTH.x, z - PLINTH.z) < 3) continue;
    dummy.position.set(x, height(x, z) + s * .25, z);
    dummy.rotation.set(rand(), rand() * 6, rand());
    dummy.scale.set(s * 1.3, s * .7, s);
    dummy.updateMatrix();
    rocks.setMatrixAt(rockCount++, dummy.matrix);
  }
  rocks.count = rockCount;
  rocks.name = "Terrace boulders";
  group.add(rocks);
  const paver = own("geometries", new T.BoxGeometry(1, .12, .7));
  const pavers = new T.InstancedMesh(paver, stone, 24);
  for (let i = 0; i < 24; i++) {
    const z = 45.5 + i * .5, x = 9 - (z - 45.5) * .085 + Math.sin(i * 2.3) * .08;
    dummy.position.set(x, height(x, z) + .02, z);
    dummy.rotation.set(0, Math.sin(i * 1.7) * .12, 0);
    dummy.scale.set(1.5, 1, 1);
    dummy.updateMatrix();
    pavers.setMatrixAt(i, dummy.matrix);
  }
  pavers.name = "Terrace pavers";
  group.add(pavers);
  for (const m of [stones, rocks, pavers, block]) m.castShadow = m.receiveShadow = true;

  // Spawn list: wisps are instances of one glowing mesh.
  const wisps = new T.InstancedMesh(own("geometries", new T.IcosahedronGeometry(.13, 1)), wispMaterial, TERRACE_REGION.spawns.length);
  wisps.name = "Terrace wisps";
  wisps.castShadow = false;
  wisps.frustumCulled = false; // they drift; six instances are cheaper than re-bounding each frame
  group.add(wisps);
  const placeWisps = (time) => {
    TERRACE_REGION.spawns.forEach((s, i) => {
      dummy.position.set(s.x + Math.sin(time * .4 + i) * .6, height(s.x, s.z) + 1.4 + Math.sin(time * .9 + i * 1.7) * .25, s.z + Math.cos(time * .33 + i) * .6);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.setScalar(1);
      dummy.updateMatrix();
      wisps.setMatrixAt(i, dummy.matrix);
    });
    wisps.instanceMatrix.needsUpdate = true;
  };
  placeWisps(0);

  // Fast-travel shrine from the shared kit.
  const placer = createKitPlacer(T, group);
  placeTravelShrine(placer, SHRINE, height);
  let kitMeshes = [], disposed = false;
  const ready = loadShrineKit(T).then((parts) => {
    if (disposed) return;
    kitMeshes = placer.attachParts(parts);
  }).catch((error) => console.warn("Terrace shrine kit unavailable:", error.message));

  return {
    group, boxes, solids, ready,
    update(time) { placeWisps(time); },
    dispose() {
      if (disposed) return;
      disposed = true;
      group.removeFromParent();
      if (stone.map === ownedStoneTexture) stone.map = getStubTexture(T);
      for (const m of [stones, block, rocks, pavers, wisps, ...kitMeshes]) m.dispose();
      for (const list of Object.values(owned)) list.forEach((item) => item.dispose());
    },
  };
}
