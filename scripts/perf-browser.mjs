// Performance probe suite: checks the window.valley.perf hook and the system frame order, then
// measures draw calls, triangles, texture memory and frame time per area and graphics tier.
// Draw calls, triangles and texture memory are compared with PERF_BUDGET. Frame times are
// recorded only: under SwiftShader (software GL) they say nothing about the RTX 2070 target.
//
//   BASE_URL=http://127.0.0.1:<port> EVIDENCE_DIR=<outside repo> node scripts/perf-browser.mjs
//   PERF_TIERS=balanced,cinematic,ultra-4k (default all)  PERF_AREAS=spawn,pond (default all)
//   PERF_SPRINT=0 skips the sprint pass (default on): per tier, a held Shift+W sprint through the
//   cedar-court duels with the dressed wardens and cedar foliage in view, checking every frame's
//   draw calls and triangles against the ceilings and that the cascade refresh stays staggered.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { ORDER, VALLEY_FRAME_SEQUENCE } from "../src/systems/order.js";
import { PERF_AREAS, PERF_BUDGET, PERF_SPRINT } from "../src/systems/perf-budget.js";
import { SAVE_KEYS } from "../src/save-keys.js";
import { installPilot } from "./region-pilot.mjs";

const baseURL = process.env.BASE_URL || "http://localhost:5191";
const repository = await realpath(fileURLToPath(new URL("..", import.meta.url)));
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `perf-browser-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const relative = path.relative(repository, await realpath(evidence));
assert(relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative), "EVIDENCE_DIR must be outside repository");
const tiers = (process.env.PERF_TIERS || "balanced,cinematic,ultra-4k").split(",");
const areaIds = (process.env.PERF_AREAS || PERF_AREAS.map((a) => a.id).join(",")).split(",");
const areas = PERF_AREAS.filter((a) => areaIds.includes(a.id));
const sprintPass = process.env.PERF_SPRINT !== "0";
const boundaryPass = process.env.PERF_BOUNDARY !== "0";
const gpu = process.env.BROWSER_GPU === "1";
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", ...(gpu ? ["--use-gl=angle", "--use-angle=gl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])],
});
const checks = [], samples = [];
const sprints = [], boundaryWalks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` · ${detail}` : ""}`);
};
const frames = (page) => page.evaluate(() => window.valley?.state.frames ?? 0);
async function waitFrames(page, count) {
  const start = await frames(page);
  await page.waitForFunction((target) => window.valley.state.frames >= target, start + count, { timeout: 180000, polling: 100 });
}

try {
  for (const tier of tiers) {
    for (const area of areas) {
      const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      if (area.position)
        await page.addInitScript((save) => {
          if (sessionStorage.getItem("perf-seeded")) return;
          localStorage.setItem("komorebi.journey.v1", JSON.stringify({ version: 1, ...save }));
          sessionStorage.setItem("perf-seeded", "1");
        }, { position: area.position, lit: [], yaw: area.yaw ?? 0, pitch: area.pitch ?? 0 });
      await page.goto(`${baseURL}/?title=0&quality=${tier}${area.query ? `&${area.query}` : ""}`, { timeout: 120000 });
      await page.waitForFunction(() => window.valley?.player.getObjectByName("ValleyWarrior") && window.valley.state.frames > 3, null, { timeout: 180000, polling: 200 });
      await page.waitForLoadState("networkidle", { timeout: 120000 }).catch(() => {});
      await waitFrames(page, 8);
      await page.waitForLoadState("networkidle", { timeout: 120000 }).catch(() => {});
      await page.evaluate(() => window.valley.perf.reset());
      await waitFrames(page, 20);
      const sample = await page.evaluate(() => ({
        ...window.valley.perf.sample(),
        position: window.valley.state.position,
        storm: window.valley.state.storm.active,
        graphics: window.valley.state.graphics,
        glRenderer: (() => {
          const gl = window.valley.renderer.getContext();
          const debug = gl.getExtension("WEBGL_debug_renderer_info");
          return debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        })(),
      }));
      samples.push({ tier, area: area.id, label: area.label, errors, ...sample });
      const budget = PERF_BUDGET[tier];
      check(`${tier} · ${area.label}: draw calls ${sample.drawCalls} ≤ ${budget.drawCalls}`, sample.drawCalls > 0 && sample.drawCalls <= budget.drawCalls);
      check(`${tier} · ${area.label}: triangles ${sample.triangles} ≤ ${budget.triangles}`, sample.triangles > 0 && sample.triangles <= budget.triangles);
      check(`${tier} · ${area.label}: texture memory ${sample.textureMemory.totalMB.toFixed(1)} MB ≤ ${budget.textureMB} MB`, sample.textureMemory.totalMB <= budget.textureMB);
      check(`${tier} · ${area.label}: no page errors`, errors.length === 0, errors.join(" | "));
      if (tier === tiers[0] && area === areas[0]) {
        const systems = await page.evaluate(() => window.valley.systems);
        check("systems run in the documented frame order", JSON.stringify(systems.map((s) => s.name)) === JSON.stringify(VALLEY_FRAME_SEQUENCE),
          systems.map((s) => s.name).join(" → "));
        check("each system sits at its ORDER slot", systems.every((s) => s.order === ORDER[s.name]));
        check("probe reports frame timing", sample.cpuMs.samples > 0 && sample.frameIntervalMs.samples > 0);
        check("probe sums every render pass", sample.renderPasses >= 1);
        const saves = await page.evaluate(() => window.valley.saves);
        check("save inventory readable in the browser", saves.length === SAVE_KEYS.length && saves.find((s) => s.key === "komorebi.journey.v1")?.status !== "unavailable",
          saves.map((s) => `${s.key}:${s.status}`).join(", "));
      }
      await context.close();
    }
    if (sprintPass) await sprint(tier);
    if (boundaryPass) await boundaryWalk(tier);
  }
} finally {
  await browser.close();
  const failed = checks.filter((c) => !c.ok).length;
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({
    baseURL, gpu, renderer: gpu ? "hardware (BROWSER_GPU=1); headless Chrome, no vsync" : "SwiftShader software GL: frame times are not representative",
    viewport: "1920x1080", budget: PERF_BUDGET, passed: checks.length - failed, failed, checks, samples, sprints, boundaryWalks,
  }, null, 2) + "\n");
  console.log(`${checks.length - failed} passed, ${failed} failed · ${evidence}`);
  if (failed) process.exitCode = 1;
}

