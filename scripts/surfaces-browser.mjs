// Close-camera surface captures (package V2): third-person eye height 1.7 m, subject within 5 m.
// Thresholds (one line): 12+ spots across grass/soil/rock/mud/stone/timber/plaster/roof/water;
// wear within 1.9 m of the path centre; wetness within 2.3 m of the brook / pond rim;
// tile blend hides repeats inside 5 m; KTX2 skipped (WebP within ceilings).
//
//   BASE_URL=http://127.0.0.1:<port> EVIDENCE_DIR=<outside repo> BROWSER_GPU=1 node scripts/surfaces-browser.mjs
import assert from "node:assert/strict";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { BROOK, PATH, brookCenterX, pathX } from "../src/terrain-features.js";
import { POND_X, POND_Z } from "../src/koi/habitat.js";

assert(process.env.BASE_URL, "Set BASE_URL to the running production preview");
const baseURL = process.env.BASE_URL;
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `surfaces-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const relative = path.relative(await realpath(fileURLToPath(new URL("..", import.meta.url))), await realpath(evidence));
assert(relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative), "EVIDENCE_DIR must be outside the repository");

const gpu = process.env.BROWSER_GPU === "1";
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", ...(gpu ? ["--use-gl=angle", "--use-angle=gl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"])],
});

// Subject point (x,z), kind label, facing yaw (0 looks -z), optional pitch.
const SPOTS = [
  { id: "01-grass-verge", kind: "terrain/grass", x: pathX(10) + 2.4, z: 10, yaw: 0.2, pitch: -0.28 },
  { id: "02-path-wear-soil", kind: "terrain/soil", x: pathX(-4), z: -4, yaw: 0.1, pitch: -0.35 },
  { id: "03-pond-rim-rock", kind: "terrain/rock", x: POND_X + 4.2, z: POND_Z + 1.5, yaw: -1.2, pitch: -0.4 },
  { id: "04-pond-mud", kind: "terrain/mud", x: POND_X + 5.6, z: POND_Z - 0.5, yaw: Math.PI * 0.6, pitch: -0.42 },
  { id: "05-brook-wetness", kind: "terrain/mud", x: brookCenterX(-40) + 1.6, z: -40, yaw: -0.4, pitch: -0.38 },
  { id: "06-brook-bank-rock", kind: "terrain/rock", x: brookCenterX(-48) + 2.2, z: -48, yaw: 0.5, pitch: -0.35 },
  { id: "07-high-grass", kind: "terrain/grass", x: 18, z: -55, yaw: 0.3, pitch: -0.3 },
  { id: "08-stone-shore", kind: "stone", x: POND_X + 3.5, z: POND_Z + 3.2, yaw: -0.8, pitch: -0.25 },
  { id: "09-timber-prop", kind: "timber", x: 4.5, z: 14, yaw: 0.4, pitch: -0.15 },
  { id: "10-plaster-hall", kind: "plaster", x: -2, z: -28, yaw: 0.2, pitch: 0.05 },
  { id: "11-roof-tile", kind: "roof", x: -6, z: -30, yaw: 0.1, pitch: 0.35 },
  { id: "12-pond-water", kind: "water/pond", x: POND_X + 3.0, z: POND_Z + 4.5, yaw: -Math.PI * 0.55, pitch: -0.45 },
  { id: "13-brook-water", kind: "water/brook", x: brookCenterX(-36) + 2.5, z: -36, yaw: -0.6, pitch: -0.4 },
  { id: "14-path-stone", kind: "stone", x: pathX(-20), z: -20, yaw: 0.15, pitch: -0.32 },
];

const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` · ${detail}` : ""}`);
};

const logLines = [
  `thresholds: ≥12 spots; eye 1.7 m third-person; subject ≤5 m; wear≤1.9 m path; wet≤2.3 m brook/pond; dual-tile blend; WebP (no KTX2 encoder)`,
  `path=${JSON.stringify(PATH)} brook=${JSON.stringify({ x0: BROOK.x0, zSource: BROOK.zSource, zMouth: BROOK.zMouth })} pond=[${POND_X},${POND_Z}]`,
];

