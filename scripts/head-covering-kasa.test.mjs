// The kasa is worn, not hovering (package H1): on the committed GLBs, its headband lies on the hair
// all the way round, the straw clears the crown knot, the hat is centred over the head, and
// simulated hair stays under the straw while it is worn.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { connectWarrior } from "../src/warrior-motion.js";
import { createRoninClips } from "../src/ronin-clips.js";
import { createRoninCloth } from "../src/ronin-cloth.js";
import { KASA_FIT, aboveKasa } from "../src/ronin-scarf.js";
import { applyHeadCovering, mountHeadCoverings } from "../src/head-covering.js";

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
const load = async (name) => {
  const b = await readFile(new URL(`../src/assets/${name}`, import.meta.url));
  return new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength), "");
};
async function wearing() {
  const [warrior, coverings] = await Promise.all([load("warrior.glb"), load("head-coverings.glb")]);
  const character = warrior.scene;
  const materials = new Map();
  character.getObjectByName("RoninKasa").traverse((o) => { if (o.isMesh) materials.set(o.material.name, o.material); });
  mountHeadCoverings(character, coverings.scene);
  applyHeadCovering(character, "kasa");
  character.updateMatrixWorld(true);
  return { warrior, character, materials };
}
// Vertices of every mesh under `root` (optionally by material) in the head bone's frame.
function headPoints(character, root, keep = () => true) {
  const toHead = character.getObjectByName("head").matrixWorld.clone().invert(), out = [];
  character.getObjectByName(root).traverse((o) => {
    if (!o.isMesh || o.isSkinnedMesh || !keep(o.material.name)) return;
    const a = o.geometry.attributes.position;
    for (let i = 0; i < a.count; i++) out.push(new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld).applyMatrix4(toHead));
  });
  return out;
}
const bearing = (p) => Math.floor((((Math.atan2(p.x, p.z - KASA_FIT.axisZ) * 180 / Math.PI) + 360) % 360) / 15);
const reach = (p) => Math.hypot(p.x, p.z - KASA_FIT.axisZ);

test("the kasa's headband lies on the hair all the way round the head", async () => {
  const { character } = await wearing();
  const hair = headPoints(character, "WarriorStormHood", (m) => m === "hair shell");
  const wrap = headPoints(character, "RoninKasa", (m) => m === "wrap");
  const face = headPoints(character, "WarriorHead", (m) => m !== "straw" && m !== "wrap");
  for (let k = 0; k < 24; k++) {
    // The lower roll of the band is at head height .13-.18; the chin cords are below it.
    const band = wrap.filter((p) => bearing(p) === k && p.y > .125);
    assert.ok(band.length, `band present at ${k * 15} deg`);
    const lo = Math.min(...band.map((p) => p.y)), hi = Math.max(...band.map((p) => p.y));
    const inner = Math.min(...band.map(reach));
    const scalp = [...hair, ...face].filter((p) => bearing(p) === k && p.y > lo - .012 && p.y < hi + .004);
    assert.ok(scalp.length, `head behind the band at ${k * 15} deg`);
    const gap = inner - Math.max(...scalp.map(reach));
    assert.ok(gap < .012, `band stands ${(gap * 100).toFixed(1)} cm off the head at ${k * 15} deg`);
  }
});

test("the straw covers the crown knot and is centred over the head", async () => {
  const { character } = await wearing();
  const knot = headPoints(character, "WarriorStormHood").filter((p) => p.y > .2);
  assert.ok(knot.length > 500);
  const worst = Math.max(...knot.map((p) => aboveKasa(p)));
  assert.ok(worst < 0, `the knot comes ${(worst * 100).toFixed(1)} cm through the straw`);
  const straw = headPoints(character, "RoninKasa", (m) => m === "straw");
  // KASA_FIT describes the shipped shell: no straw but the struts lies below its underside.
  const rim = straw.filter((p) => reach(p) > .3);
  assert.ok(rim.length > 100 && Math.min(...rim.map((p) => aboveKasa(p))) > -.012, "the collision cone matches the shell");
  const mid = (axis) => (Math.min(...straw.map((p) => p[axis])) + Math.max(...straw.map((p) => p[axis]))) / 2;
  const skull = headPoints(character, "WarriorStormHood", (m) => m === "hair shell").filter((p) => p.y > .1 && p.y < .19);
  const skullZ = (Math.min(...skull.map((p) => p.z)) + Math.max(...skull.map((p) => p.z))) / 2;
  assert.ok(Math.abs(mid("x")) < .01 && Math.abs(mid("z") - skullZ) < .04, `hat centre is ${(mid("z") - skullZ).toFixed(3)} m from the head's`);
});

test("the fitted kasa keeps the character's own straw and cloth and its cord anchor", async () => {
  const { character, materials } = await wearing();
  const kasa = character.getObjectByName("RoninKasa"), meshes = [];
  kasa.traverse((o) => { if (o.isMesh) meshes.push(o); });
  assert.deepEqual(meshes.map((m) => m.material.name).sort(), ["straw", "wrap"]);
  for (const m of meshes) {
    assert.equal(m.material.map, materials.get(m.material.name).map);
    assert.equal(m.material.vertexColors, false);
  }
  let node = character.getObjectByName("RoninKasaCordAnchor");
  while (node && node !== kasa) node = node.parent;
  assert.equal(node, kasa, "the loose cord ends still hide with the hat");
});

test("simulated hair stays under the straw while the kasa is worn", async () => {
  const { warrior, character } = await wearing();
  const world = new THREE.Scene(), player = new THREE.Group();
  world.add(player);
  player.add(character);
  const animate = connectWarrior(character, createRoninClips(character)), cloth = createRoninCloth(THREE, world, player);
  const head = character.getObjectByName("WarriorHead"), local = new THREE.Vector3();
  let worst = -Infinity, vy = 0;
  for (let i = 0; i < 5 * 60; i++) {
    const t = i / 60, speed = t < 1 ? 0 : 6;
    if (i === 150) vy = 6;
    vy -= 9.81 / 60;
    player.position.y = Math.max(0, player.position.y + vy / 60);
    const grounded = player.position.y === 0;
    if (grounded) vy = 0;
    player.position.z += speed / 60;
    animate({ dt: 1 / 60, distance: speed / 60, grounded, vertical: vy, forward: 1 });
    cloth.update(1 / 60, speed);
    const toHead = head.matrixWorld.clone().invert();
    for (const p of cloth.hair.particles()) {
      const above = aboveKasa(local.copy(p).applyMatrix4(toHead));
      if (above !== null) worst = Math.max(worst, above);
    }
  }
  assert.ok(worst < .001, `hair rose ${(worst * 100).toFixed(1)} cm into the straw`);
});
