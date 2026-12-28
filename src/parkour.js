// Free-running for the Watchkeeper: solid scenery, walkable tops and roofs, mantling,
// ledge hangs and shimmies, wall-climb kicks, wall-runs, wall-jumps and wall-kicks.
//
// The course is plain data so the rules are unit-testable without a renderer:
//   solids:   { kind: "box", cx, cz, hx, hz, y0, top, tags?, runnable?, standable? }  axis-aligned
//             { kind: "cyl", cx, cz, r, y0, top, tags?, standable? }
//   tags:     "wallrun" (feet can run the face), "wallkick" (feet can kick off it).
//             The legacy `runnable: true` means both. Any solid kind can carry them.
//   surfaces: { kind: "roof", hall: { x, y, z } }  authored irimoya roof profile
//             { kind: "box", cx, cz, hx, hz, top } walkable plinth with no blocking sides
// Units: metres, seconds. Y up. `feet` is the body's foot height.

import { BODY, LOCOMOTION } from "./locomotion-physics.js";

// Real-world baseline, derived from BODY where a measurement exists.
export const PARKOUR = Object.freeze({
  radius: .32,              // body radius against scenery (shoulders and robe)
  step: .5,                 // knee-high ledge stepped onto without hands
  mantleMax: BODY.reach,    // ledge (above the feet) the hands can catch and pull onto
  kickMax: BODY.reach + .6, // one step up a wall raises the hands about 0.6 m more
  kickSpeed: 3.5,           // upward m/s from a wall-climb step (≈ 0.6 m rise)
  runMin: 3.5,              // horizontal m/s needed for the feet to hold a wall
  runTime: .7,              // two or three steps along a wall
  runGravity: BODY.g * .7,  // wall friction carries part of the weight while stepping
  runLift: 2,               // upward m/s from the first wall step
  jumpAway: 2.8,            // wall-jump push away from the wall (m/s)
  jumpUp: 3.5,              // wall-jump: one step on the wall, as a climb kick
  rollFall: LOCOMOTION.hardLanding, // land harder than a 2 m drop with input held: roll
  stand: 1.75,              // body height that scenery blocks (feet to crown)
});

/** True when a solid carries a traversal tag ("wallrun", "wallkick"). */
export function hasTag(solid, tag) {
  if (solid.tags?.includes(tag)) return true;
  return solid.runnable === true && (tag === "wallrun" || tag === "wallkick");
}

/** Seconds to pull up onto a ledge: a chest-high mantle is quick, a dead hang is slow. */
export const mantleSeconds = (rise) => .35 + .4 * Math.max(0, rise);

// ---------------------------------------------------------------- hall roof profile
// Mirrors eave_roof()/upper planes in creations/komorebi-shrine-kit create_shrine_kit.py.
const ROOF = { w0: 11.6, d0: 9.6, w1: 7.0, d1: 5.0, z0: 3.95, z1: 5.35, sag: .3, lift: .85, ridge: 6.9, beam: 7.1 };

/** Height of the authored roof above the hall origin, or -Infinity outside its footprint. */
export function roofHeight(lx, lz) {
  const ax = Math.abs(lx), az = Math.abs(lz);
  if (ax > ROOF.w0 / 2 || az > ROOF.d0 / 2) return -Infinity;
  const ux = (ROOF.w0 - 2 * ax) / (ROOF.w0 - ROOF.w1);
  const uz = (ROOF.d0 - 2 * az) / (ROOF.d0 - ROOF.d1);
  const u = Math.min(ux, uz);
  if (u < 1) {
    const w = ROOF.w0 + (ROOF.w1 - ROOF.w0) * u, d = ROOF.d0 + (ROOF.d1 - ROOF.d0) * u;
    const corner = Math.max(0, 1 - Math.max(w / 2 - ax, d / 2 - az) / 2.6) * (1 - u) ** 2;
    return ROOF.z0 + (ROOF.z1 - ROOF.z0) * u - ROOF.sag * Math.sin(Math.PI * u) * (1 - u * .4) + ROOF.lift * corner ** 2;
  }
  // Upper gabled roof: front and back planes rising to the ridge beam.
  const v = 1 - Math.min(1, az / (ROOF.d1 / 2));
  const plane = ROOF.z1 + (ROOF.ridge - ROOF.z1) * v - .18 * Math.sin(Math.PI * v);
  return az < .17 && ax < 3.95 ? Math.max(plane, ROOF.beam) : plane;
}

