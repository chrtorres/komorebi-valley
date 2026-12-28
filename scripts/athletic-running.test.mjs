import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { Group, MathUtils, Vector3 } from "three";
import { connectWarrior } from "../src/warrior-motion.js";

const asset = readFileSync(new URL("../src/assets/warrior.glb", import.meta.url));
const gltf = JSON.parse(asset.toString("utf8", 20, 20 + asset.readUInt32LE(12)));
const dt = 1 / 240;
const sides = ["Left", "Right"];

// Evaluate the shipped hierarchy and bind transforms with no renderer or texture downloads.
function measureRun(speed) {
  const body = new Group();
  const scene = new Group();
  body.add(scene);
  const nodes = gltf.nodes.map(({ name, translation, rotation, scale }) => {
    const node = new Group();
    node.name = name ?? "";
    if (translation) node.position.fromArray(translation);
    if (rotation) node.quaternion.fromArray(rotation);
    if (scale) node.scale.fromArray(scale);
    return node;
  });
  gltf.nodes.forEach(({ children = [] }, index) => {
    for (const child of children) nodes[index].add(nodes[child]);
  });
  scene.add(...gltf.scenes[gltf.scene].nodes.map(i => nodes[i]));
  const animate = connectWarrior(scene);
  const joint = name => scene.getObjectByName(name);
  const scale = joint("ValleyWarrior").scale.x;
  const boots = sides.map(side => joint(side + "Foot"));
  const arms = sides.map(side => joint(side + "Arm"));
  const elbows = sides.map(side => joint(side + "Forearm"));
  const chest = joint("WarriorChest");
  const pelvis = joint("WarriorPelvis");
  const frames = 12 / dt;
  const contacts = [], stepSides = [];
  const episodes = [null, null];
  let flight = 0, doubleSupport = 0, floor = Infinity, drift = 0;
  let armSamples = 0, opposed = 0, chestPitch = 0, elbowFlexion = 0;
  let hipsMin = Infinity, hipsMax = -Infinity;
  for (let frame = -1 / dt; frame < frames; frame++) {
    body.position.z += speed * dt;
    animate({ dt, distance: speed * dt, forward: 1, grounded: true, vertical: 0 });
    if (frame < 0) continue;
    let planted = 0;
    for (const [i, boot] of boots.entries()) {
      const heel = boot.localToWorld(new Vector3(0, -.07, -.07));
      const toe = boot.localToWorld(new Vector3(0, -.07, .15));
      const low = heel.y <= toe.y ? heel : toe;
      assert(low.toArray().every(Number.isFinite), "boot position stays finite");
      floor = Math.min(floor, low.y);
      if (low.y <= .00001) {
        planted++;
        const anchor = low.clone();
        anchor.y = 0;
        // Compare the same sole origin as support rolls from heel to toe.
        anchor.z -= (low === heel ? -.07 : .15) * scale;
        if (!episodes[i]) {
          episodes[i] = { frame, anchor };
          stepSides.push({ side: i, frame });
        }
        drift = Math.max(drift, episodes[i].anchor.distanceTo(anchor));
      } else if (episodes[i]) {
        if (episodes[i].frame > 0) contacts.push((frame - episodes[i].frame) * dt);
        episodes[i] = null;
      }
    }
    flight += Number(planted === 0);
    doubleSupport += Number(planted === 2);
    const lead = boots[0].getWorldPosition(new Vector3()).z - boots[1].getWorldPosition(new Vector3()).z;
    if (Math.abs(lead) > .15) {
      armSamples++;
      opposed += Number(lead * (arms[0].rotation.x - arms[1].rotation.x) > 0);
    }
    chestPitch += chest.rotation.x;
    elbowFlexion -= (elbows[0].rotation.x + elbows[1].rotation.x) / 2;
    hipsMin = Math.min(hipsMin, pelvis.position.y * scale);
    hipsMax = Math.max(hipsMax, pelvis.position.y * scale);
  }
  return {
    speed, cadence: (stepSides.length - 1) / (2 * (stepSides.at(-1)?.frame - stepSides[0]?.frame) * dt),
    contact: contacts.reduce((sum, value) => sum + value, 0) / contacts.length,
    floor, drift, flight: flight / frames, doubleSupport: doubleSupport / frames,
    alternates: stepSides.length > 10 && stepSides.every(({ side }, i) => i === 0 || side !== stepSides[i - 1].side),
    opposed: opposed / armSamples, lean: MathUtils.radToDeg(chestPitch / frames),
    elbow: MathUtils.radToDeg(elbowFlexion / frames), hipTravel: hipsMax - hipsMin,
  };
}

test("the shipped Ronin meets the athletic running acceptance target", t => {
  // Steady overground trial means from Dorn, Schache & Pandy (2012), Table 2.
  const references = [[3.5, 1.31, .243], [5.2, 1.47, .188], [7, 1.75, .145]];
  const accuracy = (observed, target) => Math.min(observed, target) / Math.max(observed, target);
  const results = references.map(([speed, cadence, contact]) => {
    const result = measureRun(speed);
    return {
      ...result,
      cadenceScore: accuracy(result.cadence, cadence),
      stanceScore: accuracy(result.contact, contact),
      support: result.alternates && result.flight > 0 && result.doubleSupport === 0,
      planting: result.drift <= .05,
      coordination: result.opposed >= .8 && result.lean >= 5 && result.lean <= 22 &&
        result.elbow >= 35 && result.elbow <= 85 && result.hipTravel <= .14,
    };
  });
  const score = results.reduce((sum, run) => sum + 35 * run.cadenceScore + 35 * run.stanceScore +
    10 * (Number(run.support) + Number(run.planting) + Number(run.coordination)), 0) / results.length;
  t.diagnostic(JSON.stringify({ score, results }));
  assert(results.every(run => Object.values(run).filter(value => typeof value === "number").every(Number.isFinite)),
    "all scores and observations stay finite");
  assert(results.every(run => run.floor >= -.002 && run.planting && run.support),
    "running must leave the floor between alternating planted contacts without breaching floor or drift limits");
  assert(score >= 95, `athletic running timing and form scored ${score.toFixed(2)}%`);
});
