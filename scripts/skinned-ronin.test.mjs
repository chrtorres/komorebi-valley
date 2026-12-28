import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { connectWarrior } from "../src/warrior-motion.js";
import { IDLE_WALK } from "../src/ronin-animation.js";
import { createRoninClips } from "../src/ronin-clips.js";
import { createRoninCloth } from "../src/ronin-cloth.js";

// Node has no image decoder. Let the real loader bind meshes, morphs, skin,
// materials and all animation samplers while skipping bitmap decoding only.
globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({width: 1, height: 1, close() {}});
const bytes = await readFile(new URL("../src/assets/warrior.glb", import.meta.url));
const glb = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

async function rig() {
  const {scene} = await new GLTFLoader().parseAsync(glb, "");
  const animations = createRoninClips(scene);
  const world = new T.Scene(), player = new T.Group();
  world.add(player);
  player.add(scene);
  const animate = connectWarrior(scene, animations);
  return {scene, world, player, animate, animations, get: name => scene.getObjectByName(name)};
}

// Pose continuity (no pops). Method: step the clip-driven rig through every state
// change at a fixed rate and measure each skin bone's rotation step relative to its
// anatomical parent. Clip, blend and transition steps stay under the display rate cap
// (14 rad/s, the fastest a displayed joint may turn). Where the accepted procedural v008
// solver owns the pose (the whole run state, kept by rule, and the planted legs whenever
// grounded), a twin rig driven by that solver alone on identical input sets the reference:
// no bone's step may exceed max(14 rad/s, its v008 step) by 0.02 rad or more.
// The display rate cap also smooths a hard cut into a fast swing, so the bone bound alone
// cannot tell a crossfade from a cut. The blend itself is therefore bounded too, by a number
// independent of the tuned CROSSFADE: no clip's effective weight may change faster than a
// MIN_BLEND-second fade allows (dt / MIN_BLEND per step). 0.1 s is the shortest blend that
// still reads as a blend (game crossfades run 0.1-0.3 s); at 20 Hz a step may move a weight
// by at most 0.5, so a cut (1.0 in one step) or a near-instant crossfade fails.
const MIN_BLEND = .1;
const bonesOf = scene => {
  const bones = [];
  scene.traverse(node => { if (node.isBone && !/^(hair_|tie_)/.test(node.name)) bones.push(node); });
  return bones;
};
function stepper(scene) {
  const last = new Map(), reference = new T.Quaternion(), q = new T.Quaternion();
  return bone => {
    // Relative to its anatomical parent, across the gameplay control.
    bone.parent.parent.getWorldQuaternion(reference).invert();
    bone.getWorldQuaternion(q).premultiply(reference).normalize();
    const angle = last.has(bone) ? q.angleTo(last.get(bone)) : 0;
    last.set(bone, q.clone());
    return angle;
  };
}
const DISPLAY_RATE = 14;
// What each clip contributes: an action the mixer no longer schedules contributes nothing
// (its reported weight is stale once stopped).
const blendWeights = animate => Object.fromEntries(Object.entries(animate.clipWeights())
  .map(([name, {weight, scheduled}]) => [name, scheduled ? weight : 0]));

