// World regions (src/regions/): composite height, seamless joins, ownership, distance
// streaming, camera and parkour queries across the boundary, and the region-aware save.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as T from "three";
import {
  BLEND, REGIONS, REGION_SAVE, SHRINES, TERRACE_REGION, VALLEY_REGION,
  insideDistance, regionAt, regionDistance, terrainHeight, valleyHeight,
} from "../src/regions/index.js";
import { terraceHeight, terraceCollision, warmAssets } from "../src/regions/terrace.js";
import { createRegionStreamer } from "../src/regions/streamer.js";
import { terrainHeight as worldHeight } from "../src/valley-world.js";
import { pondHeight, POND_X, POND_Z } from "../src/koi/habitat.js";
import { JOURNEY_SAVE } from "../src/journey.js";
import { placeOrbitCamera } from "../src/camera-orbit.js";
import { findMantle, resolveBody, surfaceHeight, topAt } from "../src/parkour.js";
import { gradeAlong } from "../src/locomotion-physics.js";
import { createJourneySystem } from "../src/systems/journey.js";
import { createRegionsSystem } from "../src/systems/regions.js";
import { createPlayerState, createPlayerSystem } from "../src/systems/player.js";

// The brook channel as reviewed (centre line, length, bank), held here as literal numbers and
// deliberately not imported from src/terrain-features.js. If the game widens, lengthens or
// moves the channel, the ground that changes lies outside this copy and the tests below fail.
const BROOK = Object.freeze({
  x0: -33.5, amp: 2.0, k: 0.17, z0: -40, amp2: 0.45, k2: 0.43, zSource: -58, zMouth: -23, bank: 1.5,
});
const brookCenterX = (z) =>
  BROOK.x0 + BROOK.amp * Math.sin((z - BROOK.z0) * BROOK.k) + BROOK.amp2 * Math.sin(z * BROOK.k2);

const F = TERRACE_REGION.footprint;
const memory = (init = {}) => {
  const data = new Map(Object.entries(init));
  return { data, getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => data.set(k, String(v)) };
};

test("terrainHeight keeps its signature and matches the pre-region f68e97a formula outside every band", () => {
  assert.equal(worldHeight, terrainHeight, "valley-world re-exports the region-wide function");
  assert.equal(terrainHeight.length, 2);
  // Verbatim pre-region f68e97a formula (pondHeight + north slope + base waves).
  const preRaw = (x, z) =>
    Math.sin(z * 0.045) * 1.4 +
    Math.sin(x * 0.065) * 0.7 +
    Math.max(0, -z - 12) * 0.11;
  const prePondY = preRaw(POND_X, POND_Z) + 0.05;
  const preRegionHeight = (x, z) => pondHeight(x, z, preRaw(x, z), prePondY);

  let seed = 0x12edcf7, checked = 0, skipped = 0;
  const random = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 2 ** 32;
  for (let i = 0; i < 100000; i++) {
    const x = random() * 140 - 70, z = random() * 140 - 70;
    if (insideDistance(F, x, z) > -BLEND / 2) continue;
    // Only change from the reviewed text: points inside the brook channel are skipped (the
    // channel is covered by its own test) and the skipped share is bounded below.
    if (z >= BROOK.zSource && z <= BROOK.zMouth && Math.abs(x - brookCenterX(z)) < BROOK.bank) { skipped++; continue; }
    assert.equal(terrainHeight(x, z), preRegionHeight(x, z), `(${x}, ${z})`);
    assert.equal(terrainHeight(x, z), valleyHeight(x, z), `valleyHeight (${x}, ${z})`);
    checked++;
  }
  assert(checked > 80000, `${checked} outside-band points`);
  assert(skipped < 0.02 * (checked + skipped), `${skipped} brook-channel points skipped of ${checked + skipped}`);
  // Explicit pond basin and north-slope checks omitted by a naive 2-term formula.
  assert.equal(terrainHeight(POND_X, POND_Z), preRegionHeight(POND_X, POND_Z));
  assert.equal(terrainHeight(5, -50), preRegionHeight(5, -50));
  assert.notEqual(terrainHeight(5, -50), Math.sin(-50 * .045) * 1.4 + Math.sin(5 * .065) * .7);
});

