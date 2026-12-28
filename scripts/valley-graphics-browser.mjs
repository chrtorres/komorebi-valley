import assert from "node:assert/strict";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { SHRINES } from "../src/storm-campaign.js";

assert(process.env.BASE_URL, "Set BASE_URL to the running production preview");
const url = new URL(process.env.BASE_URL);
url.searchParams.set("quality", "ultra-4k");
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `valley-graphics-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const relative = path.relative(await realpath(fileURLToPath(new URL("..", import.meta.url))), await realpath(evidence));
assert(relative.startsWith(`..${path.sep}`), "EVIDENCE_DIR must be outside the repository");

const hardware = process.env.BROWSER_GPU === "1";
const args = hardware
  ? ["--use-gl=angle", "--use-angle=gl"]
  : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const report = { url: url.href, hardware, status: "running", samples: [], errors: [] };
let browser;

async function capture(page, name, expectedViewport, expectedBuffer, quality = "ultra-4k") {
  const before = await page.evaluate(() => window.valley.state.frames);
  await page.waitForFunction(frame => window.valley.state.frames > frame, before);
  const sample = await page.evaluate(() => {
    const { renderer, camera, player, state } = window.valley;
    const gl = renderer.getContext();
    const canvas = renderer.domElement;
    const bounds = canvas.getBoundingClientRect();
    const feet = player.position.clone().project(camera);
    const head = player.position.clone().add({ x: 0, y: 1.8, z: 0 }).project(camera);
    return {
      frame: state.frames,
      viewport: [innerWidth, innerHeight],
      canvasCss: [bounds.width, bounds.height],
      dpr: devicePixelRatio,
      reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      quality: state.quality,
      label: document.querySelector("#quality").textContent,
      graphics: state.graphics,
      canvas: [canvas.width, canvas.height],
      drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
      draws: window.__valleyGraphicsDraws(),
      aspect: camera.aspect,
      camera: camera.position.toArray(),
      player: player.position.toArray(),
      feet: feet.toArray(),
      head: head.toArray(),
      glError: gl.getError(),
      contextLost: gl.isContextLost(),
    };
  });
  report.samples.push({ name, ...sample });
  const post = quality !== "balanced";
  assert.equal(sample.quality, quality);
  assert.equal(sample.label, `Graphics: ${quality === "ultra-4k" ? "Ultra 4K" : quality}`);
  assert.deepEqual(sample.viewport, expectedViewport);
  assert.deepEqual(sample.canvasCss, expectedViewport);
  assert.deepEqual(sample.canvas, expectedBuffer);
  assert.deepEqual(sample.drawingBuffer, expectedBuffer);
  assert.equal(sample.dpr, 1);
  assert(sample.reducedMotion);
  assert(!sample.contextLost);
  assert.equal(sample.glError, 0, name);
  assert.equal(sample.aspect, expectedViewport[0] / expectedViewport[1]);
  assert.deepEqual(sample.graphics, {
    width: expectedBuffer[0], height: expectedBuffer[1],
    postWidth: post ? expectedBuffer[0] : 0, postHeight: post ? expectedBuffer[1] : 0,
    antiAlias: post ? "fxaa" : "native",
  });

  const fullViewport = [0, 0, ...expectedBuffer];
  const scene = sample.draws.find(draw => draw.scene);
  assert(scene, `${name} did not draw the game scene`);
  assert.deepEqual(scene.size, expectedBuffer);
  assert.deepEqual(scene.viewport, fullViewport);
  if (post) {
    assert(scene.target, `${name} did not draw into a postprocessing target`);
    const fullTargets = new Set(sample.draws
      .filter(draw => draw.target && draw.size[0] === expectedBuffer[0] && draw.size[1] === expectedBuffer[1])
      .map(draw => draw.target));
    assert(fullTargets.size >= 2, `${name} needs two full-resolution post targets`);
    const output = sample.draws.at(-1);
    assert.equal(output.target, null);
    assert.deepEqual(output.viewport, fullViewport);
  } else {
    assert.equal(scene.target, null);
  }
  assert.deepEqual(report.errors, []);
  console.log(`PASS ${name} (${expectedBuffer.join("×")})`);
  return sample;
}

// Contact shadows (V1 revision 1): the traveller's feet and a thin 17 cm post (a bamboo culm's
// width) on open ground at noon, seen from 7 m (cascade 0), 30 m (cascade 1) and 70 m (cascade 2).
// The camera system's lookAt is redirected to a fixed view, so the frame and the cascade fit use
// that view. Captures: contact-<distance>m.png (full frame) and contact-<distance>m-zoom.png.
// At 7 m and 30 m the ground just past each base, on the shadow side, must be darker than the
// sunlit ground on the other side: a detached (peter-panned) shadow leaves it lit.
// views: [camera distance m, camera pitch °, probe distance past the post's edge m].
const CONTACT = { anchor: [3, 30], timeOfDay: "noon", views: [[7, 18, 0.03], [30, 25, 0.12], [70, 40, 0.3]] };
async function contactShadows() {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, reducedMotion: "reduce" });
  page.on("pageerror", error => report.errors.push(error.message));
  await page.addInitScript(({ anchor, timeOfDay }) => {
    if (sessionStorage.getItem("contact-seeded")) return;
    localStorage.setItem("komorebi.journey.v1", JSON.stringify({ version: 1, position: [anchor[0], 0, anchor[1]], lit: [], yaw: 0, pitch: 0 }));
    localStorage.setItem("komorebi.look.v1", JSON.stringify({ version: 1, timeOfDay, film: false }));
    sessionStorage.setItem("contact-seeded", "1");
  }, CONTACT);
  const contactURL = new URL(url);
  contactURL.searchParams.set("quality", "cinematic");
  contactURL.searchParams.set("title", "0");
  await page.goto(contactURL.href);
  await page.waitForFunction(() => window.valley?.player.getObjectByName("ValleyWarrior") && window.valley.state.frames > 60);
  const setup = await page.evaluate(() => {
    const v = window.valley, camera = v.camera, scene = v.player.parent;
    const base = Object.getPrototypeOf(Object.getPrototypeOf(camera));
    window.__contactView = null;
    camera.lookAt = function (...args) {
      const view = window.__contactView;
      if (!view) return base.lookAt.apply(this, args);
      this.position.set(...view.position);
      this.up.set(0, 1, 0);
      return base.lookAt.call(this, ...view.target);
    };
    const sun = scene.getObjectByName("Sun cascade 0");
    const toSun = sun.position.clone().sub(sun.target.position).normalize();
    const plan = Math.hypot(toSun.x, toSun.z);
    const shadow = [-toSun.x / plan, -toSun.z / plan], across = [shadow[1], -shadow[0]];
    const feet = v.player.position.toArray();
    // The post is a plain mesh with a fresh pale material. Cloning the warrior's first mesh and material breaks
    // once the warrior is skinned: a box has no skin weights (it collapses, so neither post nor shadow renders)
    // and the skin material's extra inputs (vertex colours, maps) turn the box black.
    let boxMesh = null;
    scene.traverse((o) => { if (!boxMesh && o.isMesh && !o.isSkinnedMesh && o.geometry?.type === "BoxGeometry") boxMesh = o; });
    const box = boxMesh.geometry;
    const sample = v.player.getObjectByProperty("isMesh", true);
    const post = new boxMesh.constructor(box, new sample.material.constructor({ color: "#d8d0c0" }));
    const at = [feet[0] + across[0] * 1.6 - shadow[0] * 0.4, 0, feet[2] + across[1] * 1.6 - shadow[1] * 0.4];
    at[1] = v.world.height(at[0], at[2]);
    post.position.set(at[0], at[1] + 1.25, at[2]);
    post.rotation.set(0, 0, 0);
    post.scale.set(0.17 / box.parameters.width, 2.5 / box.parameters.height, 0.17 / box.parameters.depth);
    post.castShadow = post.receiveShadow = true;
    post.name = "ContactPost";
    scene.add(post);
    return { feet, post: at, shadow, across, toSun: toSun.toArray() };
  });
  const results = [];
  for (const [distance, pitchDegrees, probe] of CONTACT.views) {
    const pitch = pitchDegrees * Math.PI / 180, { feet, post, across } = setup;
    const target = [(feet[0] + post[0]) / 2, feet[1] + 0.3, (feet[2] + post[2]) / 2];
    const position = [target[0] + across[0] * distance * Math.cos(pitch), target[1] + distance * Math.sin(pitch),
      target[2] + across[1] * distance * Math.cos(pitch)];
    await page.evaluate((view) => { window.__contactView = view; }, { position, target });
    const start = await page.evaluate(() => window.valley.state.frames);
    await page.waitForFunction(n => window.valley.state.frames > n + 12, start);
    // Screen points: each base, a probe past it on the shadow side and one on the sunlit side.
    const points = await page.evaluate(({ setup, probe }) => {
      const v = window.valley, camera = v.camera, V = camera.position.constructor;
      const px = (x, z) => {
        const q = new V(x, v.world.height(x, z), z).project(camera);
        return [Math.round((q.x + 1) / 2 * innerWidth), Math.round((1 - q.y) / 2 * innerHeight)];
      };
      const around = (p, reach) => ({
        base: px(p[0], p[2]),
        shaded: px(p[0] + setup.shadow[0] * reach, p[2] + setup.shadow[1] * reach),
        lit: px(p[0] - setup.shadow[0] * reach, p[2] - setup.shadow[1] * reach),
      });
      return { feet: around(setup.feet, 0.35), post: around(setup.post, 0.085 + probe), cascades: v.state.lighting.cascades };
    }, { setup, probe });
    const file = `contact-${distance}m.png`;
    const png = await page.screenshot({ path: path.join(evidence, file) });
    const cx = (points.feet.base[0] + points.post.base[0]) / 2, cy = (points.feet.base[1] + points.post.base[1]) / 2;
    const half = Math.max(60, Math.abs(points.feet.base[0] - points.post.base[0]) * 1.6);
    const zoom = `contact-${distance}m-zoom.png`;
    await page.screenshot({ path: path.join(evidence, zoom), clip: { x: cx - half, y: cy - half * 0.6, width: half * 2, height: half * 1.2 } });
    const luminance = await page.evaluate(async ({ data, points }) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))]));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const at = ([x, y]) => {
        const rgba = ctx.getImageData(x - 1, y - 1, 3, 3).data;
        let sum = 0;
        for (let i = 0; i < rgba.length; i += 4) sum += 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
        return sum / 9;
      };
      return Object.fromEntries(["feet", "post"].map(k => [k, { shaded: at(points[k].shaded), lit: at(points[k].lit) }]));
    }, { data: png.toString("base64"), points });
    const { texel, depthOffset, normalOffset, fitFov } = points.cascades;
    results.push({ distance, probe, file, zoom, points, luminance, fitFov, texel, depthOffset, normalOffset });
    if (distance <= 30)
      for (const k of ["feet", "post"])
        assert(luminance[k].shaded < luminance[k].lit * 0.9,
          `${k} at ${distance} m: ground past the base on the shadow side (${luminance[k].shaded.toFixed(1)}) is not darker than the lit side (${luminance[k].lit.toFixed(1)})`);
  }
  report.contactShadows = { ...CONTACT, setup, results };
  const { depthOffset, normalOffset } = results[0];
  assert(depthOffset[0] < 0.02 && normalOffset[0] < 0.02, "cascade 0 offsets stay under 2 cm");
  console.log(`PASS contact shadows at the feet and on a 17 cm post at ${CONTACT.views.map(([d]) => `${d} m`).join(", ")} (offsets cm, cascade 0: ${(depthOffset[0] * 100).toFixed(2)} depth, ${(normalOffset[0] * 100).toFixed(2)} normal)`);
  await page.close();
}

try {
  browser = await chromium.launch({ args: ["--no-sandbox", ...args] });
  report.chromium = browser.version();
  const page = await browser.newPage({
    viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, reducedMotion: "reduce",
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "getGamepads", { value: () => [] });
  });
  page.setDefaultTimeout(90_000);
  page.on("pageerror", error => report.errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" || /WebGL.*INVALID|GL_INVALID|shader error|framebuffer.*incomplete/i.test(message.text()))
      report.errors.push(message.text());
  });
  const response = await page.goto(url.href);
  assert(response?.ok(), "Production preview did not load");
  report.bundle = await page.locator('script[type="module"][src]').first().getAttribute("src");
  assert.match(report.bundle, /\/assets\/[^/]+-[\w-]+\.js$/, "Expected a bundled production entry point");
  await page.waitForFunction(() => window.valley?.state.frames > 0);

  report.webgl = await page.evaluate(() => {
    const { renderer, camera } = window.valley;
    const gl = renderer.getContext();
    const debug = gl.getExtension("WEBGL_debug_renderer_info");
    const render = renderer.render;
    const targets = new WeakMap();
    let draws = [];
    let nextTarget = 1;
    renderer.render = function (object, view) {
      const scene = view === camera && object.isScene === true;
      if (scene) draws = [];
      if (scene || object.isMesh) {
        const target = renderer.getRenderTarget();
        if (target && !targets.has(target)) targets.set(target, nextTarget++);
        draws.push({
          scene,
          target: target ? targets.get(target) : null,
          size: target ? [target.width, target.height] : [gl.drawingBufferWidth, gl.drawingBufferHeight],
          viewport: Array.from(gl.getParameter(gl.VIEWPORT)),
        });
      }
      return render.call(this, object, view);
    };
    renderer.domElement.addEventListener("webglcontextlost", () => console.error("WebGL context lost"));
    window.__valleyGraphicsDraws = () => draws;
    return {
      renderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
      maxRenderbufferSize: gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
      maxViewport: Array.from(gl.getParameter(gl.MAX_VIEWPORT_DIMS)),
    };
  });
  if (hardware) {
    assert(report.webgl.renderer && !/swiftshader|llvmpipe|softpipe|software/i.test(report.webgl.renderer),
      `Hardware WebGL requested, received ${report.webgl.renderer}`);
  }

  const uhd = [3840, 2160];
  await capture(page, "Ultra startup at 1920×1080 CSS", [1920, 1080], uhd);
  await page.setViewportSize({ width: uhd[0], height: uhd[1] });
  const before = await capture(page, "Ultra at native 16:9 with DPR 1", uhd, uhd);
  await page.mouse.move(1920, 1080);
  await page.mouse.down();
  await page.mouse.move(2020, 1030);
  await page.mouse.up();
  const after = await capture(page, "Ultra after drag orbit", uhd, uhd);
  assert(Math.hypot(...after.camera.map((value, i) => value - before.camera[i])) > 0.5, "Drag must move the camera");
  assert(Math.hypot(after.player[0] - before.player[0], after.player[2] - before.player[2]) < 0.03,
    "Dragging the view must leave the player in place");
  for (const point of [after.feet, after.head]) {
    assert(point.every(value => Math.abs(value) < 1), `Traveler is outside the view: ${point}`);
  }

  const screenshot = "ultra-4k-gameplay.png";
  const png = await page.screenshot({ path: path.join(evidence, screenshot), scale: "css" });
  const dimensions = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.deepEqual(dimensions, uhd);
  const centralColors = await page.evaluate(async data => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), value => value.charCodeAt(0))]));
    const canvas = new OffscreenCanvas(32, 32);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, image.width / 4, image.height / 4, image.width / 2, image.height / 2, 0, 0, 32, 32);
    const rgba = ctx.getImageData(0, 0, 32, 32).data;
    const colors = new Set();
    for (let i = 0; i < rgba.length; i += 4) colors.add(rgba[i] * 65536 + rgba[i + 1] * 256 + rgba[i + 2]);
    return colors.size;
  }, png.toString("base64"));
  report.screenshot = { file: screenshot, dimensions, centralColors };
  assert(centralColors > 32, "Screenshot lacks variation in the central gameplay area");

  await page.locator("#storm-enter").click();
  const moveTo = point => page.evaluate(({ x, z }) => {
    const { player, world } = window.valley;
    player.position.set(x, world.height(x, z), z);
  }, point);
  for (const shrine of SHRINES.slice(1)) {
    await moveTo(shrine);
    await page.keyboard.press("KeyE");
    await page.locator("#storm-menu").waitFor({ state: "visible" });
    await page.locator("#storm-close").click();
  }
  await moveTo({ x: 10, z: -62 });
  await page.waitForFunction(() => window.valley.state.storm.boss?.mode === "telegraph");
  await capture(page, "Ultra Storm renders the guardian telegraph", uhd, uhd);
  await page.waitForFunction(() =>
    window.valley.state.storm.boss?.mode === "counter" &&
    window.valley.player.parent.getObjectByName("StormBurst_0")?.visible);
  await capture(page, "Ultra Storm renders the guardian burst", uhd, uhd);

  await page.setViewportSize({ width: 600, height: 960 });
  await capture(page, "Ultra uses an aspect-preserving portrait fallback", [600, 960], [1350, 2160]);
  await page.locator("#quality").click();
  await capture(page, "Balanced after exiting Ultra", [600, 960], [600, 960], "balanced");
  await page.locator("#quality").click();
  await capture(page, "Cinematic renders after Balanced", [600, 960], [600, 960], "cinematic");

  // Light and film settings (V1): cascades, the Light cycle and the film toggle under reduced motion.
  const lighting = () => page.evaluate(() => {
    const scene = window.valley.player.parent;
    const cascades = [0, 1, 2].map((i) => scene.getObjectByName(`Sun cascade ${i}`));
    return {
      ...window.valley.state.lighting,
      casters: cascades.map((light) => !!light?.castShadow),
      oldSunShadow: scene.getObjectByName("Veiled Pass sunlight")?.castShadow ?? null,
      lightLabel: document.querySelector("#time-of-day").textContent,
      filmLabel: document.querySelector("#film").textContent,
    };
  });
  const initial = await lighting();
  assert.deepEqual(initial.casters, [true, true, true]);
  assert.equal(initial.oldSunShadow, false, "only the cascades cast directional shadows");
  assert.equal(initial.timeOfDay, "golden-hour");
  assert.equal(initial.lightLabel, "Light: golden hour");
  assert.equal(initial.filmLabel, "Film: off");
  await page.locator("#time-of-day").click();
  await page.locator("#film").click();
  // The presentation picks up the look on the next rendered frame.
  await page.waitForFunction(() => window.valley.state.lighting.grain === true);
  const toggled = await lighting();
  assert.equal(toggled.timeOfDay, "dusk");
  assert.equal(toggled.film, true);
  assert.equal(toggled.sway, 0, "reduced motion disables the handheld sway");
  assert.equal(toggled.grain, true, "Cinematic applies grain and vignette");
  report.lighting = { initial, toggled };
  await page.locator("#film").click();
  await page.locator("#time-of-day").click();
  await page.locator("#time-of-day").click();
  await page.locator("#time-of-day").click();
  assert.equal((await lighting()).timeOfDay, "golden-hour");
  console.log("PASS cascaded sun shadows, Light cycle and film toggle (reduced motion: no sway)");
  await page.close();

  const fallback = await browser.newPage({ viewport: { width: 640, height: 360 } });
  fallback.on("pageerror", error => report.errors.push(error.message));
  await fallback.addInitScript(() => {
    const getExtension = WebGL2RenderingContext.prototype.getExtension;
    WebGL2RenderingContext.prototype.getExtension = function (name) {
      return name === "EXT_color_buffer_float" ? null : getExtension.call(this, name);
    };
  });
  const fallbackURL = new URL(url);
  fallbackURL.searchParams.set("quality", "cinematic");
  await fallback.goto(fallbackURL.href);
  await fallback.waitForFunction(() => window.valley?.state.frames >= 3);
  const withoutHdr = await fallback.evaluate(() => {
    const { graphics, quality } = window.valley.state;
    return { ...graphics, quality, glError: window.valley.renderer.getContext().getError() };
  });
  assert.deepEqual(withoutHdr, {
    width: 640, height: 360, postWidth: 0, postHeight: 0,
    antiAlias: "native", quality: "cinematic", glError: 0,
  });
  report.withoutHdr = withoutHdr;
  console.log("PASS missing half-float render support uses a directly tone-mapped scene");
  // Without reduced motion the film toggle sways the view; the setting survives a reload.
  await fallback.locator("#film").click();
  await fallback.waitForFunction(() => window.valley.state.lighting.sway === 1);
  assert.equal(await fallback.evaluate(() => window.valley.state.lighting.grain), false, "no grain without post targets");
  await fallback.reload();
  await fallback.waitForFunction(() => window.valley?.state.frames >= 3);
  assert.deepEqual(await fallback.evaluate(() => ({ film: window.valley.state.lighting.film, sway: window.valley.state.lighting.sway })),
    { film: true, sway: 1 });
  console.log("PASS film sway runs without reduced motion and the look setting persists");
  await fallback.close();
  await contactShadows();
  assert.deepEqual(report.errors, []);
  report.status = "passed";
} catch (error) {
  report.status = "failed";
  report.failure = error.stack;
  throw error;
} finally {
  await browser?.close();
  await writeFile(path.join(evidence, "results.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(`Graphics evidence: ${evidence}`);
}
