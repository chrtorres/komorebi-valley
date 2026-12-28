// Combat presentation (C2): the visible attack arc against the core's hit arc on every attack,
// pose timing against the core's phases, reactions, framing, finisher cuts and the seeded
// presentation on/off differential. The arc tolerance is read from the combat browser suite
// (scripts/combat-browser.mjs, ARC_TOLERANCE), so both checks use one number.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { createCombat, MOVES } from "../src/combat-core.js";
import {
  ATTACK_FX, SWING_STYLES, POSES, attackStage, stageAt, attackPose, trailSamples, measureArc,
  hitReaction, reactionEnvelope, groupFraming, finisherShot, FINISHER_CUT, hitStopFor, dustStrength,
} from "../src/combat-fx.js";
import { createCombatFx, createCombatFxSystem } from "../src/systems/combat-fx.js";
import { createCharacterSystem } from "../src/systems/character.js";
import { createSystemRegistry } from "../src/systems/registry.js";
import { performRoute, routeOptions, ROUTED, H } from "./combat-fx-routes.mjs";
import { runAll } from "./combat-fx-differential.mjs";

const suite = await readFile(new URL("./combat-browser.mjs", import.meta.url), "utf8");
const tol = suite.match(/ARC_TOLERANCE = Object\.freeze\(\{ angle: ([\d.]+), reach: ([\d.]+) \}\)/);
assert(tol, "ARC_TOLERANCE not found in scripts/combat-browser.mjs");
const TOL = { angle: Number(tol[1]), reach: Number(tol[2]) };
const NAMES = Object.keys(MOVES);

// World points of a trail fan's outer edge for a player at `origin` facing `facing`.
function outerEdge(name, origin = { x: 0, z: 0 }, facing = 0) {
  return trailSamples(name, 1).map((s) => ({ x: origin.x + Math.sin(facing + s.a) * s.outer, z: origin.z + Math.cos(facing + s.a) * s.outer }));
}
// Performs `name` on a fresh core with one probe enemy at `probe` (player-relative, facing 0);
// returns the attacks that hit it and the (phase, timer) of each tick of `name`.
function perform(name, probe) {
  const execution = name === "execution";
  const enemy = { id: "probe", x: execution ? 0 : probe.x, z: execution ? 1.8 : probe.z, health: 100000 };
  const core = createCombat({ enemies: [enemy], ai: false, anchored: () => true, ...routeOptions(name) });
  const hits = [], ticks = [];
  const step = (input, pos) => {
    const s = core.update(H, input, pos);
    for (const e of s.events) if (e.type === "enemyHit" && e.id === "probe") hits.push(e.attack);
    if (s.player.action === name) ticks.push({ phase: s.player.phase, timer: s.player.timer, action: name });
    return s;
  };
  const origin = { x: 0, y: 0, z: 0, facing: 0 };
  // The execution's victim stays at (0, 1.8); the player stands so it sits at the probe offset.
  performRoute(name, core, step, origin, { executionPos: { ...origin, x: -probe.x, z: 1.8 - probe.z } });
  return { hits, ticks };
}
const at = (a, r) => ({ x: Math.sin(a) * r, z: Math.cos(a) * r });

test("every core attack has a presentation profile and nothing else does", () => {
  assert.deepEqual(Object.keys(ATTACK_FX).sort(), [...NAMES].sort());
  assert.deepEqual([...ROUTED].sort(), [...NAMES].sort(), "a route reaches every attack");
  for (const [name, fx] of Object.entries(ATTACK_FX)) {
    assert.ok(SWING_STYLES[fx.style] && POSES[fx.style], `${name}: style`);
    assert.ok(fx.dir === 1 || fx.dir === -1, `${name}: dir`);
    assert.ok(fx.weight > 0 && fx.weight <= 1, `${name}: weight`);
  }
});