// ---------------------------------------------------------------- queries
function insideTop(s, x, z, margin = 0) {
  if (s.kind === "cyl") return Math.hypot(x - s.cx, z - s.cz) <= s.r + margin;
  return Math.abs(x - s.cx) <= s.hx + margin && Math.abs(z - s.cz) <= s.hz + margin;
}

/** Top of whatever walkable thing is under (x, z), counting only tops at or below feet + step. */
export function surfaceHeight(course, x, z, feet, step = PARKOUR.step) {
  let best = -Infinity;
  for (const s of course.solids) {
    if (s.standable === false || !insideTop(s, x, z)) continue;
    if (s.top <= feet + step && s.top > best) best = s.top;
  }
  for (const s of course.surfaces) {
    let top = -Infinity;
    if (s.kind === "roof") top = s.hall.y + roofHeight(x - s.hall.x, z - s.hall.z);
    else if (insideTop(s, x, z)) top = s.top;
    if (top <= feet + step && top > best) best = top;
  }
  return best;
}

/** Highest surface top under (x, z) regardless of the feet (mantle targets, camera floor). */
export function topAt(course, x, z) {
  let best = -Infinity;
  for (const s of course.solids) if (s.standable !== false && insideTop(s, x, z)) best = Math.max(best, s.top);
  for (const s of course.surfaces) {
    if (s.kind === "roof") best = Math.max(best, s.hall.y + roofHeight(x - s.hall.x, z - s.hall.z));
    else if (insideTop(s, x, z)) best = Math.max(best, s.top);
  }
  return best;
}

/**
 * Closest point on a solid's footprint to (x, z) and the outward normal there. A body found
 * inside a box (it dropped in from above) leaves back along its travel when `from` (its
 * previous point) is given, so it cannot tunnel out of the far side.
 */
function contact(s, x, z, from = null) {
  if (s.kind === "cyl") {
    const dx = x - s.cx, dz = z - s.cz, d = Math.hypot(dx, dz) || 1e-6;
    return { distance: d - s.r, nx: dx / d, nz: dz / d };
  }
  const qx = Math.max(-s.hx, Math.min(s.hx, x - s.cx)), qz = Math.max(-s.hz, Math.min(s.hz, z - s.cz));
  const dx = x - s.cx - qx, dz = z - s.cz - qz, d = Math.hypot(dx, dz);
  if (d > 1e-6) return { distance: d, nx: dx / d, nz: dz / d };
  const bx = from ? from.x - x : 0, bz = from ? from.z - z : 0;
  if (Math.hypot(bx, bz) > 1e-6) {
    // Ray back along the travel to the face it crosses.
    const tx = bx > 0 ? (s.cx + s.hx - x) / bx : bx < 0 ? (s.cx - s.hx - x) / bx : Infinity;
    const tz = bz > 0 ? (s.cz + s.hz - z) / bz : bz < 0 ? (s.cz - s.hz - z) / bz : Infinity;
    return tx <= tz
      ? { distance: -Math.abs(s.cx + Math.sign(bx) * s.hx - x), nx: Math.sign(bx), nz: 0 }
      : { distance: -Math.abs(s.cz + Math.sign(bz) * s.hz - z), nx: 0, nz: Math.sign(bz) };
  }
  // Inside the footprint: leave through the nearest face.
  const ex = s.hx - Math.abs(x - s.cx), ez = s.hz - Math.abs(z - s.cz);
  return ex < ez
    ? { distance: -ex, nx: Math.sign(x - s.cx) || 1, nz: 0 }
    : { distance: -ez, nx: 0, nz: Math.sign(z - s.cz) || 1 };
}

const blocks = (s, feet, step, height = PARKOUR.stand) => feet < s.top - step && feet + height > s.y0;

/**
 * Push a proposed body position out of blocking solids. Returns the corrected point and the
 * last wall touched. `height` is the body's current height: a slide passes under low beams.
 * `from` is where the body was before this move (see contact()).
 */