async function blendRun(hz) {
  const {scene, player, animate, animations, get} = await rig();
  const twin = await rig();
  const procedural = connectWarrior(twin.scene, []);
  const bones = bonesOf(scene), twinBones = bonesOf(twin.scene);
  const step = stepper(scene), twinStep = stepper(twin.scene);
  const dt = 1 / hz, limit = DISPLAY_RATE * dt, trace = [];
  const peaks = {};
  let worstExcess = -Infinity, excessAt, maxGripStep = 0, gripPeakTime, lastGrip, lastState;
  let weightStep = 0, weightAt, lastWeights;
  for (let i = 0; i < 7 * hz; i++) {
    const s = i / hz;
    const speed = s < .75 ? 0 : s < 1.75 ? 1.33 : s < 2.25 ? 1.33 + (s - 1.75) * 6 :
      s < 3.5 ? 4.3 : s < 4 ? (4 - s) * 8.6 : 0;
    const grounded = !(s >= 2.5 && s < 3.5 || s >= 4.5 && s < 5.5);
    const vertical = grounded ? 0 : s < 3 || s >= 4.5 && s < 5 ? 2 : -2;
    const input = {dt, distance: speed * dt, grounded, vertical, forward: 1,
      leap: s >= 2.5 && s < 3.5, landed: s === 3.5 || s === 5.5};
    player.position.z += speed * dt;
    twin.player.position.z += speed * dt;
    const prior = lastState;
    const state = animate({...input});
    procedural({...input});
    if (lastState !== state) trace.push(state);
    lastState = state;
    const weights = blendWeights(animate);
    // Clip-to-clip changes only: entering a clip from the procedural run is smoothed by the
    // layer mix instead (see connectSkinnedRonin), and the first frame has nothing to blend.
    const clipToClip = lastWeights && prior !== undefined && prior !== "run" && state !== "run";
    if (clipToClip) for (const [name, w] of Object.entries(weights)) {
      const change = Math.abs(w - lastWeights[name]);
      if (change > weightStep) { weightStep = change; weightAt = {clip: name, at: s, state}; }
    }
    lastWeights = weights;
    scene.updateWorldMatrix(true, true);
    twin.scene.updateWorldMatrix(true, true);
    bones.forEach((bone, k) => {
      const angle = step(bone), reference = twinStep(twinBones[k]);
      const v008 = state === "run" || grounded && /^(root|hips|thigh|shin|foot|toe)/.test(bone.name);
      const allowed = v008 ? Math.max(limit, reference) : limit;
      const peak = peaks[state] ??= {radians: 0};
      if (angle > peak.radians) Object.assign(peak, {radians: angle, bone: bone.name, at: s,
        ...(v008 && {v008: reference})});
      if (angle - allowed > worstExcess) { worstExcess = angle - allowed; excessAt = {state, bone: bone.name, at: s, angle, allowed}; }
    });
    const grip = get("RightGrip").getWorldPosition(new T.Vector3()).sub(player.position);
    if (lastGrip && lastGrip.distanceTo(grip) > maxGripStep) {
      maxGripStep = lastGrip.distanceTo(grip);
      gripPeakTime = s;
    }
    lastGrip = grip;
  }
  return {hz, limit, animations, bones, twinBones, trace, peaks, worstExcess, excessAt, maxGripStep, gripPeakTime,
    weightStep, weightAt, weightLimit: dt / MIN_BLEND + 1e-6};
}

for (const hz of [20, 60]) {
  test(`skin bones blend through traversal, flight, contact and recovery at ${hz} Hz`, async t => {
    const run = await blendRun(hz);
    const {animations, bones, twinBones, trace, worstExcess, excessAt, maxGripStep, weightStep, weightLimit} = run;
    assert.deepEqual(animations.map(a => a.name).sort(),
      ["Idle", "Landing", "Running jump", "Standing jump", "Walk"]);
    assert.equal(bones.length, 22);
    assert.deepEqual(bones.map(b => b.name), twinBones.map(b => b.name));
    t.diagnostic(JSON.stringify({...run, animations: undefined, bones: undefined, twinBones: undefined}));
    assert.deepEqual(trace, ["idle", "walk", "run", "jump", "air", "land", "walk", "idle", "jump", "air", "land", "idle"]);
    assert(worstExcess < .02, `joint step above its bound: ${JSON.stringify(excessAt)}`);
    assert(weightStep <= weightLimit, `clip weight jumped ${weightStep} in one step: ${JSON.stringify(run.weightAt)}`);
    assert(maxGripStep < 6 / hz, "sword grip moves continuously");
  });

  test(`both planted soles travel less than 5 cm per stride at ${hz} Hz`, async t => {
    const {player, animate, get} = await rig();
    const dt = 1 / hz, scale = get("ValleyWarrior").scale.x;
    const results = [];
    for (const speed of [1.33, 3.5, 5.2, 7]) {
      const anchors = [null, null], contacts = [0, 0], paired = [0, 0];
      const feet = ["LeftFoot", "RightFoot"].map(get);
      let worst = 0;
      for (let frame = 0; frame < 6 * hz; frame++) {
        player.position.z += speed * dt;
        animate({dt, distance: speed * dt, forward: 1, grounded: true, vertical: 0});
        if (frame < hz) continue;
        feet.forEach((foot, side) => {
          const heel = foot.localToWorld(new T.Vector3(0, -.07, -.07));
          const toe = foot.localToWorld(new T.Vector3(0, -.07, .15));
          const low = heel.y < toe.y ? heel : toe;
          if (low.y > .001) { anchors[side] = null; return; }
          // Express heel and toe about one sole origin to retain a single anchor
          // from touchdown through toe-off, including rollover.
          low.z -= (low === heel ? -.07 : .15) * scale;
          if (!anchors[side]) { anchors[side] = low; contacts[side]++; }
          else {
            worst = Math.max(worst, low.distanceTo(anchors[side]));
            paired[side]++;
          }
        });
      }
      results.push({speed, contacts, paired, worst});
      assert(contacts.every(n => n >= 5) && paired.every(n => n >= 8), "both feet sustain repeated contact");
      assert(worst < .05, `whole contact excursion at ${speed} m/s = ${worst} m`);
    }
    t.diagnostic(JSON.stringify(results));
  });
}

