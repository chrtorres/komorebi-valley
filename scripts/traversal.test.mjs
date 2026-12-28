// Traversal moveset on the real-world baseline: formula-derived bounds for each move,
// sensitivity of the outcomes to the measured inputs, the shared stamina pool and traversal
// strikes against a real combat core, and the headless feasibility check of every route.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createCombat } from "../src/combat-core.js";
import { BODY, stepLocomotion } from "../src/locomotion-physics.js";
import { PARKOUR, findWallKick, findWallRun, resolveBody, shimmyStep, standClear, stillOnWall } from "../src/parkour.js";
import {
  MOVES, TRAVERSAL, createTraversalState, endTraversalMoves, integrateTraversal, landingOutcome, sprintPhase, takeoff,
  traversalIntent, traversalMove, traversalPose,
} from "../src/traversal.js";
import { parameterMarkdown, parameterRows } from "../src/movement-parameters.js";
import { ROUTES } from "../src/traversal-routes.js";
import { checkRoutes } from "./traversal-feasibility.mjs";

const DT = 1 / 120;
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const flat = () => 0;

/** A small world: flat ground plus the given solids, a real combat core for stamina and strikes. */
function harness(solids = [], { disabled = [], stamina = 100 } = {}) {
  const core = createCombat({ height: flat, enemies: [], ai: false, traversal: true });
  if (stamina !== 100) core.restore({ version: 1, health: 100, stamina, defeatedIds: [] });
  const calls = { slide: 0, wallKick: 0 };
  const env = {
    course: { solids, surfaces: [] }, height: flat, stormHeight: flat, barriers: [], disabled: new Set(disabled),
    stamina: { get value() { return core.stamina; }, spend: (n) => core.spendStamina(n) },
    strikes: {
      slide: () => { calls.slide += 1; return core.slideStrike(); },
      wallKick: () => { calls.wallKick += 1; return core.wallKickStrike(); },
    },
  };
  const s = createTraversalState(), position = { x: 0, y: 0, z: 0 }, velocity = { x: 0, z: 0 };
  let snapshot = core.update(0, {}, position);
  /** One game frame: intent, combat, integrate — the player system's order. */
  function frame({ dirX = 0, dirZ = 0, sprint = false, jump = false, jumpHeld = false, crouchPressed = false, crouchHeld = false, light = false, dt = DT, storm = false, alive = true } = {}) {
    if (jump) s.jumpRequested = true;
    const intent = traversalIntent(s, position, velocity, {
      dirX, dirZ, sprintHeld: sprint, crouchPressed, crouchHeld, lightPressed: light, alive, mayVault: false, storm, dt,
    }, env);
    snapshot = core.update(dt, { light: light && !intent.consumeLight }, {
      ...position, facing: Math.atan2(velocity.x, velocity.z), grounded: s.grounded, moveX: dirX, moveZ: dirZ, sprinting: intent.sprinting,
    });
    const step = integrateTraversal(s, position, velocity, {
      dirX, dirZ, speed: intent.speed, jumpHeld, storm, alive, dt,
      crouchPressed: crouchPressed && !intent.events.includes("slide"),
    }, env, {
      motion: snapshot.motion, movementScale: snapshot.player.movementScale,
      stance: snapshot.player.action !== "idle", plungeVelocity: snapshot.player.plungeVelocity, cancelVault: false,
    });
    return { intent, step, events: [...intent.events, ...step.events], snapshot };
  }
  return { s, position, velocity, core, calls, frame, env, get snapshot() { return snapshot; } };
}

