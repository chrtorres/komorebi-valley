// Head covering toggle (package H1): save key, toggle input, attachment drift and the long hair /
// bandana tails against the head and body. Runs the real character and combat-presentation
// systems on the committed warrior.glb and head-coverings.glb in Node.
//
// H1_EVIDENCE=<dir> also writes the measured drift and collision figures to <dir>/drift.json.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MOVES } from "../src/combat-core.js";
import { connectWarrior } from "../src/warrior-motion.js";
import { createRoninClips } from "../src/ronin-clips.js";
import { createRoninCloth } from "../src/ronin-cloth.js";
import { createSystemRegistry } from "../src/systems/registry.js";
import { createCharacterSystem } from "../src/systems/character.js";
import { createCombatFxSystem } from "../src/systems/combat-fx.js";
import { CHEST_PIVOT, PELVIS_PIVOT, PROFILE_010, bodyProfile, HEAD_SHELL, headShellRadius } from "../src/ronin-scarf.js";
import {
  DEFAULT_HEAD_COVERING, HEAD_COVERINGS, HEAD_COVERING_BUTTON, HEAD_COVERING_KEY, HEAD_COVERING_NODES,
  HEAD_COVERING_SAVE, LONG_HAIR_LOCKS, BANDANA_TAILS, mountHeadCoverings, applyHeadCovering, readHeadCovering,
  writeHeadCovering, nextHeadCovering,
} from "../src/head-covering.js";

const DRIFT_LIMIT = 0.01; // metres (H1-20)
const KEY = "komorebi.head-covering.v1";
const evidence = {};

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
globalThis.ProgressEvent ??= class ProgressEvent { constructor(type, init = {}) { this.type = type; Object.assign(this, init); } };
const nativeFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input?.url ?? String(input);
  if (url.startsWith("file://")) return new Response(await readFile(new URL(url)), { status: 200 });
  return nativeFetch(input, init);
};
// A window-like key target and a standard-mapped pad for the character system's input.
const keyTarget = new EventTarget();
globalThis.addEventListener ??= keyTarget.addEventListener.bind(keyTarget);
const pad = { mapping: "standard", connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
let padConnected = false;
globalThis.navigator ??= {};
globalThis.navigator.getGamepads = () => (padConnected ? [pad] : []);
const press = (code, extra = {}) => {
  const event = new Event("keydown");
  Object.assign(event, { code, repeat: false, ...extra });
  keyTarget.dispatchEvent(event);
};

function memory(entries = {}) {
  const data = new Map(Object.entries(entries));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
  };
}

async function loadGlb(name) {
  const bytes = await readFile(new URL(`../src/assets/${name}`, import.meta.url));
  return new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");
}

// The real character + combat presentation systems, as valley-next.js runs them.
async function harness(storage) {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(54, 16 / 9, 0.15, 700), player = new THREE.Group();
  scene.add(player);
  const buttons = new Map();
  const $ = (selector) => {
    if (!buttons.has(selector)) buttons.set(selector, { hidden: true, textContent: "", setAttribute() {}, blur() {}, onclick: null });
    return buttons.get(selector);
  };
  const ctx = {
    T: THREE, scene, camera, player, storage, height: () => 0, world: { cameraObstacles: [] }, freeRun: null,
    storm: { active: false, menuOpen: false }, combat: { state: null }, renderer: null, root: null, reducedMotion: false, $,
    menu: { open: false }, notices: [], notice(text) { this.notices.push(text); },
    state: { yaw: Math.PI, pitch: 0.27, grounded: true, vy: 0, traversalEvents: [], slide: null, wallRun: null, bodyVelocity: { x: 0, z: 0 } },
    clock: { dt: 1 / 60, realDt: 1 / 60, elapsed: 0 },
    frame: { mx: 0, mz: 0, speed: 0, motion: { dt: 1 / 60, distance: 0, heading: 0, forward: 1, sideways: 0, grounded: true, vertical: 0, leap: false, landed: false, committedFacing: false } },
  };
  const reg = createSystemRegistry();
  reg.register(createCharacterSystem());
  reg.register(createCombatFxSystem());
  reg.start(ctx);
  for (let i = 0; i < 200 && !(player.getObjectByName("RoninRig") && player.getObjectByName("HeadBandana")); i++)
    await new Promise((r) => setTimeout(r, 20));
  assert.ok(player.getObjectByName("HeadBandana") && player.getObjectByName("HeadLongHair"), "head coverings mounted");
  const step = (motion = {}, state = {}) => {
    Object.assign(ctx.frame.motion, { dt: 1 / 60, distance: 0, landed: false, vault: undefined, pose: undefined }, motion);
    Object.assign(ctx.state, state);
    ctx.clock.elapsed += 1 / 60;
    player.position.z += ctx.frame.motion.distance;
    reg.frame(ctx);
  };
  return { ctx, player, scene, step, button: $("#head-covering") };
}

