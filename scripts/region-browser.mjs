// World regions in the browser (package E1). Drives the real keyboard and a simulated
// standard-mapped Xbox pad through scripts/region-pilot.mjs; nothing moves the player directly.
//   1. The journey save the pre-region build wrote (scripts/fixtures/journey-v1-valley.json)
//      loads in place in region one; its v1 bytes are never rewritten.
//   2. Keyboard walk from the valley across the south boundary into the Kiri Terrace with the
//      probe read every frame: draw calls and triangles against the balanced ceilings, frame
//      time, no height step under the feet, camera above the ground.
//   3. Parkour across the boundary: jump from the valley side onto the boundary plinth (mantle).
//   4. Save in the terrace, reload: in place, terrace loaded. Pad X travels to the valley shrine
//      and saves; the pad stick walks away until the terrace releases; two identical visits
//      (keyboard in, pad out) leave geometry, textures, listeners, camera volumes and solids
//      exactly as after the first. Keyboard E travels back.
//   BASE_URL, EVIDENCE_DIR (outside the repository), BROWSER_GPU=1 for hardware GL.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { installPilot, installTestPad } from "./region-pilot.mjs";
import { PERF_BUDGET, FRAME_TIME_TARGET_MS } from "../src/systems/perf-budget.js";
import { SHRINES } from "../src/regions/index.js";

const base = process.env.BASE_URL || "http://127.0.0.1:5291";
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `region-browser-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const repo = await realpath(fileURLToPath(new URL("..", import.meta.url)));
assert(path.relative(repo, await realpath(evidence)).startsWith(".."), "EVIDENCE_DIR must be outside the repository");
const fixture = JSON.parse(await readFile(new URL("./fixtures/journey-v1-valley.json", import.meta.url), "utf8"));
const gpu = process.env.BROWSER_GPU === "1";
const browser = await chromium.launch({ args: ["--no-sandbox", ...(gpu ? ["--use-gl=angle", "--use-angle=gl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])] });
const budget = PERF_BUDGET.balanced;
const [valleyShrine, terraceShrine] = SHRINES;
const checks = [], results = { gpu };
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` · ${detail}` : ""}`);
};

// Net listeners added to window, document and DOM elements (init script, before the game boots).
function countListeners() {
  const live = new WeakMap();
  const add = EventTarget.prototype.addEventListener, remove = EventTarget.prototype.removeEventListener;
  const tracked = (t) => t === window || t === document || t instanceof Node;
  const capture = (opts) => (typeof opts === "boolean" ? opts : !!opts?.capture);
  let net = 0;
  EventTarget.prototype.addEventListener = function (type, fn, opts) {
    if (fn && tracked(this)) {
      const key = `${type}:${capture(opts)}`;
      const byType = live.get(this) ?? new Map();
      const set = byType.get(key) ?? new Set();
      if (!set.has(fn)) { set.add(fn); net++; }
      byType.set(key, set);
      live.set(this, byType);
    }
    return add.call(this, type, fn, opts);
  };
  EventTarget.prototype.removeEventListener = function (type, fn, opts) {
    if (live.get(this)?.get(`${type}:${capture(opts)}`)?.delete(fn)) net--;
    return remove.call(this, type, fn, opts);
  };
  window.listenerCount = () => net;
}

async function open(context, seed) {
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.addInitScript(installTestPad);
  await page.addInitScript(countListeners);
  if (seed) await page.addInitScript((entries) => {
    if (sessionStorage.getItem("region-seeded")) return;
    for (const [k, v] of Object.entries(entries)) localStorage.setItem(k, v);
    sessionStorage.setItem("region-seeded", "1");
  }, seed);
  await page.goto(`${base}/?title=0&quality=balanced`);
  await booted(page);
  return { page, errors };
}
async function booted(page) {
  await page.waitForFunction(() => window.valley?.state.frames > 30 && window.valley.player.getObjectByName("ValleyWarrior"), null, { timeout: 120000 });
  await page.waitForLoadState("networkidle", { timeout: 60000 }).catch(() => {});
  await page.evaluate(installPilot);
  await page.evaluate(() => window.pilot.frames(10));
}
const state = (page) => page.evaluate(() => window.valley.state);
const memory = (page) => page.evaluate(() => {
  const v = window.valley, info = v.renderer.info.memory, r = v.regions.state;
  return {
    geometries: info.geometries, textures: info.textures, listeners: window.listenerCount(),
    cameraObstacles: r.cameraObstacles, solids: r.solids, loaded: r.loaded,
    regionGroups: v.world && v.camera ? v.player.parent.children.filter((o) => o.name.startsWith("Region ")).length : -1,
    textureMB: v.perf.sample().textureMemory.totalMB, sceneTextures: v.perf.sample().textureMemory.sceneTextures,
  };
});

