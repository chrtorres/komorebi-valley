import test from "node:test";
import assert from "node:assert/strict";
import * as T from "three";
import { boltEnvelope, createBoltMesh, createLightningField, forkPath, seededRandom, strikePoint } from "../src/storm-lightning.js";

test("forkPath is deterministic per seed, bounded, and branches within limits", () => {
  const a = forkPath(seededRandom(11), [0, 80, 0], [0, 0, 0], { branches: 5, subBranches: 1 });
  const b = forkPath(seededRandom(11), [0, 80, 0], [0, 0, 0], { branches: 5, subBranches: 1 });
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, forkPath(seededRandom(12), [0, 80, 0], [0, 0, 0], { branches: 5, subBranches: 1 }));
  assert.equal(a[0].level, 0);
  assert.equal(a[0].points.length, 65);
  assert.deepEqual(a[0].points[0], [0, 80, 0]);
  assert.deepEqual(a[0].points.at(-1), [0, 0, 0]);
  const branches = a.filter((p) => p.level > 0);
  assert.ok(branches.filter((p) => p.level === 1).length === 5);
  assert.ok(branches.length <= 10);
  for (const { points } of a) for (const [x, y, z] of points) {
    assert.ok(Math.hypot(x, z) < 60, `${x},${z}`);
    assert.ok(y > -40 && y < 120);
  }
});

test("strike points stay on the 15–70 m annulus and cover every direction", () => {
  const rng = seededRandom(5), quadrants = new Set();
  for (let i = 0; i < 400; i++) {
    const p = strikePoint(rng, 10, -4);
    const d = Math.hypot(p.x - 10, p.z + 4);
    assert.ok(d >= 15 - 1e-9 && d <= 70 + 1e-9);
    assert.ok(Math.abs(d - p.distance) < 1e-9);
    quadrants.add(`${Math.sign(p.x - 10)}${Math.sign(p.z + 4)}`);
  }
  assert.equal(quadrants.size, 4);
});

test("bolt envelope re-strikes and fades", () => {
  assert.equal(boltEnvelope(-1), 0);
  assert.ok(boltEnvelope(0) > 0.99);
  assert.ok(boltEnvelope(0.09) > boltEnvelope(0.08), "second return stroke");
  assert.ok(boltEnvelope(0.75) < 0.02);
});

test("bolt mesh rewrites a fixed buffer, keeps the main channel and drops overflow branches", () => {
  const bolt = createBoltMesh(T, 90);
  const buffer = bolt.mesh.geometry.attributes.position.array;
  const big = forkPath(seededRandom(2), [0, 50, 0], [0, 0, 0], { depth: 6, branches: 4 });
  assert.ok(big.reduce((n, p) => n + p.points.length, 0) > 90, "fixture overflows capacity");
  const result = bolt.write(big);
  assert.ok(result.vertices >= 65 * 2 && result.vertices <= 180, String(result.vertices));
  assert.equal(bolt.mesh.geometry.attributes.position.array, buffer);
  assert.equal(bolt.mesh.geometry.drawRange.count, result.indices);
  const index = bolt.mesh.geometry.index.array.subarray(0, result.indices);
  assert.ok(Math.max(...index) < result.vertices, "indices stay inside written vertices");
  // The main channel is one unbroken strip: 64 segments of two triangles.
  assert.ok(result.indices >= 64 * 6);
  const again = bolt.write(forkPath(seededRandom(3), [0, 20, 0], [0, 0, 0], { depth: 3, branches: 0 }));
  assert.equal(again.vertices, 18);
  assert.equal(bolt.mesh.geometry.drawRange.count, 8 * 6);
  assert.equal(bolt.mesh.geometry.attributes.position.array, buffer);
  assert.equal(bolt.mesh.material.toneMapped, false);
  bolt.dispose();
});

test("lightning field pools six bolts, lands strikes on the ground and reports proximity flash", () => {
  const scene = new T.Scene();
  const field = createLightningField(T, scene, { rng: seededRandom(9), ground: (x, z) => 2 + x * 0.01 });
  assert.equal(field.bolts.length, 6);
  for (let i = 0; i < 9; i++) {
    const hit = field.strike(0, 0);
    assert.ok(hit.distance >= 15 && hit.distance <= 70);
    assert.ok(Math.abs(hit.y - (2 + hit.x * 0.01)) < 1e-9);
  }
  assert.equal(field.group.children.length, 6);
  const first = field.update(0.01);
  assert.ok(first.level > 0 && first.strike);
  let level = first.level;
  for (let i = 0; i < 80; i++) level = field.update(0.02).level;
  assert.equal(level, 0);
  assert.ok(field.bolts.every((b) => !b.mesh.visible));
  field.dispose();
});
