// World regions. Each region supplies its height, collision (camera volumes and parkour
// solids), a spawn list and assets; see DEVELOPMENT.md "World regions".
//
// Heights are pure functions and always available, so movement, camera collision, parkour and
// headless tests never wait on streaming. The valley is the base region and owns every point no
// other region claims. A footprint region owns a rectangle; across a BLEND-wide band centred on
// its edge the ground eases (smoothstep) from the valley's height to its own, so terrain is
// continuous in height and slope across every boundary. Assets stream by distance (streamer.js).
import { defineSave } from "../save-envelope.js";
import { VALLEY_REGION, valleyHeight } from "./valley.js";
import { TERRACE_REGION } from "./terrace.js";

export { valleyHeight, VALLEY_REGION, TERRACE_REGION };
export const REGIONS = Object.freeze([VALLEY_REGION, TERRACE_REGION]);
export const BLEND = 10;
const byId = new Map(REGIONS.map((r) => [r.id, r]));
export const regionById = (id) => byId.get(id) ?? null;

const smoothstep = (a, b, v) => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
// Footprint corners are rounded by more than half the band, so the distance field has no
// crease anywhere the blend is partial (the join stays smooth around corners too).
const CORNER = BLEND / 2 + 1;
/** Signed distance (m) from (x, z) to a footprint edge: positive inside, negative outside. */
export function insideDistance({ minX, maxX, minZ, maxZ }, x, z) {
  const qx = Math.abs(x - (minX + maxX) / 2) - ((maxX - minX) / 2 - CORNER);
  const qz = Math.abs(z - (minZ + maxZ) / 2) - ((maxZ - minZ) / 2 - CORNER);
  return CORNER - Math.hypot(Math.max(qx, 0), Math.max(qz, 0)) - Math.min(Math.max(qx, qz), 0);
}
/** Distance (m) from (x, z) to a region's ground; 0 inside it, and 0 always for the base region. */
export function regionDistance(region, x, z) {
  return region.footprint ? Math.max(0, -insideDistance(region.footprint, x, z)) : 0;
}
/** Blend weight of a footprint region at (x, z): 1 deep inside, 0 outside its band. */
export const regionWeight = (region, x, z) =>
  region.footprint ? smoothstep(-BLEND / 2, BLEND / 2, insideDistance(region.footprint, x, z)) : 0;

/** Ground height (m) over every region. Same signature as the single-valley terrainHeight. */
export function terrainHeight(x, z) {
  // Outside every band this is exactly the valley's own value (no arithmetic on it).
  const base = valleyHeight(x, z);
  let h = base;
  for (let i = 1; i < REGIONS.length; i++) {
    const w = regionWeight(REGIONS[i], x, z);
    if (w > 0) h += w * (REGIONS[i].height(x, z) - base);
  }
  return h;
}

/** The region that owns (x, z): the footprint region past the boundary line, else the valley. */
export function regionAt(x, z) {
  for (let i = 1; i < REGIONS.length; i++)
    if (insideDistance(REGIONS[i].footprint, x, z) >= 0) return REGIONS[i];
  return VALLEY_REGION;
}

/** Tints the shared far-field ground colour toward each footprint region's ground. */
export function tintGround(color, x, z, scratch) {
  for (let i = 1; i < REGIONS.length; i++) {
    const r = REGIONS[i], w = regionWeight(r, x, z);
    if (w > 0 && r.groundTint) color.lerp(scratch.set(r.groundTint), w * (.55 + .12 * Math.sin(x * .31 + z * .17)));
  }
  return color;
}

export const SHRINES = Object.freeze(REGIONS.map((r) => ({ ...r.shrine, region: r.id })));

// Region save (new in E1). The journey save keeps its v1 shape and stays the position authority;
// this key adds which region the traveler was in and which travel shrines are attuned.
export const REGION_SAVE = defineSave({
  key: "komorebi.regions.v1",
  version: 1,
  validate(data) {
    if (!byId.has(data.region)) return null;
    const ids = new Set(SHRINES.map((s) => s.id));
    const attuned = Array.isArray(data.attuned) ? [...new Set(data.attuned.filter((id) => ids.has(id)))] : [];
    return { region: data.region, attuned };
  },
});