try {
  // 1 · The pre-region save loads in place in region one.
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const { page, errors } = await open(context, fixture.storage);
    const s = await state(page);
    const [fx, , fz] = fixture.position;
    check("v1 fixture (pre-region build) loads in place", Math.hypot(s.position[0] - fx, s.position[2] - fz) < 1e-6,
      `fixture ${fixture.position.map((v) => v.toFixed(3))} → ${s.position.map((v) => v.toFixed(3))}`);
    check("…in region one, with the fixture's lantern", s.regions.region === "valley" && JSON.stringify(s.lit) === JSON.stringify(fixture.lit), JSON.stringify(s.regions));
    const saves = await page.evaluate(() => window.valley.saves);
    check("journey v1 reads ok; region save starts empty", saves.find((x) => x.key === "komorebi.journey.v1").status === "ok" &&
      saves.find((x) => x.key === "komorebi.regions.v1").status === "empty", JSON.stringify(saves.map((x) => [x.key, x.status])));
    await page.evaluate(() => window.valley.save());
    const after = await page.evaluate(() => ({ v1: localStorage.getItem("komorebi.journey.v1"), regions: localStorage.getItem("komorebi.regions.v1") }));
    check("saving keeps the journey v1 shape and adds the region key", JSON.parse(after.v1).version === 1 && JSON.parse(after.regions).region === "valley", after.regions);
    await page.screenshot({ path: path.join(evidence, "1-fixture-in-place.png") });
    check("no page errors (fixture)", errors.length === 0, errors.join(" | "));
    await context.close();
  }

  // 2–4 · A fresh origin at the valley shrine.
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
  const start = { "komorebi.journey.v1": JSON.stringify({ version: 1, position: [valleyShrine.landing[0], 0, valleyShrine.landing[1] - 3], lit: [], yaw: Math.PI, pitch: .3 }) };
  let { page, errors } = await open(context, start);
  await page.evaluate((t) => window.pilot.go(t, { stop: .5 }), { x: valleyShrine.x, z: valleyShrine.z - 1.4 });
  await page.evaluate(() => window.pilot.frames(30));
  let s = await state(page);
  check("valley shrine attunes on approach", s.regions.attuned.includes(valleyShrine.id) && s.regions.loaded.length === 0, JSON.stringify(s.regions));
  // Settle, then take the pre-load baseline.
  await page.evaluate(() => window.pilot.go({ x: 6, z: 17.5 }, { stop: .6 }));
  await page.evaluate((t) => window.pilot.go(t, { stop: .6 }), { x: 6, z: 22 });
  await page.evaluate(() => window.pilot.frames(60));
  const baseline = await memory(page);
  check("terrace not loaded far from it", baseline.loaded.length === 0, JSON.stringify(baseline));

  // 2 · Keyboard walk across every walkable boundary edge, probe read every frame.
  const walk = await page.evaluate(async ({ to }) => {
    const v = window.valley;
    v.perf.reset({ window: Infinity });
    const floorAt = (x, z) => {
      let best = v.regions.height(x, z);
      for (const s of v.freeRun.course.solids) {
        if (s.standable === false) continue;
        const inside = s.kind === "cyl"
          ? Math.hypot(x - s.cx, z - s.cz) <= s.r
          : Math.abs(x - s.cx) <= s.hx && Math.abs(z - s.cz) <= s.hz;
        if (inside) best = Math.max(best, s.top);
      }
      return best;
    };
    const log = {
      frames: 0, maxCalls: 0, maxTriangles: 0, maxTextureMB: 0, maxCpu: 0, maxInterval: 0,
      maxStep: 0, minCameraClear: Infinity, maxGroundGap: 0,
      loadFrame: null, crossFrame: null, releaseFrame: null,
      edges: { northToSouth: false, east: false, neCorner: false, southToNorth: false },
      worst: null, spikes: [], maxDy: 0, maxGrade: 0,
    };
    let prev = null, prevRegion = v.state.regions.region;
    const onFrame = (st) => {
      const p = v.perf.sample({ textures: true });
      log.frames++;
      log.maxCalls = Math.max(log.maxCalls, p.drawCalls);
      log.maxTriangles = Math.max(log.maxTriangles, p.triangles);
      log.maxTextureMB = Math.max(log.maxTextureMB, p.textureMemory?.totalMB ?? 0);
      if (p.lastCpuMs > log.maxCpu) log.spikes.push({ frame: log.frames, x: +st.position[0].toFixed(2), z: +st.position[2].toFixed(2), ms: +p.lastCpuMs.toFixed(2), loaded: st.regions.loaded.length });
      log.maxCpu = Math.max(log.maxCpu, p.lastCpuMs);
      log.maxInterval = Math.max(log.maxInterval, p.lastIntervalMs);
      const [x, y, z] = st.position, g = v.regions.height(x, z);
      if (log.loadFrame === null && st.regions.loaded.includes("terrace")) log.loadFrame = { frame: log.frames, z };
      if (log.crossFrame === null && st.regions.region === "terrace") log.crossFrame = { frame: log.frames, z };
      if (log.loadFrame !== null && log.releaseFrame === null && st.regions.loaded.length === 0) log.releaseFrame = { frame: log.frames, z };
      const curRegion = st.regions.region;
      if (prevRegion === "valley" && curRegion === "terrace" && z >= 50 && x > -36 && x < 46) log.edges.northToSouth = true;
      if (prevRegion === "terrace" && curRegion === "valley" && x >= 46 && z >= 56) log.edges.east = true;
      if (prevRegion === "valley" && curRegion === "terrace" && x > 38 && z >= 49 && z <= 56) log.edges.neCorner = true;
      if (prevRegion === "terrace" && curRegion === "valley" && z < 50 && x > -36 && x < 46) log.edges.southToNorth = true;
      prevRegion = curRegion;
      if (st.grounded) log.maxGroundGap = Math.max(log.maxGroundGap, Math.abs(y - g));
      if (prev && prev.grounded && st.grounded) {
        const horiz = Math.hypot(x - prev.x, z - prev.z), step = Math.abs(y - prev.y) - horiz * .4;
        log.maxDy = Math.max(log.maxDy, Math.abs(y - prev.y));
        if (horiz > .01) log.maxGrade = Math.max(log.maxGrade, Math.abs(y - prev.y) / horiz);
        if (step > log.maxStep) { log.maxStep = step; log.worst = { x, z, dy: y - prev.y, horiz }; }
      }
      prev = { x, y, z, grounded: st.grounded };
      const c = v.camera.position;
      log.minCameraClear = Math.min(log.minCameraClear, c.y - floorAt(c.x, c.z));
    };
    window.__walkFrame = onFrame;
    await window.pilot.go({ x: 9, z: 44 }, { run: true, stop: .8, timeout: 60000, onFrame });
    await window.pilot.go({ x: 9, z: 53 }, { run: false, stop: .6, timeout: 60000, onFrame });
    await window.pilot.go({ x: 40, z: 58 }, { run: true, stop: .8, timeout: 60000, onFrame });
    await window.pilot.go({ x: 50, z: 58 }, { run: false, stop: .6, timeout: 60000, onFrame });
    await window.pilot.go({ x: 50, z: 45 }, { run: false, stop: .6, timeout: 60000, onFrame });
    await window.pilot.go({ x: 41, z: 54 }, { run: false, stop: .6, timeout: 60000, onFrame });
    await window.pilot.go({ x: 9, z: 53 }, { run: true, stop: .8, timeout: 60000, onFrame });
    await window.pilot.go({ x: 6, z: 14 }, { run: true, stop: .6, timeout: 60000, onFrame });
    const end = v.perf.sample();
    await window.pilot.go(to, { run: true, stop: .6, timeout: 60000 });
    return {
      ...log,
      cpuMean: end.cpuMs.mean, cpuP95: end.cpuMs.p95, cpuSamples: end.cpuMs.samples,
      intervalMean: end.frameIntervalMs.mean, intervalP95: end.frameIntervalMs.p95,
      textureMB: Math.max(log.maxTextureMB, end.textureMemory.totalMB),
      calls: end.drawCalls, triangles: end.triangles, position: v.state.position,
    };
  }, { to: { x: terraceShrine.landing[0], z: terraceShrine.landing[1] } });
  results.walk = walk;
  s = await state(page);
  check("keyboard crossing reaches the terrace; it loaded before the boundary and released on exit",
    s.regions.region === "terrace" && walk.loadFrame && walk.crossFrame && walk.releaseFrame &&
    walk.loadFrame.frame < walk.crossFrame.frame && walk.crossFrame.frame < walk.releaseFrame.frame &&
    walk.edges.northToSouth && walk.edges.east && walk.edges.neCorner && walk.edges.southToNorth,
    `load z=${walk.loadFrame?.z.toFixed(1)}, cross z=${walk.crossFrame?.z.toFixed(1)}, release z=${walk.releaseFrame?.z.toFixed(1)}, edges=${JSON.stringify(walk.edges)}`);
  check("full-window probe captured all walk frames", walk.cpuSamples >= walk.frames, `${walk.cpuSamples} samples across ${walk.frames} frames`);
  check("draw calls stay under the balanced ceiling every frame", walk.maxCalls <= budget.drawCalls, `max ${walk.maxCalls} ≤ ${budget.drawCalls}`);
  check("triangles stay under the ceiling every frame", walk.maxTriangles <= budget.triangles, `max ${walk.maxTriangles} ≤ ${budget.triangles}`);
  check("texture memory stays under the ceiling every walk frame", walk.textureMB <= budget.textureMB, `max ${walk.textureMB.toFixed(0)} MB ≤ ${budget.textureMB}`);
  // Frame time is judged only on hardware GL (software GL is ~200x slower; see DEVELOPMENT.md).
  if (gpu) check("no frame spike while crossing (CPU and rAF interval)", walk.maxCpu <= FRAME_TIME_TARGET_MS && walk.maxInterval <= FRAME_TIME_TARGET_MS * 1.5,
    `max CPU ${walk.maxCpu.toFixed(1)} ms (mean ${walk.cpuMean.toFixed(1)}, p95 ${walk.cpuP95.toFixed(1)}), rAF max ${walk.maxInterval.toFixed(1)} ms (mean ${walk.intervalMean.toFixed(1)}) ${JSON.stringify(walk.spikes.slice(-4))}`);
  else console.log(`INFO frame time not judged on software GL (max ${walk.maxCpu.toFixed(0)} ms)`);
  check("no height step under the feet", walk.maxStep < .05 && walk.maxGroundGap < .08, `largest per-frame rise ${walk.maxDy.toFixed(3)} m, steepest grade ${walk.maxGrade.toFixed(2)}, step beyond grade ${walk.maxStep.toFixed(3)} m, ground gap ${walk.maxGroundGap.toFixed(3)} m ${JSON.stringify(walk.worst)}`);
  check("camera stays above ground and standable surfaces across the boundary", walk.minCameraClear > .15, `${walk.minCameraClear.toFixed(2)} m`);
  await page.evaluate(() => window.valley.regions.shown("terrace"));
  await page.evaluate(() => window.pilot.frames(20));
  s = await state(page);
  check("terrace shrine attunes on arrival", s.regions.attuned.includes(terraceShrine.id), JSON.stringify(s.regions.attuned));
  const kit = await page.evaluate(() => window.valley.player.parent.getObjectByName("Region Kiri Terrace")?.children.filter((o) => o.name.startsWith("Kit ")).length ?? 0);
  check("terrace shrine is built from the shrine kit", kit > 0, `${kit} kit meshes`);
  await page.screenshot({ path: path.join(evidence, "2-terrace-shrine.png") });

  // 3 · Parkour across the boundary: from the valley side, jump onto the boundary plinth.
  const mantle = await page.evaluate(async () => {
    const v = window.valley, plinth = { x: -4, z: 50 };
    await window.pilot.go({ x: plinth.x, z: 46.6 }, { stop: .35, timeout: 60000 });
    await window.pilot.frames(30);
    const from = { region: v.state.regions.region, y: v.state.position[1] };
    let mantled = false, jumped = false;
    await window.pilot.go({ x: plinth.x, z: 50 }, {
      stop: .45, timeout: 15000, onFrame: (st) => {
        mantled ||= st.parkour.mantle;
        if (!jumped && st.position[2] > 47.75) { jumped = true; window.pilot.key("Space", true); }
        else if (jumped) window.pilot.key("Space", false);
      },
    }).catch(() => {});
    window.pilot.release();
    await window.pilot.frames(60);
    const st = v.state;
    return { from, mantled, to: { region: st.regions.region, position: st.position, grounded: st.grounded } };
  });
  results.mantle = mantle;
  check("mantle from the valley side onto the boundary plinth", mantle.from.region === "valley" && mantle.mantled && mantle.to.grounded && mantle.to.position[1] > mantle.from.y + .9,
    JSON.stringify(mantle));

  // 3b · Negative-pitch camera orbit at the plinth, then save & reload on top of the plinth.
  const plinthCam = await page.evaluate(async () => {
    const v = window.valley;
    const floorAt = (x, z) => {
      let best = v.regions.height(x, z);
      for (const s of v.freeRun.course.solids) {
        if (s.standable === false) continue;
        const inside = s.kind === "cyl"
          ? Math.hypot(x - s.cx, z - s.cz) <= s.r
          : Math.abs(x - s.cx) <= s.hx && Math.abs(z - s.cz) <= s.hz;
        if (inside) best = Math.max(best, s.top);
      }
      return best;
    };
    const plinthBox = v.world.cameraObstacles.find((b) =>
      b.min.x <= -4 && b.max.x >= -4 && b.min.z <= 50 && b.max.z >= 50);
    window.pilot.key("ArrowUp", true);
    await window.pilot.frames(45);
    window.pilot.key("ArrowUp", false);
    const c = v.camera.position;
    const clear = c.y - floorAt(c.x, c.z);
    const clippedPlinth = plinthBox
      ? c.x > plinthBox.min.x && c.x < plinthBox.max.x && c.y > plinthBox.min.y && c.y < plinthBox.max.y && c.z > plinthBox.min.z && c.z < plinthBox.max.z
      : false;
    window.pilot.key("ArrowDown", true);
    await window.pilot.frames(30);
    window.pilot.key("ArrowDown", false);
    return { clear, clippedPlinth, cameraY: c.y, floor: floorAt(c.x, c.z) };
  });
  check("negative-pitch camera at plinth stays above floor and clear of plinth box",
    plinthCam.clear > .15 && !plinthCam.clippedPlinth, JSON.stringify(plinthCam));

  await page.evaluate(() => window.valley.save());
  const plinthSaved = await page.evaluate(() => JSON.parse(localStorage.getItem("komorebi.journey.v1")));
  await page.reload();
  await booted(page);
  s = await state(page);
  check("save on boundary plinth reloads in place at plinth height",
    Math.abs(s.position[1] - plinthSaved.position[1]) < .025 &&
    Math.hypot(s.position[0] - plinthSaved.position[0], s.position[2] - plinthSaved.position[2]) < .02 &&
    s.position[1] > mantle.from.y + .9 && s.regions.region === "terrace",
    `${plinthSaved.position.map((v) => v.toFixed(3))} → ${s.position.map((v) => v.toFixed(3))}`);

  // 3c · West edge (x = -36) and NW rounded corner crossing under the probe.
  const westWalk = await page.evaluate(async () => {
    const v = window.valley;
    const edges = { west: false, nwCorner: false };
    let prevRegion = v.state.regions.region, maxCalls = 0, maxTriangles = 0;
    const onFrame = (st) => {
      const p = v.perf.sample({ textures: false });
      maxCalls = Math.max(maxCalls, p.drawCalls);
      maxTriangles = Math.max(maxTriangles, p.triangles);
      const [x, , z] = st.position, cur = st.regions.region;
      if (prevRegion === "terrace" && cur === "valley" && x <= -36 && z >= 56) edges.west = true;
      if (prevRegion === "valley" && cur === "terrace" && x < -28 && z >= 49 && z <= 58) edges.nwCorner = true;
      prevRegion = cur;
    };
    await window.pilot.go({ x: -30, z: 58 }, { run: true, stop: .8, timeout: 60000, onFrame });
    await window.pilot.go({ x: -40, z: 58 }, { run: false, stop: .6, timeout: 60000, onFrame });
    await window.pilot.go({ x: -40, z: 45 }, { run: false, stop: .6, timeout: 60000, onFrame });
    await window.pilot.go({ x: -30, z: 54 }, { run: false, stop: .6, timeout: 60000, onFrame });
    return { edges, maxCalls, maxTriangles };
  });
  results.westWalk = westWalk;
  check("west boundary and NW rounded corner cross cleanly under budget",
    westWalk.edges.west && westWalk.edges.nwCorner && westWalk.maxCalls <= budget.drawCalls && westWalk.maxTriangles <= budget.triangles,
    JSON.stringify(westWalk));

  // 4 · Save in the terrace, reload in place.
  await page.evaluate((t) => window.pilot.go(t, { stop: .3, timeout: 60000 }), { x: terraceShrine.landing[0], z: terraceShrine.landing[1] });
  await page.evaluate(() => window.pilot.frames(30));
  await page.evaluate(() => window.valley.save());
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("komorebi.journey.v1")));
  await page.reload();
  await booted(page);
  s = await state(page);
  check("a save in the terrace reloads in place", Math.hypot(s.position[0] - saved.position[0], s.position[2] - saved.position[2]) < 1e-6 &&
    s.regions.region === "terrace" && s.regions.loaded.includes("terrace") && s.regions.saveStatus === "ok",
    `${saved.position.map((v) => v.toFixed(3))} → ${s.position.map((v) => v.toFixed(3))} ${JSON.stringify(s.regions)}`);

  // Simulated Xbox pad: X at the terrace shrine travels to the valley shrine and saves.
  await page.evaluate(() => { window.testPad.connected = true; window.dispatchEvent(new Event("gamepadconnected")); });
  await page.evaluate(() => window.pilot.frames(10));
  const padPrompt = await page.evaluate(() => document.querySelector("#prompt").textContent);
  check("pad prompt offers travel", /^X · Travel to /.test(padPrompt), padPrompt);
  await page.evaluate(() => window.pilot.tap(2));
  await page.evaluate(() => window.pilot.frames(20));
  s = await state(page);
  let stored = await page.evaluate(() => ({ journey: JSON.parse(localStorage.getItem("komorebi.journey.v1")), regions: JSON.parse(localStorage.getItem("komorebi.regions.v1")) }));
  check("pad X travels to the valley shrine", Math.hypot(s.position[0] - valleyShrine.landing[0], s.position[2] - valleyShrine.landing[1]) < .3 && s.regions.region === "valley", s.position.map((v) => v.toFixed(2)).join(","));
  check("travel saved: journey position and region", Math.hypot(stored.journey.position[0] - valleyShrine.landing[0], stored.journey.position[2] - valleyShrine.landing[1]) < .3 && stored.regions.region === "valley",
    JSON.stringify(stored));
  await page.screenshot({ path: path.join(evidence, "3-pad-travel-valley.png") });

  // Pad stick walk away until the terrace releases. Then two identical cycles in this page
  // lifetime (keyboard in, pad out): the first also uploads valley scenery first seen on the
  // route, so the leak check compares the released state after cycle 2 with that after cycle 1.
  await page.evaluate(() => window.pilot.go({ x: 6, z: 14 }, { mode: "pad", run: true, stop: .6, timeout: 60000 }));
  await page.evaluate(() => window.pilot.frames(90));
  const left = await memory(page);
  check("terrace released after leaving (pad)", left.loaded.length === 0 && left.regionGroups === 0, JSON.stringify(left));
  const cycle = async () => {
    await page.evaluate(() => { window.testPad.connected = false; window.dispatchEvent(new Event("gamepaddisconnected")); });
    await page.evaluate(() => window.pilot.go({ x: 9, z: 56 }, { run: true, stop: .8, timeout: 60000 }));
    await page.evaluate(() => window.valley.regions.shown("terrace"));
    await page.evaluate(() => window.pilot.frames(30));
    const inside = await memory(page);
    await page.evaluate(() => { window.testPad.connected = true; window.dispatchEvent(new Event("gamepadconnected")); });
    await page.evaluate(() => window.pilot.go({ x: 6, z: 14 }, { mode: "pad", run: true, stop: .6, timeout: 60000 }));
    await page.evaluate(() => window.pilot.frames(90));
    return { inside, released: await memory(page) };
  };
  const one = await cycle(), two = await cycle();
  results.memory = { firstBaseline: baseline, left, one, two };
  const before = one.released, { inside, released } = two;
  check("each visit loads the terrace; each departure releases it", [one, two].every((c) => c.inside.loaded.includes("terrace") && c.inside.regionGroups === 1 &&
    c.released.loaded.length === 0 && c.released.regionGroups === 0) && inside.geometries > before.geometries, JSON.stringify({ one, two }));
  check("no leaked geometry or textures", released.geometries === before.geometries && released.textures === before.textures,
    `cycle 1 inside ${one.inside.geometries} geometries / ${one.inside.textures} textures; released ${before.geometries} / ${before.textures} → cycle 2 inside ${inside.geometries} / ${inside.textures} → released ${released.geometries} / ${released.textures}`);
  check("no leaked listeners, camera volumes or solids", released.listeners === before.listeners && released.cameraObstacles === before.cameraObstacles &&
    released.solids === before.solids && released.cameraObstacles === left.cameraObstacles && released.solids === left.solids,
    `listeners ${before.listeners} → ${released.listeners}, camera ${before.cameraObstacles} → ${inside.cameraObstacles} → ${released.cameraObstacles}, solids ${before.solids} → ${inside.solids} → ${released.solids}`);
  check("texture estimate back to baseline", Math.abs(released.textureMB - before.textureMB) < .01, `${before.textureMB.toFixed(1)} → ${inside.textureMB.toFixed(1)} → ${released.textureMB.toFixed(1)} MB`);

  // Keyboard E at the valley shrine travels back to the terrace and saves.
  await page.evaluate(() => { window.testPad.connected = false; window.dispatchEvent(new Event("gamepaddisconnected")); });
  await page.evaluate((t) => window.pilot.go(t, { stop: .4, timeout: 60000 }), { x: valleyShrine.landing[0], z: valleyShrine.landing[1] });
  await page.evaluate(() => window.pilot.frames(10));
  const keyPrompt = await page.evaluate(() => document.querySelector("#prompt").textContent);
  await page.evaluate(() => window.pilot.tap("KeyE"));
  await page.evaluate(() => window.pilot.frames(20));
  s = await state(page);
  stored = await page.evaluate(() => JSON.parse(localStorage.getItem("komorebi.journey.v1")));
  check("keyboard E travels to the terrace shrine and saves", /^E · Travel to /.test(keyPrompt) && s.regions.region === "terrace" &&
    Math.hypot(stored.position[0] - terraceShrine.landing[0], stored.position[2] - terraceShrine.landing[1]) < .3, `${keyPrompt} → ${s.position.map((v) => v.toFixed(2))}`);
  await page.evaluate(() => window.valley.regions.shown("terrace"));
  await page.evaluate(() => window.pilot.frames(20));
  await page.screenshot({ path: path.join(evidence, "4-keyboard-travel-terrace.png") });
  check("no page errors", errors.length === 0, errors.join(" | "));
  await context.close();
} catch (error) {
  console.error(error);
  check("suite ran to completion", false, error.message);
} finally {
  await writeFile(path.join(evidence, "region-results.json"), JSON.stringify({ base, checks, results }, null, 2));
  await browser.close();
  const failed = checks.filter((c) => !c.ok);
  console.log(`${checks.length - failed.length}/${checks.length} region checks passed`);
  process.exit(failed.length ? 1 : 0);
}