export function resolveBody(course, x, z, feet, radius = PARKOUR.radius, step = PARKOUR.step, height = PARKOUR.stand, from = null) {
  let hit = null;
  for (let pass = 0; pass < 3; pass++) {
    let moved = false;
    for (const s of course.solids) {
      if (!blocks(s, feet, step, height)) continue;
      const c = contact(s, x, z, pass === 0 ? from : null);
      if (c.distance < radius) {
        const push = radius - c.distance + 1e-4;
        x += c.nx * push;
        z += c.nz * push;
        hit = { solid: s, nx: c.nx, nz: c.nz };
        moved = true;
      }
    }
    if (!moved) break;
  }
  return { x, z, hit };
}

/** A pull-up target: a top within reach ahead of the body, or null. */
export function findMantle(course, x, z, dirX, dirZ, feet, reach = PARKOUR.mantleMax) {
  const len = Math.hypot(dirX, dirZ);
  if (len < .2) return null;
  const ux = dirX / len, uz = dirZ / len;
  for (const ahead of [.45, .65, .85]) {
    const px = x + ux * ahead, pz = z + uz * ahead;
    const top = topAt(course, px, pz);
    const rise = top - feet;
    if (rise > PARKOUR.step * .6 && rise <= reach) {
      // Land a little past the lip so the body is fully on top.
      const lx = x + ux * (ahead + .25), lz = z + uz * (ahead + .25);
      const landTop = topAt(course, lx, lz);
      const land = Math.abs(landTop - top) < .35 ? { x: lx, z: lz, y: landTop } : { x: px, z: pz, y: top };
      return land;
    }
  }
  return null;
}

/** Wall-climb kick: running into a face whose top is too high to mantle but within kick reach. */
export function findKick(course, x, z, dirX, dirZ, feet, radius = PARKOUR.radius) {
  const len = Math.hypot(dirX, dirZ);
  if (len < .3) return null;
  const ux = dirX / len, uz = dirZ / len;
  for (const s of course.solids) {
    if (!blocks(s, feet, PARKOUR.step)) continue;
    const c = contact(s, x, z);
    const rise = s.top - feet;
    if (c.distance < radius + .35 && -(ux * c.nx + uz * c.nz) > .7 && rise > PARKOUR.mantleMax && rise <= PARKOUR.kickMax)
      return { solid: s, nx: c.nx, nz: c.nz };
  }
  return null;
}

/** Horizontal distance from (x, z) to a solid's face (negative inside its footprint). */
export const faceDistance = (solid, x, z) => contact(solid, x, z).distance;

/** Lowest solid underside above the feet over (x, z): the headroom a body has there. */
export function headroom(course, x, z, feet, radius = PARKOUR.radius) {
  let best = Infinity;
  for (const s of course.solids) {
    if (s.y0 <= feet + .05) continue;
    if (contact(s, x, z).distance < radius) best = Math.min(best, s.y0 - feet);
  }
  return best;
}

/** Wall-run contact: a tall face tagged "wallrun" alongside a fast airborne body. */
export function findWallRun(course, x, z, vx, vz, feet, radius = PARKOUR.radius) {
  const speed = Math.hypot(vx, vz);
  if (speed < PARKOUR.runMin) return null;
  for (const s of course.solids) {
    if (!hasTag(s, "wallrun")) continue;
    if (feet > s.top - .5 || feet + 1.6 < s.y0) continue;
    const c = contact(s, x, z);
    if (c.distance < 0 || c.distance > radius + .6) continue; // forgiving: within ~0.9 m of the face
    const along = Math.abs(vx * c.nx + vz * c.nz) / speed; // 0 when moving parallel to the face
    if (along > .62) continue;
    // Tangent follows the travel direction.
    let tx = -c.nz, tz = c.nx;
    if (tx * vx + tz * vz < 0) { tx = -tx; tz = -tz; }
    return { solid: s, nx: c.nx, nz: c.nz, tx, tz };
  }
  return null;
}

/** True while (x, z) still lies alongside the wall-run face. */
export function stillOnWall(run, x, z, feet, radius = PARKOUR.radius) {
  const s = run.solid;
  const c = contact(s, x, z);
  // A round face (pillar) turns under the feet; a flat face ends at its corners.
  const sameFace = s.kind === "cyl" || Math.abs(c.nx - run.nx) + Math.abs(c.nz - run.nz) < .2;
  return c.distance >= -.05 && c.distance < radius + .7 && feet < s.top - .2 && feet + 1.6 > s.y0 && sameFace;
}