test("visible attack arc and the core's hit arc match within ARC_TOLERANCE on every attack", () => {
  const rows = [];
  for (const name of NAMES) {
    const spec = MOVES[name];
    const visible = measureArc(outerEdge(name), { x: 0, z: 0 }, 0);
    // 1. The drawn fan against the core's numbers.
    assert.ok(Math.abs(visible.half - Math.min(Math.PI, spec.arc)) <= TOL.angle, `${name}: half-angle ${visible.half} vs ${spec.arc}`);
    assert.ok(Math.abs(visible.centre) <= TOL.angle, `${name}: centred on facing`);
    assert.ok(Math.abs(visible.reach - spec.range) <= TOL.reach, `${name}: reach ${visible.reach} vs ${spec.range}`);
    // 2. The real core's hit test at the drawn fan's edges: inside by the tolerance hits,
    //    outside by the tolerance does not.
    const r = Math.min(visible.reach * 0.6, visible.reach - 0.3);
    for (const side of [-1, 1]) {
      const inside = perform(name, at(visible.centre + side * (visible.half - TOL.angle), r));
      assert.ok(inside.ticks.length > 0, `${name}: route reached the attack`);
      assert.ok(inside.hits.includes(name), `${name}: hit just inside the ${side < 0 ? "left" : "right"} edge`);
      if (visible.half + TOL.angle < Math.PI)
        assert.ok(!perform(name, at(visible.centre + side * (visible.half + TOL.angle), r)).hits.includes(name), `${name}: miss just outside the ${side < 0 ? "left" : "right"} edge`);
    }
    assert.ok(perform(name, at(visible.centre, visible.reach - TOL.reach)).hits.includes(name), `${name}: hit just inside the reach`);
    assert.ok(!perform(name, at(visible.centre, visible.reach + TOL.reach)).hits.includes(name), `${name}: miss just beyond the reach`);
    rows.push(name);
  }
  assert.equal(rows.length, 25);
});

test("trail sweep and attack poses key on the core's phase timings for every attack", () => {
  for (const name of NAMES) {
    const { ticks } = perform(name, at(0, 1.5));
    assert.ok(ticks.length > 0, `${name}: performed`);
    const s = MOVES[name];
    for (const t of ticks) {
      if (t.phase === "falling") continue;
      assert.equal(stageAt(name, t.timer), t.phase, `${name}: stage at ${t.timer}`);
      const stage = attackStage(t);
      assert.equal(stage.stage, t.phase);
      if (t.phase === "startup") assert.equal(stage.sweep, 0, `${name}: no trail before the hit window`);
      if (t.phase === "active") assert.ok(stage.sweep < 1 + 1e-9 && stage.fade === 1, `${name}: sweeping`);
      if (t.phase === "recovery") assert.equal(stage.sweep, 1, `${name}: full sector once the window closes`);
    }
    // Key poses at the core's boundaries: neutral at 0, wind-up at the end of startup, strike at
    // the end of active, neutral at the end of recovery; continuous across each boundary.
    const pose = (phase, timer) => attackPose({ action: name, phase, timer });
    const fx = ATTACK_FX[name], scale = 0.75 + 0.45 * fx.weight, { windup, strike } = POSES[fx.style];
    const close = (a, b, label) => assert.ok(Math.abs(a - b) < 1e-9, `${name}: ${label} ${a} vs ${b}`);
    if (s.startup > 0) close(pose("startup", 0).armPitch, 0, "neutral at start");
    close(pose("active", s.startup).armPitch, windup.armPitch * scale, "wind-up at end of startup");
    close(pose("recovery", s.startup + s.active).armPitch, strike.armPitch * scale, "strike at end of active");
    close(pose("recovery", s.startup + s.active + s.recovery).armPitch, 0, "neutral at end");
    if (s.startup > 0) close(pose("startup", s.startup - 1e-12).armPitch, pose("active", s.startup).armPitch, "continuous into active");
    close(pose("active", s.startup + s.active - 1e-12).chestYaw, pose("recovery", s.startup + s.active).chestYaw, "continuous into recovery");
  }
});

