// The player system around the traversal step, driven headless with stub world, combat and
// Storm hooks: keyboard edges reach the body as in the game, and a steady frame reuses its
// traversal hand-off objects instead of rebuilding them.
import test from "node:test";
import assert from "node:assert/strict";
import { createPlayerState, createPlayerSystem } from "../src/systems/player.js";

/** A flat world with no scenery, an idle duel and an inactive Storm. */
function playerHarness() {
  const handlers = {};
  globalThis.addEventListener = (type, fn) => (handlers[type] ??= []).push(fn);
  Object.defineProperty(globalThis, "navigator", { value: { getGamepads: () => [] }, configurable: true, writable: true }); // Node 21+ makes navigator read-only
  const flat = () => 0;
  const position = {
    x: 0, y: 0, z: 0,
    set(x, y, z) { Object.assign(this, { x, y, z }); },
  };
  const combatState = {
    player: { health: 100, action: "idle", guarding: false, movementScale: 1, plungeVelocity: 0 },
    targetId: null, events: [], motion: { dx: 0, dz: 0 },
  };
  const core = {
    hasPendingAction: false, stamina: 100, slideStrike: () => true, wallKickStrike: () => true, spendStamina: () => true,
  };
  const ctx = {
    player: { position, rotation: { y: 0 } }, height: flat, state: createPlayerState(), $: () => ({}),
    storm: { active: false, height: flat, landing() {}, keyDown() {}, keyUp() {}, resetInputs() {}, state: {} },
    combat: {
      state: combatState, core, alive: true, keyDown() {}, keyUp() {}, resetInputs() {},
      readInput: () => ({ light: false, heavy: false, heavyHeld: false, heavyRelease: false, guard: false, dodge: false, lock: false }),
      step: () => combatState, resolveBody() {},
    },
    mission: { record() {} }, hud: { transition() {} }, freeRun: { course: { solids: [], surfaces: [] } },
    world: { vaultBarriers: [] }, clock: { dt: 1 / 60, elapsed: 0 }, frame: {}, notice() {}, interact() {},
    reducedMotion: false, renderer: { domElement: { style: {}, addEventListener() {}, setPointerCapture() {} } },
  };
  const system = createPlayerSystem();
  system.init(ctx);
  return {
    ctx, s: ctx.state,
    key: (type, code) => { for (const fn of handlers[type] ?? []) fn({ code, repeat: false, preventDefault() {} }); },
    frame(dt = 1 / 60) { ctx.clock.dt = dt; ctx.clock.elapsed += dt; system.frame(ctx); },
  };
}

test("player system: Space down, up at frame 8, down at frame 17 glides on the re-press as the base game did", () => {
  const h = playerHarness();
  for (let i = 0; i <= 17; i++) {
    if (i === 0 || i === 17) h.key("keydown", "Space");
    if (i === 8) h.key("keyup", "Space");
    h.frame();
  }
  assert.ok(Math.abs(h.s.vy - -.116) <= .001, `vy ${h.s.vy.toFixed(4)} (base game -0.116)`);
});

test("player system: one traversal events list per player, refilled each frame", () => {
  const h = playerHarness();
  const events = h.s.traversalEvents;
  h.frame();
  h.key("keydown", "Space");
  h.frame();
  assert.deepEqual(h.s.traversalEvents, ["jump"]);
  h.key("keyup", "Space");
  h.frame();
  assert.deepEqual(h.s.traversalEvents, []);
  assert.equal(h.s.traversalEvents, events, "the list is refilled, not rebuilt");
  for (let i = 0; i < 120 && !h.s.traversalEvents.includes("land"); i++) h.frame();
  assert.ok(h.s.traversalEvents.includes("land"));
  assert.equal(h.s.traversalEvents, events);
});

test("player system: fast-travel holds landing pose, clears traversal state, and steps combat with empty input", () => {
  const h = playerHarness();
  let readInputCalls = 0;
  let stepArgs = null;
  h.ctx.combat.readInput = () => { readInputCalls++; return { light: true }; };
  h.ctx.combat.step = (dt, keys, pad, movement, duelInput) => {
    stepArgs = { dt, keys: [...keys], pad, movement, duelInput };
    return {
      player: { health: 100, action: "idle", guarding: false, movementScale: 1, plungeVelocity: 0 },
      targetId: null, events: [], motion: { dx: 0.7, dz: -0.5 },
    };
  };
  h.key("keydown", "KeyW");
  h.key("keydown", "ShiftLeft");
  h.key("keydown", "Space");
  h.ctx.player.position.set(11.5, 1.25, 22);
  h.ctx.player.rotation.y = 0.75;
  h.s.vy = 4.2;
  h.s.grounded = false;
  h.s.wallRun = { solid: {}, tx: 1, tz: 0, nx: 0, nz: 1, t: 0.2 };
  h.s.kickUsed = true;
  h.s.leapDirection = { x: 0, z: -1 };
  h.s.bodyVelocity.x = 6;
  h.s.bodyVelocity.z = -3;
  h.s.bodyVelocity.ax = 2;
  h.s.bodyVelocity.az = -1;
  h.s.traveledThisFrame = true;
  h.s.resetWarriorMotion = true;

  h.frame();

  assert.deepEqual([h.ctx.player.position.x, h.ctx.player.position.y, h.ctx.player.position.z], [11.5, 1.25, 22]);
  assert.equal(h.ctx.player.rotation.y, 0.75);
  assert.equal(h.s.vy, 0);
  assert.equal(h.s.grounded, true);
  assert.equal(h.s.wallRun, null);
  assert.equal(h.s.kickUsed, false);
  assert.equal(h.s.leapDirection, null);
  assert.deepEqual(h.s.bodyVelocity, { x: 0, z: 0, ax: 0, az: 0 });
  assert.equal(readInputCalls, 0);
  assert.deepEqual(stepArgs.keys, []);
  assert.equal(stepArgs.pad, null);
  assert.deepEqual(stepArgs.duelInput, {});
  assert.equal(h.ctx.frame.motion.distance, 0);
  assert.equal(h.ctx.frame.motion.reset, true);
  assert.equal(h.s.traveledThisFrame, false);
});