// Sprint pass: every rendered frame of a held sprint is read (perf.sample describes the last
// completed frame; a rAF callback registered after the game loop runs right after each frame).
async function sprint(tier) {
  const route = PERF_SPRINT;
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((save) => {
    if (sessionStorage.getItem("perf-seeded")) return;
    localStorage.setItem("komorebi.journey.v1", JSON.stringify({ version: 1, ...save }));
    sessionStorage.setItem("perf-seeded", "1");
  }, { position: route.start, lit: [], yaw: route.yaw, pitch: route.pitch });
  await page.goto(`${baseURL}/?title=0&quality=${tier}`, { timeout: 120000 });
  await page.waitForFunction(() => window.valley?.player.getObjectByName("ValleyWarrior") && window.valley.state.frames > 3, null, { timeout: 180000, polling: 200 });
  await page.waitForLoadState("networkidle", { timeout: 120000 }).catch(() => {});
  // The authored warden kit replaces the stand-ins once it streams in.
  await page.waitForFunction(() => {
    const scene = window.valley.player.parent;
    return ["warden-cedar", "warden-stream"].every((id) => scene.getObjectByName(`SpiritWarden_${id}`)?.getObjectByName("WardenStandIn")?.visible === false);
  }, null, { timeout: 120000, polling: 200 });
  await waitFrames(page, 20);
  await page.evaluate(() => {
    const v = window.valley;
    const record = { frames: [], start: v.state.lighting.cascades.refreshes, fovMax: v.camera.fov, startPosition: v.state.position };
    window.__sprint = record;
    let last = -1;
    const read = () => {
      if (!window.__sprint) return;
      const frame = v.state.frames;
      if (frame !== last) {
        last = frame;
        const s = v.perf.sample({ textures: false });
        const p = v.player.position;
        // [draw calls, triangles, camera FOV, all-cascade refreshes so far, x, z]
        record.frames.push([s.drawCalls, s.triangles, +v.camera.fov.toFixed(2), v.state.lighting.cascades.refreshes.fullRefreshes, +p.x.toFixed(2), +p.z.toFixed(2)]);
        record.fovMax = Math.max(record.fovMax, v.camera.fov);
      }
      requestAnimationFrame(read);
    };
    requestAnimationFrame(read);
  });
  await page.keyboard.down("ShiftLeft");
  await page.keyboard.down("KeyW");
  await page.waitForTimeout(route.seconds * 1000 / 2);
  // Mid-run: what is in view (dressed wardens, foliage casters inside the camera frustum).
  const inView = await page.evaluate(() => {
    const v = window.valley, camera = v.camera, scene = v.player.parent;
    const m = camera.projectionMatrix.clone().multiply(camera.matrixWorldInverse);
    const e = m.elements;
    const planes = [[e[3] + e[0], e[7] + e[4], e[11] + e[8], e[15] + e[12]], [e[3] - e[0], e[7] - e[4], e[11] - e[8], e[15] - e[12]],
      [e[3] + e[1], e[7] + e[5], e[11] + e[9], e[15] + e[13]], [e[3] - e[1], e[7] - e[5], e[11] - e[9], e[15] - e[13]],
      [e[3] + e[2], e[7] + e[6], e[11] + e[10], e[15] + e[14]], [e[3] - e[2], e[7] - e[6], e[11] - e[10], e[15] - e[14]]];
    const visible = (object) => {
      const geometry = object.geometry;
      if (!geometry) return false;
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const center = geometry.boundingSphere.center.clone().applyMatrix4(object.matrixWorld);
      const radius = geometry.boundingSphere.radius * object.matrixWorld.getMaxScaleOnAxis();
      return planes.every(([a, b, c, d]) => (a * center.x + b * center.y + c * center.z + d) / Math.hypot(a, b, c) > -radius);
    };
    let foliage = 0, foliageCasters = 0, wardenMeshes = 0;
    const wardens = [];
    scene.traverse((object) => {
      if (/^SpiritWarden_/.test(object.name)) wardens.push(object);
      if (!object.isMesh) return;
      if (object.material?.userData?.valleySurface === "foliage" && object.castShadow) {
        foliageCasters++;
        if (visible(object)) foliage++;
      }
    });
    const dressed = wardens.filter((w) => w.getObjectByName("WardenStandIn")?.visible === false);
    for (const w of dressed) w.traverse((o) => { if (o.isMesh && o.castShadow) wardenMeshes++; });
    const wardensInView = dressed.filter((w) => {
      const p = w.getWorldPosition(w.position.clone()).project(camera);
      return Math.abs(p.x) < 1 && Math.abs(p.y) < 1 && p.z < 1;
    }).map((w) => w.name);
    return { foliageInView: foliage, foliageCasters, dressedWardens: dressed.length, wardenCasterMeshes: wardenMeshes, wardensInView };
  });
  await page.waitForTimeout(route.seconds * 1000 / 2);
  await page.keyboard.up("KeyW");
  await page.keyboard.up("ShiftLeft");
  const result = await page.evaluate(() => {
    const record = window.__sprint;
    window.__sprint = null;
    return { ...record, end: window.valley.state.lighting.cascades.refreshes, endPosition: window.valley.state.position };
  });
  await context.close();
  const calls = result.frames.map((f) => f[0]), triangles = result.frames.map((f) => f[1]);
  const worst = { drawCalls: Math.max(...calls), triangles: Math.max(...triangles) };
  const full = result.end.fullRefreshes - result.start.fullRefreshes, frames = result.end.frames - result.start.frames;
  const refits = result.end.refits - result.start.refits;
  const distance = Math.hypot(result.endPosition[0] - result.startPosition[0], result.endPosition[2] - result.startPosition[2]);
  const entry = {
    tier, route: route.label, frames, sampledFrames: result.frames.length, distance, fovMax: result.fovMax,
    worst, mean: { drawCalls: calls.reduce((a, b) => a + b, 0) / calls.length, triangles: triangles.reduce((a, b) => a + b, 0) / triangles.length },
    cascades: { fullRefreshes: full, refits, frames }, inView, errors, trace: result.frames,
  };
  sprints.push(entry);
  const budget = PERF_BUDGET[tier];
  check(`${tier} · sprint ${route.label}: ran ${distance.toFixed(1)} m with the run FOV open (${result.fovMax.toFixed(1)}°)`, distance > route.seconds * 4 && result.fovMax > 56);
  check(`${tier} · sprint: dressed wardens and foliage in view`, inView.dressedWardens >= 2 && inView.wardensInView.length >= 1 && inView.foliageInView > 0,
    `${inView.wardensInView.join(", ")} · ${inView.foliageInView} foliage casters in view`);
  check(`${tier} · sprint: worst frame ${worst.drawCalls} draw calls ≤ ${budget.drawCalls}`, worst.drawCalls > 0 && worst.drawCalls <= budget.drawCalls);
  check(`${tier} · sprint: worst frame ${worst.triangles} triangles ≤ ${budget.triangles}`, worst.triangles > 0 && worst.triangles <= budget.triangles);
  // Staggered refresh: all three cascades only on a refit (entering/leaving the run FOV bucket).
  check(`${tier} · sprint: cascades redrawn together on ${full} of ${frames} frames (${refits} refits)`, frames > 30 && full <= 3 && refits <= 3);
  check(`${tier} · sprint: no page errors`, errors.length === 0, errors.join(" | "));
}

