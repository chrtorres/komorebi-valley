// Mission engine, Ridge Signal data and the mission save: rules, branches, fail/retry, migration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createMissionEngine, validateMission, ACTIONS } from "../src/missions/engine.js";
import { RIDGE_SIGNAL } from "../src/missions/ridge-signal.js";
import { MISSION_SAVE, LEGACY_MISSION_KEY, MISSION_KEY, migrateMissionV1, readMissions } from "../src/mission-save.js";

const memory = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return { data, getItem: (k) => (data.has(k) ? data.get(k) : null), setItem: (k, v) => { data.set(k, String(v)); } };
};
const IDS = RIDGE_SIGNAL.objectives.map((o) => o.id);

// A fake world view; tests move `player` and flip flags.
function makeWorld() {
  const w = {
    player: { x: 0, y: 0, z: 0 }, grounded: true, events: [], combat: { enemies: [], defeatedIds: [], health: 100 }, roof: false,
    targets: {
      "post:0": { x: -2.6, y: 1, z: -42.9, top: 1, r: .9 },
      "post:1": { x: -6, y: 1.3, z: -42.8, top: 1.3, r: 1.2 },
      "post:2": { x: -9.4, y: 1.6, z: -42.7, top: 1.6, r: 1.5 },
      roof: { x: -12.6, y: 9, z: -40.6 },
      beacon: { x: -14.1, y: 6.9, z: -37 },
    },
    target(name) {
      if (name.startsWith("enemy:")) { const e = w.combat.enemies.find((x) => `enemy:${x.id}` === name); return e ? { x: e.x, y: e.y, z: e.z, alive: e.health > 0 } : null; }
      return w.targets[name] ?? null;
    },
    onRoof: () => w.roof,
    place(x, y, z) { w.player = { x, y, z }; },
  };
  return w;
}

function ridge(records = {}) {
  const log = [];
  let saves = 0;
  const engine = createMissionEngine({
    missions: [structuredClone(RIDGE_SIGNAL)],
    records,
    effects: { run: (a, info) => log.push([a.do, a.lit ?? a.enemy ?? a.reward?.id ?? a.title, info.silent ? "silent" : "live"]) },
    persist: () => { saves++; return true; },
  });
  return { engine, log, saves: () => saves };
}

test("Ridge Signal is five data objectives in the original stage order", () => {
  assert.deepEqual(IDS, ["reach-cloister", "free-run-posts", "reach-roof", "light-beacon", "defeat-general"]);
  assert.doesNotThrow(() => validateMission(structuredClone(RIDGE_SIGNAL)));
});