/** Re-aim a wall-run along a round face as the body circles it (flat faces are unchanged). */
export function followWall(run, x, z) {
  if (run.solid.kind !== "cyl") return run;
  const c = contact(run.solid, x, z);
  let tx = -c.nz, tz = c.nx;
  if (tx * run.tx + tz * run.tz < 0) { tx = -tx; tz = -tz; }
  return Object.assign(run, { nx: c.nx, nz: c.nz, tx, tz });
}

/**
 * Wall-kick contact: an airborne body within a foot's reach of a face tagged "wallkick".
 * `exclude` is the face the feet just left (one kick per face per flight).
 */
export function findWallKick(course, x, z, feet, exclude = null, radius = PARKOUR.radius) {
  let best = null;
  for (const s of course.solids) {
    if (s === exclude || !hasTag(s, "wallkick")) continue;
    if (feet > s.top - .3 || feet + 1.6 < s.y0) continue;
    const c = contact(s, x, z);
    if (c.distance < -.05 || c.distance > radius + .4) continue;
    if (!best || c.distance < best.distance) best = { solid: s, nx: c.nx, nz: c.nz, distance: c.distance };
  }
  return best;
}

/**
 * The face under a pull-up target: the blocking solid whose top is the ledge, else the
 * direction of travel (roof eaves have no solid face). Hands catch the lip; shimmying
 * follows the face.
 */
export function ledgeFace(course, x, z, dirX, dirZ, top) {
  let best = null;
  for (const s of course.solids) {
    if (s.standable === false || Math.abs(s.top - top) > .05) continue;
    const c = contact(s, x, z);
    if (c.distance < -.05 || c.distance > PARKOUR.radius + .9) continue;
    if (!best || c.distance < best.distance) best = { solid: s, nx: c.nx, nz: c.nz, distance: c.distance };
  }
  if (best) return best;
  const len = Math.hypot(dirX, dirZ) || 1;
  return { solid: null, nx: -dirX / len, nz: -dirZ / len, distance: PARKOUR.radius };
}

/** True when a body could stand at `land` without a solid in the way (pull-up target is open). */
export function standClear(course, land, radius = PARKOUR.radius) {
  for (const s of course.solids) {
    if (!blocks(s, land.y, .05)) continue;
    if (contact(s, land.x, land.z).distance < radius * .8) return false;
  }
  return true;
}

/**
 * Hand-over-hand along a ledge: proposes the body's next hang point `along` metres sideways.
 * Returns null where the lip ends, turns a corner or something blocks the body.
 */
export function shimmyStep(course, hang, along, radius = PARKOUR.radius) {
  const tx = -hang.nz, tz = hang.nx;
  let x = hang.x + tx * along, z = hang.z + tz * along, nx = hang.nx, nz = hang.nz;
  if (hang.solid) {
    const c = contact(hang.solid, x, z);
    if (hang.solid.kind === "box" && Math.abs(c.nx - hang.nx) + Math.abs(c.nz - hang.nz) > .2) return null;
    // Stay the same distance off the face (round faces curve under the hands).
    nx = c.nx; nz = c.nz;
    x += nx * (hang.gap - c.distance);
    z += nz * (hang.gap - c.distance);
  }
  // The hands need lip under them at the new point.
  const lip = topAt(course, x - nx * (radius + .15), z - nz * (radius + .15));
  if (Math.abs(lip - hang.top) > .12) return null;
  // The hanging body must not pass into another solid.
  for (const s of course.solids) {
    if (s === hang.solid || !blocks(s, hang.feet, 0, PARKOUR.stand)) continue;
    if (contact(s, x, z).distance < radius) return null;
  }
  return { x, z, nx, nz };
}

/** Smooth pull-up path: rise first, then roll forward over the lip. */
export function mantlePose(from, to, t) {
  const u = Math.min(1, Math.max(0, t));
  const lift = 1 - (1 - Math.min(1, u / .65)) ** 2;
  const over = Math.max(0, (u - .35) / .65);
  const ease = over * over * (3 - 2 * over);
  return {
    x: from.x + (to.x - from.x) * ease,
    y: from.y + (to.y + .04 - from.y) * lift,
    z: from.z + (to.z - from.z) * ease,
  };
}