test("directional hit reactions lean along the core's push direction", () => {
  // Enemy at +z facing the player (facing π): a blow from the front tips it backwards.
  const front = hitReaction({ x: 0, z: 2, facing: Math.PI }, { x: 0, z: 0 }, { attack: "heavy" });
  assert.equal(front.from, "front");
  assert.ok(front.pitch < 0 && Math.abs(front.roll) < 1e-9);
  const back = hitReaction({ x: 0, z: 2, facing: 0 }, { x: 0, z: 0 }, { attack: "heavy" });
  assert.equal(back.from, "back");
  assert.ok(back.pitch > 0);
  // Struck from its left side (player at the enemy's local −X... facing +x from the enemy's view).
  const side = hitReaction({ x: 2, z: 0, facing: 0 }, { x: 0, z: 0 }, { attack: "light1" });
  assert.equal(side.from, "left");
  assert.ok(side.roll < 0 && Math.abs(side.pitch) < 1e-9);
  // Armour shrugs off most of the lean; heavier attacks lean further.
  assert.ok(Math.abs(hitReaction({ x: 0, z: 2, facing: Math.PI }, { x: 0, z: 0 }, { attack: "heavy", armoured: true }).pitch) < Math.abs(front.pitch));
  assert.ok(Math.abs(hitReaction({ x: 0, z: 2, facing: Math.PI }, { x: 0, z: 0 }, { attack: "execution" }).pitch) > Math.abs(front.pitch));
  assert.equal(reactionEnvelope(0.06, 0.4), 1);
  assert.equal(reactionEnvelope(0.4, 0.4), 0);
});

test("hit-stop scales with the attack and is off under reduced motion", () => {
  assert.ok(hitStopFor({ type: "enemyHit", attack: "charged" }) > hitStopFor({ type: "enemyHit", attack: "wind1" }));
  assert.ok(hitStopFor({ type: "execution" }) > 0);
  for (const type of ["enemyHit", "execution", "parry"]) assert.equal(hitStopFor({ type, attack: "heavy" }, true), 0);
  assert.equal(dustStrength(1, "land"), 0);
  assert.equal(dustStrength(0, "plunge"), 1);
  assert.ok(dustStrength(9, "land") > 0.5);
});

test("lock-on frames the locked foe's group and finishers cut to a side shot", () => {
  const player = { x: 0, y: 0, z: 0 };
  const solo = groupFraming(player, [{ id: "a", x: 0, z: 2, health: 10 }], "a");
  assert.deepEqual(solo.members, ["a"]);
  assert.equal(solo.extra, 0);
  const group = groupFraming(player, [
    { id: "a", x: 0, z: 3, health: 10 }, { id: "b", x: 4, z: 6, health: 10 }, { id: "c", x: -4, z: 7, health: 10 },
    { id: "dead", x: 1, z: 4, health: 0 }, { id: "far", x: 0, z: 30, health: 10 }, { id: "sleep", x: 0, z: 4, health: 10, phase: "dormant" },
  ], "a");
  assert.deepEqual(group.members, ["a", "b", "c"]);
  assert.ok(group.extra > 0 && group.focus.z > 0);
  assert.equal(groupFraming(player, [{ id: "a", x: 0, z: 2, health: 0 }], "a"), null);
  const shot = finisherShot({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 2 });
  assert.ok(Math.abs(Math.cos(shot.yaw)) < 1e-9, "camera sits square to the line of action");
  assert.deepEqual([shot.pivot.x, shot.pivot.z], [0, 1]);
});

// A headless context for the real system (three.js objects, rig controls, warden node; no renderer or DOM).
function headless({ reduced = false } = {}) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(54, 16 / 9, 0.15, 700), player = new THREE.Group();
  scene.add(player);
  const rigGroup = new THREE.Group();
  rigGroup.name = "RoninRig";
  const chest = new THREE.Group(), arm = new THREE.Group(), forearm = new THREE.Group();
  chest.name = "WarriorChest"; arm.name = "RightArm"; forearm.name = "RightForearm";
  rigGroup.add(chest); chest.add(arm); arm.add(forearm); player.add(rigGroup);
  const visuals = new THREE.Group();
  visuals.name = "CombatVisuals";
  const warden = new THREE.Group();
  warden.name = "SpiritWarden_w";
  visuals.add(warden); scene.add(visuals);
  const ctx = {
    T: THREE, scene, camera, player, height: () => 0, world: { cameraObstacles: [] }, freeRun: null,
    storm: { active: false }, combat: { state: null }, renderer: null, root: null, reducedMotion: reduced,
    state: { yaw: Math.PI, pitch: 0.27, grounded: true, vy: 0, traversalEvents: [], slide: null },
    clock: { dt: 1 / 60, realDt: 1 / 60, elapsed: 0 },
  };
  const resetRig = () => {
    for (const node of [chest, arm, forearm]) node.quaternion.identity();
  };
  return { ctx, fx: createCombatFx(ctx), rig: { chest, arm, forearm }, warden, resetRig };
}
const deepFreeze = (o) => {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
};