// ------------------------------------------------------------------ sprint
test("sprint phases follow the force-velocity curve: drive to ~0.8 s, maximal velocity from ~1.9 s", () => {
  const h = harness();
  const seen = [];
  let t = 0;
  while (t < 6) {
    h.frame({ dirZ: 1, sprint: true });
    t += DT;
    if (h.s.sprintPhase && h.s.sprintPhase !== seen.at(-1)?.[0]) seen.push([h.s.sprintPhase, t]);
  }
  assert.deepEqual(seen.map(([p]) => p), ["drive", "transition", "top"]);
  // On v = v0(1 − e^(−t/τ)), τ = v0/a0, a share p of top speed is reached at
  // t = τ·ln(v0 / (v0 − p·vmax)): 0.80 s for 60 %, 1.93 s for 95 % (plus the force-rise lag).
  const tau = BODY.v0 / BODY.a0, at = (p) => tau * Math.log(BODY.v0 / (BODY.v0 - p * BODY.sprint));
  const toTransition = seen[1][1], toTop = seen[2][1];
  assert.ok(near(toTransition, at(TRAVERSAL.sprintDrive), .15), `drive phase ends at ${toTransition.toFixed(2)} s`);
  assert.ok(near(toTop, at(TRAVERSAL.sprintTop), .2), `maximal velocity from ${toTop.toFixed(2)} s`);
  assert.equal(sprintPhase(.3), "drive");
  assert.equal(sprintPhase(.8), "transition");
  assert.equal(sprintPhase(.97), "top");
});

test("sprint stamina comes out of the combat core's one pool and running dry drops to a run", () => {
  const h = harness();
  for (let t = 0; t < 2; t += DT) h.frame({ dirZ: 1, sprint: true });
  const spent = 100 - h.core.stamina;
  // Cost accrues once the body is faster than a run (after ~0.5 s from rest).
  assert.ok(spent > TRAVERSAL.sprintCost * 1.2 && spent < TRAVERSAL.sprintCost * 2 + 1e-6, `spent ${spent}`);
  // The same pool pays for attacks: a light attack now costs from what sprint left.
  const before = h.core.stamina;
  h.frame({ dirZ: 1, light: true });
  for (let i = 0; i < 4; i++) h.frame({ dirZ: 1 });
  assert.ok(h.core.stamina < before, "attack spent from the same pool");
  // An empty pool: sprint falls back to a run until regeneration refills it past sprintResume.
  const dry = harness();
  for (let t = 0; t < 3; t += DT) dry.frame({ dirZ: 1, sprint: true });
  assert.ok(dry.core.spendStamina(dry.core.stamina), "drain the pool through the core");
  let t = 0;
  for (; t < 1.2; t += DT) dry.frame({ dirZ: 1, sprint: true });
  assert.equal(dry.s.sprintExhausted, true);
  assert.equal(dry.frame({ dirZ: 1, sprint: true }).intent.speed, BODY.run);
  assert.ok(Math.hypot(dry.velocity.x, dry.velocity.z) <= BODY.run + .05, "exhausted sprint brakes to a run");
  for (; t < 3; t += DT) dry.frame({ dirZ: 1, sprint: true });
  assert.equal(dry.s.sprintExhausted, false, "refilled past sprintResume");
});

// ------------------------------------------------------------------ jumps
test("long and high jumps from run-up speed match their formulas and measured takeoffs", () => {
  assert.equal(takeoff(0).vy, BODY.jump, "standing: countermovement jump");
  assert.equal(takeoff(TRAVERSAL.leapRunUp).vy, BODY.leap, "full approach gain by 3 m/s");
  assert.ok(near(takeoff(1.5).vy, (BODY.jump + BODY.leap) / 2, 1e-9), "linear in between");
  const high = takeoff(BODY.sprint, "high");
  // v² = v_jump² + k·u²: at 7.5 m/s ≈ 3.97 m/s, a 0.80 m centre-of-mass rise (Dapena-scaled).
  assert.ok(near(high.vy, Math.sqrt(BODY.jump ** 2 + TRAVERSAL.highGain * BODY.sprint ** 2), 1e-12));
  assert.ok(near(high.vy ** 2 / (2 * BODY.g), .80, .02), `high jump rise ${(high.vy ** 2 / (2 * BODY.g)).toFixed(3)} m`);
  assert.equal(high.keep, TRAVERSAL.highKeep);
  assert.equal(takeoff(1, "high").kind, "long", "too slow to convert: the long takeoff is higher");
  assert.equal(takeoff(BODY.sprint, "long", { longJump: false }).vy, BODY.jump);
  // In play: a sprint jump keeps all horizontal speed; crouch-held trades half of it for lift.
  for (const [crouchHeld, kind] of [[false, "jump"], [true, "highJump"]]) {
    const h = harness();
    for (let t = 0; t < 4; t += DT) h.frame({ dirZ: 1, sprint: true });
    const u = h.velocity.z;
    const { events } = h.frame({ dirZ: 1, sprint: true, jump: true, crouchHeld });
    assert.ok(events.includes(kind), events.join());
    if (crouchHeld) assert.ok(near(h.velocity.z, u * TRAVERSAL.highKeep, .1), `kept ${h.velocity.z} of ${u}`);
    else assert.ok(near(h.velocity.z, u, .05));
  }
});

