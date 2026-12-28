import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { readFile } from "node:fs/promises";
import { createStormEffects } from "../src/storm-effects.js";
function fixture() {
  const scene = new T.Scene(),
    player = new T.Group();
  scene.add(player);
  const arm = new T.Group();
  arm.name = "RightArm";
  player.add(arm);
  const left = new T.Group();
  left.name = "LeftArm";
  player.add(left);
  return {
    scene,
    player,
    arm,
    left,
    view: createStormEffects(T, scene, player),
  };
}
const active = { active: true, weapon: "kunai", effects: [] };
test("real authored GLB replacing player children reclaims costume and both weapons; restores hat", async () => {
  const f = fixture();
  f.view.update(active, 0.016);
  const bytes = await readFile(
    new URL("../src/assets/pilgrim.glb", import.meta.url),
  );
  const gltf = await new GLTFLoader().parseAsync(
    bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
    "",
  );
  f.player.clear();
  f.player.add(gltf.scene);
  f.view.update(active, 0.016);
  assert.equal(f.player.getObjectByName("StormCampaignCloth").parent, f.player);
  const right = gltf.scene.getObjectByName("RightArm"),
    left = gltf.scene.getObjectByName("LeftArm");
  assert.equal(right.getObjectByName("StormWeaponAttachment").parent, right);
  assert.equal(left.getObjectByName("StormOffhandKunai").parent, left);
  const hats = [];
  gltf.scene.traverse((o) => {
    if (/^(straw[ _]hat|hat[ _](cap|chin|radial|woven))/i.test(o.name))
      hats.push(o);
  });
  assert.ok(hats.length > 40);
  assert.ok(hats.every((o) => !o.visible));
  f.view.update({ active: false }, 0.016);
  assert.ok(hats.every((o) => o.visible));
  f.view.dispose();
});
test("fallback hat and legacy visibility restore exactly across activation and disposal", () => {
  const f = fixture(),
    hat = new T.Mesh(new T.ConeGeometry(0.53, 0.19, 32)),
    brim = new T.Mesh(new T.TorusGeometry(0.41, 0.025, 6, 32));
  brim.visible = false;
  const legacy = new T.Group();
  legacy.name = "PilgrimCombatWeapon";
  f.player.add(hat, brim, legacy);
  f.view.update(active, 0.016);
  assert.equal(hat.visible, false);
  assert.equal(legacy.visible, false);
  f.view.update({ active: false }, 0.016);
  assert.equal(hat.visible, true);
  assert.equal(brim.visible, false);
  assert.equal(legacy.visible, true);
  f.view.update(active, 0.016);
  f.view.dispose();
  f.view.dispose();
  assert.equal(hat.visible, true);
  assert.equal(brim.visible, false);
});
test("twin kunai and broad airborne pose preserve arm locomotion; raw timer animates", () => {
  const f = fixture();
  f.arm.rotation.set(0.2, 0.1, 0.3);
  f.left.rotation.set(-0.3, 0.1, 0.2);
  const r = f.arm.quaternion.clone(),
    l = f.left.quaternion.clone();
  f.view.update({ ...active, airborne: true }, 0.016);
  const hand = f.arm.getObjectByName("StormWeaponAttachment"),
    off = f.left.getObjectByName("StormOffhandKunai");
  assert.ok(off.visible);
  assert.ok(hand.rotation.z < -0.8);
  assert.ok(off.rotation.z > 0.8);
  assert.ok(f.arm.quaternion.equals(r));
  assert.ok(f.left.quaternion.equals(l));
  f.view.update(
    {
      ...active,
      attack: {
        action: "airLight",
        phase: "active",
        timer: (0.08 + 0.14 * 0.5) * 0.59,
      },
    },
    0.016,
  );
  assert.ok(Math.abs(hand.rotation.x - 0.1) < 1e-9);
  f.view.update({ ...active, weapon: "katana" }, 0.016);
  assert.equal(off.visible, false);
  f.view.dispose();
  assert.equal(off.parent, null);
});
test("ascension spreads weapon pose, pooled effects expire, boss hazard uses origin", () => {
  const f = fixture(),
    effects = [{ type: "ascend", x: 0, y: 0, z: 0 }];
  const boss = {
    x: 10,
    y: 2,
    z: -65,
    health: 100,
    maxHealth: 210,
    phase: 3,
    mode: "telegraph",
    timer: 0.5,
    origin: { x: 1, y: 0, z: 3 },
  };
  const state = { ...active, effects, boss };
  const before = JSON.stringify(state);
  f.view.update(state, 0.016);
  assert.equal(JSON.stringify(state), before);
  assert.ok(f.arm.getObjectByName("StormWeaponAttachment").rotation.z < -0.8);
  const root = f.scene.getObjectByName("StormEffects"),
    ring = root.children.find((o) => o.geometry?.type === "RingGeometry");
  assert.deepEqual(ring.position.toArray(), [1, 0.05, 3]);
  assert.equal(ring.scale.x, 6.45);
  f.view.update(state, 0.016);
  assert.equal(
    root.children.filter((o) => o.name.startsWith("StormBurst_") && o.visible)
      .length,
    1,
  );
  for (let i = 0; i < 10; i++) f.view.update({ ...active, effects: [] }, 0.1);
  assert.equal(
    root.children.filter((o) => o.name.startsWith("StormBurst_") && o.visible)
      .length,
    0,
  );
  f.view.dispose();
});
test("storm crown: three wide static helices, pooled ground forks, ascend shockwave, reduced-motion still pose", () => {
  const scene = new T.Scene(), player = new T.Group();
  scene.add(player);
  let seed = 3;
  const rng = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const view = createStormEffects(T, scene, player, { rng });
  view.update({ ...active, hover: true }, 0.05);
  const crown = player.getObjectByName("StormCrown");
  assert.equal(crown.visible, true);
  assert.equal(crown.children.length, 3);
  const radii = crown.children.map((ribbon) => {
    const p = ribbon.geometry.attributes.position;
    let r = 0;
    for (let i = 0; i < p.count; i++) r += Math.hypot(p.getX(i), p.getZ(i));
    return r / p.count;
  });
  // Wide, not cramped: every coil sits well outside the old ~1 m helices.
  assert.ok(radii.every((r) => r > 2.2 && r < 4.3), radii.join());
  const ribbon = crown.children[0], mat = ribbon.material, buffer = ribbon.geometry.attributes.position.array;
  assert.equal(mat.isShaderMaterial, true);
  assert.equal(mat.depthWrite, false);
  assert.equal(mat.blending, T.AdditiveBlending);
  assert.equal(mat.toneMapped, false);
  const time = mat.uniforms.time.value, tail = player.getObjectByName("StormRobeTail_0"), angle = tail.rotation.x;
  for (let i = 0; i < 20; i++) view.update({ ...active, hover: true }, 0.05);
  assert.ok(mat.uniforms.time.value > time);
  assert.equal(ribbon.geometry.attributes.position.array, buffer);
  assert.notEqual(tail.rotation.x, angle);
  const forks = scene.getObjectByName("StormCrownStrikes").children.filter((o) => o.name.startsWith("StormCrownFork_"));
  assert.equal(forks.length, 8);
  assert.ok(forks.some((o) => o.visible), "hovering throws forks to the ground");
  const fork = forks.find((o) => o.visible), forkBuffer = fork.geometry.attributes.position.array;
  // Landing points sit on the 4–9 m ring around the player.
  const pts = fork.geometry.attributes.position, last = fork.geometry.drawRange.count;
  assert.ok(last > 0);
  let farthest = 0;
  for (let i = 0; i < pts.count; i++) if (pts.getY(i) < 0.05) farthest = Math.max(farthest, Math.hypot(pts.getX(i), pts.getZ(i)));
  assert.ok(farthest > 3.5 && farthest < 9.6, String(farthest));
  view.update({ ...active, effects: [{ type: "ascend", x: 0, y: 0, z: 0 }] }, 0.016);
  assert.equal(forks.filter((o) => o.visible).length, 8);
  const wave = scene.getObjectByName("StormCrownStrikes").children.filter((o) => o.name.startsWith("StormStrike_") && o.visible);
  for (let i = 0; i < 10; i++) view.update({ ...active, hover: true }, 0.03);
  assert.ok(wave.some((o) => o.userData.radius === 10 && o.scale.x > 5), "ascend shockwave expands toward 10 m");
  assert.equal(fork.geometry.attributes.position.array, forkBuffer);
  const reducedTime = mat.uniforms.time.value;
  view.update({ ...active, hover: true, reduced: true }, 0.05);
  view.update({ ...active, hover: true, reduced: true }, 0.05);
  assert.equal(mat.uniforms.time.value, reducedTime);
  assert.ok(mat.uniforms.strength.value < 0.5);
  assert.equal(forks.filter((o) => o.visible).length, 0);
  for (let i = 0; i < 4; i++) view.update({ ...active, hover: false, airborne: false }, 0.1);
  assert.equal(crown.visible, false);
  view.dispose();
});
test("travel gear and wardrobe restore; shared source material remains unchanged and clone disposed", () => {
  const f = fixture(),
    original = new T.MeshStandardMaterial({ color: 0x456655 });
  original.name = "robe";
  const robe = new T.Mesh(new T.BoxGeometry(), original),
    outside = new T.Mesh(new T.BoxGeometry(), original);
  const pack = new T.Group();
  pack.name = "Backpack";
  const strap = new T.Group();
  strap.name = "Shoulder_strap";
  strap.visible = false;
  f.player.add(robe, pack, strap);
  f.scene.add(outside);
  const originalColor = original.color.clone();
  f.view.update(active, 0.016);
  const clone = robe.material;
  assert.notEqual(clone, original);
  assert.equal(outside.material, original);
  assert.ok(original.color.equals(originalColor));
  assert.equal(pack.visible, false);
  f.view.update({ active: false }, 0.016);
  assert.equal(robe.material, original);
  assert.equal(pack.visible, true);
  assert.equal(strap.visible, false);
  f.view.update(active, 0.016);
  assert.equal(robe.material, clone);
  let disposed = false;
  clone.addEventListener("dispose", () => (disposed = true));
  f.view.dispose();
  assert.equal(robe.material, original);
  assert.equal(disposed, true);
  original.dispose();
  robe.geometry.dispose();
  outside.geometry.dispose();
});
test("robe tails trail a turn and flare behind a hard stop, then settle", () => {
  const still = fixture(), turning = fixture();
  const tails = f => Array.from({ length: 5 }, (_, i) => f.player.getObjectByName(`StormRobeTail_${i}`));
  const run = (f, frames, turn, speed = 7) => {
    for (let i = 0; i < frames; i++) {
      f.player.rotation.y += turn / 60;
      f.player.position.x += Math.sin(f.player.rotation.y) * speed / 60;
      f.player.position.z += Math.cos(f.player.rotation.y) * speed / 60;
      f.view.update(active, 1 / 60);
    }
  };
  run(still, 60, 0);
  run(turning, 60, 0);
  // Same clock, so the flutter matches; the difference is the swing.
  let peak = 0;
  for (let i = 0; i < 40; i++) {
    run(still, 1, 0);
    run(turning, 1, 4.5);
    tails(turning).forEach((t, k) => { peak = Math.max(peak, Math.abs(t.rotation.z - tails(still)[k].rotation.z)); });
  }
  assert.ok(peak > .12, `tails swing through a sprint turn (${peak.toFixed(3)} rad)`);
  // Hard stop from a sprint: the tails swing forward against the legs, then rebound backward.
  // Braking at about 6 m/s², as the game's locomotion does.
  for (let v = 7; v > 0; v -= 6 / 60) run(still, 1, 0, Math.max(0, v));
  let flare = -Infinity;
  const base = tails(still)[2].userData.flare;
  for (let i = 0; i < 60; i++) {
    run(still, 1, 0, 0);
    flare = Math.max(flare, tails(still)[2].rotation.x - tails(still)[2].userData.flare);
  }
  assert.ok(Number.isFinite(base));
  assert.ok(flare > .05, `the rebound flares the tails behind (${flare.toFixed(3)})`);
  // Bring the turning body to rest on the same clock as the other one.
  for (let v = 7; v > 0; v -= 6 / 60) run(turning, 1, 0, Math.max(0, v));
  run(turning, 60, 0, 0);
  run(turning, 240, 0, 0);
  run(still, 240, 0, 0);
  const settled = tails(turning).map((t, i) => Math.abs(t.rotation.z - tails(still)[i].rotation.z));
  assert.ok(settled.every(z => z < .02), "swing settles once the body is still");
  still.view.dispose();
  turning.view.dispose();
});