test("the rendered trail mesh measures the core's arc and reach on every attack", () => {
  const { ctx, fx } = headless();
  ctx.player.position.set(3, 1, -2);
  ctx.player.rotation.y = 0.7;
  for (const name of NAMES) {
    const m = fx.api.measureArc(name);
    assert.ok(Math.abs(m.half - Math.min(Math.PI, MOVES[name].arc)) <= TOL.angle, `${name}: ${m.half}`);
    assert.ok(Math.abs(m.centre) <= TOL.angle, `${name}: centre ${m.centre}`);
    assert.ok(Math.abs(m.reach - MOVES[name].range) <= TOL.reach, `${name}: reach ${m.reach}`);
  }
});

test("the system reads frozen snapshots and state without writing to them; cuts honour reduced motion", () => {
  const identity = new THREE.Quaternion();
  for (const reduced of [false, true]) {
    const { ctx, fx, rig, warden, resetRig } = headless({ reduced });
    const core = createCombat({ enemies: [{ id: "w", x: 0, z: 1.8, health: 100000 }], ai: false, anchored: () => true, ...routeOptions("execution") });
    let cutSeen = false, captionSeen = false, trailSeen = false, reactionSeen = false, rigPoseSeen = false, wardenLeanSeen = false;
    const step = (input, pos) => {
      const s = core.update(H, input, pos);
      ctx.combat.state = deepFreeze(s);
      ctx.state = deepFreeze({ ...ctx.state, traversalEvents: [...ctx.state.traversalEvents] });
      const before = ctx.camera.position.clone();
      resetRig();
      fx.frame(ctx);
      const st = fx.api.state;
      trailSeen ||= st.trail.visible;
      reactionSeen ||= st.reactions.length > 0;
      if (st.pose) rigPoseSeen ||= rig.arm.quaternion.angleTo(identity) > 0.05 || rig.chest.quaternion.angleTo(identity) > 0.05;
      if (st.reactions.length > 0) wardenLeanSeen ||= Math.hypot(warden.rotation.x, warden.rotation.z) > 0.05;
      if (st.cut && !cutSeen) assert.ok(ctx.camera.position.distanceTo(before) > 0.5, "the cut moves the camera");
      cutSeen ||= !!st.cut;
      captionSeen ||= st.caption;
      return s;
    };
    performRoute("execution", core, step, { x: 0, y: 0, z: 0, facing: 0 });
    assert.ok(trailSeen && reactionSeen);
    assert.ok(rigPoseSeen, "attackPose rotates RoninRig controls");
    assert.ok(wardenLeanSeen, "hitReaction rotates SpiritWarden node");
    assert.equal(cutSeen, !reduced, `cut ${reduced ? "suppressed" : "shown"} under reduced motion ${reduced}`);
    assert.equal(captionSeen, reduced, "reduced motion shows the still caption instead");
  }
});

function sparkSpread(particles) {
  const pos = particles.geometry.attributes.position;
  const alpha = particles.geometry.attributes.alpha;
  const pts = [];
  for (let i = 0; i < pos.count; i++) {
    if (alpha.getX(i) > 0) pts.push([pos.getX(i), pos.getY(i), pos.getZ(i)]);
  }
  let maxDist = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      maxDist = Math.max(maxDist, Math.hypot(pts[i][0] - pts[j][0], pts[i][1] - pts[j][1], pts[i][2] - pts[j][2]));
    }
  }
  return { count: pts.length, maxDist };
}