test("sensitivity: high-jump rise moves with the measured gain as d(rise)/dk = u²/2g", () => {
  const u = BODY.sprint, k = TRAVERSAL.highGain, dk = .01;
  const rise = (gain) => takeoff(u, "high", {}, { ...TRAVERSAL, highGain: gain }).vy ** 2 / (2 * BODY.g);
  const slope = (rise(k + dk) - rise(k - dk)) / (2 * dk);
  assert.ok(near(slope, u * u / (2 * BODY.g), 1e-6), `slope ${slope}`);
  // A 20 % lower gain loses ≈ 0.11 m of rise: the hurdle route (needs 0.58 m) still has margin.
  assert.ok(rise(k * .8) > .58 + .05, `rise at 0.8k ${rise(k * .8).toFixed(3)}`);
});

test("coyote time: a jump within 0.1 s of running off an edge takes off, later it does not", () => {
  const ledge = { kind: "box", cx: 0, cz: -5, hx: 3, hz: 5, y0: -3, top: 0, name: "ledge" };
  for (const [delay, expected, disabled] of [[.05, true, []], [.15, false, []], [.05, false, ["coyote"]]]) {
    const h = harness([ledge], { disabled });
    h.env.height = () => -3;
    h.position.z = -.6;
    let t = 0, left = null, jumped = false;
    while (t < 1.2) {
      const press = left !== null && !jumped && t >= left + delay;
      const { events } = h.frame({ dirZ: 1, jump: press });
      if (press) jumped = true;
      if (events.includes("jump")) { assert.equal(h.s.lastJump.coyote, true); break; }
      if (left === null && !h.s.grounded) left = t;
      t += DT;
    }
    assert.equal(h.s.lastJump?.coyote === true, expected, `delay ${delay} disabled ${disabled}`);
  }
});

test("jump buffering: a press 0.1 s before touchdown jumps on landing; 0.2 s before does not", () => {
  for (const [lead, expected] of [[.1, true], [.2, false]]) {
    const h = harness();
    h.position.y = 2;
    h.s.grounded = false;
    const fall = Math.sqrt(2 * 2 / BODY.g); // time to fall 2 m (drag negligible)
    let t = 0, pressed = false, jumped = false;
    while (t < fall + .3) {
      const press = !pressed && t >= fall - lead;
      if (press) pressed = true;
      const { events } = h.frame({ jump: press });
      if (events.includes("jump")) { jumped = true; assert.equal(h.s.lastJump.buffered, true); break; }
      t += DT;
    }
    assert.equal(jumped, expected, `lead ${lead}`);
  }
  assert.equal(TRAVERSAL.jumpBuffer > .1 && TRAVERSAL.jumpBuffer < .2, true);
});

// The moves the base game had none of: with them off the body steps as the base game did.
const NEW_MOVES = ["coyote", "jumpBuffer", "longJump", "highJump", "ledgeGrab", "shimmy", "wallKick", "slide"];

