// Journal: controller capture, the game clock flag, dispose, and failed-mission rendering.
// The journal only needs a small slice of the DOM, so a fake one stands in for the browser.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createMissionEngine } from "../src/missions/engine.js";
import { MISSION_SAVE, readMissions } from "../src/mission-save.js";
import { connectedGamepad, capturePad } from "../src/journey.js";

class El {
  constructor() { this.hidden = false; this.innerHTML = ""; this.removed = false; this.dataset = {}; this.subs = {}; this.classes = new Set(); }
  get classList() { return { add: (c) => this.classes.add(c), remove: (c) => this.classes.delete(c), contains: (c) => this.classes.has(c) }; }
  setAttribute() {}
  append() {}
  insertBefore() {}
  remove() { this.removed = true; }
  addEventListener() {}
  blur() {}
  focus() {}
  contains() { return false; }
  closest() { return null; }
  querySelector(sel) { return sel === ".journal-list" || sel === ".journal-detail" ? (this.subs[sel] ??= new El()) : null; }
  querySelectorAll() { return []; }
}
const listeners = new Set();
const created = [];
globalThis.document = { createElement: () => { const el = new El(); created.push(el); return el; }, body: new El(), activeElement: null };
globalThis.addEventListener = (type, fn) => { if (type === "keydown") listeners.add(fn); };
globalThis.removeEventListener = (type, fn) => { if (type === "keydown") listeners.delete(fn); };
const { createJournal } = await import("../src/journal.js");

const BUTTON = { a: 0, b: 1, view: 8 };
const FAIL_MISSION = {
  id: "m", title: "Mission", giver: "g",
  objectives: [{ id: "one", title: "One", hint: "Do it", trigger: { type: "flag", name: "x" },
    fail: [{ trigger: { type: "flag", name: "boom" }, reason: "it blew up", retry: "mission" }] }],
};

function pad() {
  const p = { mapping: "standard", connected: true, index: 0, id: "fake", axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
  p.hold = (...indices) => { p.buttons.forEach((b, i) => { b.pressed = indices.includes(i); b.value = b.pressed ? 1 : 0; }); };
  return p;
}
function setup(records = {}, def = FAIL_MISSION) {
  const engine = createMissionEngine({ missions: [structuredClone(def)], records, effects: { run() {} }, persist: () => true });
  const ctx = { menu: { open: false } };
  const gamepad = pad();
  const navigatorObject = { getGamepads: () => [gamepad] };
  const journal = createJournal({ root: new El(), mission: { engine, onChange: () => () => {} }, ctx, navigatorObject });
  // What gameplay code sees: idle while captured, the real pad otherwise.
  const gameplayPressed = () => connectedGamepad(navigatorObject).buttons.some((b) => b.pressed);
  return { engine, ctx, gamepad, journal, gameplayPressed };
}
beforeEach(() => { capturePad(false); listeners.clear(); });

test("opening stops the game clock and captures the pad; closing and releasing gives both back", () => {
  const { ctx, gamepad, journal, gameplayPressed } = setup();
  assert.equal(ctx.menu.open, false);
  assert.equal(journal.open(), true);
  assert.equal(ctx.menu.open, true, "clock stopped while open");
  gamepad.hold(BUTTON.a);
  assert.equal(gameplayPressed(), false, "gameplay sees an idle pad while the journal is open");

  gamepad.hold(BUTTON.b); // B held: closes, and the held button stays hidden
  journal.update(.016);
  assert.equal(journal.isOpen, false);
  assert.equal(ctx.menu.open, false, "the game clock runs again as soon as the journal closes");
  assert.equal(journal.capturing, true);
  assert.equal(gameplayPressed(), false, "a button still held after closing stays hidden from the character");

  gamepad.hold(); // released
  journal.update(.016);
  assert.equal(journal.capturing, false);
  gamepad.hold(BUTTON.a);
  assert.equal(gameplayPressed(), true, "the real capture flag is off: gameplay reads the real pad again");
});

test("View toggles the journal from the pad and the capture flag follows", () => {
  const { ctx, gamepad, journal, gameplayPressed } = setup();
  gamepad.hold(BUTTON.view); journal.update(.016);
  assert.equal(journal.isOpen, true);
  assert.equal(ctx.menu.open, true);
  gamepad.hold(); journal.update(.016);
  gamepad.hold(BUTTON.view); journal.update(.016); // second press closes
  assert.equal(journal.isOpen, false);
  assert.equal(ctx.menu.open, false);
  gamepad.hold(); journal.update(.016);
  gamepad.hold(BUTTON.a);
  assert.equal(gameplayPressed(), true);
});

test("disposing while open restores the game clock, the pad and the listeners", () => {
  const { ctx, gamepad, journal, gameplayPressed } = setup();
  journal.open();
  assert.equal(listeners.size, 1);
  gamepad.hold(BUTTON.a);
  assert.equal(gameplayPressed(), false);
  journal.dispose();
  assert.equal(ctx.menu.open, false, "dispose must not leave the simulation clock at dt = 0");
  assert.equal(journal.isOpen, false);
  assert.equal(journal.capturing, false);
  assert.equal(gameplayPressed(), true, "the pad is released");
  assert.equal(listeners.size, 0, "the key listener is removed");
});

test("a failed mission loaded from a save renders its retry action and failure line", () => {
  const first = setup();
  first.engine.start("m");
  first.engine.record("m").flags.boom = true;
  first.engine.update(.1, { player: { x: 0, y: 0, z: 0 }, target: () => null });
  const storage = new Map();
  const store = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => { storage.set(k, String(v)); } };
  assert.equal(MISSION_SAVE.write(store, { tracked: first.engine.state.tracked, missions: first.engine.state.missions }), true);

  const { engine, journal } = setup(readMissions(store));
  assert.equal(engine.record("m").status, "failed");
  journal.open();
  const detail = journalDetail();
  assert.match(detail, /Failed: it blew up\./);
  assert.match(detail, /data-action="retry">Retry mission</);
  assert.match(detail, /data-action="abandon"/);
});

test("retry \"none\" shows no retry action, and a failed record with no failure never crashes open()", () => {
  const def = structuredClone(FAIL_MISSION);
  def.objectives[0].fail[0].retry = "none";
  const none = setup({ missions: { m: { status: "failed", objective: "one", failure: { objective: "one", reason: "r", retry: "none" } } } }, def);
  none.journal.open();
  assert.doesNotMatch(journalDetail(), /data-action="retry"/);

  const broken = setup();
  Object.assign(broken.engine.record("m"), { status: "failed", failure: null }); // not reachable through a save any more
  assert.doesNotThrow(() => broken.journal.open());
  assert.equal(broken.ctx.menu.open, true);
});

// The detail pane of the most recently created journal panel.
function journalDetail() {
  const panel = created.filter((el) => el.id === "journal").at(-1);
  return panel.subs[".journal-detail"].innerHTML;
}
