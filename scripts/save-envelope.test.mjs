import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { defineSave } from "../src/save-envelope.js";
import { SAVE_KEYS, COMBAT_SAVE, STORM_CAMPAIGN_SAVE, PASS_RETURN_SAVE } from "../src/save-keys.js";
import { JOURNEY_SAVE, readJourney, writeJourney } from "../src/journey.js";
import { MISSION_SAVE, readMissions, LEGACY_MISSION_KEY } from "../src/mission-save.js";
import { readStorm } from "../src/storm-campaign.js";
import { createCombat } from "../src/combat-core.js";

function memory(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => { data.set(k, String(v)); },
  };
}

// Bytes exactly as the pre-envelope writers produced them (JSON.stringify({ version: 1, ...state })).
const LEGACY = {
  journey: '{"version":1,"position":[6.5,0.25,12],"lit":[0,2],"yaw":0.4,"pitch":0.1}',
  mission: '{"version":1,"stage":3,"time":41.25,"best":0,"completed":false,"runs":2}',
  combat: '{"version":1,"health":70,"stamina":50,"defeatedIds":["warden-cedar"]}',
  storm: '{"version":1,"active":true,"shrine":1,"weapon":"katana","levels":{"katana":1},"shards":3,"scrolls":[],"broken":[],"trials":["parry"],"defeated":["sentry"],"health":90}',
  passReturn: '{"x":3,"z":10}',
};