test("the brook channel lowers the ground 0.2-0.4 m on its centre line, fades to the bank and is exact beyond it", () => {
  const preRaw = (x, z) =>
    Math.sin(z * 0.045) * 1.4 +
    Math.sin(x * 0.065) * 0.7 +
    Math.max(0, -z - 12) * 0.11;
  const prePondY = preRaw(POND_X, POND_Z) + 0.05;
  const preRegionHeight = (x, z) => pondHeight(x, z, preRaw(x, z), prePondY);
  const depthAt = (x, z) => preRegionHeight(x, z) - terrainHeight(x, z);

  // Full-depth stretch of the channel, away from its tapered source and mouth.
  const zs = [-50, -46, -42, -38, -34, -30];
  assert(zs.length >= 5);
  for (const z of zs) {
    const cx = brookCenterX(z);
    const d = depthAt(cx, z);
    assert(d > 0.2 && d < 0.4, `centre depth ${d} at z=${z}`);
    // Beyond the bank the ground is the pre-region formula exactly, on both sides.
    for (const side of [-1, 1])
      for (const extra of [0.01, 0.5, 3]) {
        const x = cx + side * (BROOK.bank + extra);
        assert.equal(terrainHeight(x, z), preRegionHeight(x, z), `beyond bank (${x}, ${z})`);
      }
    // Depth decreases strictly from the centre line towards the bank, on both sides.
    for (const side of [-1, 1]) {
      let prev = d;
      for (const f of [0.2, 0.4, 0.6, 0.8, 0.95]) {
        const here = depthAt(cx + side * f * BROOK.bank, z);
        assert(here < prev && here > 0, `depth ${here} not below ${prev} at ${f} of the bank (z=${z})`);
        prev = here;
      }
    }
  }
  // Outside the channel's length nothing is carved.
  for (const z of [BROOK.zSource - 1, BROOK.zMouth + 1])
    assert.equal(terrainHeight(brookCenterX(z), z), preRegionHeight(brookCenterX(z), z), `outside length z=${z}`);
});

test("deep inside the terrace the ground is the terrace's own", () => {
  for (const [x, z] of [[0, 60], [20, 65], [-20, 68], [40, 90]])
    assert.equal(terrainHeight(x, z), terraceHeight(x, z));
});

test("every boundary joins without a height step or a slope break", () => {
  const ds = .05;
  const lines = [];
  for (let x = -30; x <= 40; x += 5) lines.push({ from: [x, 40], to: [x, 62] }); // south edge
  for (let z = 52; z <= 70; z += 3) lines.push({ from: [F.minX - 8, z], to: [F.minX + 8, z] }, { from: [F.maxX + 8, z], to: [F.maxX - 8, z] });
  lines.push({ from: [F.minX - 8, 42], to: [F.minX + 8, 58] }, { from: [F.maxX + 8, 42], to: [F.maxX - 8, 58] }); // corners
  let worstStep = 0, worstSlope = 0, worstBend = 0;
  for (const { from, to } of lines) {
    const n = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / ds);
    let prev = null, prevSlope = null;
    for (let i = 0; i <= n; i++) {
      const x = from[0] + (to[0] - from[0]) * i / n, z = from[1] + (to[1] - from[1]) * i / n;
      const h = terrainHeight(x, z);
      if (prev !== null) {
        const step = Math.abs(h - prev), slope = (h - prev) / ds;
        worstStep = Math.max(worstStep, step);
        worstSlope = Math.max(worstSlope, Math.abs(slope));
        if (prevSlope !== null) worstBend = Math.max(worstBend, Math.abs(slope - prevSlope));
        prevSlope = slope;
      }
      prev = h;
    }
  }
  assert(worstStep < .02, `largest 5 cm height change ${worstStep.toFixed(4)} m`);
  assert(worstSlope < .4, `steepest grade ${worstSlope.toFixed(3)}`);
  assert(worstBend < .05, `largest slope change per 5 cm ${worstBend.toFixed(4)}`);
});