test("hard cuts instead of crossfades break the 20 Hz continuity bound", async () => {
  // Replace every crossfade with a cut: the incoming clip at full weight, the outgoing stopped.
  const {fadeIn, fadeOut} = T.AnimationAction.prototype;
  T.AnimationAction.prototype.fadeIn = function () { return this; };
  T.AnimationAction.prototype.fadeOut = function () { this.stop(); return this; };
  try {
    const run = await blendRun(20);
    assert(run.weightStep > run.weightLimit, `a hard cut stayed within the bound: ${run.weightStep}`);
  } finally {
    Object.assign(T.AnimationAction.prototype, {fadeIn, fadeOut});
  }
});

test("idle/walk hysteresis: a speed hovering at 0.12 m/s never restarts the walk clip", async () => {
  const {player, animate} = await rig();
  const dt = 1 / 60, drive = speed => { player.position.z += speed * dt; return animate({dt, distance: speed * dt, forward: 1, grounded: true, vertical: 0}); };
  for (let i = 0; i < 60; i++) drive(1.33);
  assert.equal(drive(1.33), "walk");
  const states = new Set();
  let restarts = 0, weight = blendWeights(animate)["Walk"];
  for (let i = 0; i < 240; i++) {
    const state = drive(i % 2 ? .11 : .13);
    states.add(state);
    const w = blendWeights(animate)["Walk"];
    if (w > weight + 1e-9) restarts += 1; // a restarted walk fades back in from zero
    weight = w;
  }
  assert.deepEqual([...states], ["walk"], "hovering at the threshold keeps walking");
  assert.equal(restarts, 0);
  // From rest the same hover stays idle; a clear walk and a clear stop still switch.
  for (let i = 0; i < 60; i++) drive(0);
  const fromRest = new Set();
  for (let i = 0; i < 120; i++) fromRest.add(drive(i % 2 ? .11 : .13));
  assert.deepEqual([...fromRest], ["idle"]);
  assert.equal(drive(IDLE_WALK.enter + .02), "walk");
  assert.equal(drive(IDLE_WALK.exit - .02), "idle");
});