test("a full Ridge Signal run: triggers, stages, effects, rewards", () => {
  const { engine, log } = ridge();
  const w = makeWorld();
  assert.equal(engine.stageOf("ridge-signal"), 0);
  assert.equal(engine.offer("elsewhere"), null);
  assert.equal(engine.offer("watch-marker"), "ridge-signal");
  assert.equal(engine.stageOf("ridge-signal"), 1);
  assert.equal(engine.record("ridge-signal").runs, 1);
  assert.deepEqual(log.slice(0, 3).map((l) => l[0]), ["beacon", "card", "sleep"]);
  assert.equal(engine.offer("watch-marker"), null, "a mission in progress is not offered again");

  engine.update(.5, w); // far from post 0
  assert.equal(engine.stageOf("ridge-signal"), 1);
  w.place(-2.6 + 3.1, 0, -42.9); // strict radius 3.2
  engine.update(.5, w);
  assert.equal(engine.stageOf("ridge-signal"), 2);

  w.place(-9.4, 1.6, -42.7);
  w.grounded = false; engine.update(.1, w);
  assert.equal(engine.stageOf("ridge-signal"), 2, "airborne on the post does not count");
  w.grounded = true; engine.update(.1, w);
  assert.equal(engine.stageOf("ridge-signal"), 3);

  w.roof = true; engine.update(.1, w);
  assert.equal(engine.stageOf("ridge-signal"), 4);

  engine.recordEvent("wallRuns"); engine.recordEvent("mantles"); engine.recordEvent("mantles"); engine.recordEvent("nothing");
  assert.deepEqual(engine.record("ridge-signal").stats, { wallRuns: 1, mantles: 2 });

  // The beacon needs an interact press at the brazier, on the ground, near and high enough.
  w.place(-14.1, 6.9, -37); engine.update(.1, w);
  assert.equal(engine.stageOf("ridge-signal"), 4, "standing at the beacon does nothing without the press");
  assert.equal(engine.prompt(w), "Light the signal beacon");
  w.grounded = false; assert.equal(engine.interact(w), false); assert.equal(engine.prompt(w), null);
  w.grounded = true; w.place(-14.1, 5.6, -37); assert.equal(engine.interact(w), false, "too far below the brazier");
  w.place(-14.1 + 1.79, 6.9, -37); assert.equal(engine.interact(w), true, "inside the 1.8 m radius");
  assert.equal(engine.stageOf("ridge-signal"), 5);
  assert.deepEqual(log.slice(-3).map((l) => l[0]), ["beacon", "card", "awaken"]);

  w.combat.enemies = [{ id: "hollow-general", x: 1, y: 0, z: 2, health: 50 }];
  assert.deepEqual(engine.waypoint("ridge-signal", w), { x: 1, y: 2.4, z: 2 });
  w.combat.enemies[0].health = 0;
  assert.equal(engine.waypoint("ridge-signal", w), null, "no waypoint once the general is down");
  const before = engine.record("ridge-signal").time;
  w.events = [{ type: "enemyDefeated", id: "hollow-general" }];
  engine.update(.2, w);
  const r = engine.record("ridge-signal");
  assert.equal(engine.stageOf("ridge-signal"), 6);
  assert.equal(r.status, "complete");
  assert.equal(r.completed, true);
  assert.ok(Math.abs(r.best - (before + .2)) < 1e-9);
  assert.deepEqual(r.rewards, ["ridge-signal-entry", "ridge-signal-mark"]);
  assert.equal(engine.state.tracked, null);
  assert.equal(log.filter((l) => l[0] === "reward").length, 2);

  // Replay: stats reset, runs increments, the best time and the rewards are kept (not re-granted).
  engine.offer("watch-marker");
  assert.equal(engine.record("ridge-signal").runs, 2);
  assert.equal(engine.record("ridge-signal").time, 0);
  assert.equal(engine.record("ridge-signal").completed, true);
});

test("a frame makes at most one transition", () => {
  const { engine } = ridge();
  const w = makeWorld();
  engine.start("ridge-signal");
  w.place(-2.6, 1, -42.9); w.roof = true; // satisfies objective 1 and, one step later, objective 3
  engine.update(.1, w);
  assert.equal(engine.stageOf("ridge-signal"), 2);
});

test("every saved stage 0..6 migrates to the same stage; bad stages are rejected", () => {
  for (let stage = 0; stage <= 6; stage++) {
    const raw = JSON.stringify({ version: 1, stage, time: 12.5, best: 30, completed: stage === 6, runs: 3 });
    const s = memory({ [LEGACY_MISSION_KEY]: raw });
    const read = readMissions(s);
    assert.equal(read.status, "migrated", `stage ${stage}`);
    const { engine } = ridge(read);
    assert.equal(engine.stageOf("ridge-signal"), stage, `stage ${stage}`);
    const r = engine.record("ridge-signal");
    assert.deepEqual([r.time, r.best, r.runs, r.completed], [12.5, 30, 3, stage === 6]);
    assert.equal(r.objective, stage >= 1 && stage <= 5 ? IDS[stage - 1] : null);
  }
  for (const stage of [-1, 7, 2.5, "3", null]) {
    const raw = JSON.stringify({ version: 1, stage });
    assert.equal(readMissions(memory({ [LEGACY_MISSION_KEY]: raw })).status, "invalid", String(stage));
  }
  assert.equal(migrateMissionV1({ stage: 99 }).missions["ridge-signal"].status, "invalid");
});

test("the saved mid-mission fixture made by the pre-change build resumes at the same stage", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/mission-v1-stage4.json", import.meta.url), "utf8"));
  assert.equal(fixture.build, "ff88c8d");
  const v1 = JSON.parse(fixture.storage.mission);
  assert.equal(v1.version, 1);
  assert.equal(v1.stage, fixture.stage);
  const s = memory({ [LEGACY_MISSION_KEY]: fixture.storage.mission });
  const read = readMissions(s);
  assert.equal(read.status, "migrated");
  const { engine, log } = ridge(read);
  engine.resume();
  assert.equal(engine.stageOf("ridge-signal"), v1.stage);
  assert.equal(engine.record("ridge-signal").objective, "light-beacon");
  assert.equal(engine.record("ridge-signal").time, v1.time);
  assert.equal(engine.state.tracked, "ridge-signal");
  assert.ok(log.every((l) => l[2] === "silent"), "resuming shows no cards");
  assert.ok(!log.some((l) => l[0] === "card"));
  // Saving the resumed state keeps the old key byte-for-byte.
  assert.equal(MISSION_SAVE.write(s, { tracked: engine.state.tracked, missions: engine.state.missions }), true);
  assert.equal(s.data.get(LEGACY_MISSION_KEY), fixture.storage.mission);
  const again = readMissions(s);
  assert.equal(again.status, "ok");
  assert.equal(ridge(again).engine.stageOf("ridge-signal"), v1.stage);
});

