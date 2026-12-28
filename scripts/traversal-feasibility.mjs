// Headless feasibility check: plays every authored route in src/traversal-routes.js through
// the game's own movement code (src/traversal.js on the real free-run course, the real
// terrain and a real combat core for stamina and traversal strikes) with scripted input.
// Each route must complete, and must fail when any move it requires is disabled.
//
//   node scripts/traversal-feasibility.mjs            prints a summary, exits 1 on failure
//   EVIDENCE_DIR=<dir> node scripts/traversal-feasibility.mjs   also writes feasibility.json
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as T from "three";
import { createCombat } from "../src/combat-core.js";
import { createFreeRunCourse } from "../src/free-run-course.js";
import { faceDistance, surfaceHeight } from "../src/parkour.js";
import { createTraversalState, integrateTraversal, traversalIntent, traversalMove } from "../src/traversal.js";
import { ROUTES } from "../src/traversal-routes.js";
import { terrainHeight } from "../src/valley-world.js";

export const DT = 1 / 60;
let shared = null;

/** The real free-run course (with the traversal yard) on the real terrain. */
export function freeRunWorld() {
  shared ??= createFreeRunCourse(T, new T.Scene(), { height: terrainHeight, lanterns: [] });
  return shared;
}

const range = (value, { lt = Infinity, gt = -Infinity } = {}) => value < lt && value > gt;

/** Evaluate a route condition (see src/traversal-routes.js) against the simulated body. */
export function conditionMet(cond, at) {
  if (!cond) return false;
  const { s, position: p, segT, byName, freeRun } = at;
  for (const [key, want] of Object.entries(cond)) {
    let ok;
    if (key === "any") ok = want.some((c) => conditionMet(c, at));
    else if (key === "t") ok = segT >= want;
    else if (key === "grounded") ok = s.grounded === want;
    else if (key === "move") ok = traversalMove(s) === want;
    else if (key === "x" || key === "y" || key === "z") ok = range(p[key], want);
    else if (key === "vy") ok = range(s.vy, want);
    else if (key === "near") ok = faceDistance(byName.get(want.solid), p.x, p.z) <= want.within;
    else if (key === "dist") ok = Math.hypot(p.x - want.to[0], p.z - want.to[1]) < want.lt;
    else if (key === "onTop") {
      const solid = byName.get(want);
      ok = s.grounded && Math.abs(p.y - solid.top) < .06 && faceDistance(solid, p.x, p.z) < .05;
    } else if (key === "onRoof") ok = s.grounded && freeRun.onRoof(p.x, p.y, p.z) === want;
    else throw new Error(`unknown route condition ${key}`);
    if (!ok) return false;
  }
  return true;
}

/**
 * Play one route. Returns { completed, time, reason, events, stamina }.
 * options.disabled: moves to switch off (names from MOVES in src/traversal.js).
 */