test("ownership flips on the boundary line and distances feed streaming", () => {
  assert.equal(regionAt(9, 49.99).id, "valley");
  assert.equal(regionAt(9, 50).id, "terrace");
  assert.equal(regionAt(F.minX - .01, 60).id, "valley");
  assert.equal(regionAt(5, 16), VALLEY_REGION);
  assert.equal(regionDistance(TERRACE_REGION, 5, 16), 34);
  assert.equal(regionDistance(TERRACE_REGION, 9, 60), 0);
  assert.equal(regionDistance(VALLEY_REGION, 9, 60), 0, "the base region is always resident");
  assert(TERRACE_REGION.stream.near < regionDistance(TERRACE_REGION, 5, 16), "the spawn does not load the terrace");
  assert.deepEqual(REGIONS.map((r) => r.id), ["valley", "terrace"]);
  assert.deepEqual(SHRINES.map((s) => s.region), ["valley", "terrace"], "one travel shrine per region");
  for (const s of SHRINES) {
    assert.equal(regionAt(s.x, s.z).id, s.region, `${s.id} stands in its own region`);
    assert.equal(regionAt(...s.landing).id, s.region, `${s.id} lands in its own region`);
    assert(Math.abs(s.landing[0]) < 70 && Math.abs(s.landing[1]) < 70, "landing inside the walkable box");
  }
});

test("the streamer loads near, releases far, with hysteresis and no double loads", () => {
  const log = [];
  const region = { id: "r", footprint: { minX: 0, maxX: 40, minZ: 0, maxZ: 40 }, stream: { near: 5, far: 8 } };
  const s = createRegionStreamer([VALLEY_REGION, region], {
    load: (r) => (log.push(`load:${r.id}`), { id: r.id }),
    release: (r, h) => log.push(`release:${r.id}:${h.id}`),
  });
  assert.deepEqual(s.update(20, -6), { loaded: [], released: [] });
  assert.deepEqual(s.update(20, -5).loaded, ["r"]);
  assert.deepEqual(s.update(20, -4), { loaded: [], released: [] });
  assert.deepEqual(s.update(20, -7.9), { loaded: [], released: [] }, "inside the hysteresis gap");
  assert.deepEqual(s.update(20, -8.1).released, ["r"]);
  s.update(5, 5);
  s.update(5, 5);
  assert.deepEqual(log, ["load:r", "release:r:r", "load:r"]);
  s.releaseAll();
  assert.deepEqual(s.loaded, []);
  assert.equal(log.at(-1), "release:r:r");
});

test("camera collision keeps the orbit above cameraFloor across positive and negative pitches including the plinth", () => {
  const { boxes, solids } = terraceCollision(terrainHeight);
  const course = { solids, surfaces: [] };
  const cameraFloor = (x, z) => Math.max(terrainHeight(x, z), topAt(course, x, z));
  const plinth = solids.find((s) => s.name === "terrace plinth");
  const insideBox = (p, b) =>
    p.x > b.min.x && p.x < b.max.x && p.y > b.min.y && p.y < b.max.y && p.z > b.min.z && p.z < b.max.z;

  let lowest = Infinity;
  const pitches = [-1.2, -0.8, -0.35, 0.25];
  const pivots = [];
  for (let z = 40; z <= 60; z += 1) pivots.push([9, terrainHeight(9, z), z]);
  for (let z = 44; z <= 56; z += 1) {
    if (Math.abs(z - plinth.cz) <= plinth.hz + .32) continue;
    pivots.push([plinth.cx, terrainHeight(plinth.cx, z), z]);
  }
  for (const z of [49.4, 50, 50.3, 50.6]) pivots.push([plinth.cx, plinth.top, z]);

  for (const [px, py, pz] of pivots) {
    for (const pitch of pitches) {
      for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
        const pivot = new T.Vector3(px, py + 1.3, pz);
        const eye = placeOrbitCamera(pivot, yaw, pitch, 6.6, cameraFloor, boxes);
        lowest = Math.min(lowest, eye.y - cameraFloor(eye.x, eye.z));
        for (const box of boxes)
          assert(!insideBox(eye, box), `camera clipped inside box at pivot (${px},${pz}) pitch ${pitch} yaw ${yaw}`);
      }
    }
  }
  assert(lowest >= .2, `camera clearance ${lowest.toFixed(3)} m`);
});