test("jump held while falling glides from that frame, as in the base game; only a landing press waits", () => {
  // Space down at frame 0, up at frame 8, down again at frame 17 (60 Hz): the re-press glides
  // on its own frame. The base game's step gives vy = -0.116 m/s there.
  for (const disabled of [[], NEW_MOVES]) {
    const h = harness([], { disabled });
    for (let i = 0; i <= 17; i++) h.frame({ dt: 1 / 60, jump: i === 0 || i === 17, jumpHeld: i < 8 || i === 17 });
    assert.ok(near(h.s.vy, -.116, .001), `re-press with [${disabled}] off: vy ${h.s.vy.toFixed(4)}`);
  }
  // High in the air a held jump glides at once, pressed this frame or held from before.
  for (const jump of [false, true]) {
    const h = harness();
    Object.assign(h.position, { y: 20 });
    Object.assign(h.s, { grounded: false, vy: -8 });
    h.frame({ jump, jumpHeld: true });
    assert.ok(h.s.vy >= -2.2 - 1e-9, `held ${jump ? "and pressed" : "from before"}: vy ${h.s.vy.toFixed(2)}`);
  }
  // A press the jump buffer will carry to the ground does not glide (that would slow the fall
  // past the buffer): held through touchdown it still jumps on landing. Without the buffer the
  // same press glides, as in the base game.
  for (const [disabled, jumps] of [[[], true], [["jumpBuffer"], false]]) {
    const h = harness([], { disabled });
    Object.assign(h.position, { y: .5 });
    Object.assign(h.s, { grounded: false, vy: -6 });
    h.frame({ jump: true, jumpHeld: true });
    assert.equal(h.s.vy < -2.2, jumps, `[${disabled}] first frame vy ${h.s.vy.toFixed(2)}`);
    let jumped = false;
    for (let i = 0; i < 60 && !jumped; i++) jumped = h.frame({ jumpHeld: true }).events.includes("jump");
    assert.equal(jumped, jumps, `[${disabled}] jumped on landing`);
  }
});

test("with the long jump off a sprint jump takes off as in the base game: sprint held decides, not run-up", () => {
  assert.equal(takeoff(2.6, "long", { longJump: false, sprint: true }).vy, BODY.leap);
  assert.equal(takeoff(BODY.sprint, "long", { longJump: false }).vy, BODY.jump);
  // In play, as on a pad: RT held, stick (0.74, -0.29), A at about 2.6 m/s of run-up.
  for (const [sprint, vy] of [[true, BODY.leap], [false, BODY.jump]]) {
    const h = harness([], { disabled: NEW_MOVES });
    for (let t = 0; t < 3 && Math.hypot(h.velocity.x, h.velocity.z) < 2.6; t += DT) h.frame({ dirX: .74, dirZ: -.29, sprint });
    const approach = Math.hypot(h.velocity.x, h.velocity.z);
    assert.ok(approach > 2.4 && approach < 2.8, `approach ${approach.toFixed(2)} m/s`);
    assert.ok(h.frame({ dirX: .74, dirZ: -.29, sprint, jump: true }).events.includes("jump"));
    assert.equal(h.s.lastJump.vy, vy, `sprint ${sprint}: takeoff ${h.s.lastJump.vy}`);
    assert.equal(Boolean(h.s.leapDirection), sprint, "a sprint jump is a leap");
  }
  // With the long jump on, the same press takes off from the run-up instead.
  const on = harness();
  for (let t = 0; t < 3 && Math.hypot(on.velocity.x, on.velocity.z) < 2.6; t += DT) on.frame({ dirX: .74, dirZ: -.29, sprint: true });
  on.frame({ dirX: .74, dirZ: -.29, sprint: true, jump: true });
  assert.ok(near(on.s.lastJump.vy, takeoff(on.s.lastJump.approach).vy, 1e-12) && on.s.lastJump.vy < BODY.leap);
});

// ------------------------------------------------------------------ ledges
const terrace = { kind: "box", cx: -1.5, cz: 0, hx: 1, hz: 3, y0: 0, top: 2.6, name: "terrace" };
const parapet = { kind: "box", cx: -.75, cz: -1, hx: .25, hz: 2, y0: 2.6, top: 3.6, standable: false, name: "parapet" };