export function runRoute(route, { disabled = [], dt = DT, trace = null } = {}) {
  const freeRun = freeRunWorld(), course = freeRun.course;
  const byName = new Map(course.solids.map((solid) => [solid.name, solid]));
  const s = createTraversalState(), velocity = { x: 0, z: 0 };
  const { start } = route;
  const position = { x: start.x, z: start.z, y: 0 };
  position.y = start.on ? byName.get(start.on).top
    : Math.max(terrainHeight(start.x, start.z), surfaceHeight(course, start.x, start.z, terrainHeight(start.x, start.z)));
  // A real combat core: one stamina pool and the traversal strike entry points.
  const core = createCombat({ height: terrainHeight, enemies: [], ai: false, traversal: true });
  const events = {};
  const env = {
    course, height: terrainHeight, barriers: [], disabled: new Set(disabled),
    stamina: { get value() { return core.stamina; }, spend: (n) => core.spendStamina(n) },
    strikes: { slide: () => core.slideStrike(), wallKick: () => core.wallKickStrike() },
  };
  let seg = 0, segT = 0, t = 0, facing = 0, minStamina = core.stamina;
  const at = () => ({ s, position, segT, byName, freeRun });
  const result = (completed, reason) => ({
    route: route.id, disabled, completed, reason, time: +t.toFixed(3), events, minStamina: +minStamina.toFixed(1),
    end: [position.x, position.y, position.z].map((v) => +v.toFixed(2)),
  });
  while (t < route.timeout) {
    if (conditionMet(route.goal, at())) return result(true, "goal reached");
    const segment = route.script[seg] ?? {};
    const edge = segT === 0;
    if (edge && segment.jump) s.jumpRequested = true;
    const crouchPressed = edge && (segment.crouch === "press" || segment.crouch === "hold");
    const lightPressed = edge && Boolean(segment.light);
    let dirX = 0, dirZ = 0;
    if (segment.move) [dirX, dirZ] = segment.move;
    else if (segment.toward) [dirX, dirZ] = [segment.toward[0] - position.x, segment.toward[1] - position.z];
    const len = Math.hypot(dirX, dirZ);
    if (len > 1) { dirX /= len; dirZ /= len; }
    const intent = traversalIntent(s, position, velocity, {
      dirX, dirZ, sprintHeld: Boolean(segment.sprint), crouchPressed, crouchHeld: segment.crouch === "hold",
      lightPressed, alive: true, mayVault: false, storm: false, dt,
    }, env);
    if (Math.hypot(velocity.x, velocity.z) > .8) facing = Math.atan2(velocity.x, velocity.z);
    const snapshot = core.update(dt, { light: lightPressed && !intent.consumeLight }, {
      ...position, facing, grounded: s.grounded, moveX: dirX, moveZ: dirZ, sprinting: intent.sprinting,
    });
    const step = integrateTraversal(s, position, velocity, {
      dirX, dirZ, speed: intent.speed, jumpHeld: false, storm: false, alive: true, dt,
      crouchPressed: crouchPressed && !intent.events.includes("slide"),
    }, env, {
      motion: snapshot.motion, movementScale: snapshot.player.movementScale,
      stance: snapshot.player.action !== "idle" || snapshot.player.guarding,
      plungeVelocity: snapshot.player.plungeVelocity, cancelVault: false,
    });
    for (const e of [...intent.events, ...step.events]) events[e] = (events[e] ?? 0) + 1;
    minStamina = Math.min(minStamina, core.stamina);
    trace?.push([+t.toFixed(3), seg, ...[position.x, position.y, position.z, velocity.x, velocity.z, s.vy].map((v) => +v.toFixed(3)),
      traversalMove(s), s.grounded ? 1 : 0]);
    t += dt;
    segT += dt;
    if (route.script[seg] && conditionMet(segment.until, at())) { seg += 1; segT = 0; }
    else if (segment.limit && segT > segment.limit) return result(false, `segment ${seg} did not finish in ${segment.limit} s`);
  }
  return conditionMet(route.goal, at()) ? result(true, "goal reached") : result(false, "timeout");
}

/** Every route completes; every required move, disabled alone, breaks its route. */
export function checkRoutes(routes = ROUTES) {
  return routes.map((route) => {
    const run = runRoute(route);
    const without = route.requires.map((move) => runRoute(route, { disabled: [move] }));
    return {
      id: route.id, name: route.name, requires: route.requires, run, without,
      pass: run.completed && without.every((r) => !r.completed),
    };
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = checkRoutes();
  for (const r of results) {
    console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id}: completed=${r.run.completed} in ${r.run.time} s (${r.run.reason}); ` +
      r.without.map((w) => `without ${w.disabled[0]}: ${w.completed ? "COMPLETED (should fail)" : `fails (${w.reason})`}`).join("; "));
  }
  const pass = results.every((r) => r.pass);
  if (process.env.EVIDENCE_DIR) {
    const dir = resolve(process.env.EVIDENCE_DIR);
    await mkdir(dir, { recursive: true });
    await writeFile(resolve(dir, "feasibility.json"), JSON.stringify({ pass, dt: DT, time: new Date().toISOString(), results }, null, 2));
  }
  console.log(pass ? `feasibility: all ${results.length} routes pass` : "feasibility: FAILED");
  process.exitCode = pass ? 0 : 1;
}
