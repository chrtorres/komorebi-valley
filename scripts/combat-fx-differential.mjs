// Seeded differential for the combat presentation (package C2).
//
// Two simulations run in lockstep from the same seed: one with presentation OFF and one with the
// real combatFx system ON (three.js scene, camera and a stand-in Ronin rig, fed every snapshot the
// way the game feeds it). The next step's inputs (facing, lock target, movement, plunge speed) are
// derived from the snapshot the presentation has just read, exactly as the runtime does, so a
// presentation that wrote to a snapshot would change the core's inputs. After every step the full
// observable core state (snapshot, serialize(), stamina, stance, pending input) must be identical.
//
// Two mutants must be caught: a one-constant core mutant (light1 damage 13 -> 14, loaded from a
// patched copy of src/combat-core.js) and a leaky presentation (writes a 0.05 m reaction offset into the snapshot's enemies).
//
//   node scripts/combat-fx-differential.mjs            # full run; EVIDENCE_DIR=<dir> writes JSON
//   SEEDS=8 STEPS=6000 node scripts/combat-fx-differential.mjs
import * as THREE from "three";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createCombat, MOVES } from "../src/combat-core.js";
import { createCombatFx } from "../src/systems/combat-fx.js";
import { DEFAULT_PITCH } from "../src/camera-orbit.js";
import { performRoute, ROUTED, H } from "./combat-fx-routes.mjs";

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The Veiled Pass mix (every archetype, a dormant spawn) gathered around the origin.
export const ROSTER = Object.freeze([
  { id: "warden-a", x: 2.5, z: 3, health: 85 },
  { id: "warden-b", x: -3, z: 2.5, health: 85 },
  { id: "spear", archetype: "spearman", x: 4, z: -2, health: 90 },
  { id: "brute", archetype: "brute", x: -2, z: -4, health: 160 },
  { id: "duelist", archetype: "duelist", x: 0, z: 5, health: 110 },
  { id: "archer", archetype: "archer", x: 7, z: 6, health: 60 },
  { id: "general", x: 10, z: -10, health: 170, dormant: true },
]);
const height = (x, z) => 0.25 * Math.sin(x * 0.21) + 0.2 * Math.cos(z * 0.17);
const FRAME_DTS = [1 / 144, 1 / 120, 1 / 90, 1 / 60, 1 / 45, 1 / 30];

// The real combatFx system in a headless context. `leak` makes it write to the snapshot.
function realPresentation({ reduced = false, leak = false } = {}) {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(54, 16 / 9, 0.15, 700);
  const player = new THREE.Group();
  scene.add(player);
  // Stand-in for the skinned Ronin's control chain (names the pose layer looks up).
  const rig = new THREE.Group();
  rig.name = "RoninRig";
  const chest = new THREE.Group(), arm = new THREE.Group(), forearm = new THREE.Group();
  chest.name = "WarriorChest"; arm.name = "RightArm"; forearm.name = "RightForearm";
  rig.add(chest); chest.add(arm); arm.add(forearm); player.add(rig);
  const visuals = new THREE.Group();
  visuals.name = "CombatVisuals";
  scene.add(visuals);
  for (const e of ROSTER) {
    const node = new THREE.Group();
    node.name = `SpiritWarden_${e.id}`;
    visuals.add(node);
  }
  const ctx = {
    T: THREE, scene, camera, player, height, world: { cameraObstacles: [] }, freeRun: null,
    storm: { active: false }, combat: { state: null }, renderer: null, root: null,
    state: null, clock: { dt: 0, realDt: 0, elapsed: 0 }, reducedMotion: reduced,
  };
  const fx = createCombatFx(ctx);
  let frames = 0;
  const seen = { trailFrames: 0, poseFrames: 0, cutFrames: 0, captionFrames: 0, reactionFrames: 0, particleFrames: 0, framingFrames: 0 };
  return {
    fx,
    present(snap, body, dt, landed) {
      // The rig resets its controls every frame before the presentation layer (as the skinned
      // Ronin does); the stand-in does the same.
      for (const o of [chest, arm, forearm]) o.quaternion.identity();
      player.position.set(body.x, body.y, body.z);
      player.rotation.y = body.facing;
      ctx.combat.state = snap;
      ctx.state = {
        yaw: body.facing + Math.PI, pitch: DEFAULT_PITCH, grounded: body.grounded, vy: body.vy,
        traversalEvents: landed ? ["land"] : [], slide: null,
      };
      ctx.clock.dt = ctx.clock.realDt = dt;
      ctx.clock.elapsed += dt;
      fx.frame(ctx);
      frames++;
      const st = fx.api.state;
      seen.trailFrames += st.trail.visible; seen.poseFrames += !!st.pose; seen.cutFrames += !!st.cut;
      seen.captionFrames += st.caption; seen.reactionFrames += st.reactions.length > 0;
      seen.particleFrames += st.particles.length > 0; seen.framingFrames += st.framing.weight > 0.5;
      // Leak mutant: a reaction offset written into the snapshot instead of the view node.
      if (leak) for (const e of snap.enemies) e.x += 0.05;
    },
    get frames() { return frames; },
    get seen() { return { ...seen }; },
  };
}