test("resuming stage 5 re-lights the beacon and wakes the general without a card", () => {
  const read = readMissions(memory({ [LEGACY_MISSION_KEY]: '{"version":1,"stage":5,"time":70,"best":0,"completed":false,"runs":1}' }));
  const { engine, log } = ridge(read);
  engine.resume();
  assert.deepEqual(log.map((l) => [l[0], l[1], l[2]]), [["beacon", true, "silent"], ["card", "Something stirs below", "silent"], ["awaken", "hollow-general", "silent"]]);
  const done = ridge(readMissions(memory({ [LEGACY_MISSION_KEY]: '{"version":1,"stage":6,"time":70,"best":70,"completed":true,"runs":1}' })));
  done.engine.resume();
  assert.deepEqual(done.log.map((l) => [l[0], l[2]]), [["card", "silent"], ["beacon", "silent"]]);
});

test("the v2 save validates records and rejects garbage", () => {
  const s = memory({ [MISSION_KEY]: JSON.stringify({ version: 2, tracked: "x", missions: { a: { status: "bogus" } } }) });
  assert.equal(readMissions(s).status, "invalid");
  assert.equal(MISSION_SAVE.read(memory({ [MISSION_KEY]: JSON.stringify({ version: 3 }) })).status, "newer");
  // A newer v2 save is never masked by the legacy key.
  const both = memory({ [MISSION_KEY]: JSON.stringify({ version: 3 }), [LEGACY_MISSION_KEY]: '{"version":1,"stage":2}' });
  assert.equal(readMissions(both).status, "newer");
  assert.equal(MISSION_SAVE.write(both, { tracked: null, missions: {} }), false);
});

// ------------------------------------------------------------------ a second mission: branches, fail, retry
const SCOUT = {
  id: "scout", title: "Scout", giver: "gate", stats: ["kills"],
  onStart: [{ do: "card", title: "go" }], onFail: [{ do: "notice", text: "lost" }],
  objectives: [
    { id: "gather", title: "Gather", trigger: { type: "near", target: "a", radius: 2 }, waypoint: { target: "a" },
      fail: [{ trigger: { type: "elapsed", seconds: 10, scope: "objective" }, reason: "out of time", retry: "objective" }] },
    { id: "decide", title: "Decide", trigger: { type: "choice", id: "road", option: "high" }, next: "summit",
      choice: { id: "road", prompt: "Which road?", options: [{ id: "high", label: "High" }, { id: "low", label: "Low" }] },
      branches: [{ trigger: { type: "choice", id: "road", option: "low" }, goto: "valley" }] },
    { id: "summit", title: "Summit", trigger: { type: "near", target: "b", radius: 2 }, next: "complete",
      fail: [{ trigger: { type: "playerDown" }, reason: "fell", retry: "mission" }] },
    { id: "valley", title: "Valley", trigger: { type: "all", of: [{ type: "flag", name: "gate" }, { type: "not", of: { type: "playerDown" } }] }, next: "complete" },
  ],
  rewards: [{ id: "scout-badge", type: "mark", title: "Scout" }],
};
function scout() {
  const log = [];
  const engine = createMissionEngine({ missions: [structuredClone(SCOUT), structuredClone(RIDGE_SIGNAL)], effects: { run: (a) => log.push(a.do) }, persist: () => true });
  const w = makeWorld();
  w.targets.a = { x: 0, y: 0, z: 0 }; w.targets.b = { x: 50, y: 0, z: 0 };
  return { engine, w, log };
}