test("parkour and grade queries work across the boundary", () => {
  const course = { solids: terraceCollision(terrainHeight).solids, surfaces: [] };
  const plinth = course.solids.find((s) => s.name === "terrace plinth");
  assert(plinth.cz - plinth.hz < 50 && plinth.cz + plinth.hz > 50, "the plinth straddles the boundary");
  // Airborne just north of the plinth (valley side), moving south (+z): the hands catch its top.
  const x = plinth.cx, z = plinth.cz - plinth.hz - .3, feet = terrainHeight(x, z) + .5;
  assert.equal(regionAt(x, z).id, "valley");
  const ledge = findMantle(course, x, z, 0, 1, feet);
  assert(ledge, "mantle target found from the valley side");
  assert(Math.abs(ledge.y - plinth.top) < 1e-9 && ledge.z > z, `ledge ${JSON.stringify(ledge)} on the plinth top ${plinth.top}`);
  assert.equal(surfaceHeight(course, plinth.cx, plinth.cz + .5, plinth.top), plinth.top, "standable top in the terrace");
  for (let zz = 44; zz <= 56; zz += .25) {
    const g = gradeAlong(terrainHeight, 9, zz, 0, 1);
    assert(Number.isFinite(g) && Math.abs(g) < .4, `grade ${g} at z ${zz}`);
  }
});

test("region save: round trip, validation and the pre-region v1 journey fixture", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/journey-v1-valley.json", import.meta.url), "utf8"));
  assert.equal(fixture.build, "f68e97a", "fixture made on the pre-region build");
  const v1 = fixture.storage["komorebi.journey.v1"];
  const s = memory({ "komorebi.journey.v1": v1 });
  const journey = JOURNEY_SAVE.read(s);
  assert.equal(journey.status, "ok");
  assert.deepEqual(journey.data.position, fixture.position, "v1 position loads unchanged");
  assert.equal(regionAt(journey.data.position[0], journey.data.position[2]).id, "valley", "in place in region one");
  assert.equal(REGION_SAVE.read(s).status, "empty", "no region save yet: defaults apply");
  assert.equal(REGION_SAVE.write(s, { region: "terrace", attuned: ["valley-shrine", "terrace-shrine", "nope", "valley-shrine"] }), true);
  assert.deepEqual(REGION_SAVE.read(s).data, { region: "terrace", attuned: ["valley-shrine", "terrace-shrine"] });
  assert.equal(s.data.get("komorebi.journey.v1"), v1, "the v1 journey bytes are untouched");
  assert.equal(REGION_SAVE.read(memory({ "komorebi.regions.v1": '{"version":1,"region":"atlantis","attuned":[]}' })).status, "invalid");
  assert.equal(REGION_SAVE.read(memory({ "komorebi.regions.v1": '{"version":2,"region":"valley"}' })).status, "newer");
});

function makeSystemHarness(initStorage = {}, { renderer = {}, onLoadShrineKit = null } = {}) {
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ({
        createImageData: (x, y) => ({ data: new Uint8ClampedArray(x * y * 4) }),
        putImageData() {},
      }),
    }),
  };
  const prevFetch = globalThis.fetch;
  if (onLoadShrineKit) globalThis.fetch = onLoadShrineKit;
  const s = memory(initStorage);
  const j = createJourneySystem();
  const r = createRegionsSystem();
  const ctx = {
    T,
    height: terrainHeight,
    world: { height: terrainHeight, cameraObstacles: [], lanterns: [], vaultBarriers: [], watchMarker: { x: 11.6, z: 4.3 } },
    freeRun: { course: { solids: [], surfaces: [] } },
    frame: { pad: null, mayVault: false, wind: false },
    ui: { noticeUntil: 0 },
    clock: { elapsed: 10, dt: 1 / 60, realDt: 1 / 60 },
    storm: { active: false, interact() {} },
    combat: { alive: true, state: { player: { action: "idle", health: 100 } } },
    mission: { interact: () => false, offer: () => false, prompt: () => null, active: false },
    state: createPlayerState(),
    player: new T.Group(),
    storage: s,
    camera: new T.PerspectiveCamera(),
    scene: new T.Scene(),
    renderer,
    $: () => ({ textContent: "" }),
    notice() {},
    sound: { chime() {} },
    save() {
      return j.save(ctx) && r.save(ctx);
    },
  };
  return {
    ctx, j, r, s,
    restoreGlobals() {
      globalThis.document = prevDoc;
      globalThis.fetch = prevFetch;
    },
  };
}