// One seeded fight. Inputs come from the seed and from the previous snapshot only.
function createSim(seed, { coreFactory = createCombat, presentation = null } = {}) {
  const rand = mulberry32(seed);
  const core = coreFactory({
    height, enemies: ROSTER.map((e) => ({ ...e })), aggroRange: 8,
    posture: true, tactics: true, stances: true, traversal: true,
  });
  const body = { x: 0, y: height(0, 0), z: 0, facing: 0, grounded: true, vy: 0 };
  let snap = core.update(0, {}, { ...body });
  let heavyHeld = false, guard = false, sprinting = false, moveAngle = 0, moving = false, swingFacing = 0;
  const position = () => ({ x: body.x, y: body.y, z: body.z, facing: body.facing, grounded: body.grounded });
  return {
    core,
    step() {
      const dt = FRAME_DTS[Math.floor(rand() * FRAME_DTS.length)] * (0.9 + 0.2 * rand());
      const r = Array.from({ length: 16 }, rand);
      if (r[0] < 0.012) heavyHeld = !heavyHeld;
      if (r[1] < 0.02) guard = !guard;
      if (r[2] < 0.01) sprinting = !sprinting;
      if (r[3] < 0.05) moveAngle += (r[4] - 0.5) * 3;
      if (r[5] < 0.04) moving = !moving;
      // Presses cluster in the core's buffer window, so combo strings and finishers occur.
      const playing = MOVES[snap.player.action];
      const late = playing && snap.player.timer >= playing.startup + playing.active + playing.recovery - 0.24;
      const input = {
        light: r[6] < (late ? 0.3 : 0.06), heavy: r[7] < (late ? 0.18 : 0.035), dodge: r[8] < 0.008, lock: r[9] < 0.006,
        guard, heavyHeld, heavyRelease: false,
        ...(r[10] < 0.004 ? { stance: ["blade", "wind", "mountain"][Math.floor(r[11] * 3)] } : {}),
      };
      if (r[12] < 0.003 && body.grounded) core.slideStrike();
      if (r[13] < 0.004 && !body.grounded) core.wallKickStrike();
      if (body.grounded && r[14] < 0.006) {
        body.vy = r[15] < 0.4 ? 13 : 7; // a high launch (plunge height) or a normal jump
        body.grounded = false;
      }
      // Facing exactly as the runtime derives it: the lock target, else travel; a swing keeps
      // the facing it started with.
      const moveX = moving ? Math.sin(moveAngle) : 0, moveZ = moving ? Math.cos(moveAngle) : 0;
      const locked = snap.enemies.find((e) => e.id === snap.targetId && e.health > 0);
      let desired = body.facing;
      if (locked) desired = Math.atan2(locked.x - body.x, locked.z - body.z);
      else if (moving) desired = Math.atan2(moveX, moveZ);
      const spec = MOVES[snap.player.action];
      const finishing = spec && snap.player.timer + dt >= spec.startup + spec.active + spec.recovery;
      body.facing = !spec || finishing || input.dodge ? desired : swingFacing;
      const previous = snap.player;
      snap = core.update(dt, input, { ...position(), moveX, moveZ, sprinting: sprinting && moving });
      if (MOVES[snap.player.action] && (!spec || snap.player.action !== previous.action || snap.player.combo.length !== previous.combo.length))
        swingFacing = body.facing;
      // Engine integration: core motion plus scaled locomotion, plunge speed, gravity, ground.
      const speed = (sprinting ? 6 : 3.5) * snap.player.movementScale;
      body.x += snap.motion.dx + moveX * speed * dt;
      body.z += snap.motion.dz + moveZ * speed * dt;
      let landed = false;
      if (!body.grounded) {
        body.vy = snap.player.plungeVelocity < 0 ? snap.player.plungeVelocity : body.vy - 24 * dt;
        body.y += body.vy * dt;
        const ground = height(body.x, body.z);
        if (body.y <= ground) { body.y = ground; body.vy = 0; body.grounded = landed = true; }
      } else body.y = height(body.x, body.z);
      if (snap.player.health <= 0 && r[15] > 0.98) {
        snap = core.respawn();
        Object.assign(body, { x: 0, y: height(0, 0), z: 0, facing: 0, grounded: true, vy: 0 });
      }
      // Core state is captured before the presentation reads the snapshot; a presentation that
      // wrote to the snapshot shows up as a divergence of later steps through the inputs.
      const state = JSON.stringify({
        snap, serialized: core.serialize(), stamina: core.stamina, stance: core.stance,
        pending: core.hasPendingAction, body,
      });
      presentation?.present(snap, body, dt, landed);
      return state;
    },
  };
}