const shown = (player) => Object.fromEntries(Object.entries(HEAD_COVERING_NODES)
  .map(([option, name]) => [option, player.getObjectByName(name)?.visible ?? null]));

// ---------------------------------------------------------------------------------------- saves

test("head covering save: new and old saves read as no head covering; the choice round-trips", async () => {
  assert.equal(DEFAULT_HEAD_COVERING, "none");
  assert.equal(readHeadCovering(memory()), "none", "new save");
  // A full storage snapshot from a build before this package (no head-covering key).
  const old = JSON.parse(await readFile(new URL("./fixtures/journey-v1-valley.json", import.meta.url), "utf8"));
  const legacy = memory(old.storage);
  assert.deepEqual(HEAD_COVERING_SAVE.read(legacy), { status: "empty", data: null, source: null });
  assert.equal(readHeadCovering(legacy), "none", "old save gets the default");
  for (const option of HEAD_COVERINGS) {
    const s = memory(old.storage);
    assert.equal(writeHeadCovering(s, option), true);
    assert.equal(s.data.get(KEY), JSON.stringify({ version: 1, covering: option }));
    assert.equal(readHeadCovering(s), option);
    for (const [k, v] of Object.entries(old.storage)) assert.equal(s.data.get(k), v, `${k} untouched`);
  }
  for (const raw of ["{", "null", "[]", '{"version":1}', '{"version":1,"covering":"crown"}', '{"version":"1","covering":"bandana"}'])
    assert.equal(readHeadCovering(memory({ [KEY]: raw })), "none", raw);
  // A newer schema is kept, not overwritten, and this build falls back to the default.
  const newer = memory({ [KEY]: '{"version":2,"covering":"bandana","dye":"red"}' });
  assert.equal(readHeadCovering(newer), "none");
  assert.equal(writeHeadCovering(newer, "long-hair"), false);
  const broken = { getItem() { throw Error("denied"); }, setItem() { throw Error("denied"); } };
  assert.equal(readHeadCovering(broken), "none");
  assert.equal(writeHeadCovering(broken, "bandana"), false);
  assert.deepEqual(HEAD_COVERINGS.map(nextHeadCovering), [...HEAD_COVERINGS.slice(1), HEAD_COVERINGS[0]]);
});

test("the saved head covering is what the ronin wears when it loads", async () => {
  for (const option of HEAD_COVERINGS) {
    const storage = memory({ [KEY]: JSON.stringify({ version: 1, covering: option }) });
    const h = await harness(storage);
    h.step();
    const visible = shown(h.player);
    for (const [key, on] of Object.entries(visible)) assert.equal(on, key === option, `${option}: ${key} visible=${on}`);
    assert.equal(h.ctx.headCovering.option, option);
    assert.equal(h.button.hidden, false);
    assert.match(h.button.textContent, new RegExp(`^Head: `));
  }
  const fresh = await harness(memory());
  fresh.step();
  assert.ok(Object.values(shown(fresh.player)).every((on) => on === false), "default: no head covering");
});

// ---------------------------------------------------------------------------------------- input