test("ledge grab: a lip above the shoulders is hung from; shimmy at hand-over-hand speed; climb where open", () => {
  const h = harness([terrace, parapet]);
  h.position.x = 1.2;
  h.position.z = -1;
  let t = 0;
  // Run at the face and jump: the hands catch the 2.6 m lip.
  for (; t < 2 && !h.s.hang; t += DT) h.frame({ dirX: -1, jump: t > .3 && t < .3 + DT });
  assert.ok(h.s.hang, "caught the lip");
  assert.ok(h.s.hang.top - h.s.hang.feet <= TRAVERSAL.hangReach + 1e-9);
  // Climbing under the parapet is blocked: the body stays on the wall.
  for (let i = 0; i < 60; i++) h.frame({ dirX: -1 });
  assert.equal(traversalMove(h.s), "hang", "parapet blocks the climb");
  // Shimmy along +z: speed matches the parameter, height stays on the lip.
  const z0 = h.position.z;
  for (let i = 0; i < 120; i++) h.frame({ dirZ: 1 });
  assert.ok(near(h.position.z - z0, TRAVERSAL.shimmy, .02), `shimmied ${h.position.z - z0} m in 1 s`);
  assert.ok(near(h.position.y, h.s.hang.feet, 1e-9), "shimmying keeps the hang height");
  while (h.position.z < 1.4) h.frame({ dirZ: 1 });
  let climbed = false;
  for (let i = 0; i < 400 && !climbed; i++) { h.frame({ dirX: -1 }); climbed = h.s.grounded && near(h.position.y, terrace.top, 1e-6); }
  assert.ok(climbed, "climbed onto the open lip");
  // Pull-up time grows with the rise (mantleSeconds), as before.
  assert.equal(traversalPose({ hang: {} }), .3);
});

test("ledge hang: pulling away lets go and the same lip cannot catch again at once", () => {
  const h = harness([terrace]);
  h.position.x = 1.2;
  for (let t = 0; t < 2 && !h.s.hang; t += DT) h.frame({ dirX: -1, jump: t > .3 && t < .3 + DT });
  for (let i = 0; i < 30; i++) h.frame();
  const { events } = h.frame({ dirX: 1 });
  assert.ok(events.includes("drop") && !h.s.hang);
  h.frame({ dirX: -1 });
  assert.equal(h.s.hang, null, "regrab cooldown");
  assert.ok(shimmyStep({ solids: [terrace], surfaces: [] }, { x: -.13, z: 2.9, nx: 1, nz: 0, gap: .37, top: 2.6, feet: .4, solid: terrace }, .5) === null,
    "the lip ends at the terrace corner");
  assert.equal(standClear({ solids: [terrace, parapet] }, { x: -.8, z: -1, y: 2.6 }), false);
});

test("the Storm and a fall in a duel end a hang: no frozen body, no snap back to the ledge", () => {
  const hanging = () => {
    const h = harness([terrace]);
    h.position.x = 1.2;
    for (let t = 0; t < 2 && !h.s.hang; t += DT) h.frame({ dirX: -1, jump: t > .3 && t < .3 + DT });
    for (let i = 0; i < 30; i++) h.frame();
    assert.ok(h.s.hang, "hanging");
    return h;
  };
  // Celestial Storm: its gravity takes the body and the stick moves it.
  const storm = hanging(), from = { ...storm.position };
  for (let i = 0; i < 120; i++) storm.frame({ dirZ: 1, storm: true });
  assert.equal(storm.s.hang, null);
  assert.ok(storm.position.z - from.z > 1, `moved ${(storm.position.z - from.z).toFixed(2)} m in the Storm`);
  assert.ok(near(storm.position.y, 0, 1e-9) && storm.s.grounded, `fell to the ground: y ${storm.position.y}`);
  // Down in a duel: the hands let go and the body drops; after the respawn teleport (the
  // combat system's callback) it stays where it was put.
  const down = hanging();
  for (let i = 0; i < 60; i++) down.frame({ alive: false });
  assert.equal(down.s.hang, null);
  assert.ok(near(down.position.y, 0, 1e-9), `dropped: y ${down.position.y}`);
  Object.assign(down.position, { x: 5, y: 0, z: 16 });
  Object.assign(down.s, { vy: 0, vault: null, leapDirection: null, leapRecovery: 0, grounded: true });
  for (let i = 0; i < 60; i++) down.frame();
  assert.deepEqual([down.position.x, down.position.y, down.position.z], [5, 0, 16], "no snap back to the ledge");
  // The teleport callbacks (Storm entry and exit, respawn) end every move in progress,
  // including a pull-up left frozen by a fall.
  const s = Object.assign(createTraversalState(), {
    hang: {}, mantle: {}, slide: {}, wallRun: {}, plunging: true, roll: .3, stagger: .4, kickWindow: .2, jumpBuffer: .1, coyote: .05,
  });
  endTraversalMoves(s, { keepMantle: true });
  assert.ok(s.mantle && !s.hang && !s.slide && !s.wallRun && !s.plunging);
  endTraversalMoves(s);
  const fresh = createTraversalState();
  for (const key of ["hang", "mantle", "slide", "wallRun", "plunging", "roll", "stagger", "kickWindow", "jumpBuffer", "coyote"])
    assert.equal(s[key], fresh[key], key);
});

