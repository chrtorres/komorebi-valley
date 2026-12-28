import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { bodyProfile, kasaUnderside } from "../src/ronin-scarf.js";
import { SLEEVE, createRoninCloth, stepHem } from "../src/ronin-cloth.js";

// A stand-in for the v007 rig: the node names, pivots and runtime scale the cloth uses.
function rig() {
  const scene = new T.Scene();
  const player = new T.Group();
  scene.add(player);
  const visual = new T.Group();
  player.add(visual);
  const model = new T.Group();
  model.scale.setScalar(1.8 / 1.652);
  visual.add(model);
  const add = (name, parent, x, y, z) => {
    const node = new T.Group();
    node.name = name;
    node.position.set(x, y, z);
    parent.add(node);
    return node;
  };
  const pelvis = add("WarriorPelvis", model, 0, .91, 0);
  const chest = add("WarriorChest", pelvis, 0, .145, 0);
  const head = add("WarriorHead", chest, 0, .408, 0);
  const hood = add("WarriorStormHood", head, 0, 0, 0);
  add("RoninScarfAnchor", chest, .02, .335, -.085);
  add("RoninHairAnchor", hood, 0, .166, -.122);
  add("RoninSashAnchor", pelvis, .156, .052, -.08);
  const arms = [["Left", -1], ["Right", 1]].map(([side, sign]) => {
    const arm = add(side + "Arm", chest, sign * .211, .255, 0);
    add("RoninSleeve" + side, arm, 0, .02, 0);
    return arm;
  });
  return { scene, player, visual, pelvis, chest, head, arms };
}

// Deepest penetration (model metres) of a particle into the bare silhouette, any frame.
function deepest(points, chest, pelvis, clearance) {
  let worst = 0;
  const local = new T.Vector3();
  for (const point of points) {
    for (const [node, pivot] of [[chest, 1.055], [pelvis, .91]]) {
      local.copy(point).applyMatrix4(node.matrixWorld.clone().invert());
      const y = local.y + pivot;
      if (pivot > 1 && y < 1) continue;
      const e = bodyProfile(y, 0);
      if (e) {
        const depth = local.z < 0 ? e.back : e.front;
        const f = (local.x / e.side) ** 2 + (local.z / depth) ** 2;
        if (f < 1) worst = Math.max(worst, (1 - Math.sqrt(f)) * Math.min(e.side, depth));
      }
      break;
    }
  }
  return worst;
}

function run(seconds, onFrame) {
  const r = rig();
  const cloth = createRoninCloth(T, r.scene, r.player);
  const dt = 1 / 60;
  for (let i = 0; i < seconds / dt; i++) {
    onFrame(r, i * dt, dt);
    cloth.update(dt);
    r.after?.(cloth, i * dt);
  }
  return { ...r, cloth };
}

test("a sleeve hem hangs still at rest and swings within its cone", () => {
  const state = { p: { x: 0, y: -.37, z: 0 }, q: { x: 0, y: -.37, z: 0 } };
  const pivot = { origin: { x: 0, y: 0, z: 0 }, rest: { x: 0, y: -1, z: 0 }, length: .37, h: 1 / 120 };
  for (let i = 0; i < 240; i++) stepHem(state, pivot);
  assert.ok(Math.abs(state.p.y + .37) < 1e-6 && Math.abs(state.p.x) < 1e-9, "hangs straight down at rest");
  // A raised arm: the rest direction points forward and the hem droops toward the ground,
  // but no further than the cone allows.
  const raised = { ...pivot, rest: { x: 0, y: 0, z: 1 } };
  state.p = { x: 0, y: 0, z: .37 }; state.q = { ...state.p };
  for (let i = 0; i < 600; i++) stepHem(state, raised);
  const droop = Math.atan2(-state.p.y, state.p.z);
  assert.ok(droop > .2 && droop <= SLEEVE.cone + 1e-6, `droops ${droop.toFixed(3)} rad toward the ground`);
  assert.ok(Math.abs(Math.hypot(state.p.x, state.p.y, state.p.z) - .37) < 1e-9, "keeps its length");
});

