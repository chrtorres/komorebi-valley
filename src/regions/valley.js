// Region one: the Veiled Pass valley, exactly as it was before regions existed. Its height is
// the original single-valley function; its assets are the whole valley that createWorld builds
// at startup, so it is always resident (its "load distance" covers the walkable box).
import { pondHeight, POND_X, POND_Z } from "../koi/habitat.js";
import { BROOK, brookCarve, brookCenterX, pathX } from "../terrain-features.js";

export { pathX };
const rawHeight = (x, z) =>
  Math.sin(z * 0.045) * 1.4 +
  Math.sin(x * 0.065) * 0.7 +
  Math.max(0, -z - 12) * 0.11;
export const POND_Y = rawHeight(POND_X, POND_Z) + 0.05;
/** The valley's own ground (m), matching the integration valley build (including the brook channel). */
export const valleyHeight = (x, z) => pondHeight(x, z, rawHeight(x, z), POND_Y) - brookCarve(x, z);
/** The brook's water level (m): a hair under the undisturbed ground along its centre line. */
export const brookSurfaceY = (z) => rawHeight(brookCenterX(z), z) - BROOK.surfaceDrop;

export const VALLEY_REGION = Object.freeze({
  id: "valley",
  label: "The Veiled Pass",
  // The base region: owns every point no other region claims. No footprint, never released.
  footprint: null,
  height: valleyHeight,
  // Valley encounters (wardens, patrol) stay with the combat runtime; nothing streams here.
  spawns: Object.freeze([]),
  // Fast-travel shrine from the shrine kit: a small torii with two stone lanterns, east of the
  // path just south of the spawn, clear of the arrival sakura and the tree line. `landing` is
  // where travel sets the traveler down, facing it.
  shrine: Object.freeze({ id: "valley-shrine", label: "Pass Shrine", x: 11.5, z: 24, landing: Object.freeze([11.5, 22]) }),
});
