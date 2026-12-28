import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { createSystemRegistry, FIXED_DT, MAX_FIXED_STEPS } from "../src/systems/registry.js";
import { ORDER, VALLEY_FRAME_SEQUENCE } from "../src/systems/order.js";

const ctx = (dt = 1 / 60) => ({ clock: { dt } });
function recorder() {
  const log = [];
  const sys = (name, order, extra = {}) => ({
    name, order,
    init: () => log.push(`init:${name}`),
    load: () => log.push(`load:${name}`),
    frame: () => log.push(`frame:${name}`),
    save: () => { log.push(`save:${name}`); return true; },
    dispose: () => log.push(`dispose:${name}`),
    ...extra,
  });
  return { log, sys };
}

test("frame hooks run by order, not registration order", () => {
  const { log, sys } = recorder();
  const r = createSystemRegistry();
  r.register(sys("render", 300));
  r.register(sys("input", 100));
  r.register(sys("camera", 200));
  r.start(ctx());
  log.length = 0;
  r.frame(ctx());
  assert.deepEqual(log, ["frame:input", "frame:camera", "frame:render"]);
  assert.deepEqual(r.describe().map((s) => s.name), ["input", "camera", "render"]);
});

test("init and load interleave in registration order; dispose reverses it", () => {
  const { log, sys } = recorder();
  const r = createSystemRegistry();
  r.register(sys("a", 300));
  r.register(sys("b", 100));
  r.start(ctx());
  assert.deepEqual(log, ["init:a", "load:a", "init:b", "load:b"]);
  log.length = 0;
  r.dispose(ctx());
  assert.deepEqual(log, ["dispose:b", "dispose:a"]);
  log.length = 0;
  r.frame(ctx());
  assert.deepEqual(log, [], "disposed systems no longer update");
});

test("save runs every system after a failure and reports the failure", () => {
  const { log, sys } = recorder();
  const r = createSystemRegistry();
  r.register(sys("journey", 1));
  r.register(sys("combat", 2, { save: () => { log.push("save:combat"); return false; } }));
  r.register(sys("storm", 3));
  r.start(ctx());
  log.length = 0;
  assert.equal(r.save(ctx()), false);
  assert.deepEqual(log, ["save:journey", "save:combat", "save:storm"]);
  const ok = createSystemRegistry();
  ok.register(sys("only", 1));
  ok.start(ctx());
  assert.equal(ok.save(ctx()), true);
  const forgetful = createSystemRegistry();
  forgetful.register({ name: "x", save: () => undefined });
  forgetful.start(ctx());
  assert.equal(forgetful.save(ctx()), false, "a save hook must return true explicitly");
});

test("a throwing save hook fails the save and the remaining hooks still run", () => {
  const { log, sys } = recorder();
  const r = createSystemRegistry();
  r.register(sys("journey", 1));
  r.register(sys("combat", 2, { save: () => { log.push("save:combat"); throw Error("quota"); } }));
  r.register(sys("storm", 3));
  r.start(ctx());
  log.length = 0;
  let result;
  assert.doesNotThrow(() => { result = r.save(ctx()); });
  assert.equal(result, false, "the hub sees a failed save and shows its storage notice");
  assert.deepEqual(log, ["save:journey", "save:combat", "save:storm"]);
});

test("the Valley samples its first frame time after systems start", async () => {
  // Character init and journey restoration happen in systems.start; sampling `last` before
  // them would put that setup time into the first frame's movement and combat step.
  const hub = await readFile(new URL("../src/valley-next.js", import.meta.url), "utf8");
  const start = hub.indexOf("systems.start(ctx);");
  const sample = hub.search(/\blast\s*=\s*performance\.now\(\)/);
  const loop = hub.indexOf("requestAnimationFrame(frame);\nsetInterval");
  assert.ok(start > 0 && sample > 0 && loop > 0, "hub layout changed; update this test");
  assert.ok(sample > start, "`last` is taken after systems.start(ctx)");
  assert.ok(sample < loop, "`last` is taken before the first frame is scheduled");
});