test("plinth save preserves standable height and reloads cleanly through journey/freeRun/regions boot order", () => {
  const h = makeSystemHarness();
  try {
    const { ctx, j, r, s } = h;
    j.init(ctx); j.load(ctx); r.init(ctx); r.load(ctx);
    const plinth = terraceCollision(terrainHeight).solids.find((b) => b.name === "terrace plinth");
    ctx.player.position.set(plinth.cx, plinth.top, 50.3);
    ctx.state.grounded = true;
    r.frame(ctx);
    assert.equal(ctx.save(), true);
    const saved = JOURNEY_SAVE.read(s);
    assert.equal(saved.data.position[1], plinth.top, "saved Y keeps plinth.top");

    // Simulate full valley-next.js boot order: journey.load runs BEFORE freeRun.course and regions.load exist.
    const h2 = makeSystemHarness(Object.fromEntries(s.data));
    try {
      const ctx2 = h2.ctx;
      const savedCourse = ctx2.freeRun;
      ctx2.freeRun = undefined;
      h2.j.init(ctx2);
      h2.j.load(ctx2);
      ctx2.freeRun = savedCourse;
      ctx2.resolveJourneyPosition?.({ consume: false });
      h2.r.init(ctx2);
      h2.r.load(ctx2);
      assert.equal(ctx2.player.position.y, plinth.top, "reload restores plinth.top after streamed solids load");
      assert.equal(resolveBody(ctx2.freeRun.course, ctx2.player.position.x, ctx2.player.position.z, ctx2.player.position.y).hit, null,
        "player is not ejected out of the plinth on frame 1");
    } finally {
      h2.restoreGlobals();
    }
  } finally {
    h.restoreGlobals();
  }
});

test("proximity attunement saves immediately and regions.save unions concurrent persisted shrines", () => {
  const h = makeSystemHarness();
  try {
    const { ctx, j, r, s } = h;
    j.init(ctx); j.load(ctx); r.init(ctx); r.load(ctx);
    ctx.player.position.set(8, terrainHeight(8, 57), 57);
    ctx.state.grounded = true;
    r.frame(ctx);
    assert.deepEqual(REGION_SAVE.read(s).data.attuned, ["terrace-shrine"], "proximity attune persists immediately");

    // Simulate a stale tab with empty in-memory attuned saving over persisted discoveries.
    const stale = makeSystemHarness(Object.fromEntries(s.data));
    try {
      stale.j.init(stale.ctx); stale.j.load(stale.ctx);
      stale.r.init(stale.ctx); stale.r.load(stale.ctx);
      REGION_SAVE.write(stale.s, { region: "terrace", attuned: ["valley-shrine", "terrace-shrine"] });
      // Force empty in-memory state by simulating another tab that hadn't seen valley-shrine:
      const stale2 = makeSystemHarness();
      try {
        stale2.j.init(stale2.ctx); stale2.j.load(stale2.ctx);
        stale2.r.init(stale2.ctx); stale2.r.load(stale2.ctx);
        REGION_SAVE.write(stale2.s, { region: "terrace", attuned: ["valley-shrine", "terrace-shrine"] });
        stale2.r.save(stale2.ctx);
        assert.deepEqual(REGION_SAVE.read(stale2.s).data.attuned, ["valley-shrine", "terrace-shrine"],
          "stale tab save unions persisted attuned shrines");
      } finally {
        stale2.restoreGlobals();
      }
    } finally {
      stale.restoreGlobals();
    }
  } finally {
    h.restoreGlobals();
  }
});