test("B, D-pad down and the footer button cycle the covering outside menus without touching movement or combat", async () => {
  const storage = memory();
  const h = await harness(storage);
  // Running with a combat action under way: the toggle must leave both exactly as they were.
  h.ctx.combat.state = { player: { action: "light1", phase: "active", timer: 0.15, stance: "blade", health: 100 }, enemies: [], events: [], targetId: null };
  const motion = { distance: 5 / 60, forward: 1, grounded: true };
  h.step(motion);
  const before = JSON.stringify({ state: h.ctx.state, motion: h.ctx.frame.motion, combat: h.ctx.combat.state, p: h.player.position });
  const order = [];
  press(HEAD_COVERING_KEY);
  order.push(h.ctx.headCovering.option);
  assert.equal(h.ctx.headCovering.option, "bandana", "keyboard B");
  assert.equal(JSON.parse(storage.data.get(KEY)).covering, "bandana", "saved");
  assert.deepEqual(shown(h.player), { bandana: true, "long-hair": false, kasa: false });
  assert.equal(JSON.stringify({ state: h.ctx.state, motion: h.ctx.frame.motion, combat: h.ctx.combat.state, p: h.player.position }), before,
    "toggling changed movement, combat or position state");
  // Held key repeats are not new presses; modifier chords are not the toggle.
  press(HEAD_COVERING_KEY, { repeat: true });
  press(HEAD_COVERING_KEY, { ctrlKey: true });
  assert.equal(h.ctx.headCovering.option, "bandana");

  padConnected = true;
  pad.buttons[HEAD_COVERING_BUTTON] = { pressed: true, value: 1 };
  for (let i = 0; i < 5; i++) { // held for several frames = one press, checked on every frame
    h.step(motion);
    assert.equal(h.ctx.headCovering.option, "long-hair", `held D-pad, frame ${i}`);
  }
  order.push(h.ctx.headCovering.option);
  assert.equal(h.ctx.headCovering.option, "long-hair", "D-pad down, once per press");
  pad.buttons[HEAD_COVERING_BUTTON] = { pressed: false, value: 0 };
  h.step(motion);
  assert.equal(JSON.parse(storage.data.get(KEY)).covering, "long-hair");
  assert.deepEqual(shown(h.player), { bandana: false, "long-hair": true, kasa: false });

  h.button.onclick();
  order.push(h.ctx.headCovering.option);
  assert.equal(JSON.parse(storage.data.get(KEY)).covering, h.ctx.headCovering.option, "footer saves");
  assert.equal(h.button.textContent, `Head: ${h.ctx.headCovering.option === "long-hair" ? "long hair" : h.ctx.headCovering.option}`);
  assert.deepEqual(order, HEAD_COVERINGS.slice(1).concat(HEAD_COVERINGS).slice(0, 3), "cycles through every option");

  // Menus own the input: neither B nor D-pad down changes the covering while one is open.
  const held = h.ctx.headCovering.option;
  h.ctx.menu.open = true;
  press(HEAD_COVERING_KEY);
  pad.buttons[HEAD_COVERING_BUTTON] = { pressed: true, value: 1 };
  h.step();
  pad.buttons[HEAD_COVERING_BUTTON] = { pressed: false, value: 0 };
  h.step();
  h.ctx.menu.open = false;
  h.ctx.storm.menuOpen = true;
  press(HEAD_COVERING_KEY);
  assert.equal(h.ctx.headCovering.option, held, "ignored inside menus");
  h.ctx.storm.menuOpen = false;
  padConnected = false;
});

// ---------------------------------------------------------------------------------------- drift

// Points that must ride the head: each option's root, every anchor and each mesh's farthest
// vertex from the head pivot. Rest offsets are taken in the `head` bone's frame at load.
function trackedPoints(player, option) {
  const head = player.getObjectByName("head"), node = player.getObjectByName(HEAD_COVERING_NODES[option]);
  player.updateMatrixWorld(true);
  const toHead = head.matrixWorld.clone().invert();
  const points = [];
  const add = (label, object, local = new THREE.Vector3()) => {
    const world = local.clone().applyMatrix4(object.matrixWorld);
    points.push({ label, object, local, rest: world.applyMatrix4(toHead) });
  };
  node.traverse((o) => {
    if (o.isMesh) {
      const pos = o.geometry.attributes.position, v = new THREE.Vector3(), far = new THREE.Vector3();
      let best = -1;
      for (let i = 0; i < pos.count; i += 7) {
        v.fromBufferAttribute(pos, i);
        if (v.length() > best) { best = v.length(); far.copy(v); }
      }
      add(`${o.name} far vertex`, o, far);
    } else add(o.name, o);
  });
  return { head, points };
}
function drift({ head, points }) {
  let worst = 0, at = "";
  const predicted = new THREE.Vector3(), actual = new THREE.Vector3();
  for (const p of points) {
    predicted.copy(p.rest).applyMatrix4(head.matrixWorld);
    actual.copy(p.local).applyMatrix4(p.object.matrixWorld);
    const d = predicted.distanceTo(actual);
    if (d > worst) { worst = d; at = p.label; }
  }
  return { worst, at };
}