test("parry sparks and landing dust emit visible particles and sparks spread during hit-stop", () => {
  const { ctx, fx } = headless({ reduced: false });
  const particles = ctx.scene.getObjectByName("CombatFxParticles");
  const enemy = { id: "w", x: 0, y: 0, z: 1.6, facing: Math.PI, health: 100 };
  ctx.combat.state = deepFreeze({ player: { action: "guard", phase: "idle", timer: 0, stance: "blade", health: 100 }, enemies: [enemy], events: [{ type: "parry", id: "w" }], targetId: null });
  fx.frame(ctx);
  assert.ok(fx.api.state.hitStop > 0, "parry starts presentation hit-stop");
  assert.equal(particles.visible, true, "parry makes CombatFxParticles visible");
  assert.ok(fx.api.state.particles.includes("spark"), "parry emits spark particles");
  const first = sparkSpread(particles);
  assert.ok(first.count >= 14, `expected >= 14 sparks, got ${first.count}`);
  assert.ok(first.maxDist > 0.02, `sparks must not stack at one point on parry (${first.maxDist})`);
  ctx.combat.state = deepFreeze({ player: { action: "guard", phase: "idle", timer: 0, stance: "blade", health: 100 }, enemies: [enemy], events: [], targetId: null });
  fx.frame(ctx);
  assert.ok(fx.api.state.hitStop > 0, "still in parry hit-stop on frame 2");
  const second = sparkSpread(particles);
  assert.ok(second.maxDist > first.maxDist + 0.01, `sparks must keep spreading during hit-stop (${first.maxDist} -> ${second.maxDist})`);

  // Landing dust on a hard ground impact.
  for (let i = 0; i < 30; i++) fx.frame(ctx);
  ctx.state = deepFreeze({ yaw: Math.PI, pitch: 0.27, grounded: false, vy: -9, traversalEvents: [], slide: null });
  fx.frame(ctx);
  ctx.state = deepFreeze({ yaw: Math.PI, pitch: 0.27, grounded: true, vy: 0, traversalEvents: ["land"], slide: null });
  fx.frame(ctx);
  assert.equal(particles.visible, true, "landing makes CombatFxParticles visible");
  assert.ok(fx.api.state.particles.includes("dust"), "landing emits dust particles");
});

test("hit-stop holds enemy impact lean at peak and holds the finisher cut clock", () => {
  const { ctx, fx, warden } = headless({ reduced: false });
  const enemy = { id: "w", x: 0, y: 0, z: 1.8, facing: Math.PI, health: 80 };
  const expected = hitReaction(enemy, ctx.player.position, { attack: "heavy" });
  ctx.combat.state = deepFreeze({ player: { action: "heavy", phase: "active", timer: 0.25, stance: "blade", health: 100 }, enemies: [enemy], events: [{ type: "enemyHit", id: "w", attack: "heavy" }], targetId: null });
  fx.frame(ctx);
  assert.ok(fx.api.state.hitStop > 0, "enemyHit starts hit-stop");
  assert.ok(Math.abs(warden.rotation.x - expected.pitch) < 1e-6, `hit-stop must hold peak impact lean (${warden.rotation.x} vs ${expected.pitch})`);
  assert.ok(Math.abs(warden.rotation.x) > 0.2, "impact lean is non-zero during hit-stop");
  ctx.combat.state = deepFreeze({ player: { action: "heavy", phase: "recovery", timer: 0.4, stance: "blade", health: 100 }, enemies: [enemy], events: [], targetId: null });
  fx.frame(ctx);
  assert.ok(fx.api.state.hitStop > 0, "still holding on frame 2");
  assert.ok(Math.abs(warden.rotation.x - expected.pitch) < 1e-6, "impact lean stays held on frame 2");
  for (let i = 0; i < 12; i++) fx.frame(ctx);
  assert.ok(Math.abs(warden.rotation.x) < Math.abs(expected.pitch) - 0.01, "lean recovers once hit-stop ends");

  // Finisher cut clock holds while execution hit-stop is active.
  ctx.combat.state = deepFreeze({ player: { action: "execution", phase: "active", timer: 0.2, stance: "blade", health: 100 }, enemies: [enemy], events: [{ type: "execution", id: "w" }], targetId: null });
  fx.frame(ctx);
  assert.ok(fx.api.state.hitStop > 0, "execution starts hit-stop");
  assert.equal(fx.api.state.cut?.left, FINISHER_CUT.seconds, "cut clock holds on execution frame");
  ctx.combat.state = deepFreeze({ player: { action: "execution", phase: "recovery", timer: 0.3, stance: "blade", health: 100 }, enemies: [enemy], events: [], targetId: null });
  fx.frame(ctx);
  assert.ok(fx.api.state.hitStop > 0, "still in execution hit-stop");
  assert.equal(fx.api.state.cut?.left, FINISHER_CUT.seconds, "cut clock continues holding during hit-stop");
  for (let i = 0; i < 10; i++) fx.frame(ctx);
  assert.ok(fx.api.state.cut.left < FINISHER_CUT.seconds, "cut clock decrements once hit-stop ends");
});