// ------------------------------------------------------------------ walls
test("wall-run and wall-kick work on any tagged face, round or flat, and only on tagged faces", () => {
  const pillar = { kind: "cyl", cx: 0, cz: 0, r: 1.2, y0: 0, top: 6, tags: ["wallrun", "wallkick"] };
  const plain = { kind: "box", cx: 0, cz: 5, hx: 3, hz: .2, y0: 0, top: 5 };
  const tagged = { ...plain, cz: 10, tags: ["wallkick"] };
  const c = { solids: [pillar, plain, tagged], surfaces: [] };
  const run = findWallRun(c, 1.6, 0, 0, -6.5, 1);
  assert.ok(run, "a tagged pillar can be run");
  assert.ok(stillOnWall(run, 1.15, -1.15, 1.2), "round faces stay runnable as they turn");
  assert.equal(findWallRun(c, 0, 5.5, 6.5, 0, 1), null, "untagged wall");
  assert.equal(findWallKick(c, 0, 5.6, 1), null, "no kick off an untagged wall");
  assert.ok(findWallKick(c, 0, 10.6, 1), "kick off a tagged wall");
  assert.equal(findWallKick(c, 0, 10.6, 1, tagged), null, "not the face the feet just left");
  // In play: a jump press beside the tagged wall kicks away from it with one wall step.
  const h = harness([tagged]);
  h.position.z = 10.65;
  h.position.y = 1;
  h.s.grounded = false;
  h.velocity.x = 3;
  const { events } = h.frame({ dirZ: 1, jump: true });
  assert.ok(events.includes("wallKick"));
  // Away from the face at the wall-step speed; 80 % of the speed along it kept (less air drag).
  assert.ok(near(h.velocity.z, PARKOUR.jumpAway, .01) && near(h.velocity.x, 2.4, .01), JSON.stringify(h.velocity));
  assert.ok(h.s.vy > PARKOUR.jumpUp - BODY.g * DT * 1.01);
});

// ------------------------------------------------------------------ traversal strikes
test("a light attack during a slide calls the core's slideStrike and the core starts it", () => {
  const h = harness();
  for (let t = 0; t < 1.5; t += DT) h.frame({ dirZ: 1, sprint: true });
  assert.ok(h.frame({ dirZ: 1, sprint: true, crouchPressed: true }).events.includes("slide"));
  h.frame({ dirZ: 1 });
  const { events, intent } = h.frame({ dirZ: 1, light: true });
  assert.equal(h.calls.slide, 1, "slideStrike() called once");
  assert.ok(events.includes("slideStrike") && intent.consumeLight, "the light press became the strike");
  for (let i = 0; i < 3 && h.snapshot.player.action !== "slideStrike"; i++) h.frame({ dirZ: 1 });
  assert.equal(h.snapshot.player.action, "slideStrike");
  // Without a slide the same press is an ordinary attack: no entry-point call.
  const g = harness();
  g.frame({ light: true });
  assert.equal(g.calls.slide, 0);
});

test("a light attack just after a wall-kick calls wallKickStrike; after the window it does not", () => {
  const wall = { kind: "box", cx: 0, cz: 0, hx: 3, hz: .2, y0: 0, top: 5, tags: ["wallkick"] };
  for (const [wait, expected] of [[.1, 1], [TRAVERSAL.kickStrikeWindow + .05, 0]]) {
    const h = harness([wall]);
    Object.assign(h.position, { x: 0, y: 1.5, z: .6 });
    h.s.grounded = false;
    h.s.vy = 2;
    assert.ok(h.frame({ dirZ: 1, jump: true }).events.includes("wallKick"));
    for (let t = DT; t < wait; t += DT) h.frame({ dirZ: 1 });
    h.frame({ dirZ: 1, light: true });
    assert.equal(h.calls.wallKick, expected, `after ${wait} s`);
    if (expected) {
      for (let i = 0; i < 3 && h.snapshot.player.action !== "wallKickStrike"; i++) h.frame({ dirZ: 1 });
      assert.equal(h.snapshot.player.action, "wallKickStrike");
    }
  }
});