const DRIFT_OPTIONS = HEAD_COVERINGS.filter((o) => o !== "none");

test("every head covering stays on the head bone within 1 cm through every coded clip", async () => {
  const report = {};
  for (const option of DRIFT_OPTIONS) {
    const [warrior, coverings] = await Promise.all([loadGlb("warrior.glb"), loadGlb("head-coverings.glb")]);
    const world = new THREE.Scene(), player = new THREE.Group();
    world.add(player);
    player.add(warrior.scene);
    mountHeadCoverings(warrior.scene, coverings.scene);
    applyHeadCovering(warrior.scene, option);
    const clips = createRoninClips(warrior.scene);
    const animate = connectWarrior(warrior.scene, clips);
    const cloth = createRoninCloth(THREE, world, player);
    const tracked = trackedPoints(player, option);
    const motions = {
      "Idle": (t) => ({ grounded: true, distance: 0 }),
      "Walk": (t) => ({ grounded: true, distance: 1.33 / 60 }),
      "Standing jump": (t) => ({ grounded: false, distance: 0, vertical: t < .5 ? 3 : -1 }),
      "Running jump": (t) => ({ grounded: false, distance: 5 / 60, leap: true, vertical: t < .3 ? 3 : -2 }),
      "Landing": (t) => ({ grounded: true, distance: 0, landed: t === 0 }),
    };
    const perClip = {};
    assert.equal(clips.length, 5, "every coded clip is measured");
    for (const clip of clips) {
      const make = motions[clip.name];
      assert.ok(make, `a scripted motion plays ${clip.name}`);
      animate({ dt: 1 / 60, distance: 0, grounded: true, vertical: 0, forward: 1, reset: true });
      let worst = 0, played = 0;
      const frames = Math.ceil(clip.duration * 60) + 1;
      for (let f = 0; f < frames; f++) {
        const m = make(f / 60);
        animate({ dt: 1 / 60, forward: 1, vertical: 0, ...m, landed: !!m.landed || (clip.name === "Landing" && f === 0) });
        cloth.update(1 / 60, m.distance * 60);
        player.position.z += m.distance;
        world.updateMatrixWorld(true);
        played = Math.max(played, animate.clipWeights?.()[clip.name]?.weight ?? 0);
        worst = Math.max(worst, drift(tracked).worst);
      }
      assert.ok(played > .5, `${clip.name} was the playing clip (weight ${played.toFixed(2)})`);
      perClip[clip.name] = { frames, worstDriftM: worst };
      assert.ok(worst <= DRIFT_LIMIT, `${option} drifted ${(worst * 100).toFixed(2)} cm in ${clip.name}`);
    }
    report[option] = perClip;
  }
  evidence.clips = report;
});