test("sleeves trail a sprint, swing on a stop and settle", () => {
  let speed = 0, trail = 0, settled = Infinity;
  run(5, (r, t, dt) => {
    speed = t < 1 ? 0 : t < 3 ? 7 : 0;
    r.player.position.z += speed * dt;
    r.after = (cloth, time) => {
      const swings = cloth.sleeves.swings();
      if (time > 2 && time < 3) trail = Math.max(trail, Math.min(...swings));
      if (time > 4.8) settled = Math.min(settled, Math.max(...swings));
    };
  });
  assert.ok(trail > .1, `sleeves stream behind a sprint (${trail.toFixed(3)} rad)`);
  assert.ok(trail <= SLEEVE.cone + 1e-6, "within the cone");
  assert.ok(settled < .03, `sleeves settle when standing (${settled.toFixed(3)} rad)`);
});

test("hair and sash stay outside the body and the hair stays under the kasa", () => {
  let worstHair = 0, worstSash = 0, worstKasa = -Infinity, heading = 0, vy = 0;
  const local = new T.Vector3();
  run(7, (r, t, dt) => {
    // Stand, sprint with lean, turn hard with bank, then leap and fall.
    const speed = t < 1 ? 0 : 7;
    const yawRate = t > 3 && t < 5 ? 2.5 * Math.sin(t * 1.3) : 0;
    heading += yawRate * dt;
    r.player.rotation.y = heading;
    r.player.position.x += Math.sin(heading) * speed * dt;
    r.player.position.z += Math.cos(heading) * speed * dt;
    if (t > 5 && t < 5.05) vy = 6;
    vy -= 9.81 * dt;
    r.player.position.y = Math.max(0, r.player.position.y + vy * dt);
    if (r.player.position.y === 0) vy = 0;
    r.chest.rotation.x = speed ? .3 : 0;
    r.visual.rotation.z = T.MathUtils.clamp(-Math.atan(speed * yawRate / 9.81), -.26, .26);
    r.after = (cloth, time) => {
      if (time < .5) return;
      worstHair = Math.max(worstHair, deepest(cloth.hair.particles().slice(1), r.chest, r.pelvis));
      worstSash = Math.max(worstSash, deepest(cloth.sash.particles(), r.chest, r.pelvis));
      const inverse = r.head.matrixWorld.clone().invert();
      for (const p of cloth.hair.particles()) {
        local.copy(p).applyMatrix4(inverse);
        const ceiling = kasaUnderside(Math.hypot(local.x, local.z - .004));
        if (ceiling !== null) worstKasa = Math.max(worstKasa, local.y - ceiling);
      }
    };
  });
  assert.ok(worstHair < .01, `a hair particle sank ${(worstHair * 100).toFixed(1)} cm into the head or body`);
  assert.ok(worstSash < .01, `a sash particle sank ${(worstSash * 100).toFixed(1)} cm into the body`);
  assert.ok(worstKasa < .001, `hair rose ${(worstKasa * 100).toFixed(1)} cm into the kasa`);
});

test("the long hair falls down the back from the crown knot", () => {
  const { cloth, head } = run(3, () => {});
  const tips = cloth.hair.tips();
  const local = new T.Vector3();
  const inverse = head.matrixWorld.clone().invert();
  for (const tip of tips) {
    local.copy(tip).applyMatrix4(inverse);
    assert.ok(local.z < -.08, "the tail hangs behind the head");
    assert.ok(local.y < -.25, `the tail reaches below the collar (${local.y.toFixed(3)} m)`);
    assert.ok(Number.isFinite(tip.x + tip.y + tip.z));
  }
});

test("cloth without its anchors stays hidden (pilgrim fallback)", () => {
  const scene = new T.Scene(), player = new T.Group();
  scene.add(player);
  const cloth = createRoninCloth(T, scene, player);
  cloth.update(1 / 60);
  for (const name of ["RoninScarfTails", "RoninHairTail", "RoninSashTails"])
    assert.equal(scene.getObjectByName(name).visible, false, name);
  assert.deepEqual(cloth.sleeves.hems(), [null, null]);
});