/** Runs OFF and ON in lockstep; returns the first divergent step (or null) and coverage. */
export function runDifferential({ seed, steps, coreFactory, presentation }) {
  const off = createSim(seed);
  const on = createSim(seed, { coreFactory, presentation });
  const attacks = new Set(), events = new Set();
  for (let i = 0; i < steps; i++) {
    const a = off.step(), b = on.step();
    const snap = JSON.parse(a).snap;
    if (MOVES[snap.player.action]) attacks.add(snap.player.action);
    for (const e of snap.events) events.add(e.type);
    if (a !== b) return { seed, steps, divergedAt: i, attacks: [...attacks].sort(), events: [...events].sort() };
  }
  return { seed, steps, divergedAt: null, attacks: [...attacks].sort(), events: [...events].sort(), frames: presentation?.frames ?? 0, presented: presentation?.seen ?? null };
}

/**
 * Scripted pass: every attack in MOVES through its input route (an AI-less, anchored dummy and a
 * second foe for group framing; target locked), OFF and ON in lockstep, compared every tick.
 */
export function runRoutesDifferential({ presentation, coreFactory = createCombat, reduced = false } = {}) {
  const enemies = [{ id: "warden-a", x: 0, z: 1.8, health: 100000 }, { id: "warden-b", x: 1.6, z: 2.6, health: 100000 }];
  const make = (factory) => factory({ height: () => 0, enemies: enemies.map((e) => ({ ...e })), ai: false, anchored: () => true, posture: true, stances: true, traversal: true });
  const off = make(createCombat), on = make(coreFactory);
  const body = { x: 0, y: 0, z: 0, facing: 0, grounded: true, vy: 0 };
  const performed = new Set();
  let ticks = 0, divergedAt = null, lastOn = null;
  const step = (input, pos) => {
    // Facing follows the lock target in the snapshot the presentation last read.
    const locked = lastOn?.enemies.find((e) => e.id === lastOn.targetId);
    const facing = locked ? Math.atan2(locked.x - pos.x, locked.z - pos.z) : pos.facing;
    const p = { ...pos, facing };
    const a = off.update(H, input, p), b = on.update(H, input, p);
    const sa = JSON.stringify([a, off.serialize(), off.stamina, off.stance]);
    const sb = JSON.stringify([b, on.serialize(), on.stamina, on.stance]);
    if (sa !== sb && divergedAt === null) divergedAt = ticks;
    if (MOVES[b.player.action]) performed.add(b.player.action);
    Object.assign(body, { x: p.x, y: p.y, z: p.z, facing, grounded: p.grounded !== false });
    presentation?.present(b, body, H, false);
    lastOn = b;
    ticks++;
    return b;
  };
  const origin = { x: 0, y: 0, z: 0, facing: 0, grounded: true };
  step({ lock: true }, origin);
  for (const name of ROUTED) {
    // Let posture drain and any stagger end, so the next press starts the intended attack.
    for (let n = 0; n < 1200; n++) {
      const s = step({}, origin);
      if (n > 30 && s.enemies.every((e) => e.posture === 0 && e.phase !== "staggered" && e.phase !== "hitstun")) break;
    }
    if (name === "plunge" || name === "airLight" || name === "wallKickStrike") {
      // Re-lock after any long idle (a lock is kept; this only re-takes it if it dropped).
      if (!lastOn.targetId) step({ lock: true }, origin);
    }
    // Movement-layer entry points go to both cores alike.
    const both = { slideStrike: () => off.slideStrike() && on.slideStrike(), wallKickStrike: () => off.wallKickStrike() && on.wallKickStrike() };
    performRoute(name, both, step, origin);
  }
  return { ticks, divergedAt, performed: [...performed].sort(), missing: Object.keys(MOVES).filter((m) => !performed.has(m)), reduced, presented: presentation?.seen ?? null };
}

