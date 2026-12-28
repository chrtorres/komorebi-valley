import { test } from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { createPerfProbe, estimateTextureBytes } from "../src/systems/perf-probe.js";
import { PERF_AREAS } from "../src/systems/perf-budget.js";
import { readFile } from "node:fs/promises";

// Stand-in renderer whose render() behaves like three's with info.autoReset: each call
// replaces info.render with that call's own totals.
function fakeRenderer(passes) {
  let i = 0;
  const info = { render: { calls: 0, triangles: 0, points: 0, lines: 0 }, memory: { geometries: 4, textures: 3 }, programs: [1, 2] };
  return {
    info,
    rendered: [],
    render(scene) {
      this.rendered.push(scene);
      Object.assign(info.render, passes[i++ % passes.length]);
    },
    getDrawingBufferSize: (v) => v.set(640, 360),
    getContextAttributes: () => ({ antialias: false }),
  };
}

test("draw calls and triangles add up over every render pass of a frame", () => {
  const renderer = fakeRenderer([{ calls: 120, triangles: 90000 }, { calls: 1, triangles: 2 }, { calls: 1, triangles: 2 }]);
  const probe = createPerfProbe(T, renderer);
  probe.beginFrame(0);
  renderer.render("scene");
  renderer.render("bloom");
  renderer.render("fxaa");
  probe.endFrame();
  const s = probe.sample({ textures: false });
  assert.deepEqual(renderer.rendered, ["scene", "bloom", "fxaa"], "the wrapped render still draws");
  assert.equal(s.drawCalls, 122);
  assert.equal(s.triangles, 90004);
  assert.equal(s.renderPasses, 3);
  assert.equal(renderer.info.render.calls, 1, "renderer.info itself is untouched (last pass only)");
  assert.deepEqual(s.memory, { geometries: 4, textures: 3, programs: 2 });
  assert.equal(s.cpuMs.samples, 1);
});

test("frame interval statistics use the rAF timestamps", () => {
  const probe = createPerfProbe(T, fakeRenderer([{ calls: 1, triangles: 1 }]));
  for (const now of [0, 16, 33, 50, 100]) {
    probe.beginFrame(now);
    probe.endFrame();
  }
  const { frameIntervalMs } = probe.sample({ textures: false });
  assert.equal(frameIntervalMs.samples, 4);
  assert.equal(frameIntervalMs.max, 50);
  assert.equal(frameIntervalMs.mean, 25);
});

test("texture memory estimate counts texel size and mip chain", () => {
  const plain = new T.DataTexture(new Uint8Array(256 * 256 * 4), 256, 256);
  assert.equal(estimateTextureBytes(T, plain), 256 * 256 * 4, "DataTexture: no mips by default");
  const mipped = new T.Texture({ width: 512, height: 512 });
  mipped.generateMipmaps = true;
  assert.equal(estimateTextureBytes(T, mipped), Math.round(512 * 512 * 4 * 4 / 3));
  const half = new T.DataTexture(new Uint16Array(4 * 4 * 4), 4, 4, T.RGBAFormat, T.HalfFloatType);
  assert.equal(estimateTextureBytes(T, half), 4 * 4 * 8);
  assert.equal(estimateTextureBytes(T, new T.Texture()), 0, "no image yet: nothing uploaded");
});

test("sample collects scene textures once and adds render targets and the canvas", () => {
  const renderer = fakeRenderer([{ calls: 1, triangles: 1 }]);
  const probe = createPerfProbe(T, renderer);
  const scene = new T.Scene();
  const map = new T.DataTexture(new Uint8Array(64 * 64 * 4), 64, 64);
  scene.add(new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ map })));
  scene.add(new T.Mesh(new T.BoxGeometry(), new T.MeshStandardMaterial({ map, emissiveMap: map })));
  scene.add(new T.Mesh(new T.BoxGeometry(), new T.ShaderMaterial({ uniforms: { tex: { value: map } } })));
  const target = new T.WebGLRenderTarget(100, 50, { type: T.HalfFloatType });
  const s = probe.sample({ scene, renderTargets: [target, target] });
  assert.equal(s.textureMemory.sceneTextures, 1);
  assert.equal(s.textureMemory.sceneBytes, 64 * 64 * 4);
  assert.equal(s.textureMemory.renderTargetBytes, 100 * 50 * 8, "duplicate targets count once");
  assert.equal(s.textureMemory.canvasBytes, 640 * 360 * 8);
});

test("reset({ window: Infinity }) retains early frames beyond 120 and boundary coverage includes terrace views", async () => {
  const probe = createPerfProbe(T, fakeRenderer([{ calls: 1, triangles: 1 }]));
  probe.reset({ window: Infinity });
  probe.beginFrame(0);
  probe.endFrame();
  probe.beginFrame(50);
  probe.endFrame();
  for (let i = 2; i < 200; i++) {
    probe.beginFrame(50 + i * 16);
    probe.endFrame();
  }
  const s = probe.sample({ textures: false });
  assert.equal(s.frameIntervalMs.samples, 199);
  assert.equal(s.frameIntervalMs.max, 50, "early 50ms interval is not evicted by >120 later frames");
  assert.equal(s.cpuMs.samples, 200);

  const areaIds = PERF_AREAS.map((a) => a.id);
  assert(areaIds.includes("terrace"), "PERF_AREAS includes south-facing terrace boundary");
  assert(areaIds.includes("terrace-north"), "PERF_AREAS includes north-facing terrace boundary");
  const north = PERF_AREAS.find((a) => a.id === "terrace-north");
  assert.equal(north.yaw, 0);
  const gateSource = await readFile(new URL("./valley-gate.mjs", import.meta.url), "utf8");
  assert(gateSource.includes("terrace"), "valley-gate default PERF_AREAS includes terrace");
  const hubSource = await readFile(new URL("../src/valley-next.js", import.meta.url), "utf8");
  assert(hubSource.includes("probe.reset(options)"), "valley-next forwards options to probe.reset");
});
