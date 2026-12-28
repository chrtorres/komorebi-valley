// Authored ground features shared by the world, the terrain shader and the water: the worn
// path and the brook. Pure functions of (x, z) so physics, rendering and tests agree.

/** The path's centre line: x = x0 + sin((z - z0) * k) * amp, worn between zEnd and zStart. */
export const PATH = Object.freeze({ x0: 5, amp: 8, k: 0.055, z0: 16, zStart: 30, zEnd: -76 });
export const pathX = (z) => PATH.x0 + Math.sin((z - PATH.z0) * PATH.k) * PATH.amp;

/**
 * A shallow brook west of the cedar court. It rises at the south end (z = zSource), runs north
 * down the valley's fall line and sinks into the shingle at zMouth. The centre line is
 * x = x0 + amp * sin((z - z0) * k) + amp2 * sin(z * k2).
 */
export const BROOK = Object.freeze({
  x0: -33.5, amp: 2.0, k: 0.17, z0: -40, amp2: 0.45, k2: 0.43,
  zSource: -58, zMouth: -23,
  // Channel: depth of the bed below the water's surface at the centre line (m), half width of
  // the wetted channel (m), and the width the carve fades out over (m).
  depth: 0.36, bank: 1.5,
  // The water's surface sits this far under the undisturbed ground at the centre line (m).
  surfaceDrop: 0.035,
  // Half width of the water ribbon (m); the terrain hides its edge where the bed rises.
  ribbon: 1.7,
});
const smooth = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const brookCenterX = (z) =>
  BROOK.x0 + BROOK.amp * Math.sin((z - BROOK.z0) * BROOK.k) + BROOK.amp2 * Math.sin(z * BROOK.k2);
/** 0 outside the brook's length, 1 in the middle; the channel rises out of and sinks into the ground. */
export const brookEnvelope = (z) => smooth(BROOK.zSource, BROOK.zSource + 5, z) * (1 - smooth(BROOK.zMouth - 3.5, BROOK.zMouth, z));
/** How far the channel lowers the ground at (x, z), in metres (>= 0). */
export function brookCarve(x, z) {
  if (z < BROOK.zSource || z > BROOK.zMouth) return 0;
  const lateral = Math.abs(x - brookCenterX(z));
  if (lateral >= BROOK.bank) return 0;
  return BROOK.depth * brookEnvelope(z) * (1 - smooth(0, BROOK.bank, lateral));
}
