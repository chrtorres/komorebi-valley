// Combat arts through the real runtime: patrol defeats and stance persist in the new
// komorebi.combat-arts.v1 key while komorebi.combat.v1 keeps only ids its original reader
// accepts. Same import rewrite as combat-runtime.test.mjs (no CSS, no GPU view).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createCombat } from "../src/combat-core.js";

const runtimeURL = new URL("../src/combat-runtime.js", import.meta.url);
const source = (await readFile(runtimeURL, "utf8"))
  .replace(
    /import\s*\{\s*createCombatView\s*\}\s*from\s*["']\.\/combat-view\.js["'];?/,
    "const createCombatView = () => ({update(){}, dispose(){}});",
  )
  .replace(/import\s*["']\.\/combat\.css["'];?/, "")
  .replace(/from\s*(["'])(\.\/[^"']+)\1/g, (_, q, rel) => `from ${JSON.stringify(new URL(rel, runtimeURL).href)}`);
const { createCombatRuntime } = await import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);

const V1 = "komorebi.combat.v1",
  ARTS = "komorebi.combat-arts.v1";
// A pre-C1 save exactly as the original reader wrote it.
const LEGACY = '{"version":1,"health":64,"stamina":80,"defeatedIds":["warden-cedar"]}';

function boot(t, records, { dropArts = false } = {}) {
  const panel = { setAttribute() {}, classList: { toggle() {} }, remove() {}, nodes: new Map(),
    querySelector(sel) { if (!this.nodes.has(sel)) this.nodes.set(sel, {}); return this.nodes.get(sel); } };
  const prior = globalThis.document;
  globalThis.document = { createElement: () => panel, querySelector: () => ({ append() {} }) };
  const storage = {
    getItem: (key) => records.get(key) ?? null,
    setItem(key, value) {
      if (dropArts && key === ARTS) return; // injected fault: the new key never reaches storage
      records.set(key, value);
    },
  };
  const player = { position: { x: 60, y: 0, z: 60, set(x, y, z) { Object.assign(this, { x, y, z }); } }, rotation: { y: 0 } };
  const runtime = createCombatRuntime({}, {}, player, () => 0, storage, () => {}, () => {});
  t.after(() => {
    runtime.dispose();
    if (prior === undefined) delete globalThis.document;
    else globalThis.document = prior;
  });
  return runtime;
}

test("a pre-C1 combat save loads unchanged and stays readable by the original reader", (t) => {
  const records = new Map([[V1, LEGACY]]);
  const runtime = boot(t, records);
  const s = runtime.state;
  assert.equal(s.player.health, 64);
  assert.deepEqual(s.defeatedIds, ["warden-cedar"]);
  assert.equal(s.player.stance, "blade");
  assert.equal(runtime.save(), true);
  // The original reader (a core with only the original roster) still accepts the rewrite.
  const original = createCombat({ enemies: ["warden-cedar", "warden-stream", "warden-ridge", "hollow-general"]
    .map((id, i) => ({ id, x: i * 5, z: 0, health: 85 })) });
  assert.equal(original.restore(JSON.parse(records.get(V1))), true);
});

test("patrol defeats and the chosen stance persist across reloads", (t) => {
  const scenario = (opts) => () => {
    const records = new Map([[V1, LEGACY]]);
    const first = boot(t, records, opts);
    assert.equal(first.core.restore({ version: 1, health: 90, stamina: 100, defeatedIds: ["warden-cedar", "patrol-archer"] }), true);
    first.core.setStance("mountain");
    assert.equal(first.save(), true);
    // v1 never carries ids the original reader would reject.
    if (JSON.parse(records.get(V1)).defeatedIds.join() !== "warden-cedar") return false;
    const again = boot(t, records).state;
    return again.defeatedIds.join() === "patrol-archer,warden-cedar" &&
      again.enemies.find((e) => e.id === "patrol-archer").health === 0 &&
      again.player.health === 90 && again.player.stance === "mountain";
  };
  assert.equal(scenario({})(), true, "real save");
  assert.equal(scenario({ dropArts: true })(), false, "injected fault: arts key not written");
});

test("the patrol roster carries every archetype", (t) => {
  const runtime = boot(t, new Map());
  const archetypes = runtime.state.enemies.map((e) => e.archetype);
  for (const a of ["spearman", "archer", "brute", "duelist"]) assert.ok(archetypes.includes(a), a);
  // The first enemy is still the cedar warden that the browser suites engage.
  assert.equal(runtime.state.enemies[0].id, "warden-cedar");
});