test("every head covering stays on the head bone within 1 cm through traversal moves and every attack", async () => {
  const report = {};
  const attacks = Object.keys(MOVES);
  for (const option of DRIFT_OPTIONS) {
    const h = await harness(memory({ [KEY]: JSON.stringify({ version: 1, covering: option }) }));
    h.step();
    const tracked = trackedPoints(h.player, option);
    const worst = {};
    const sample = (label) => {
      const d = drift(tracked);
      if (!worst[label] || d.worst > worst[label].worstDriftM) worst[label] = { worstDriftM: d.worst, at: d.at };
    };
    const run = (label, seconds, motion, state = {}) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        h.step(typeof motion === "function" ? motion(t) : motion, typeof state === "function" ? state(t) : state);
        sample(label);
      }
      h.step({}, { slide: null, wallRun: null, hang: null, grounded: true });
    };
    const ground = { grounded: true, vertical: 0, committedFacing: false };
    run("idle", 1, { ...ground });
    run("walk", 1.5, { ...ground, distance: 1.33 / 60 });
    run("run", 1.5, { ...ground, distance: 5.2 / 60 });
    run("sprint", 1, { ...ground, distance: 7 / 60 });
    run("standing jump", 1.2, (t) => ({ grounded: false, vertical: 4 - 9.8 * t }), { grounded: false });
    run("running jump", 1, (t) => ({ grounded: false, leap: true, distance: 5 / 60, vertical: 4 - 9.8 * t }), { grounded: false });
    run("glide", 2, { grounded: false, distance: 4 / 60, vertical: -1.2 }, { grounded: false });
    run("landing", .8, (t) => ({ ...ground, landed: t < 1 / 60 }));
    run("slide", 1, { ...ground, distance: 6 / 60, vault: .45 }, { slide: { t: 0 } });
    run("hang", 1, { grounded: false, vertical: 0, vault: .3 }, { grounded: false, hang: { moving: false } });
    run("climb", 1, (t) => ({ grounded: false, vertical: 1, vault: Math.min(1, t) }), { grounded: false });
    run("roll", .7, (t) => ({ ...ground, distance: 5 / 60, vault: .3 + .4 * Math.min(1, t / .7) }));
    run("wall run", 1, { grounded: false, distance: 6 / 60, vertical: .5 }, { grounded: false, wallRun: { nx: 1, nz: 0 } });
    for (const action of attacks) {
      const m = MOVES[action];
      const length = m.startup + m.active + m.recovery;
      for (let timer = 0; timer <= length; timer += 1 / 60) {
        const phase = timer < m.startup ? "startup" : timer < m.startup + m.active ? "active" : "recovery";
        h.ctx.combat.state = { player: { action, phase, timer, stance: "blade", health: 100 }, enemies: [], events: [], targetId: null };
        h.step({ ...ground, committedFacing: true, pose: { action, phase, timer } });
        sample(`attack ${action}`);
      }
      h.ctx.combat.state = null;
      h.step(ground);
    }
    const all = Object.values(worst).reduce((a, b) => (b.worstDriftM > a.worstDriftM ? b : a));
    report[option] = { worstDriftM: all.worstDriftM, at: all.at, moves: worst };
    for (const [label, w] of Object.entries(worst))
      assert.ok(w.worstDriftM <= DRIFT_LIMIT, `${option} drifted ${(w.worstDriftM * 100).toFixed(2)} cm from the head during ${label} (${w.at})`);
    assert.equal(Object.keys(worst).filter((k) => k.startsWith("attack ")).length, attacks.length, "every attack sampled");
  }
  evidence.moves = report;
});

// ------------------------------------------------------------------------------- hair and tails