/** A copy of the core with ONE constant changed: light1 damage 13 -> 14. */
export async function loadCoreMutant() {
  const source = await readFile(new URL("../src/combat-core.js", import.meta.url), "utf8");
  const original = "light1: [0.1, 0.12, 0.25, 10, 13, 2.5, 1.05, 3, 0]";
  if (!source.includes(original)) throw Error("mutant anchor not found in combat-core.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "combat-fx-mutant-"));
  const file = path.join(dir, "combat-core.js");
  await writeFile(file, source.replace(original, "light1: [0.1, 0.12, 0.25, 10, 14, 2.5, 1.05, 3, 0]"));
  const mod = await import(pathToFileURL(file).href);
  await rm(dir, { recursive: true, force: true });
  return mod.createCombat;
}

export async function runAll({ seeds = 6, steps = 5000 } = {}) {
  const runs = [];
  for (let k = 0; k < seeds; k++) {
    const seed = 0xc2 * 1000 + k;
    runs.push({ ...runDifferential({ seed, steps, presentation: realPresentation({ reduced: k % 2 === 1 }) }), reduced: k % 2 === 1 });
  }
  const routes = [false, true].map((reduced) => runRoutesDifferential({ presentation: realPresentation({ reduced }), reduced }));
  const mutantCore = await loadCoreMutant();
  const coreMutant = runDifferential({ seed: 0xc2 * 1000, steps, coreFactory: mutantCore, presentation: realPresentation() });
  const leakMutant = runDifferential({ seed: 0xc2 * 1000, steps, presentation: realPresentation({ leak: true }) });
  const routesCoreMutant = runRoutesDifferential({ presentation: realPresentation(), coreFactory: mutantCore });
  return { runs, routes, coreMutant, leakMutant, routesCoreMutant };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const seeds = Number(process.env.SEEDS || 6), steps = Number(process.env.STEPS || 5000);
  const started = Date.now();
  const result = await runAll({ seeds, steps });
  const pass = result.runs.every((r) => r.divergedAt === null) &&
    result.routes.every((r) => r.divergedAt === null && r.missing.length === 0) &&
    result.coreMutant.divergedAt !== null && result.leakMutant.divergedAt !== null &&
    result.routesCoreMutant.divergedAt !== null;
  const summary = {
    generatedAt: new Date().toISOString(), seeds, steps, durationMs: Date.now() - started, pass,
    zeroDivergence: result.runs.every((r) => r.divergedAt === null) && result.routes.every((r) => r.divergedAt === null),
    attacksCovered: [...new Set([...result.runs.flatMap((r) => r.attacks), ...result.routes.flatMap((r) => r.performed)])].sort(),
    coreMutantCaughtAt: result.coreMutant.divergedAt, leakMutantCaughtAt: result.leakMutant.divergedAt,
    ...result,
  };
  console.log(`${pass ? "PASS" : "FAIL"} differential: ${seeds} seeds x ${steps} steps, divergence ${summary.zeroDivergence ? "none" : "FOUND"}; ` +
    `core mutant caught at step ${summary.coreMutantCaughtAt}, leak mutant caught at step ${summary.leakMutantCaughtAt}`);
  for (const r of result.routes) console.log(`  scripted routes${r.reduced ? " (reduced motion)" : ""}: ${r.ticks} ticks, ${r.divergedAt === null ? "identical" : `diverged at ${r.divergedAt}`}; performed ${r.performed.length}/25${r.missing.length ? `, missing ${r.missing.join(",")}` : ""}`);
  console.log(`  scripted routes, core mutant: caught at tick ${result.routesCoreMutant.divergedAt}`);
  for (const r of result.runs) console.log(`  seed ${r.seed}${r.reduced ? " (reduced motion)" : ""}: ${r.divergedAt === null ? "identical" : `diverged at ${r.divergedAt}`}; attacks seen ${r.attacks.length}: ${r.attacks.join(",")}`);
  if (process.env.EVIDENCE_DIR) {
    await mkdir(process.env.EVIDENCE_DIR, { recursive: true });
    await writeFile(path.join(process.env.EVIDENCE_DIR, "differential.json"), JSON.stringify(summary, null, 2));
  }
  if (!pass) process.exitCode = 1;
}