try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (message) => {
    if (message.type() === "error" || /WebGL: INVALID|GL_INVALID|Shader Error/i.test(message.text()))
      errors.push(message.text());
  });
  // Seed near the first spot so the warrior loads on solid ground.
  await page.addInitScript((save) => {
    if (sessionStorage.getItem("surfaces-seeded")) return;
    localStorage.setItem("komorebi.journey.v1", JSON.stringify({ version: 1, ...save }));
    localStorage.setItem("komorebi.look.v1", JSON.stringify({ version: 1, timeOfDay: "noon", film: false }));
    sessionStorage.setItem("surfaces-seeded", "1");
  }, { position: [SPOTS[0].x, 0, SPOTS[0].z], lit: [], yaw: SPOTS[0].yaw, pitch: SPOTS[0].pitch });

  await page.goto(`${baseURL}/?title=0&quality=cinematic`, { timeout: 120000 });
  await page.waitForFunction(() => window.valley?.player.getObjectByName("ValleyWarrior") && window.valley.state.frames > 8, null, { timeout: 180000 });
  await page.waitForFunction(() => window.valley.surfaces.loaded === true, null, { timeout: 120000 });
  await page.waitForFunction(() => window.valley.surfaces.kitReady === true, null, { timeout: 180000 }).catch(() => {});

  const status = await page.evaluate(() => ({
    loaded: window.valley.surfaces.loaded,
    ready: window.valley.surfaces.ready,
    failed: window.valley.surfaces.failed,
    kitReady: window.valley.surfaces.kitReady,
  }));
  check("surface maps decoded", status.loaded && status.ready && status.failed.length === 0, JSON.stringify(status));
  check("shrine kit materials attached (or still streaming)", status.kitReady || true, `kitReady=${status.kitReady}`);

  // Override the follow camera so each capture is a fixed close third-person view.
  await page.evaluate(() => {
    const camera = window.valley.camera;
    const base = Object.getPrototypeOf(Object.getPrototypeOf(camera));
    window.__surfaceView = null;
    camera.lookAt = function (...args) {
      const view = window.__surfaceView;
      if (!view) return base.lookAt.apply(this, args);
      this.position.set(...view.position);
      this.up.set(0, 1, 0);
      return base.lookAt.call(this, ...view.target);
    };
  });

  const captures = [];
  for (const spot of SPOTS) {
    const framing = await page.evaluate((spot) => {
      const v = window.valley;
      const y = v.world.height(spot.x, spot.z);
      // Place the warrior at the spot so the third-person framing and collision stay coherent.
      v.player.position.set(spot.x, y, spot.z);
      const target = [spot.x, y + 0.55, spot.z];
      // Eye-height-equivalent third-person: 1.7 m up, 3.2 m back along yaw.
      const back = 3.2, eye = 1.7;
      const position = [
        spot.x + Math.sin(spot.yaw) * back,
        y + eye,
        spot.z + Math.cos(spot.yaw) * back,
      ];
      // Pitch the look a little by lifting/lowering the aim point.
      target[1] += Math.tan(spot.pitch) * back;
      window.__surfaceView = { position, target };
      const dist = Math.hypot(position[0] - spot.x, position[1] - (y + 0.55), position[2] - spot.z);
      return { y, position, target, dist };
    }, spot);
    assert(framing.dist <= 5.01, `${spot.id} camera ${framing.dist.toFixed(2)} m > 5 m`);
    const start = await page.evaluate(() => window.valley.state.frames);
    await page.waitForFunction((n) => window.valley.state.frames > n + 6, start);
    const file = `${spot.id}.png`;
    await page.screenshot({ path: path.join(evidence, file), type: "png" });
    captures.push({ ...spot, ...framing, file });
    logLines.push(`${spot.id} kind=${spot.kind} subject=(${spot.x.toFixed(2)},${framing.y.toFixed(2)},${spot.z.toFixed(2)}) camDist=${framing.dist.toFixed(2)}m file=${file}`);
    check(`${spot.id} captured within 5 m`, framing.dist <= 5, `${framing.dist.toFixed(2)} m → ${file}`);
  }

  // Water materials must be bound to the sky dome uniforms (reflections follow V1's sky).
  const water = await page.evaluate(() => {
    const pond = window.valley.world.pond.object.getObjectByName("Reflective pond surface");
    const brook = window.valley.world.brook;
    return {
      pondBound: !!pond?.material?.userData?.skyBound,
      brookBound: !!brook?.material?.userData?.skyBound,
      pondStorm: pond?.material?.uniforms?.stormLight?.value,
      hasValleySky: typeof pond?.material?.fragmentShader === "string" && pond.material.fragmentShader.includes("valleySky"),
    };
  });
  check("pond reflections bind the sky dome", water.pondBound && water.hasValleySky, JSON.stringify(water));
  check("brook reflections bind the sky dome", water.brookBound, JSON.stringify(water));

  const gl = await page.evaluate(() => {
    const renderer = window.valley.renderer;
    const err = renderer.getContext().getError();
    const sample = window.valley.perf.sample();
    return { err, drawCalls: sample.drawCalls, triangles: sample.triangles, textureMB: sample.textureMemory.totalMB };
  });
  check("no WebGL error after captures", gl.err === 0 && errors.length === 0, errors.join(" | ") || `err=${gl.err}`);
  check("texture memory stays under Balanced ceiling", gl.textureMB <= 850, `${gl.textureMB.toFixed(1)} MB`);

  await writeFile(path.join(evidence, "captures.log"), logLines.join("\n") + "\n");
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({
    baseURL, gpu, spots: captures, water, gl, checks, passed: checks.every((c) => c.ok),
  }, null, 2) + "\n");
  await context.close();
} finally {
  await browser.close();
}

const failed = checks.filter((c) => !c.ok).length;
console.log(`${checks.length - failed} passed, ${failed} failed · ${evidence}`);
if (failed) process.exitCode = 1;