test("long hair and bandana tails move with the cloth and stay out of the head, back and shoulders", async () => {
  const report = {};
  for (const option of ["long-hair", "bandana"]) {
    const [warrior, coverings] = await Promise.all([loadGlb("warrior.glb"), loadGlb("head-coverings.glb")]);
    const world = new THREE.Scene(), player = new THREE.Group();
    world.add(player);
    player.add(warrior.scene);
    mountHeadCoverings(warrior.scene, coverings.scene);
    applyHeadCovering(warrior.scene, option);
    const clips = createRoninClips(warrior.scene);
    const animate = connectWarrior(warrior.scene, clips);
    const cloth = createRoninCloth(THREE, world, player);
    const specs = option === "long-hair" ? LONG_HAIR_LOCKS : [BANDANA_TAILS];
    const ribbons = cloth.coverings.filter((r) => specs.some((s) => s.group === r.group.name));
    assert.equal(ribbons.length, specs.length, `${option} ribbons exist`);
    const head = warrior.scene.getObjectByName("WarriorHead");
    const chest = warrior.scene.getObjectByName("WarriorChest"), pelvis = warrior.scene.getObjectByName("WarriorPelvis");
    let worstHead = 0, worstBody = 0, heading = 0, vy = 0, rest = null, moved = 0;
    const local = new THREE.Vector3();
    for (let i = 0; i < 7 * 60; i++) {
      const t = i / 60;
      const speed = t < 1 ? 0 : t < 5 ? 6 : 0;
      const yawRate = t > 3 && t < 4.5 ? 2.2 * Math.sin(t * 1.7) : 0;
      heading += yawRate / 60;
      player.rotation.y = heading;
      player.position.x += Math.sin(heading) * speed / 60;
      player.position.z += Math.cos(heading) * speed / 60;
      if (t > 5.2 && t < 5.22) vy = 5;
      vy -= 9.81 / 60;
      player.position.y = Math.max(0, player.position.y + vy / 60);
      const grounded = player.position.y === 0;
      if (grounded) vy = 0;
      animate({ dt: 1 / 60, distance: speed / 60, grounded, vertical: vy, forward: 1, heading, landed: grounded && t > 5.3 && t < 5.32 });
      cloth.update(1 / 60, speed);
      if (t < .5) continue;
      const tips = ribbons.flatMap((r) => r.tips());
      if (t > .9 && t < 1) rest = tips.map((p) => p.clone().sub(player.position));
      if (rest && t > 2 && t < 5) moved = Math.max(moved, ...tips.map((p, k) => p.clone().sub(player.position).distanceTo(rest[k])));
      const toHead = head.matrixWorld.clone().invert();
      const [cx, cy, cz] = HEAD_SHELL.centre;
      for (const r of ribbons) {
        const particles = r.particles();
        const rootEvery = specs.find((x) => x.group === r.group.name).segments + 1;
        for (const p of particles) {
          // Head: depth inside the measured shell (no clearance).
          local.copy(p).applyMatrix4(toHead);
          const dx = local.x - cx, dy = local.y - cy, dz = local.z - cz, d = Math.hypot(dx, dy, dz);
          const R = headShellRadius(Math.atan2(dx, dz) * 180 / Math.PI, Math.asin(dy / d) * 180 / Math.PI);
          if (R !== null) worstHead = Math.max(worstHead, R - d);
          // Body: depth inside the measured v010 silhouette (no clearance), chest then pelvis frame.
          // Roots are fixed to the head (checked above); at the nape this silhouette is the upright
          // neck in the chest frame, which a bowed head leaves, so it applies to the free particles.
          if (particles.indexOf(p) % rootEvery === 0) continue;
          for (const [node, pivot] of [[chest, CHEST_PIVOT], [pelvis, PELVIS_PIVOT]]) {
            local.copy(p).applyMatrix4(node.matrixWorld.clone().invert());
            const y = local.y + pivot;
            if (pivot === CHEST_PIVOT && y < 1) continue;
            const e = bodyProfile(y, 0, PROFILE_010);
            if (e) {
              const depth = local.z < 0 ? e.back : e.front;
              const f = (local.x / e.side) ** 2 + (local.z / depth) ** 2;
              if (f < 1) worstBody = Math.max(worstBody, (1 - Math.sqrt(f)) * Math.min(e.side, depth));
            }
            break;
          }
        }
      }
    }
    report[option] = { worstHeadPenetrationModelM: worstHead, worstBodyPenetrationModelM: worstBody, tipTravelM: moved };
    assert.ok(moved > .05, `${option} free ends trail with the motion (${moved.toFixed(3)} m)`);
    assert.ok(worstHead < .005, `${option} passed ${(worstHead * 100).toFixed(1)} cm into the head`);
    assert.ok(worstBody < .01, `${option} passed ${(worstBody * 100).toFixed(1)} cm into the back or shoulders`);
  }
  evidence.cloth = report;
});

test.after(async () => {
  const dir = process.env.H1_EVIDENCE;
  if (!dir) return;
  await mkdir(dir, { recursive: true });
  await writeFile(`${dir}/drift.json`, JSON.stringify({ limitM: DRIFT_LIMIT, method: "per frame: option point world position vs head bone world matrix x the point's rest offset in the head bone frame", ...evidence }, null, 2) + "\n");
});
