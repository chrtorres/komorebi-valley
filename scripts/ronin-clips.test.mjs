import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import * as T from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { createRoninClips } from "../src/ronin-clips.js";
import { connectWarrior } from "../src/warrior-motion.js";

globalThis.self = globalThis;
globalThis.createImageBitmap = async () => ({ width: 1, height: 1, close() {} });
const bytes = await readFile(new URL("../src/assets/warrior.glb", import.meta.url));
const load = () => new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "");

async function rig() {
  const { scene } = await load(), player = new T.Group();
  player.add(scene);
  const clips = createRoninClips(scene);
  return { scene, player, clips, animate: connectWarrior(scene, clips), get: name => scene.getObjectByName(name) };
}

test("the shipped character file carries no animation or reference-clip data", async () => {
  const json = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString());
  assert.equal(json.animations, undefined);
  assert.doesNotMatch(JSON.stringify(json), /mocap/i);
  // Every accessor belongs to a mesh or the skin, so no orphaned motion samples remain.
  const used = new Set(json.skins.map(s => s.inverseBindMatrices));
  for (const m of json.meshes) for (const p of m.primitives) {
    for (const set of [p.attributes, ...(p.targets ?? [])]) Object.values(set).forEach(a => used.add(a));
    used.add(p.indices);
  }
  assert.equal(json.accessors.filter((_, i) => !used.has(i)).length, 0);
});

test("clips drive all 22 bones with finite, unit rotations, and loops close", async () => {
  const { clips } = await rig();
  assert.equal(clips.length, 5);
  for (const clip of clips) {
    assert.equal(clip.tracks.length, 44);
    assert(clip.validate());
    for (const track of clip.tracks) {
      const size = track.getValueSize(), v = track.values;
      assert(v.every(Number.isFinite), track.name);
      if (size === 4) for (let i = 0; i < v.length; i += 4) assert(Math.abs(Math.hypot(...v.slice(i, i + 4)) - 1) < 1e-5);
      if (clip.userData.loop) {
        for (let k = 0; k < size; k++)
          assert(Math.abs(v[k] - v[v.length - size + k]) < 1e-5, `${clip.name} ${track.name} closes`);
        // The last key repeats the first, so an open loop shows as a jump in the final step.
        const steps = [];
        for (let i = size; i < v.length; i += size) steps.push(Math.hypot(...v.slice(i, i + size).map((x, k) => x - v[i - size + k])));
        const seam = steps.pop();
        assert(seam <= Math.max(...steps) * 1.5 + 1e-5, `${clip.name} ${track.name} jumps ${seam} at the loop seam`);
      }
    }
  }
});

test("walking arms oppose the legs at every walking speed", async () => {
  for (const speed of [.8, 1.33, 2]) {
    const { animate, get, player } = await rig();
    const pairs = [["LeftArm", "LeftLeg"], ["RightArm", "RightLeg"]].map(p => p.map(get));
    const samples = pairs.map(() => []);
    for (let i = 0; i < 360; i++) {
      player.position.z += speed / 60;
      assert.equal(animate({ dt: 1 / 60, distance: speed / 60, forward: 1, grounded: true, vertical: 0 }), "walk");
      if (i >= 120) pairs.forEach(([arm, leg], k) => samples[k].push([arm.rotation.x, leg.rotation.x]));
    }
    for (const s of samples) {
      const mean = k => s.reduce((a, v) => a + v[k], 0) / s.length, a = mean(0), l = mean(1);
      const dot = (i, j) => s.reduce((t, v) => t + (v[i] - (i ? l : a)) * (v[j] - (j ? l : a)), 0);
      const r = dot(0, 1) / Math.sqrt(dot(0, 0) * dot(1, 1));
      assert(r < -.6, `arm and leg correlation ${r.toFixed(2)} at ${speed} m/s`);
      const range = Math.max(...s.map(v => v[0])) - Math.min(...s.map(v => v[0]));
      assert(range > .3 && range < .9, `arm swing ${range.toFixed(2)} rad`);
    }
  }
});

test("a running jump drives the right knee, trails the left leg and keeps joints in human range", async () => {
  const { animate, get } = await rig();
  const step = m => animate({ dt: 1 / 60, distance: 5 / 60, forward: 1, grounded: true, vertical: 0, ...m });
  for (let i = 0; i < 90; i++) step({});
  let split = 0;
  for (let i = 0; i < 40; i++) {
    step({ grounded: false, leap: true, vertical: 3.3 - 9.81 * i / 60 });
    split = Math.max(split, get("LeftLeg").rotation.x - get("RightLeg").rotation.x);
    for (const side of ["Left", "Right"]) {
      assert(get(side + "Shin").rotation.x > -.05 && get(side + "Shin").rotation.x < 2.4, "knees only bend back");
      assert(get(side + "Forearm").rotation.x < .15, "elbows only bend forward");
    }
  }
  assert(split > 1, `legs split ${split.toFixed(2)} rad`);
});

test("knees and elbows never bend backwards while standing, walking, jumping or landing", async () => {
  const { animate, get } = await rig(), seen = new Set();
  const step = m => {
    seen.add(animate({ dt: 1 / 60, distance: 0, forward: 1, grounded: true, vertical: 0, ...m }));
    for (const side of ["Left", "Right"]) {
      const knee = get(side + "Shin").rotation.x, elbow = get(side + "Forearm").rotation.x;
      assert(knee > -.02, `${side} knee ${knee.toFixed(2)} in ${[...seen].at(-1)}`);
      assert(elbow < .02, `${side} elbow ${elbow.toFixed(2)} in ${[...seen].at(-1)}`);
    }
  };
  for (let i = 0; i < 500; i++) step({});
  for (let i = 0; i < 180; i++) step({ distance: 1.33 / 60 });
  for (let i = 0; i < 60; i++) step({});
  for (let i = 0; i < 40; i++) step({ grounded: false, vertical: 3.3 - 9.81 * i / 60 });
  for (let i = 0; i < 60; i++) step({ landed: i === 0 });
  assert.deepEqual([...seen].sort(), ["air", "idle", "jump", "land", "walk"]);
  // The written poses themselves, before blending and turn limits can soften a mistake.
  const { clips } = await rig(), bend = new T.Quaternion(), rest = new T.Quaternion();
  const { scene } = await load();
  for (const clip of clips) for (const [name, sign] of [["forearmL", -1], ["forearmR", -1], ["shinL", 1], ["shinR", 1]]) {
    if (sign === 1 && !/jump/.test(clip.name)) continue; // the gait solver owns grounded legs
    const track = clip.tracks.find(t => t.name === `${name}.quaternion`), bone = scene.getObjectByName(name);
    // The bone sits still under its control, so its turn is the control's turn seen from the bone.
    const toBone = bone.quaternion, parentBone = bone.parent.parent.children.find(c => c.isBone).quaternion;
    rest.copy(bone.parent.quaternion).invert();
    for (let i = 0; i < track.values.length; i += 4) {
      bend.fromArray(track.values, i).premultiply(parentBone).multiply(toBone.clone().invert()).premultiply(rest);
      const angle = 2 * Math.atan2(bend.x, bend.w);
      assert(Math.sin(angle) * sign > -.02, `${clip.name} ${name} bends the wrong way: ${angle.toFixed(2)}`);
    }
  }
});
