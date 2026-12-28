// Distance streaming for footprint regions (no DOM, no Three.js; unit-tested headlessly).
// A region loads when the traveler comes within `stream.near` metres of its footprint and is
// released beyond `stream.far`; the gap is hysteresis, so walking along the line never thrashes.
// `load(region)` returns a handle with dispose(); the base region is never streamed.
import { regionDistance } from "./index.js";

export function createRegionStreamer(regions, { load, release }) {
  const live = new Map();
  return {
    /** Load and release by distance from (x, z). Returns the ids loaded and released this call. */
    update(x, z) {
      const loaded = [], released = [];
      for (const region of regions) {
        if (!region.footprint || !region.stream) continue;
        const d = regionDistance(region, x, z);
        if (!live.has(region.id) && d <= region.stream.near) {
          live.set(region.id, load(region));
          loaded.push(region.id);
        } else if (live.has(region.id) && d > region.stream.far) {
          release(region, live.get(region.id));
          live.delete(region.id);
          released.push(region.id);
        }
      }
      return { loaded, released };
    },
    handle: (id) => live.get(id) ?? null,
    get loaded() { return [...live.keys()]; },
    releaseAll() {
      for (const [id, handle] of live) release(regions.find((r) => r.id === id), handle);
      live.clear();
    },
  };
}
