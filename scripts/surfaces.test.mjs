// Unit checks for package V2 surfaces: map table, brook carve, water sky binding.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  SURFACE_KINDS, SURFACE_METRES, TERRAIN_LAYERS, PROP_KINDS, createSurfaceMaps,
} from "../src/surface-maps.js";
import {
  BROOK, PATH, brookCarve, brookCenterX, brookEnvelope, pathX,
} from "../src/terrain-features.js";
import { SKY_UNIFORM_NAMES, bindWaterToSky, createBrookWater, createWaterMaterial } from "../src/water.js";
import { SKY_FUNCTION, SKY_UNIFORMS } from "../src/sky-glsl.js";

const T = await import(process.env.THREE_MODULE_URL || "three");
const manifest = JSON.parse(
  readFileSync(new URL("../src/assets/surfaces/manifest.json", import.meta.url), "utf8"),
);

test("SURFACE_METRES matches the generator manifest and covers every kind", () => {
  assert.deepEqual([...TERRAIN_LAYERS], ["grass", "soil", "rock", "mud"]);
  assert.deepEqual([...PROP_KINDS], ["stone", "timber", "plaster", "roof"]);
  assert.deepEqual([...SURFACE_KINDS], [...TERRAIN_LAYERS, ...PROP_KINDS]);
  for (const kind of SURFACE_KINDS) {
    assert.equal(SURFACE_METRES[kind], manifest.kinds[kind].metres, kind);
    assert(SURFACE_METRES[kind] > 0 && SURFACE_METRES[kind] <= 5, kind);
  }
});

test("every surface asset file named by the map table exists on disk", () => {
  const root = fileURLToPath(new URL("../src/assets/surfaces/", import.meta.url));
  for (const kind of SURFACE_KINDS) {
    for (const suffix of ["albedo", "nr"]) {
      const file = `${root}${kind}-${suffix}.webp`;
      assert.equal(readFileSync(file).subarray(0, 4).toString("ascii").startsWith("RIFF")
        || readFileSync(file)[0] === 0x52, true, file);
      assert(readFileSync(file).byteLength > 1000, file);
    }
  }
});

test("createSurfaceMaps builds every kind without a browser loader", () => {
  const maps = createSurfaceMaps(T, { load: false });
  assert.equal(maps.textures.length, SURFACE_KINDS.length * 2);
  assert.equal(maps.loaded, false);
  assert.deepEqual(maps.failed, []);
  assert.equal(maps.count, 0);
  for (const kind of SURFACE_KINDS) {
    assert.equal(maps.kinds[kind].metres, SURFACE_METRES[kind]);
    assert.equal(maps.kinds[kind].albedo.wrapS, T.RepeatWrapping);
    assert.equal(maps.kinds[kind].nr.colorSpace, T.NoColorSpace);
  }
});

test("path and brook centre lines are pure and the carve stays inside the bank", () => {
  assert.equal(pathX(PATH.z0), PATH.x0);
  assert(Math.abs(pathX(PATH.z0 + Math.PI / (2 * PATH.k)) - (PATH.x0 + PATH.amp)) < 1e-9);
  assert.equal(brookEnvelope(BROOK.zSource - 1), 0);
  assert.equal(brookEnvelope((BROOK.zSource + BROOK.zMouth) / 2) > 0.9, true);
  assert.equal(brookCarve(brookCenterX(-40), -40) > 0.2, true);
  assert.equal(brookCarve(brookCenterX(-40) + BROOK.bank + 0.1, -40), 0);
  assert.equal(brookCarve(0, 0), 0);
});

test("water materials share the sky dome's uniform objects and expose the water kind", () => {
  const pond = createWaterMaterial(T, "pond");
  const brook = createWaterMaterial(T, "brook");
  assert.equal(pond.userData.valleyWater, "pond");
  assert.equal(brook.userData.valleyWater, "brook");
  assert.match(pond.fragmentShader, /valleySky/);
  assert.match(pond.fragmentShader, /shore foam|foam/i);
  assert.match(SKY_FUNCTION, /valleySky/);
  assert.match(SKY_UNIFORMS, /sunDirection/);
  const sky = Object.fromEntries(SKY_UNIFORM_NAMES.map((name) => [name, { value: new T.Color("#ffffff") }]));
  sky.sunDirection = { value: new T.Vector3(0, 1, 0) };
  bindWaterToSky(pond, sky);
  for (const name of SKY_UNIFORM_NAMES) assert.equal(pond.uniforms[name], sky[name]);
  assert.equal(pond.userData.skyBound, true);
});

test("brook water ribbon carries positive depth over the carved bed", () => {
  const ground = (x, z) => -brookCarve(x, z);
  const surfaceY = () => 0;
  const mesh = createBrookWater(T, { surfaceY, groundHeight: ground, spacing: 2, columns: 8 });
  assert.equal(mesh.name, "Brook water");
  assert.equal(mesh.material.userData.valleyWater, "brook");
  const depth = mesh.geometry.getAttribute("waterDepthIn");
  let positive = 0;
  for (let i = 0; i < depth.count; i++) if (depth.getX(i) > 0.02) positive++;
  assert(positive > depth.count / 4, `only ${positive}/${depth.count} wet vertices`);
});