test("save skips systems that have not started", () => {
  const { log, sys } = recorder();
  const r = createSystemRegistry();
  r.register(sys("early", 1, { init: (c) => { log.push(`nested:${c.registry.save(c)}`); } }));
  r.register(sys("late", 2));
  const c = { ...ctx(), registry: r };
  r.start(c);
  assert.equal(log[0], "nested:true");
  assert.equal(log.filter((x) => x.startsWith("save:")).length, 0, "no hook saved before it started");
});

test("names and frame orders must be unique; updating systems need an order", () => {
  const r = createSystemRegistry();
  r.register({ name: "a", order: 1, frame() {} });
  assert.throws(() => r.register({ name: "a", order: 2, frame() {} }), /already registered/);
  assert.throws(() => r.register({ name: "b", order: 1, frame() {} }), /share order 1/);
  assert.throws(() => r.register({ name: "c", frame() {} }), /numeric order/);
  assert.throws(() => r.register({ name: "d", order: 3, frame: 1 }), /must be a function/);
  r.register({ name: "e", init() {} }); // init-only systems need no order
});

test("fixed steps run at FIXED_DT within the system's slot", () => {
  const log = [];
  const r = createSystemRegistry();
  r.register({ name: "late", order: 300, frame: () => log.push("late") });
  r.register({ name: "sim", order: 200, fixedStep: (_, dt) => log.push(dt), frame: () => log.push("sim") });
  r.register({ name: "early", order: 100, frame: () => log.push("early") });
  r.start(ctx());
  r.frame(ctx(1 / 60));
  assert.deepEqual(log, ["early", FIXED_DT, FIXED_DT, "sim", "late"]);
  log.length = 0;
  r.frame(ctx(FIXED_DT / 2));
  assert.deepEqual(log, ["early", "sim", "late"], "half a tick accumulates");
  log.length = 0;
  r.frame(ctx(FIXED_DT / 2));
  assert.equal(log.filter((x) => x === FIXED_DT).length, 1);
  log.length = 0;
  r.frame(ctx(10));
  assert.equal(log.filter((x) => x === FIXED_DT).length, MAX_FIXED_STEPS, "a long stall is capped");
});

test("a system registered after start initialises immediately and joins the frame", () => {
  const { log, sys } = recorder();
  const r = createSystemRegistry();
  r.register(sys("a", 100));
  r.start(ctx());
  r.register(sys("region", 50));
  assert.deepEqual(log.slice(-2), ["init:region", "load:region"]);
  log.length = 0;
  r.frame(ctx());
  assert.deepEqual(log, ["frame:region", "frame:a"]);
});

test("Valley frame order is the original frame() sequence", () => {
  const slots = Object.entries(ORDER).sort((a, b) => a[1] - b[1]).map(([name]) => name);
  assert.deepEqual(slots, [...VALLEY_FRAME_SEQUENCE]);
  assert.equal(new Set(Object.values(ORDER)).size, Object.keys(ORDER).length);
  assert.equal(slots.at(-1), "presentation", "rendering stays last");
});

test("each Valley system file declares its own name and matching ORDER slot", async () => {
  const dir = new URL("../src/systems/", import.meta.url);
  const declared = [];
  for (const file of await readdir(dir)) {
    const source = await readFile(new URL(file, dir), "utf8");
    const order = source.match(/order:\s*ORDER\.(\w+)/);
    if (!order) continue;
    const name = source.match(/name:\s*"([^"]+)"/)?.[1];
    assert.equal(name, order[1], `${file}: system name must match its ORDER key`);
    declared.push(name);
  }
  assert.deepEqual(declared.sort(), [...VALLEY_FRAME_SEQUENCE].sort());
  const hub = await readFile(new URL("../src/valley-next.js", import.meta.url), "utf8");
  const registered = [...hub.matchAll(/systems\.register\(create(\w+)System\(\)\)/g)].map((m) => m[1]);
  // Registration (= init) order reproduces the pre-registry construction order.
  assert.deepEqual(registered, [
    "Character", "Journey", "Player", "Sound", "Presentation", "Combat", "Storm",
    "Camera", "Polish", "Hud", "FreeRun", "Mission", "Journal", "World", "CombatFx", "Regions", "Lighting",
  ]);
});