test("region lifecycle: dispose clears colliders/state, release swaps stub texture, storm hides/releases, and ready+compileAsync are ordered", async () => {
  let resolveCompile, markCompileStarted;
  const compileStarted = new Promise((res) => { markCompileStarted = res; });
  const compileCalls = [];
  const renderer = {
    compileAsync(group) {
      compileCalls.push(group.name);
      if (group.name === "Region Kiri Terrace") {
        markCompileStarted();
        return new Promise((res) => { resolveCompile = res; });
      }
      return Promise.resolve();
    },
  };
  const h = makeSystemHarness({}, { renderer });
  try {
    const { ctx, j, r } = h;
    j.init(ctx); j.load(ctx); r.init(ctx); r.load(ctx);

    // Load terrace while compileAsync is pending, then release BEFORE compileAsync settles.
    ctx.player.position.set(8, terrainHeight(8, 58), 58);
    r.frame(ctx);
    const shownPromise = ctx.regions.shown("terrace");
    await compileStarted;
    assert(compileCalls.includes("Region Kiri Terrace"), "compileAsync started after ready settled");

    // Enter Celestial Storm while terrace is loaded and compiling: group must not stay visible/loaded.
    ctx.storm.active = true;
    ctx.player.position.set(10, terrainHeight(10, 8), 8);
    r.frame(ctx);
    const inStorm = ctx.scene.getObjectByName("Region Kiri Terrace");
    assert.equal(Boolean(inStorm && inStorm.visible && inStorm.parent === ctx.scene), false, "terrace not visible in Storm");
    assert.deepEqual(ctx.regions.state.loaded, [], "terrace released during Storm");

    // Dispose is deferred while compileAsync is in flight: stone texture stays intact until settle.
    const warmDuringCompile = warmAssets(T);
    assert.equal(warmDuringCompile.group.children[0].material.map.image.width, 256, "dispose deferred while compileAsync in flight");
    warmDuringCompile.dispose();

    // Settle compileAsync so deferred disposal runs cleanly, then check stub texture on singleton.
    resolveCompile?.();
    await shownPromise;
    await new Promise((res) => setTimeout(res, 0));
    const warm = warmAssets(T);
    const stoneMap = warm.group.children[0].material.map;
    assert.equal(stoneMap.image.width, 1, "singleton stone material holds 1x1 stub width after release");
    assert.equal(stoneMap.image.height, 1, "singleton stone material holds 1x1 stub height after release");
    warm.dispose();

    // Dispose and re-init must not leak or duplicate colliders.
    r.dispose(ctx);
    assert.equal(ctx.world.cameraObstacles.length, 0);
    assert.equal(ctx.freeRun.course.solids.length, 0);
    assert.equal(Boolean(ctx.regions), false);
    r.init(ctx);
    assert.equal(ctx.world.cameraObstacles.length, 3);
    assert.equal(ctx.freeRun.course.solids.length, 4);

    // Explicit assets.ready -> compileAsync -> shown ordering with a pending ready promise.
    let resolveReady, resolveReadyCompile;
    const readyEvents = [];
    const customRegion = {
      id: "terrace",
      label: "Custom Terrace",
      footprint: { minX: -36, maxX: 46, minZ: 50, maxZ: 130 },
      stream: { near: 24, far: 34 },
      createAssets() {
        const group = new T.Group();
        group.name = "Custom Ready Group";
        return {
          group, boxes: [], solids: [],
          ready: new Promise((res) => { resolveReady = () => { readyEvents.push("ready"); res(); }; }),
          dispose() { readyEvents.push("dispose"); },
        };
      },
    };
    const r2 = createRegionsSystem({ regions: [VALLEY_REGION, customRegion] });
    const h2 = makeSystemHarness({}, {
      renderer: {
        compileAsync(group) {
          readyEvents.push(`compile:${group.name}`);
          return new Promise((res) => { resolveReadyCompile = res; });
        },
      },
    });
    try {
      h2.j.init(h2.ctx); h2.j.load(h2.ctx); r2.init(h2.ctx); r2.load(h2.ctx);
      h2.ctx.player.position.set(8, terrainHeight(8, 58), 58);
      r2.frame(h2.ctx);
      let shownDone = false;
      const shownP = h2.ctx.regions.shown("terrace").then(() => { shownDone = true; });
      await new Promise((res) => setTimeout(res, 0));
      assert.deepEqual(readyEvents, [], "compileAsync does not run before assets.ready resolves");
      assert.equal(shownDone, false, "shown() waits for assets.ready");
      resolveReady();
      await new Promise((res) => setTimeout(res, 0));
      assert.deepEqual(readyEvents, ["ready", "compile:Custom Ready Group"], "compileAsync runs after assets.ready");
      assert.equal(shownDone, false, "shown() waits for compileAsync");
      resolveReadyCompile();
      await shownP;
      assert.equal(shownDone, true, "shown() resolves after ready and compileAsync");
    } finally {
      h2.restoreGlobals();
    }
  } finally {
    h.restoreGlobals();
  }
});