for (const hz of [20, 60]) {
  test(`planted soles hold through the landing stride at ${hz} Hz`, async t => {
    // Run, jump, land and run on: measure every sole contact that starts after touchdown
    // through the first full stride, the stride a landing clip and the stride solver share.
    const {player, animate, get} = await rig();
    const dt = 1 / hz, scale = get("ValleyWarrior").scale.x, speed = 3.5;
    const feet = ["LeftFoot", "RightFoot"].map(get), anchors = [null, null], contacts = [0, 0];
    let worst = 0, touchdown = null;
    for (let frame = 0; frame < 5 * hz; frame++) {
      const s = frame / hz, grounded = !(s >= 1.5 && s < 2);
      const landed = touchdown === null && grounded && s >= 2;
      if (landed) touchdown = s;
      player.position.z += speed * dt;
      animate({dt, distance: speed * dt, forward: 1, grounded, vertical: grounded ? 0 : s < 1.75 ? 2 : -2, leap: !grounded, landed});
      if (landed) anchors.fill(null);
      if (touchdown === null || !grounded || s > touchdown + .9) continue;
      feet.forEach((foot, side) => {
        const heel = foot.localToWorld(new T.Vector3(0, -.07, -.07));
        const toe = foot.localToWorld(new T.Vector3(0, -.07, .15));
        const low = heel.y < toe.y ? heel : toe;
        if (low.y > .001) { anchors[side] = null; return; }
        low.z -= (low === heel ? -.07 : .15) * scale;
        if (!anchors[side]) { anchors[side] = low; contacts[side]++; }
        else worst = Math.max(worst, low.distanceTo(anchors[side]));
      });
    }
    t.diagnostic(JSON.stringify({hz, touchdown, contacts, worst}));
    assert(contacts[0] + contacts[1] >= 2, "the landing stride plants both feet");
    assert(worst < .05, `landing-stride sole excursion ${worst} m`);
  });
}

test("the skin, gameplay grip, blink and simulated outfit follow the mounted rig", async () => {
  const {scene, player, world, animate, get} = await rig();
  const cloth = createRoninCloth(T, world, player);
  let blink = 0, moving = 0;
  const grip = get("RightGrip"), sword = new T.Group();
  grip.add(sword);
  let skin;
  scene.traverse(o => { if (o.isSkinnedMesh) skin = o; });
  assert(skin.skeleton.bones.includes(get("forearmL")));
  const head = get("head"), hair = get("hair_1_2");
  const hairBind = hair.quaternion.clone(), headBind = head.getWorldQuaternion(new T.Quaternion());
  const stations = ["RoninTatter0", "RoninTatter1", "RoninTatter2", "RoninTatter3", "RoninTatter4", "RoninTatter5",
    "RoninHimo", "RoninSageo", "RoninKasaCord", "RoninCrownTie"];
  const prior = new Map();
  for (let i = 0; i < 200; i++) {
    const speed = i < 80 ? 1.33 : 0;
    player.position.z += speed / 60;
    animate({dt: 1 / 60, distance: speed / 60, grounded: true, vertical: 0, forward: 1});
    cloth.update(1 / 60, speed);
    const face = get("WarriorFace");
    blink = Math.max(blink, face.morphTargetInfluences[face.morphTargetDictionary.Blink]);
    moving = Math.max(moving, headBind.angleTo(head.getWorldQuaternion(new T.Quaternion())));
    if (i === 30 || i === 60) {
      for (const name of stations) {
        const group = world.getObjectByName(name);
        assert(group.visible);
        const mesh = group.children[0], positions = mesh.geometry.attributes.position;
        assert.equal(mesh.material.vertexColors, false);
        const tip = new T.Vector3().fromBufferAttribute(positions, positions.count - 2).sub(player.position);
        if (prior.has(name)) assert(tip.distanceTo(prior.get(name)) > .0005, name);
        prior.set(name, tip);
      }
    }
  }
  assert(blink > .9 && moving > .02);
  assert(hairBind.angleTo(hair.quaternion) > .01);
  assert(sword.getWorldPosition(new T.Vector3()).distanceTo(grip.getWorldPosition(new T.Vector3())) < 1e-6);
  get("RoninKasa").visible = false;
  cloth.update(1 / 60);
  assert.equal(world.getObjectByName("RoninKasaCord").visible, false);
  get("RoninKasa").visible = true;
  cloth.update(1 / 60);
  assert.equal(world.getObjectByName("RoninKasaCord").visible, true);
});
