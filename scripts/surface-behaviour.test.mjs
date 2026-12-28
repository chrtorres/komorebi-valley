// What the ground and water shaders decide, not just that their code is present. Node has no GLSL
// compiler, so the scalar lines that choose the layers and the foam are taken from the finished
// shader and run as JavaScript at known places. Expected values are written here, not read from src.
import assert from "node:assert/strict";
import { test } from "node:test";
import * as T from "three";
import { enhanceAtmosphere } from "../src/valley-atmosphere.js";
import { createWaterMaterial } from "../src/water.js";

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function between(source, first, last) {
  const from = source.indexOf(first), end = source.indexOf(last, from);
  assert(from >= 0 && end >= 0, `the shader holds "${first}" to "${last}"`);
  return source.slice(from, source.indexOf(";", end) + 1);
}
function run(glsl, inputs, outputs) {
  const js = glsl.replace(/\/\/.*$/gm, "")
    .replace(/length\(\(P - surfPond\.xy\) \/ \(vec2\(([\d.]+), ([\d.]+)\) \* surfPond\.w\)\)/,
      "hypot((P.x - surfPond.x) / ($1 * surfPond.w), (P.y - surfPond.y) / ($2 * surfPond.w))")
    .replace(/\bfloat /g, "const ");
  assert.doesNotMatch(js, /\bvec[234]\b/, "only scalar shader lines can be run here");
  const scope = { clamp, smoothstep, sin: Math.sin, abs: Math.abs, max: Math.max, min: Math.min, hypot: Math.hypot, ...inputs };
  return new Function(...Object.keys(scope), `${js}\nreturn { ${outputs.join(", ")} };`)(...Object.values(scope));
}

function valley() {
  const scene = new T.Scene();
  scene.add(new T.DirectionalLight());
  scene.fog = new T.FogExp2("#abcabc", .008);
  const geometry = new T.PlaneGeometry(240, 240, 2, 2);
  geometry.setAttribute("color", new T.Float32BufferAttribute(new Float32Array(27).fill(.7), 3));
  const terrain = new T.Mesh(geometry, new T.MeshStandardMaterial({ vertexColors: true }));
  const waters = ["pond", "brook"].map(kind => new T.Mesh(new T.PlaneGeometry(), createWaterMaterial(T, kind)));
  scene.add(terrain, ...waters);
  enhanceAtmosphere(T, scene, { height: () => 0 });
  const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <worldpos_vertex>",
    fragmentShader: ["common", "color_fragment", "roughnessmap_fragment", "normal_fragment_maps", "tonemapping_fragment", "fog_fragment"].map(n => `#include <${n}>`).join("\n") };
  terrain.material.onBeforeCompile(shader, {});
  return { scene, shader, waters };
}

const { scene, shader, waters } = valley();
const uniforms = Object.fromEntries(Object.entries(shader.uniforms).filter(([n]) => /^surf/.test(n)).map(([n, u]) => [n, u.value]));
/** Layer weights at a place; `up` is the ground normal's y. The patch masks sit at their mean. */
const ground = (x, z, { up = 1, alt = 1 } = {}) => run(between(shader.fragmentShader, "float slope =", "float wGrass ="),
  { ...uniforms, P: { x, y: z }, m1: .5, m2: .5, surfGeo: { y: up }, valleyWorld: { y: alt } },
  ["wRock", "wSoil", "wMud", "wGrass", "wet"]);

test("level ground away from the path and water is dry grass", () => {
  const g = ground(40, -20);
  assert(g.wGrass > .95 && g.wet < .01, JSON.stringify(g));
});

test("steep ground turns to rock", () => {
  assert(ground(40, -20, { up: .6 }).wRock > .9);
  assert(ground(40, -20, { up: .999 }).wRock < .1);
});

test("the path is worn to soil and the wear ends beside it", () => {
  // The path's centre line at z = 16 is x = 5.
  assert(ground(5, 16).wSoil > .9);
  assert(ground(12, 16).wSoil < .05);
});

test("the pond rim and the brook bed are wet mud, and dry a few metres away", () => {
  const pond = uniforms.surfPond, rim = pond.x + 4.35 * pond.w;
  const wet = ground(rim, pond.y, { alt: pond.z });
  assert(wet.wet > .7 && wet.wMud > .5, `pond rim ${JSON.stringify(wet)}`);
  assert(ground(rim + 6, pond.y, { alt: pond.z + .1 }).wet < .05);
  const b = uniforms.surfBrook, b2 = uniforms.surfBrook2, z = (b2.z + b2.w) / 2;
  const x = b.x + b.y * Math.sin((z - b.w) * b.z) + b2.x * Math.sin(z * b2.y);
  const bed = ground(x, z);
  assert(bed.wet > .95 && bed.wMud > .9, `brook bed ${JSON.stringify(bed)}`);
  assert(ground(x + 5, z).wet < .05);
});

test("the four layer weights share the ground between them everywhere", () => {
  for (let x = -60; x <= 60; x += 7) for (let z = -80; z <= 40; z += 7) for (const up of [1, .985, .7]) {
    const { wRock, wSoil, wMud, wGrass } = ground(x, z, { up });
    const all = [wRock, wSoil, wMud, wGrass];
    assert(all.every(w => w >= 0 && w <= 1.0001) && Math.abs(all.reduce((a, w) => a + w) - 1) < .1, JSON.stringify({ x, z, up, all }));
  }
});

test("each layer's weight reaches the ground colour", () => {
  const code = shader.fragmentShader;
  for (const [layer, sampler] of [["wGrass", "sGrassA"], ["wSoil", "sSoilA"], ["wMud", "sMudA"]])
    assert.match(code, new RegExp(`colour \\+= [^;]*${sampler}[^;]*\\* ${layer};`));
  assert.match(code, /finalColour = mix\(planarColour, rockColour, wRock\);/);
  assert.match(code, /diffuseColor\.rgb = mix\(base, finalColour, surfReady\);/);
});

test("foam gathers at the shoreline and clears in deeper water", () => {
  const code = waters[1].material.fragmentShader;
  const foam = depth => run(between(code, "float band =", "float foam ="), { depth, wobble: .5, pondTime: 0 }, ["foam"]).foam;
  assert(foam(0) > .6, `foam at the shore ${foam(0)}`);
  assert(foam(.4) < .01, `foam at 40 cm ${foam(.4)}`);
  const strength = Number(code.match(/rgb = mix\(rgb, foamColor, foam \* ([\d.]+)\);/)?.[1]);
  assert(strength >= .5, `foam colour strength ${strength}`);
});

test("water in the scene reflects the scene's own sky", () => {
  const sky = scene.getObjectByName("Valley atmosphere sky").material.uniforms;
  for (const water of waters) for (const name of ["sunDirection", "zenith", "horizon", "lowerSky", "dawn", "sunHalo", "sunDisc"])
    assert.equal(water.material.uniforms[name], sky[name], `${water.material.userData.valleyWater} ${name}`);
});