test("branching steps: a branch trigger outranks the main trigger and routes elsewhere", () => {
  const { engine, w } = scout();
  engine.start("scout");
  w.place(0, 0, 0); engine.update(.1, w);
  assert.equal(engine.record("scout").objective, "decide");
  assert.equal(engine.choose("scout", "road", "nope"), false);
  assert.equal(engine.choose("scout", "wrong", "low"), false);
  assert.equal(engine.choose("scout", "road", "low"), true);
  engine.update(.1, w);
  assert.equal(engine.record("scout").objective, "valley");
  assert.deepEqual(engine.record("scout").path, ["gather", "decide", "valley"]);
  w.events = []; engine.record("scout").flags.gate = true; engine.update(.1, w);
  assert.equal(engine.record("scout").status, "complete");
  assert.deepEqual(engine.record("scout").rewards, ["scout-badge"]);

  engine.start("scout");
  w.place(0, 0, 0); engine.update(.1, w);
  engine.choose("scout", "road", "high"); engine.update(.1, w);
  assert.equal(engine.record("scout").objective, "summit");
  assert.equal(engine.record("scout").choices.road, "high");
});

test("fail states and retry: the failed objective again, or the whole mission", () => {
  const { engine, w, log } = scout();
  engine.start("scout");
  w.place(40, 0, 0);
  engine.update(9, w);
  assert.equal(engine.record("scout").status, "active");
  engine.update(1.5, w);
  let r = engine.record("scout");
  assert.equal(r.status, "failed");
  assert.deepEqual(r.failure, { objective: "gather", reason: "out of time", retry: "objective" });
  assert.equal(r.failures, 1);
  assert.ok(log.includes("notice"));
  engine.update(5, w);
  assert.equal(engine.record("scout").time, r.time, "a failed mission's clock stops");
  assert.equal(engine.stageOf("scout"), 1);
  assert.equal(engine.retry("scout"), true);
  r = engine.record("scout");
  assert.deepEqual([r.status, r.objective, r.objectiveTime], ["active", "gather", 0]);
  assert.ok(r.time > 10, "retrying an objective keeps the run's time");

  // Fall from the summit: retry restarts the mission (runs counts the new attempt).
  w.place(0, 0, 0); engine.update(.1, w);
  engine.choose("scout", "road", "high"); engine.update(.1, w);
  w.combat.health = 0; engine.update(.1, w);
  assert.equal(engine.record("scout").status, "failed");
  assert.equal(engine.record("scout").failure.retry, "mission");
  w.combat.health = 100;
  const runs = engine.record("scout").runs;
  assert.equal(engine.retry("scout"), true);
  assert.equal(engine.record("scout").runs, runs + 1);
  assert.equal(engine.record("scout").objective, "gather");
  assert.equal(engine.retry("scout"), false, "nothing to retry while active");
});

test("tracking, abandoning and several active missions", () => {
  const { engine } = scout();
  engine.start("scout");
  engine.start("ridge-signal");
  assert.deepEqual(engine.activeIds, ["scout", "ridge-signal"]);
  assert.equal(engine.state.tracked, "ridge-signal");
  assert.equal(engine.track("scout"), true);
  assert.equal(engine.track("nope"), false);
  assert.equal(engine.abandon("scout"), true);
  assert.equal(engine.state.tracked, null);
  assert.equal(engine.record("scout").status, "inactive");
  assert.equal(engine.abandon("scout"), false);
});

test("malformed definitions fail at startup", () => {
  const base = () => structuredClone(SCOUT);
  const bad = (edit, pattern) => { const d = base(); edit(d); assert.throws(() => validateMission(d), pattern); };
  bad((d) => { d.objectives[0].trigger = { type: "teleport" }; }, /unknown trigger/);
  bad((d) => { d.objectives[0].next = "missing"; }, /not an objective/);
  bad((d) => { d.objectives[1].branches[0].goto = "missing"; }, /branch to/);
  bad((d) => { d.objectives[1].id = "gather"; }, /duplicate/);
  bad((d) => { d.objectives = []; }, /needs objectives/);
  // Actions are checked too: an unknown one would otherwise throw from effects.run in the middle of a frame.
  bad((d) => { d.onFail = [{ do: "teleport" }]; }, /onFail: unknown action "teleport"/);
  bad((d) => { d.onStart = [{ do: "card" }, {}]; }, /onStart: unknown action "undefined"/);
  bad((d) => { d.onComplete = [{ do: "Notice" }]; }, /onComplete: unknown action "Notice"/);
  bad((d) => { d.objectives[0].onEnter = [{ do: "explode" }]; }, /gather\.onEnter: unknown action "explode"/);
  bad((d) => { d.objectives[2].onExit = [{ do: "explode" }]; }, /summit\.onExit: unknown action "explode"/);
  bad((d) => { d.onFail = { do: "notice" }; }, /actions must be a list/);
  assert.throws(() => createMissionEngine({ missions: [base(), base()], effects: { run() {} } }), /Duplicate mission id/);
});