test("sleeve and sode cloth see combatFx attack poses after character animation", async () => {
  const prev = {
    self: globalThis.self,
    createImageBitmap: globalThis.createImageBitmap,
    ProgressEvent: globalThis.ProgressEvent,
    fetch: globalThis.fetch,
  };
  globalThis.self = globalThis;
  globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
  globalThis.ProgressEvent ??= class ProgressEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } };
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input?.url ?? String(input);
    if (url.startsWith("file://")) return new Response(await readFile(new URL(url)), { status: 200 });
    return origFetch(input, init);
  };
  try {
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(54, 16 / 9, 0.15, 700), player = new THREE.Group();
    scene.add(player);
    const ctx = {
      T: THREE, scene, camera, player, height: () => 0, world: { cameraObstacles: [] }, freeRun: null,
      storm: { active: false }, combat: { state: null }, renderer: null, root: null, reducedMotion: false,
      $: () => ({ hidden: true, setAttribute() {} }),
      state: { yaw: Math.PI, pitch: 0.27, grounded: true, vy: 0, traversalEvents: [], slide: null, bodyVelocity: { x: 0, z: 0 } },
      clock: { dt: 1 / 60, realDt: 1 / 60, elapsed: 0 },
      frame: { mx: 0, mz: 0, speed: 0, motion: { dt: 1 / 60, distance: 0, heading: 0, forward: 1, sideways: 0, grounded: true, vertical: 0, leap: false, landed: false, committedFacing: true } },
    };
    const reg = createSystemRegistry();
    reg.register(createCharacterSystem());
    reg.register(createCombatFxSystem());
    reg.start(ctx);
    for (let i = 0; i < 60 && !player.getObjectByName("RoninRig"); i++) await new Promise((r) => setTimeout(r, 20));
    const sleeve = player.getObjectByName("RoninSleeveRight");
    const sode = player.getObjectByName("RightSode");
    assert.ok(sleeve && sode, "mounted warrior.glb has RoninSleeveRight and RightSode");
    const restSleeve = sleeve.quaternion.clone();
    const restSode = sode.quaternion.clone();
    for (let i = 0; i < 10; i++) {
      ctx.clock.elapsed += 1 / 60;
      reg.frame(ctx);
    }
    const idleSleeve = sleeve.quaternion.angleTo(restSleeve);
    const idleSode = sode.quaternion.angleTo(restSode);
    ctx.combat.state = deepFreeze({
      player: { action: "heavy", phase: "startup", timer: MOVES.heavy.startup, stance: "blade", health: 100 },
      enemies: [], events: [], targetId: null,
    });
    for (let i = 0; i < 15; i++) {
      ctx.clock.elapsed += 1 / 60;
      reg.frame(ctx);
    }
    const attackSleeve = sleeve.quaternion.angleTo(restSleeve);
    const attackSode = sode.quaternion.angleTo(restSode);
    assert.ok(attackSleeve > Math.max(0.14, idleSleeve + 0.08) && attackSleeve <= 0.32 + 1e-4,
      `RoninSleeveRight must hang toward gravity under overhead arm pose (idle=${idleSleeve.toFixed(3)}, attack=${attackSleeve.toFixed(3)})`);
    assert.ok(attackSode > Math.max(0.14, idleSode + 0.08) && attackSode <= 0.22 + 1e-4,
      `RightSode must hang toward gravity under overhead arm pose (idle=${idleSode.toFixed(3)}, attack=${attackSode.toFixed(3)})`);
  } finally {
    Object.assign(globalThis, prev);
  }
});

test("seeded differential: presentation on and off leave identical core state; mutants are caught", async () => {
  const r = await runAll({ seeds: 2, steps: 2500 });
  for (const run of r.runs) assert.equal(run.divergedAt, null, `seed ${run.seed} diverged at ${run.divergedAt}`);
  for (const run of r.routes) {
    assert.equal(run.divergedAt, null, "scripted routes diverged");
    assert.deepEqual(run.missing, [], "every attack performed in the scripted pass");
  }
  assert.notEqual(r.coreMutant.divergedAt, null, "one-constant core mutant went unnoticed");
  assert.notEqual(r.routesCoreMutant.divergedAt, null, "core mutant unnoticed in the scripted pass");
  assert.notEqual(r.leakMutant.divergedAt, null, "leaky presentation went unnoticed");
});