// ------------------------------------------------------------------ slide
test("slide: friction-limited decay (Δv = μk·g·t), passes a 1 m gap a standing body cannot", () => {
  const beam = { kind: "box", cx: 0, cz: 6, hx: 2, hz: .15, y0: 1, top: 1.3, name: "beam" };
  const h = harness([beam]);
  for (let t = 0; t < 1.2; t += DT) h.frame({ dirZ: 1, sprint: true });
  h.frame({ dirZ: 1, sprint: true, crouchPressed: true });
  const v0 = h.velocity.z;
  for (let t = 0; t < .5 - DT / 2; t += DT) h.frame({ dirZ: 1 });
  assert.ok(near(v0 - h.velocity.z, TRAVERSAL.slideFriction * BODY.g * .5, .05), `lost ${(v0 - h.velocity.z).toFixed(3)} m/s in 0.5 s`);
  for (let t = 0; t < 1.5; t += DT) h.frame({ dirZ: 1 });
  assert.ok(h.position.z > 6.5, `slid under the beam to ${h.position.z.toFixed(2)}`);
  // Standing, the same body is stopped by the beam.
  const stand = resolveBody({ solids: [beam] }, 0, 6, 0);
  assert.ok(Math.abs(stand.z - 6) > .4, "standing height is blocked");
  assert.equal(resolveBody({ solids: [beam] }, 0, 6, 0, PARKOUR.radius, PARKOUR.step, TRAVERSAL.slideHeight).z, 6);
  // Too slow to slide: the crouch press does nothing.
  const slow = harness();
  for (let t = 0; t < .3; t += DT) slow.frame({ dirZ: .3 });
  assert.equal(slow.frame({ dirZ: .3, crouchPressed: true }).events.includes("slide"), false);
});

test("sensitivity: slide distance scales as 1/μk (v0·t − ½μk·g·t²) to the cap", () => {
  const distance = (mu) => {
    const v0 = BODY.sprint, a = mu * BODY.g, t = Math.min(TRAVERSAL.slideMax, (v0 - TRAVERSAL.slideEnd) / a);
    return v0 * t - a * t * t / 2;
  };
  const base = distance(TRAVERSAL.slideFriction);
  assert.ok(near(base, BODY.sprint - TRAVERSAL.slideFriction * BODY.g / 2, 1e-9), "capped at slideMax from a sprint");
  assert.ok(distance(.3) > base && distance(.4) < base, "less friction slides further");
  assert.ok(base > 5 && base < 6.5, `a sprint slide covers ${base.toFixed(2)} m`);
});

// ------------------------------------------------------------------ landing
test("landings: roll keeps speed for 2–5 m drops with a direction held; harder or unrolled ones stagger", () => {
  const v = (m) => -Math.sqrt(2 * BODY.g * m);
  assert.equal(landingOutcome(v(1)).kind, "soft");
  assert.equal(landingOutcome(v(3), { input: true }).kind, "roll");
  assert.equal(landingOutcome(v(3), { input: false }).kind, "hard", "3 m unrolled: absorbs speed, no stagger");
  assert.equal(landingOutcome(v(4), { input: false }).kind, "stagger");
  assert.equal(landingOutcome(v(4), { input: true, staminaOk: false }).kind, "stagger", "no stamina, no roll");
  assert.equal(landingOutcome(v(4.9), { input: true }).kind, "roll");
  assert.equal(landingOutcome(v(5.2), { input: true }).kind, "stagger", "beyond what a roll absorbs");
  assert.equal(landingOutcome(-16, { plunge: true }).kind, "plunge", "a plunge's impact is the attack");
  assert.ok(near(TRAVERSAL.staggerFall, Math.sqrt(2 * BODY.g * 3.5), 1e-12));
  // In play: the roll costs stamina from the combat pool and keeps 90 % of the run.
  const h = harness();
  h.position.y = 4;
  h.s.grounded = false;
  h.velocity.z = 4;
  let landing;
  for (let t = 0; t < 2 && !landing; t += DT) landing = h.frame({ dirZ: 1 }).step.landing;
  assert.equal(landing.kind, "roll");
  assert.ok(h.core.stamina <= 100 - TRAVERSAL.rollCost + 1e-9);
  assert.ok(h.velocity.z > 4 * .85, `kept ${h.velocity.z}`);
  // A stagger plants the body and blocks jumps until it ends.
  const g = harness();
  g.position.y = 6;
  g.s.grounded = false;
  for (let t = 0; t < 2 && !(g.s.stagger > 0); t += DT) g.frame();
  assert.equal(traversalMove(g.s), "stagger");
  assert.equal(g.frame({ jump: true }).events.includes("jump"), false);
});