test("every action validateMission accepts is implemented by the runtime effects", async () => {
  // src/mission.js needs a DOM, so check its effect switch by source: a known action with no case
  // would throw mid-frame from engine.update.
  const source = await readFile(new URL("../src/mission.js", import.meta.url), "utf8");
  for (const action of ACTIONS) assert.match(source, new RegExp(`case "${action}":`), `mission.js handles ${action}`);
  // The shape the engine test SCOUT uses (onFail notice) validates and runs end to end.
  assert.ok(ACTIONS.includes("notice"));
  assert.doesNotThrow(() => validateMission({ id: "n", objectives: [{ id: "o", trigger: { type: "flag", name: "x" } }], onFail: [{ do: "notice", text: "lost" }] }));
});

// ------------------------------------------------------------------ precedence: fail > branch > main trigger
const PRECEDENCE = {
  id: "prec", title: "Precedence", giver: "gate",
  objectives: [
    { id: "a", title: "A", trigger: { type: "flag", name: "main" }, next: "b",
      branches: [{ trigger: { type: "flag", name: "side" }, goto: "side" }],
      fail: [{ trigger: { type: "flag", name: "doom" }, reason: "doomed", retry: "none" }] },
    { id: "b", title: "B", trigger: { type: "flag", name: "done" }, next: "complete" },
    { id: "side", title: "Side", trigger: { type: "flag", name: "done" }, next: "complete" },
  ],
  rewards: [{ id: "prec-badge", type: "mark", title: "Prec" }],
};
function precedence(def = PRECEDENCE) {
  const events = [];
  const engine = createMissionEngine({ missions: [structuredClone(def)], effects: { run() {} }, persist: () => true, onEvent: (e) => events.push(e.type) });
  engine.start(def.id);
  return { engine, events, r: engine.record(def.id), w: makeWorld() };
}

test("a branch outranks the main trigger when both are true on the same frame", () => {
  const { engine, r, w } = precedence();
  r.flags.main = true; r.flags.side = true;
  engine.update(.1, w);
  assert.equal(r.objective, "side", "the branch target, not the main `next`");
  assert.deepEqual(r.path, ["a", "side"]);
  // Only the main trigger: the default route still works.
  const solo = precedence();
  solo.r.flags.main = true;
  solo.engine.update(.1, solo.w);
  assert.equal(solo.r.objective, "b");
});

test("a fail state outranks both a branch and the main trigger on the same frame", () => {
  for (const flags of [["main", "doom"], ["side", "doom"], ["main", "side", "doom"]]) {
    const { engine, r, w, events } = precedence();
    for (const f of flags) r.flags[f] = true;
    engine.update(.1, w);
    assert.equal(r.status, "failed", flags.join("+"));
    assert.equal(r.objective, "a", "no advance happened");
    assert.deepEqual(r.path, ["a"]);
    assert.deepEqual(r.failure, { objective: "a", reason: "doomed", retry: "none" });
    assert.equal(r.failures, 1);
    assert.ok(events.includes("fail") && !events.includes("complete"));
  }
});

test("dying on the same frame as the last objective fails the run instead of completing it", () => {
  const { engine, w } = scout();
  engine.start("scout");
  w.place(0, 0, 0); engine.update(.1, w);
  engine.choose("scout", "road", "high"); engine.update(.1, w);
  assert.equal(engine.record("scout").objective, "summit");
  w.place(50, 0, 0); w.combat.health = 0; // at the summit and down, in one frame
  engine.update(.1, w);
  const r = engine.record("scout");
  assert.equal(r.status, "failed");
  assert.equal(r.completed, false);
  assert.deepEqual(r.rewards, [], "no reward for a run that failed");
  assert.equal(engine.state.tracked, "scout", "a failed mission stays tracked");
});

test("retry \"none\" refuses to retry and leaves the failed run untouched", () => {
  const { engine, r, w, events } = precedence();
  r.flags.doom = true;
  engine.update(.1, w);
  assert.equal(r.status, "failed");
  const before = structuredClone(r);
  assert.equal(engine.retry("prec"), false);
  assert.deepEqual(r, before, "nothing re-entered, restarted or reset");
  assert.ok(!events.includes("retry"));
  assert.equal(engine.stageOf("prec"), 1);
  // Abandoning is still allowed.
  assert.equal(engine.abandon("prec"), true);
  assert.equal(r.status, "inactive");
});