test("every storage key in src/ is in the save inventory", async () => {
  const keys = new Set();
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const url = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
      if (entry.isDirectory()) await walk(url);
      else if (entry.name.endsWith(".js"))
        for (const m of (await readFile(url, "utf8")).matchAll(/["'](komorebi[.-][\w.-]*v\d+)["']/g)) keys.add(m[1]);
    }
  };
  await walk(new URL("../src/", import.meta.url));
  // Retired keys stay in src/ as legacyKeys; they are part of the inventory too.
  const inventory = SAVE_KEYS.flatMap((k) => [k.save.key, ...k.save.legacyKeys]);
  assert.deepEqual([...keys].sort(), [...inventory].sort());
  assert.deepEqual(inventory.sort(), [
    "komorebi-mission-v1", "komorebi.combat-arts.v1", "komorebi.combat.v1", "komorebi.head-covering.v1", "komorebi.journey.v1", "komorebi.look.v1", "komorebi.missions.v2", "komorebi.pass-return.v1",
    "komorebi.regions.v1", "komorebi.storm.v1",
  ]);
});

test("legacy journey save loads unchanged and rewrites byte-identically", () => {
  const s = memory({ "komorebi.journey.v1": LEGACY.journey });
  const read = JOURNEY_SAVE.read(s);
  assert.equal(read.status, "ok");
  assert.deepEqual(readJourney(s, null), { position: [6.5, 0.25, 12], lit: [0, 2], yaw: 0.4, pitch: 0.1 });
  assert.equal(writeJourney(s, JSON.parse(LEGACY.journey.replace('"version":1,', ""))), true);
  assert.equal(s.data.get("komorebi.journey.v1"), LEGACY.journey);
});

test("legacy mission save migrates with its stage and leaves its own key untouched", () => {
  const s = memory({ [LEGACY_MISSION_KEY]: LEGACY.mission });
  const read = readMissions(s);
  assert.equal(read.status, "migrated");
  const rec = read.missions["ridge-signal"];
  assert.deepEqual([rec.status, rec.objective, rec.time, rec.best, rec.runs, rec.completed], ["active", "reach-roof", 41.25, 0, 2, false]);
  assert.equal(read.tracked, "ridge-signal");
  assert.equal(MISSION_SAVE.write(s, { tracked: read.tracked, missions: read.missions }), true);
  // The old key is never rewritten or deleted; the new key now wins.
  assert.equal(s.data.get(LEGACY_MISSION_KEY), LEGACY.mission);
  assert.equal(JSON.parse(s.data.get("komorebi.missions.v2")).version, 2);
  assert.equal(readMissions(s).status, "ok");
  // Pre-envelope edge cases keep their outcome: an unusable v1 save starts fresh.
  for (const raw of ["", "{bad", "null", "[]", '{"version":2,"stage":1}', '{"stage":1}', '{"version":1,"stage":7}', '{"version":1,"stage":-1}', '{"version":1,"stage":2.5}'])
    assert.deepEqual(readMissions(memory({ [LEGACY_MISSION_KEY]: raw })).missions, {}, raw);
});

test("legacy combat save restores the same core state through the envelope view", () => {
  const enemies = () => [{ id: "warden-cedar", x: -16, z: -29, health: 85 }, { id: "warden-stream", x: -22, z: -31, health: 85 }];
  const direct = createCombat({ height: () => 0, enemies: enemies() });
  const viaEnvelope = createCombat({ height: () => 0, enemies: enemies() });
  assert.equal(direct.restore(JSON.parse(LEGACY.combat)), true);
  const read = COMBAT_SAVE.read(memory({ "komorebi.combat.v1": LEGACY.combat }));
  assert.equal(read.status, "ok");
  assert.equal(viaEnvelope.restore(read.data), true);
  assert.deepEqual(viaEnvelope.serialize(), direct.serialize());
});

test("legacy storm and pass-return saves read as the original readers do", () => {
  const storm = STORM_CAMPAIGN_SAVE.read(memory({ "komorebi.storm.v1": LEGACY.storm }));
  assert.equal(storm.status, "ok");
  assert.deepEqual(storm.data, readStorm(JSON.parse(LEGACY.storm)));
  assert.equal(storm.data.active, true);
  assert.deepEqual(storm.data.trials, ["parry"]);
  const back = PASS_RETURN_SAVE.read(memory({ "komorebi.pass-return.v1": LEGACY.passReturn }));
  assert.equal(back.status, "ok");
  assert.deepEqual({ x: back.data.x, z: back.data.z }, { x: 3, z: 10 });
  assert.equal(PASS_RETURN_SAVE.read(memory({ "komorebi.pass-return.v1": '{"x":300,"z":0}' })).status, "invalid");
});

// A schema bump the way later packages do it: new key, old key as legacy, one migration step.
const V2 = () => defineSave({
  key: "komorebi.journey.v2",
  version: 2,
  legacyKeys: ["komorebi.journey.v1"],
  migrations: { 1: (data) => ({ ...data, region: "veiled-pass" }) },
  validate: (data) => (typeof data.region === "string" && Array.isArray(data.position) ? data : null),
});

test("a v1 save migrates into a v2 schema and the v1 key is left for older builds", () => {
  const s = memory({ "komorebi.journey.v1": LEGACY.journey });
  const save = V2();
  const read = save.read(s);
  assert.equal(read.status, "migrated");
  assert.equal(read.source, "komorebi.journey.v1");
  assert.equal(read.version, 1);
  assert.equal(read.data.version, 2);
  assert.equal(read.data.region, "veiled-pass");
  assert.deepEqual(read.data.position, [6.5, 0.25, 12]);
  assert.deepEqual(read.data.lit, [0, 2]);
  assert.equal(save.write(s, read.data), true);
  assert.equal(JSON.parse(s.data.get("komorebi.journey.v2")).version, 2);
  assert.equal(s.data.get("komorebi.journey.v1"), LEGACY.journey, "legacy bytes untouched");
  assert.deepEqual(readJourney(s, null).lit, [0, 2], "the current build still reads its own key");
  // The reload must carry the data, not just a status: a writer that dropped the lanterns
  // (or any other field) would still read back as "ok".
  const reload = save.read(s);
  assert.equal(reload.status, "ok", "next read comes from the new key");
  assert.equal(reload.source, "komorebi.journey.v2");
  assert.deepEqual(reload.data, read.data, "every migrated field survives the v2 round trip");
  assert.deepEqual(reload.data.lit, [0, 2], "restored lanterns survive the v2 round trip");
});

test("a malformed current save falls back to the legacy keys in order", () => {
  const v1 = memory({ "komorebi.journey.v1": LEGACY.journey });
  const expected = V2().read(v1).data;
  for (const raw of ["{bad", "[1]", "null", '{"version":"2"}', '{"version":2,"position":[0,0,0]}', '{"version":1,"lit":[]}'])
  {
    const s = memory({ "komorebi.journey.v2": raw, "komorebi.journey.v1": LEGACY.journey });
    const read = V2().read(s);
    assert.equal(read.status, "migrated", raw);
    assert.equal(read.source, "komorebi.journey.v1", raw);
    assert.deepEqual(read.data, expected, raw);
  }
  // A migration that throws or returns a non-object also falls through.
  const chain = (step) => defineSave({
    key: "k3", version: 3, legacyKeys: ["k2", "k1"],
    migrations: { 2: step },
  });
  const legacyOnly = { k2: '{"version":2,"from":"k2"}', k1: '{"version":3,"from":"k1"}' };
  assert.equal(chain(() => { throw Error("boom"); }).read(memory(legacyOnly)).source, "k1", "throwing step skips k2");
  assert.equal(chain(() => null).read(memory(legacyOnly)).source, "k1", "non-object step skips k2");
  // Legacy keys are tried newest first and the first usable one wins.
  const ordered = chain((d) => d).read(memory({ k3: "{bad", ...legacyOnly }));
  assert.equal(ordered.source, "k2");
  assert.equal(ordered.data.from, "k2");
  // Nothing usable anywhere still reports the current key's failure, without data.
  assert.deepEqual(V2().read(memory({ "komorebi.journey.v2": "{bad", "komorebi.journey.v1": "{bad" })),
    { status: "invalid", data: null, source: "komorebi.journey.v2" });
  // A newer current save is not a failure: it is never masked by an older legacy save.
  const newer = V2().read(memory({ "komorebi.journey.v2": '{"version":3}', "komorebi.journey.v1": LEGACY.journey }));
  assert.equal(newer.status, "newer");
  assert.equal(newer.data, null);
});

test("migration chains run in order and gaps are rejected", () => {
  const seen = [];
  const save = defineSave({
    key: "k", version: 3,
    migrations: { 1: (d) => (seen.push(d.version), { ...d, a: 1 }), 2: (d) => (seen.push(d.version), { ...d, b: d.a + 1 }) },
  });
  const read = save.read(memory({ k: '{"version":1}' }));
  assert.deepEqual(seen, [1, 2]);
  assert.deepEqual(read.data, { version: 3, a: 1, b: 2 });
  const gap = defineSave({ key: "k", version: 3, migrations: { 2: (d) => d } });
  assert.equal(gap.read(memory({ k: '{"version":1}' })).status, "invalid");
  const unversioned = defineSave({ key: "k", version: 1, migrations: { 0: (d) => ({ ...d, wrapped: true }) } });
  assert.deepEqual(unversioned.read(memory({ k: '{"x":1}' })).data, { x: 1, wrapped: true, version: 1 });
});

test("bad, newer and unavailable saves fall back without throwing", () => {
  const save = V2();
  assert.equal(save.read(memory()).status, "empty");
  assert.equal(save.read(memory({ "komorebi.journey.v2": "{bad" })).status, "invalid");
  assert.equal(save.read(memory({ "komorebi.journey.v2": "[1]" })).status, "invalid");
  assert.equal(save.read(memory({ "komorebi.journey.v2": '{"version":"2"}' })).status, "invalid");
  assert.equal(save.read(memory({ "komorebi.journey.v2": '{"version":2,"position":[0,0,0]}' })).status, "invalid", "validate rejects");
  assert.equal(save.read(memory({ "komorebi.journey.v2": '{"version":3}' })).status, "newer");
  assert.equal(save.read({ getItem() { throw Error("denied"); } }).status, "unavailable");
  const throwing = defineSave({ key: "k", version: 2, migrations: { 1: () => { throw Error("boom"); } } });
  assert.equal(throwing.read(memory({ k: '{"version":1}' })).status, "invalid");
});

test("writes report storage failure and never clobber a newer schema", () => {
  const save = V2();
  assert.equal(save.write({ getItem: () => null, setItem() { throw Error("quota"); } }, { a: 1 }), false);
  const s = memory({ "komorebi.journey.v2": '{"version":5,"future":true}' });
  assert.equal(save.write(s, { a: 1 }), false);
  assert.equal(s.data.get("komorebi.journey.v2"), '{"version":5,"future":true}');
  const corrupt = memory({ "komorebi.journey.v2": "{bad" });
  assert.equal(save.write(corrupt, { a: 1 }), true, "a malformed save is replaced");
  // The pre-envelope journey keeps its historic behaviour: any other version is replaced.
  const old = memory({ "komorebi.journey.v1": '{"version":999}' });
  assert.equal(writeJourney(old, { position: [0, 0, 0], lit: [], yaw: 0 }), true);
  assert.equal(JSON.parse(old.data.get("komorebi.journey.v1")).version, 1);
});

test("a save that must not overwrite newer data fails when the existing save cannot be read", () => {
  const v3 = '{"version":3,"future":true}';
  const stored = new Map([["komorebi.journey.v2", v3]]);
  const readDenied = {
    getItem() { throw Error("denied"); },
    setItem: (k, v) => { stored.set(k, String(v)); },
  };
  assert.equal(V2().write(readDenied, { position: [0, 0, 0], region: "veiled-pass" }), false);
  assert.equal(stored.get("komorebi.journey.v2"), v3, "the newer save is untouched");
  // Saves that historically overwrite any version never needed the read and still write.
  const legacy = { getItem() { throw Error("denied"); }, setItem: (k, v) => { stored.set(k, String(v)); } };
  assert.equal(writeJourney(legacy, JSON.parse(LEGACY.journey.replace('"version":1,', ""))), true);
  assert.equal(stored.get("komorebi.journey.v1"), LEGACY.journey);
});