// Boundary walk pass per tier: starts beyond stream.far (z = 14), walks across the load
// distance (z = 26) and boundary (z = 50) into Kiri Terrace, then returns north past z = 16
// to exercise streaming release under the full-window probe.
async function boundaryWalk(tier) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.addInitScript((save) => {
    if (sessionStorage.getItem("perf-boundary-seeded")) return;
    localStorage.setItem("komorebi.journey.v1", JSON.stringify({ version: 1, ...save }));
    sessionStorage.setItem("perf-boundary-seeded", "1");
  }, { position: [6, 0, 14], lit: [], yaw: Math.PI, pitch: .25 });
  await page.goto(`${baseURL}/?title=0&quality=${tier}`, { timeout: 120000 });
  await page.waitForFunction(() => window.valley?.player.getObjectByName("ValleyWarrior") && window.valley.state.frames > 10, null, { timeout: 180000, polling: 200 });
  await page.waitForLoadState("networkidle", { timeout: 120000 }).catch(() => {});
  await page.evaluate(installPilot);
  const walk = await page.evaluate(async () => {
    const v = window.valley;
    v.perf.reset({ window: Infinity });
    const log = {
      frames: 0, maxCalls: 0, maxTriangles: 0, maxTextureMB: 0,
      loadFrame: null, crossFrame: null, releaseFrame: null,
    };
    const startSample = v.perf.sample();
    log.maxTextureMB = Math.max(log.maxTextureMB, startSample.textureMemory.totalMB);
    const onFrame = (st) => {
      const sampleTextures = log.frames % 30 === 0 || (log.loadFrame === null && st.regions.loaded.includes("terrace")) || (log.loadFrame !== null && log.releaseFrame === null && st.regions.loaded.length === 0);
      const p = v.perf.sample({ textures: sampleTextures });
      log.frames++;
      log.maxCalls = Math.max(log.maxCalls, p.drawCalls);
      log.maxTriangles = Math.max(log.maxTriangles, p.triangles);
      if (p.textureMemory) log.maxTextureMB = Math.max(log.maxTextureMB, p.textureMemory.totalMB);
      const z = st.position[2];
      if (log.loadFrame === null && st.regions.loaded.includes("terrace")) log.loadFrame = { frame: log.frames, z };
      if (log.crossFrame === null && st.regions.region === "terrace") log.crossFrame = { frame: log.frames, z };
      if (log.loadFrame !== null && log.releaseFrame === null && st.regions.loaded.length === 0) log.releaseFrame = { frame: log.frames, z };
    };
    await window.pilot.go({ x: 9, z: 44 }, { run: true, stop: .8, timeout: 60000, onFrame });
    await window.pilot.go({ x: 9, z: 54 }, { run: false, stop: .6, timeout: 60000, onFrame });
    await v.regions.shown("terrace");
    const insideSample = v.perf.sample();
    log.maxTextureMB = Math.max(log.maxTextureMB, insideSample.textureMemory.totalMB);
    await window.pilot.go({ x: 6, z: 14 }, { run: true, stop: .6, timeout: 60000, onFrame });
    const end = v.perf.sample();
    log.maxTextureMB = Math.max(log.maxTextureMB, end.textureMemory.totalMB);
    return { ...log, cpuMs: end.cpuMs, frameIntervalMs: end.frameIntervalMs };
  });
  await context.close();
  boundaryWalks.push({ tier, ...walk, errors });
  const budget = PERF_BUDGET[tier];
  check(`${tier} · boundary walk: stream load, crossing, and release`,
    walk.loadFrame && walk.crossFrame && walk.releaseFrame && walk.loadFrame.frame < walk.crossFrame.frame && walk.crossFrame.frame < walk.releaseFrame.frame,
    `load z=${walk.loadFrame?.z.toFixed(1)}, cross z=${walk.crossFrame?.z.toFixed(1)}, release z=${walk.releaseFrame?.z.toFixed(1)}`);
  check(`${tier} · boundary walk: worst ${walk.maxCalls} calls ≤ ${budget.drawCalls}, ${walk.maxTriangles} tris ≤ ${budget.triangles}`,
    walk.maxCalls > 0 && walk.maxCalls <= budget.drawCalls && walk.maxTriangles > 0 && walk.maxTriangles <= budget.triangles);
  check(`${tier} · boundary walk: texture memory ${walk.maxTextureMB.toFixed(1)} MB ≤ ${budget.textureMB} MB`,
    walk.maxTextureMB <= budget.textureMB);
  check(`${tier} · boundary walk: no page errors`, errors.length === 0, errors.join(" | "));
}