test("a plunge landing with a direction held is the plunge: no roll and no roll stamina", () => {
  // Plunge landings are exempt from the roll (parameter table): the impact is the attack.
  for (const [plungeVelocity, kind, stamina] of [[-7.5, "plunge", 100], [0, "roll", 100 - TRAVERSAL.rollCost]]) {
    const h = harness();
    Object.assign(h.position, { y: .05 });
    Object.assign(h.s, { grounded: false, vy: -7.5 });
    h.velocity.x = 2;
    const { landing } = integrateTraversal(h.s, h.position, h.velocity, { dirX: 1, dirZ: 0, speed: BODY.run, alive: true, dt: 1 / 60 },
      h.env, { motion: { dx: 0, dz: 0 }, movementScale: 1, stance: false, plungeVelocity, cancelVault: false });
    assert.equal(landing.kind, kind);
    assert.equal(h.core.stamina, stamina, `${kind}: stamina ${h.core.stamina}`);
    assert.equal(h.s.roll > 0, kind === "roll");
  }
});

test("a body that drops into a box leaves back along its travel, never out of the far side", () => {
  const hedge = { kind: "box", cx: 0, cz: 0, hx: 1.7, hz: 1, y0: 0, top: .6, standable: false };
  // Travelling +z, it sinks in past the middle: the nearest face is ahead, but it leaves behind.
  const out = resolveBody({ solids: [hedge] }, 0, .4, 0, PARKOUR.radius, PARKOUR.step, PARKOUR.stand, { x: 0, z: .3 });
  assert.ok(out.z < -1, `pushed back to the near face: ${out.z}`);
  assert.ok(resolveBody({ solids: [hedge] }, 0, .4, 0).z > 1, "without a previous point: nearest face");
});

// ------------------------------------------------------------------ routes and parameters
test("headless feasibility: every authored route completes and fails without each required move", () => {
  const results = checkRoutes();
  for (const r of results) {
    assert.ok(r.run.completed, `${r.id}: ${r.run.reason}`);
    for (const w of r.without) assert.equal(w.completed, false, `${r.id} completed without ${w.disabled[0]}`);
  }
  // Together the routes require every move with a physical test course.
  const required = new Set(ROUTES.flatMap((r) => r.requires));
  for (const move of ["sprint", "longJump", "highJump", "mantle", "ledgeGrab", "climb", "shimmy", "wallRun", "wallKick", "slide", "roll"])
    assert.ok(required.has(move), `${move} is required by some route`);
  for (const move of required) assert.ok(MOVES.includes(move));
});

test("parameter table: every movement value has a unit, a kind and a source; DEVELOPMENT.md carries it", async () => {
  const rows = parameterRows();
  assert.ok(rows.length > 60);
  for (const r of rows) {
    assert.ok(r.kind && r.source, `${r.table}.${r.key} has no source`);
    assert.ok(["measured", "derived", "estimate", "gameplay exception"].includes(r.kind), r.kind);
  }
  for (const key of ["coyote", "jumpBuffer"])
    assert.equal(rows.find((r) => r.table === "TRAVERSAL" && r.key === key).kind, "gameplay exception");
  const doc = await readFile(new URL("../DEVELOPMENT.md", import.meta.url), "utf8");
  assert.ok(doc.includes(parameterMarkdown()), "DEVELOPMENT.md parameter table is stale: run node scripts/movement-parameters.mjs --write");
});