// ------------------------------------------------------------------ a failed mission across a save and reload
const storeOf = () => memory();
function reloadScout(storage) {
  const read = readMissions(storage);
  const log = [], events = [];
  const engine = createMissionEngine({ missions: [structuredClone(SCOUT), structuredClone(RIDGE_SIGNAL)], records: read, effects: { run: (a, i) => log.push([a.do, i.silent]) }, persist: () => true, onEvent: (e) => events.push(e) });
  return { read, engine, log, events };
}

test("a failed mission keeps its failure, choices, flags and tracker across save and reload", () => {
  const storage = storeOf();
  let engine;
  const w = makeWorld();
  w.targets.a = { x: 0, y: 0, z: 0 }; w.targets.b = { x: 50, y: 0, z: 0 };
  engine = createMissionEngine({
    missions: [structuredClone(SCOUT), structuredClone(RIDGE_SIGNAL)], effects: { run() {} },
    persist: () => MISSION_SAVE.write(storage, { tracked: engine.state.tracked, missions: engine.state.missions }),
  });
  engine.start("scout");
  w.place(0, 0, 0); engine.update(.1, w);
  engine.choose("scout", "road", "high"); engine.update(.1, w);
  engine.record("scout").flags.gate = true;
  w.combat.health = 0; engine.update(.1, w);
  const before = structuredClone(engine.record("scout"));
  assert.equal(before.status, "failed");
  assert.deepEqual(before.failure, { objective: "summit", reason: "fell", retry: "mission" });
  assert.deepEqual(before.choices, { road: "high" });
  assert.equal(before.flags.gate, true);
  MISSION_SAVE.write(storage, { tracked: engine.state.tracked, missions: engine.state.missions }); // flags are set outside any engine call

  const back = reloadScout(storage);
  assert.equal(back.read.status, "ok");
  const after = back.engine.record("scout");
  assert.equal(after.status, "failed");
  assert.deepEqual(after.failure, before.failure, "failure survives");
  assert.deepEqual(after.choices, before.choices, "choices survive");
  assert.deepEqual(after.flags, before.flags, "flags survive");
  assert.equal(after.failures, before.failures);
  assert.deepEqual(after.path, before.path);
  assert.equal(back.engine.state.tracked, "scout", "a failed mission is still tracked after reload");
  assert.equal(back.engine.stageOf("scout"), 3);

  back.engine.resume();
  assert.deepEqual(back.events.filter((e) => e.type === "fail").map((e) => [e.reason, e.silent]), [["fell", true]]);
  assert.equal(back.engine.retry("scout"), true, "the reloaded failure can be retried");
  assert.equal(back.engine.record("scout").status, "active");
  assert.equal(back.engine.record("scout").objective, "gather", "retry \"mission\" restarts the run");
});

test("a failed record without its failure is rejected on load, and a stale failure is reset", () => {
  const rec = (extra) => ({ status: "failed", objective: "summit", path: ["gather"], time: 5, ...extra });
  const save = (records, tracked = "scout") => memory({ [MISSION_KEY]: JSON.stringify({ version: 2, tracked, missions: records }) });
  // No failure, or one with no objective: the whole v2 save is unusable (like an active run with no objective).
  assert.equal(readMissions(save({ scout: rec({}) })).status, "invalid");
  assert.equal(readMissions(save({ scout: rec({ failure: { reason: "fell" } }) })).status, "invalid");
  // Retry values outside the known set fall back to "objective"; a missing reason becomes "failed".
  const ok = readMissions(save({ scout: rec({ failure: { objective: "summit", retry: "bogus" } }) }));
  assert.equal(ok.status, "ok");
  assert.deepEqual(ok.missions.scout.failure, { objective: "summit", reason: "failed", retry: "objective" });
  // A failure naming an objective this build does not have is reset on resume instead of crashing the tracker.
  const stale = reloadScout(save({ scout: rec({ failure: { objective: "gone", reason: "x", retry: "objective" }, runs: 2, failures: 1 }) }));
  stale.engine.resume();
  const r = stale.engine.record("scout");
  assert.deepEqual([r.status, r.failure, r.runs, r.failures], ["inactive", null, 2, 1]);
});