test("fast-travel resets motion/state, guards invalid/storm/combat, and suppresses same-frame gamepad displacement", () => {
  const h = makeSystemHarness();
  const prevAdd = globalThis.addEventListener;
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  try {
    const { ctx, j, r } = h;
    globalThis.addEventListener = () => {};
    ctx.renderer.domElement = { style: {}, addEventListener() {} };
    ctx.hud = { transition() {} };
    ctx.combat.state = { player: { action: "idle", health: 100, movementScale: 1 }, targetId: null, events: [] };
    ctx.combat.core = { hasPendingAction: false };
    ctx.combat.readInput = () => ({});
    ctx.combat.step = () => ({ player: { action: "idle", movementScale: 1 }, targetId: null, events: [], motion: { dx: 0.4, dz: 0.4 } });
    ctx.combat.resolveBody = () => {};
    ctx.character = {};

    const pSys = createPlayerSystem();
    pSys.init(ctx);
    j.init(ctx); j.load(ctx); r.init(ctx); r.load(ctx);

    // Unknown shrine and Storm active return false without throwing.
    assert.equal(ctx.regions.travel("nonexistent-shrine"), false);
    ctx.storm.active = true;
    assert.equal(ctx.regions.travel("terrace-shrine"), false);
    ctx.storm.active = false;

    // Non-idle combat action blocks shrine travel.
    ctx.combat.state.player.action = "light1";
    assert.equal(ctx.regions.travel("terrace-shrine"), false);
    ctx.combat.state.player.action = "idle";

    // Direct travel resets warrior motion, contemplating, leapRecovery.
    ctx.state.contemplating = true;
    ctx.state.leapRecovery = 0.3;
    ctx.state.resetWarriorMotion = false;
    assert.equal(ctx.regions.travel("terrace-shrine"), true);
    assert.equal(ctx.state.resetWarriorMotion, true);
    assert.equal(ctx.state.contemplating, false);
    assert.equal(ctx.state.leapRecovery, 0);

    // Attune Terrace Shrine first, then press gamepad X at Valley Shrine with held stick.
    ctx.player.position.set(SHRINES[1].x, terrainHeight(SHRINES[1].x, SHRINES[1].z), SHRINES[1].z);
    ctx.state.grounded = true;
    r.frame(ctx);
    ctx.state.traveledThisFrame = false;
    ctx.state.resetWarriorMotion = false;
    ctx.state.previous = [];
    const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: i === 2, touched: i === 2, value: i === 2 ? 1 : 0 }));
    const pad = { id: "Xbox", mapping: "standard", connected: true, axes: [1, -1, 0, 0], buttons };
    Object.defineProperty(globalThis, "navigator", { configurable: true, value: { getGamepads: () => [pad] } });
    ctx.player.position.set(SHRINES[0].x, terrainHeight(SHRINES[0].x, SHRINES[0].z), SHRINES[0].z);
    pSys.frame(ctx);
    const [tx, tz] = SHRINES[1].landing;
    assert.equal(ctx.player.position.x, tx, "gamepad travel X stays exact on landing x");
    assert.equal(ctx.player.position.z, tz, "gamepad travel X stays exact on landing z");
    assert.equal(ctx.frame.motion.distance, 0, "same-frame motion distance is 0");
    assert.equal(ctx.frame.motion.reset, true, "motion.reset delivered to warrior rig");
    assert.deepEqual(Object.values(ctx.state.bodyVelocity), [0, 0, 0, 0]);
  } finally {
    globalThis.addEventListener = prevAdd;
    if (prevNavDesc) Object.defineProperty(globalThis, "navigator", prevNavDesc);
    else delete globalThis.navigator;
    h.restoreGlobals();
  }
});
