// Traversal moveset: the player's body step, shared by the game and the headless checks.
//
// The player system reads input, runs `traversalIntent` (jumps, slides, wall-kicks and the
// traversal strikes they hand to combat), steps combat, then runs `integrateTraversal`
// (locomotion, collision, ledges, wall-runs, gravity and landing). The feasibility check in
// scripts/traversal-feasibility.mjs drives the same two calls with scripted input, so a
// route that completes there completes with the game's own rules.
//
// Units: metres, seconds, m/s. Pure: no three.js or DOM. Every value below has a source or
// is a named gameplay exception in src/movement-parameters.js and DEVELOPMENT.md.
import { BODY, dragFactor, followsGround, landingRetention, pushOff, stepLocomotion } from "./locomotion-physics.js";
import {
  PARKOUR, findKick, findMantle, findWallKick, findWallRun, followWall, headroom, ledgeFace, mantlePose,
  mantleSeconds, resolveBody, shimmyStep, standClear, stillOnWall, surfaceHeight, topAt,
} from "./parkour.js";
import { findVault, movePastVaultBarriers, vaultBarrierFloor, vaultPose } from "./vault.js";

const fall = (metres) => Math.sqrt(2 * BODY.g * metres);

export const TRAVERSAL = Object.freeze({
  // Sprint: phases on the force-velocity curve, cost drawn from combat stamina.
  sprintDrive: .6,          // share of top speed: below it the sprinter is in the drive phase
  sprintTop: .95,           // share of top speed: above it the maximal-velocity phase
  sprintCost: 6,            // stamina per second of sprinting (gameplay exception)
  sprintResume: 25,         // stamina needed to sprint again after running dry (gameplay exception)
  // Jumps.
  leapRunUp: 3,             // m/s approach that unlocks the full running-jump takeoff
  highGain: .15,            // (m/s)² of vertical takeoff gained per (m/s)² of approach
  highKeep: .5,             // share of approach speed kept through a high-jump plant
  coyote: .1,               // s after leaving an edge that a jump still counts (gameplay exception)
  jumpBuffer: .12,          // s a jump press waits for the ground (gameplay exception)
  // Ledges.
  hangMin: .82 * BODY.height, // ledge above shoulder height: the body hangs instead of pulling straight over
  hangReach: BODY.reach - .1, // feet below the lip when hanging from the fingers
  catch: .18,               // s to absorb the catch before climbing or shimmying
  shimmy: .5,               // m/s hand-over-hand along a lip
  regrab: .35,              // s after letting go before the hands can catch again
  // Walls.
  kickStrikeWindow: .35,    // s after a wall-kick that a light attack becomes the wall-kick strike
  // Slide.
  slideMin: 3,              // m/s needed to drop into a slide
  slideFriction: .35,       // kinetic friction, robe on stone or packed earth
  slideHeight: .85,         // m body height while sliding (leaning back on one hip)
  slideMax: 1,              // s a slide lasts at most before standing (gameplay exception)
  slideEnd: BODY.walk,      // m/s: slower than a walk the slide is over
  crawl: .8,                // m/s scooting on through a low gap that has no headroom to stand
  // Landing.
  rollCost: 10,             // stamina for a roll (gameplay exception)
  roll: .55,                // s a parkour roll takes
  rollKeep: .9,             // share of horizontal speed a roll keeps
  rollMax: fall(5),         // fall speed above which even a roll cannot absorb the impact
  staggerFall: fall(3.5),   // fall speed above which an unrolled landing staggers
  stagger: .7,              // s of stagger after a hard landing
});

/** Moves the feasibility check can disable to prove a route needs them. */
export const MOVES = Object.freeze([
  "sprint", "longJump", "highJump", "coyote", "jumpBuffer", "mantle", "ledgeGrab", "climb", "shimmy",
  "climbKick", "wallRun", "wallKick", "slide", "roll", "vault",
]);

/** Fields the player state carries for traversal (merged into createPlayerState). */
export function createTraversalState() {
  return {
    vy: 0,
    grounded: true,
    jumpRequested: false,
    vault: null,
    leapDirection: null,
    leapRecovery: 0,
    wallRun: null,
    mantle: null,
    kickUsed: false,
    slide: null,
    hang: null,
    roll: 0,
    stagger: 0,
    coyote: 0,
    jumpBuffer: 0,
    kickWindow: 0,
    regrab: 0,
    leftWall: null,
    wallRunsThisAir: 0,
    sprinting: false,
    sprintExhausted: false,
    sprintPhase: null,
    plunging: false,
    lastJump: null,
  };
}

/**
 * Ends every traversal move in progress. A teleport (Celestial Storm entry or exit, respawn)
 * calls it so no hang, climb, slide, wall-run, plunge, roll or stagger resumes at the new
 * place; the body step also calls it while the Storm owns the body or the player is down
 * (keeping a pull-up frozen there, as the base game did, until the respawn teleport).
 */
export function endTraversalMoves(s, { keepMantle = false } = {}) {
  if (!keepMantle) s.mantle = null;
  s.hang = null;
  s.slide = null;
  s.wallRun = null;
  s.plunging = false;
  s.roll = 0;
  s.stagger = 0;
  s.kickUsed = false;
  s.kickWindow = 0;
  s.leftWall = null;
  s.wallRunsThisAir = 0;
  s.coyote = 0;
  s.jumpBuffer = 0;
  s.regrab = 0;
}

/** Sprint phase from the share of top speed reached: drive, transition, then maximal velocity. */
export function sprintPhase(share, tuning = TRAVERSAL) {
  if (share < tuning.sprintDrive) return "drive";
  return share < tuning.sprintTop ? "transition" : "top";
}

/**
 * Vertical takeoff and kept horizontal share for a jump from `approach` m/s of run-up.
 * Long: the approach step adds the arm-swing gain up to the running-leap takeoff and keeps
 * all horizontal speed. High: a lowered penultimate step converts approach speed into lift
 * (v² = v_jump² + k·u²) and the plant bleeds horizontal speed.
 * With the long jump disabled the base game's rule applies: `sprint` (sprint held with a
 * direction) takes off at the running leap, anything else at the standing jump.
 */
export function takeoff(approach, kind = "long", { longJump = true, highJump = true, sprint = false } = {}, tuning = TRAVERSAL) {
  const u = Math.max(0, approach);
  const long = longJump ? BODY.jump + (BODY.leap - BODY.jump) * Math.min(1, u / tuning.leapRunUp)
    : sprint ? BODY.leap : BODY.jump;
  if (kind !== "high" || !highJump) return { vy: long, keep: 1, kind: "long" };
  const high = Math.sqrt(BODY.jump ** 2 + tuning.highGain * u * u);
  return high > long ? { vy: high, keep: tuning.highKeep, kind: "high" } : { vy: long, keep: 1, kind: "long" };
}

/** Landing outcome for a touchdown at `fallSpeed` (negative m/s). */
export function landingOutcome(fallSpeed, { input, rollAllowed = true, staminaOk = true, plunge = false } = {}, tuning = TRAVERSAL) {
  const impact = Math.max(0, -fallSpeed);
  if (plunge) return { kind: "plunge", keep: landingRetention(fallSpeed) };
  if (impact > tuning.rollMax) return { kind: "stagger", keep: 0 };
  if (impact > PARKOUR.rollFall && input && rollAllowed && staminaOk) return { kind: "roll", keep: tuning.rollKeep };
  if (impact > tuning.staggerFall) return { kind: "stagger", keep: 0 };
  return { kind: impact > PARKOUR.rollFall ? "hard" : "soft", keep: landingRetention(fallSpeed) };
}

/** Procedural pose for moves that have no clip yet: vault-layer progress, or undefined. */
export function traversalPose(s, tuning = TRAVERSAL) {
  if (s.hang) return .3; // brace: arms up on the lip
  if (s.slide) return .45; // gathered knees
  if (s.roll > 0) return .3 + .4 * (1 - s.roll / tuning.roll); // tuck through the roll
  return undefined;
}

/** Name of the traversal move the body is in, for animation and tests. */
export function traversalMove(s) {
  if (s.mantle) return "climb";
  if (s.hang) return s.hang.moving ? "shimmy" : "hang";
  if (s.slide) return "slide";
  if (s.roll > 0) return "roll";
  if (s.stagger > 0) return "stagger";
  if (s.wallRun) return "wallRun";
  return null;
}

const enabled = (env, move) => !env.disabled?.has(move);

/** Start a climb from the current hang over its lip. Returns false when the top is blocked. */
function climbFromHang(s, position, env) {
  const h = s.hang, course = env.course;
  let land = { x: h.x - h.nx * (h.gap + .5), z: h.z - h.nz * (h.gap + .5) };
  land.y = topAt(course, land.x, land.z);
  if (Math.abs(land.y - h.top) > .35) {
    land = { x: h.x - h.nx * (h.gap + .2), z: h.z - h.nz * (h.gap + .2), y: h.top };
  }
  // The body rolls over the lip to the landing: both must be open (a parapet blocks it).
  const lip = { x: h.x - h.nx * (h.gap + .15), z: h.z - h.nz * (h.gap + .15), y: h.top };
  if (!standClear(course, lip) || !standClear(course, land)) return false;
  s.mantle = { from: { x: position.x, y: position.y, z: position.z }, to: land, t: 0, seconds: mantleSeconds(land.y - position.y) };
  s.hang = null;
  env.record?.("mantles");
  return true;
}

/**
 * Before combat steps: sprint intent, slides, jumps (buffered, coyote, long and high),
 * wall-jumps and wall-kicks, and the traversal strikes handed to combat.
 * input: { dirX, dirZ, sprintHeld, crouchPressed, crouchHeld, lightPressed, alive, mayVault, storm, dt }
 * env:   { course, height, barriers, stamina?: { value, spend(n) }, strikes?: { slide(), wallKick() },
 *          disabled?: Set, record?(name) }
 * Returns { speed, sprinting, consumeLight, events }.
 */
export function traversalIntent(s, position, velocity, input, env) {
  const { dirX, dirZ } = input, events = [];
  const magnitude = Math.hypot(dirX, dirZ);
  const carried = Math.hypot(velocity.x, velocity.z);
  if (!input.storm && env.stamina && s.sprintExhausted && env.stamina.value >= TRAVERSAL.sprintResume)
    s.sprintExhausted = false;
  const sprint = input.sprintHeld && (input.storm || (enabled(env, "sprint") && !s.sprintExhausted &&
    !s.slide && !s.hang && !(s.stagger > 0)));
  const speed = sprint ? BODY.sprint : BODY.run;
  s.sprinting = sprint && magnitude > .05;
  const out = { speed, sprinting: false, consumeLight: false, events };
  if (input.storm) {
    // Celestial Storm owns jumping and attacks; only sprint speed applies there.
    s.jumpRequested = false;
    out.sprinting = speed === BODY.sprint && carried > BODY.run;
    return out;
  }
  if (s.jumpRequested) {
    if (input.alive) s.jumpBuffer = enabled(env, "jumpBuffer") ? TRAVERSAL.jumpBuffer : 1e-6;
    s.jumpRequested = false;
  }
  // Slide: drop onto a hip from a run; it then runs its course on friction.
  if (input.crouchPressed && s.grounded && !s.slide && !s.vault && !s.mantle && !s.hang && !(s.stagger > 0) &&
      input.alive && enabled(env, "slide") && carried >= TRAVERSAL.slideMin) {
    s.slide = { t: 0, x: velocity.x / carried, z: velocity.z / carried };
    events.push("slide");
  }
  if (s.jumpBuffer > 0) {
    let used = null;
    if (s.hang) {
      if (s.hang.t >= TRAVERSAL.catch && enabled(env, "climb") && climbFromHang(s, position, env)) used = "climb";
    } else if (s.wallRun) {
      // Wall-jump: keep the run's momentum and kick away from the face.
      const along = Math.max(5, carried);
      velocity.x = s.wallRun.tx * along * .8 + s.wallRun.nx * PARKOUR.jumpAway;
      velocity.z = s.wallRun.tz * along * .8 + s.wallRun.nz * PARKOUR.jumpAway;
      s.vy = PARKOUR.jumpUp;
      // The feet just pushed off this face: it cannot catch the body again this jump.
      s.leftWall = s.wallRun.solid;
      s.wallRun = null;
      s.kickUsed = false;
      s.kickWindow = TRAVERSAL.kickStrikeWindow;
      used = "wallJump";
    } else if (!s.grounded && !s.mantle && !s.vault && enabled(env, "wallKick") && env.course) {
      const kick = findWallKick(env.course, position.x, position.z, position.y, s.leftWall);
      if (kick) {
        // Wall-kick: one foot drives off a tagged face. Speed along the face is kept as in
        // a wall-jump; the push away and the rise are one wall step.
        const tx = -kick.nz, tz = kick.nx, along = velocity.x * tx + velocity.z * tz;
        velocity.x = tx * along * .8 + kick.nx * PARKOUR.jumpAway;
        velocity.z = tz * along * .8 + kick.nz * PARKOUR.jumpAway;
        s.vy = PARKOUR.jumpUp;
        s.leftWall = kick.solid;
        s.kickUsed = false;
        s.kickWindow = TRAVERSAL.kickStrikeWindow;
        used = "wallKick";
      }
    }
    const coyote = !s.grounded && s.coyote > 0 && enabled(env, "coyote");
    if (!used && (s.grounded || coyote) && input.alive && !s.mantle && !s.hang && !(s.stagger > 0)) {
      if (input.mayVault && enabled(env, "vault") && env.barriers)
        s.vault = findVault(position, dirX, dirZ, env.barriers, env.height);
      const high = Boolean(input.crouchHeld || s.slide);
      const longJump = enabled(env, "longJump");
      // The base game's sprint jump: sprint speed with a direction held.
      const sprintJump = sprint && magnitude > .6;
      const t = takeoff(carried, high ? "high" : "long", { longJump, highJump: enabled(env, "highJump"), sprint: sprintJump });
      const leaping = longJump ? magnitude > .6 && (input.sprintHeld || carried >= TRAVERSAL.leapRunUp) : sprintJump;
      s.leapDirection = leaping ? { x: dirX / magnitude, z: dirZ / magnitude } : null;
      s.leapRecovery = 0;
      // Keep the ordinary jump impulse until combat has accepted the vault.
      s.vy = t.vy;
      if (!s.vault) {
        velocity.x *= t.keep;
        velocity.z *= t.keep;
        pushOff(velocity, dirX, dirZ, speed);
      }
      s.slide = null;
      s.grounded = false;
      // Buffered: the press came on an earlier frame than the takeoff.
      const buffered = s.jumpBuffer < TRAVERSAL.jumpBuffer - (input.dt ?? 0) / 2 && s.jumpBuffer > 1e-6;
      s.lastJump = { kind: t.kind, vy: t.vy, approach: carried, coyote, buffered };
      used = t.kind === "high" ? "highJump" : "jump";
    }
    if (used) {
      s.jumpBuffer = 0;
      s.coyote = 0;
      events.push(used);
    }
  }
  // Traversal strikes: a light attack during a slide or just after a wall-kick.
  if (input.lightPressed && input.alive) {
    if (s.slide && s.grounded && env.strikes?.slide?.()) {
      out.consumeLight = true;
      events.push("slideStrike");
    } else if (s.kickWindow > 0 && !s.grounded && env.strikes?.wallKick?.()) {
      out.consumeLight = true;
      s.kickWindow = 0;
      events.push("wallKickStrike");
    }
  }
  out.sprinting = speed === BODY.sprint && carried > BODY.run && !s.slide;
  return out;
}

/**
 * After combat steps: moves the body one frame. Mutates `position` ({x,y,z}) and `s`.
 * input: { dirX, dirZ, speed, jumpHeld, crouchPressed, storm, alive, dt }
 * combat: { motion: {dx, dz, vertical?, gravity?}, movementScale, stance, plungeVelocity,
 *           cancelVault, resolveBody?() }
 * env: as traversalIntent plus { clamp?, wind?(x, z), stormHeight?, stormLanding?(), noRelief? }
 */
export function integrateTraversal(s, position, velocity, input, env, combat) {
  const { dirX, dirZ, dt } = input, storm = Boolean(input.storm), course = env.course;
  // A hang or slide only steps on the ground of the valley with the player up: the Storm or
  // a fall in a duel ends it, so gravity takes the body instead of freezing it in place.
  if (storm) endTraversalMoves(s);
  else if (!input.alive) endTraversalMoves(s, { keepMantle: true });
  const events = [];
  const wasGrounded = s.grounded;
  const beforeX = position.x, beforeZ = position.z;
  const height = storm ? env.stormHeight : env.height;
  const staggered = s.stagger > 0;
  if (s.vault && (storm || combat.cancelVault)) s.vault = null;
  if (s.vault) {
    s.vault.elapsed += dt;
    s.vy = 0;
    s.leapDirection = null;
  }
  let vaultFrame = s.vault ? vaultPose(s.vault, s.vault.elapsed) : null;
  // ------------------------------------------------------------ horizontal velocity
  if (vaultFrame) velocity.x = velocity.z = velocity.ax = velocity.az = 0;
  else if (s.slide) {
    const slide = s.slide;
    slide.t += dt;
    let v = Math.max(0, velocity.x * slide.x + velocity.z * slide.z);
    if (s.grounded) v = Math.max(0, v - TRAVERSAL.slideFriction * BODY.g * dt);
    else v *= dragFactor(v, dt);
    // Under a low gap there is no room to stand: scoot on until clear.
    const cramped = course && headroom(course, position.x, position.z, position.y) < PARKOUR.stand;
    if (cramped) v = Math.max(v, TRAVERSAL.crawl);
    velocity.x = slide.x * v;
    velocity.z = slide.z * v;
    velocity.ax = velocity.az = 0;
    if (!cramped && (slide.t >= TRAVERSAL.slideMax || v <= TRAVERSAL.slideEnd || !s.grounded)) s.slide = null;
  } else stepLocomotion(velocity, {
    dirX: staggered ? 0 : dirX, dirZ: staggered ? 0 : dirZ,
    maxSpeed: input.speed * combat.movementScale, grounded: s.grounded, dt,
    stance: combat.stance, height, x: position.x, z: position.z,
  });
  if (s.wallRun && !vaultFrame) {
    // Running the wall: momentum is redirected along the face.
    followWall(s.wallRun, position.x, position.z);
    const along = Math.max(6.2, Math.hypot(velocity.x, velocity.z));
    velocity.x = s.wallRun.tx * along;
    velocity.z = s.wallRun.tz * along;
  }
  if (s.mantle || s.hang) velocity.x = velocity.z = velocity.ax = velocity.az = 0;
  // ------------------------------------------------------------ position and collision
  const clamp = env.clamp ?? 70;
  const nextX = Math.max(-clamp, Math.min(clamp, position.x + velocity.x * dt + combat.motion.dx));
  const nextZ = Math.max(-clamp, Math.min(clamp, position.z + velocity.z * dt + combat.motion.dz));
  const barriers = env.barriers ?? [];
  const destination = vaultFrame ?? movePastVaultBarriers(position, nextX, nextZ, barriers);
  position.x = destination.x;
  position.z = destination.z;
  if (!storm) {
    const beforePush = { x: position.x, y: vaultFrame?.y ?? position.y, z: position.z };
    combat.resolveBody?.();
    if (beforePush.x !== position.x || beforePush.z !== position.z) {
      if (vaultFrame) {
        position.y = vaultFrame.y;
        vaultFrame = null;
        s.vault = null;
        s.vy = 0;
      }
      const corrected = movePastVaultBarriers(beforePush, position.x, position.z, barriers);
      position.x = corrected.x;
      position.z = corrected.z;
    }
    if (!vaultFrame && !s.mantle && !s.hang && course) {
      // Scenery is solid: slide along walls, posts and lanterns instead of passing through.
      const body = resolveBody(course, position.x, position.z, position.y, PARKOUR.radius, PARKOUR.step,
        s.slide ? TRAVERSAL.slideHeight : PARKOUR.stand, { x: beforeX, z: beforeZ });
      position.x = body.x;
      position.z = body.z;
    }
  }
  const terrain = height(position.x, position.z);
  const ground = Math.max(
    vaultBarrierFloor(position, terrain, barriers),
    storm || !course ? -Infinity : surfaceHeight(course, position.x, position.z, position.y),
  );
  const jumpHeld = Boolean(input.jumpHeld);
  // Jump held while falling glides from that frame, as in the base game. The one exception
  // is a press still waiting in the jump buffer that reaches the ground before the buffer
  // runs out (falling on at the current speed): it is the jump on landing, and gliding
  // would slow the fall until the buffer expired.
  const bufferReach = s.jumpBuffer * (Math.max(0, -s.vy) + BODY.g * s.jumpBuffer / 2);
  const landingPress = enabled(env, "jumpBuffer") && s.jumpBuffer > 0 && position.y - ground <= bufferReach;
  const gliding = jumpHeld && s.vy < 0 && !env.noRelief && !landingPress;
  const wind = !env.noRelief && Boolean(env.wind?.(position.x, position.z));
  let landed = false;
  const fallSpeed = s.vy;
  const hasInput = Math.hypot(dirX, dirZ) > .3;
  // ------------------------------------------------------------ ledges and walls
  if (!storm && !vaultFrame && input.alive && course) {
    if (s.mantle) {
      s.mantle.t += dt / s.mantle.seconds;
      const p = mantlePose(s.mantle.from, s.mantle.to, s.mantle.t);
      position.x = p.x; position.y = p.y; position.z = p.z;
      s.vy = 0;
      if (s.mantle.t >= 1) {
        position.y = s.mantle.to.y;
        s.mantle = null;
        s.grounded = true;
      }
    } else if (s.hang) {
      stepHang(s, position, input, env, events);
    } else if (!s.grounded) {
      const feet = position.y;
      let ledge = hasInput && s.vy < 4.5 && !s.wallRun && !(s.regrab > 0) &&
        findMantle(course, position.x, position.z, dirX, dirZ, feet);
      if (ledge) {
        const rise = ledge.y - feet;
        // A hang only needs the lip; pulling straight over needs room to stand on top.
        if (rise > TRAVERSAL.hangMin ? !enabled(env, "ledgeGrab") : !enabled(env, "mantle") || !standClear(course, ledge))
          ledge = null;
        else if (rise > TRAVERSAL.hangMin) {
          // Hands catch the lip above the shoulders: hang, then climb, shimmy or let go.
          const face = ledgeFace(course, position.x, position.z, dirX, dirZ, ledge.y);
          const gap = PARKOUR.radius + .05;
          const off = face.solid ? gap - face.distance : 0;
          const hx = position.x + face.nx * off, hz = position.z + face.nz * off;
          const below = Math.max(env.height(hx, hz), surfaceHeight(course, hx, hz, feet));
          s.hang = {
            x: hx, z: hz, nx: face.nx, nz: face.nz, solid: face.solid, gap, top: ledge.y,
            feet: Math.max(below, ledge.y - TRAVERSAL.hangReach), t: 0, moving: false,
            from: { x: position.x, y: position.y, z: position.z },
          };
          s.wallRun = null;
          s.leapDirection = null;
          s.slide = null;
          s.vy = 0;
          events.push("ledgeGrab");
          stepHang(s, position, input, env, events);
        } else {
          s.mantle = { from: { x: position.x, y: position.y, z: position.z }, to: ledge, t: 0, seconds: mantleSeconds(ledge.y - feet) };
          s.wallRun = null;
          s.leapDirection = null;
          env.record?.("mantles");
          events.push("mantle");
        }
      }
      if (!ledge) {
        const kick = !s.kickUsed && hasInput && enabled(env, "climbKick") &&
          findKick(course, position.x, position.z, dirX, dirZ, feet);
        if (kick) {
          s.vy = Math.max(s.vy, PARKOUR.kickSpeed);
          s.kickUsed = true;
          events.push("climbKick");
        }
        if (!s.wallRun && s.sprinting && hasInput && s.wallRunsThisAir < 2 && enabled(env, "wallRun")) {
          const run = findWallRun(course, position.x, position.z, velocity.x, velocity.z, feet);
          if (run && run.solid !== s.leftWall) {
            s.wallRun = { ...run, t: 0 };
            s.wallRunsThisAir += 1;
            // The first foot on the wall pushes up; it never takes away the jump's rise.
            s.vy = Math.max(s.vy, PARKOUR.runLift);
            env.record?.("wallRuns");
            events.push("wallRun");
          }
        }
        if (s.wallRun) {
          s.wallRun.t += dt;
          if (s.wallRun.t > PARKOUR.runTime || !hasInput ||
              !stillOnWall(s.wallRun, position.x, position.z, feet)) s.wallRun = null;
        }
      }
    }
  }
  if (s.grounded || storm) {
    s.wallRun = null;
    s.kickUsed = false;
    s.wallRunsThisAir = 0;
    s.leftWall = null;
  }
  // ------------------------------------------------------------ vertical
  if (s.mantle || s.hang) {
    // The pull-up or the hang owns the body this frame.
  } else if (vaultFrame) {
    position.y = vaultFrame.y;
    s.grounded = landed = vaultFrame.progress === 1;
    if (landed) {
      s.vault = null;
      s.vy = 0;
    }
  } else {
    // Thermal lift remains active through upward motion; otherwise velocity oscillates at the apex.
    const catchingWind = wind && !s.grounded && position.y <= ground + 30 && jumpHeld;
    if (storm) {
      if (combat.motion.vertical !== null && combat.motion.vertical !== undefined) s.vy = combat.motion.vertical;
      s.vy -= dt * 20 * (combat.motion.gravity ?? 1);
    } else if (s.wallRun) {
      s.vy -= dt * PARKOUR.runGravity;
    } else {
      // Real gravity and quadratic air drag. Gliding and thermals are the game's
      // deliberate non-physical abilities on top of the baseline.
      s.vy += dt * (catchingWind ? 5 : gliding ? -2 : -BODY.g);
      s.vy *= dragFactor(Math.abs(s.vy), dt);
      if (gliding) s.vy = Math.max(s.vy, -2.2);
      s.vy = Math.min(s.vy, 8);
    }
    // Combat arts: a plunge drives the fall (overrides glide and thermals).
    if (!storm && combat.plungeVelocity < 0) {
      s.vy = Math.min(s.vy, combat.plungeVelocity);
      s.plunging = true;
    }
    position.y += s.vy * dt;
    if (!storm && catchingWind && position.y > ground + 30) {
      position.y = ground + 30;
      s.vy = Math.min(s.vy, 0);
    }
    // Follow short downhill steps so sprinting over a slope keeps the jump input live.
    const followsSlope = followsGround({
      wasGrounded, vy: s.vy, clearance: position.y - ground,
      travel: Math.hypot(position.x - beforeX, position.z - beforeZ),
    });
    landed = position.y <= ground && !wasGrounded;
    if (position.y <= ground || followsSlope) {
      position.y = ground;
      s.vy = 0;
      s.grounded = true;
      if (storm && landed) env.stormLanding?.();
    } else s.grounded = false;
  }
  if (landed && s.leapDirection) s.leapRecovery = .34;
  let landing = null;
  if (landed && !vaultFrame) {
    // Touchdown: legs absorb part of the horizontal momentum. Holding a direction through
    // a hard landing becomes a roll that keeps the run going (stamina allowing); a harder
    // landing without one, or beyond what a roll absorbs, staggers. Plunge landings are
    // exempt (the impact is the attack): no roll and no roll stamina.
    const wantsRoll = !storm && !s.plunging && hasInput && enabled(env, "roll") &&
      -fallSpeed > PARKOUR.rollFall && -fallSpeed <= TRAVERSAL.rollMax;
    const staminaOk = !wantsRoll || !env.stamina || env.stamina.spend(TRAVERSAL.rollCost);
    landing = storm
      ? { kind: "soft", keep: landingRetention(fallSpeed) }
      : landingOutcome(fallSpeed, { input: hasInput, rollAllowed: enabled(env, "roll"), staminaOk, plunge: s.plunging });
    velocity.x *= landing.keep;
    velocity.z *= landing.keep;
    if (landing.kind === "roll") s.roll = TRAVERSAL.roll;
    if (landing.kind === "stagger") {
      s.stagger = TRAVERSAL.stagger;
      velocity.ax = velocity.az = 0;
    }
    events.push(landing.kind === "roll" || landing.kind === "stagger" ? landing.kind : "land");
  }
  // Walls and clamps stop the body: keep velocity consistent with where it actually went.
  if (dt > 0 && !vaultFrame && !s.hang) {
    const movedX = (position.x - beforeX - combat.motion.dx) / dt;
    const movedZ = (position.z - beforeZ - combat.motion.dz) / dt;
    if (Math.abs(movedX) < Math.abs(velocity.x)) velocity.x = movedX;
    if (Math.abs(movedZ) < Math.abs(velocity.z)) velocity.z = movedZ;
  }
  if (s.grounded || storm || !input.alive) s.leapDirection = null;
  // ------------------------------------------------------------ timers
  if (s.grounded) {
    s.coyote = 0;
    s.plunging = false;
  } else if (wasGrounded && !s.mantle && !s.hang && !s.vault) s.coyote = TRAVERSAL.coyote;
  else s.coyote = Math.max(0, s.coyote - dt);
  if (staggered) s.stagger = Math.max(0, s.stagger - dt);
  if (!landing && s.roll > 0) s.roll = Math.max(0, s.roll - dt);
  s.jumpBuffer = Math.max(0, s.jumpBuffer - dt);
  s.kickWindow = s.grounded ? 0 : Math.max(0, s.kickWindow - dt);
  s.regrab = Math.max(0, s.regrab - dt);
  // Sprint cost comes out of the combat stamina pool; running dry drops to a run.
  const carried = Math.hypot(velocity.x, velocity.z);
  if (!storm && s.sprinting && s.grounded && carried > BODY.run && env.stamina && dt > 0) {
    if (!env.stamina.spend(TRAVERSAL.sprintCost * dt)) {
      s.sprintExhausted = true;
      events.push("exhausted");
    }
  }
  s.sprintPhase = s.sprinting && s.grounded && !s.slide ? sprintPhase(carried / BODY.sprint) : null;
  return { landed, vaultFrame, landing, fallSpeed, events, beforeX, beforeZ, ground };
}

/** One frame on a ledge: catch, then climb (toward), shimmy (sideways) or let go (away). */
function stepHang(s, position, input, env, events) {
  const h = s.hang, { dirX, dirZ, dt } = input;
  h.t += dt;
  s.vy = 0;
  const u = Math.min(1, h.t / TRAVERSAL.catch), ease = u * u * (3 - 2 * u);
  position.x = h.from.x + (h.x - h.from.x) * ease;
  position.z = h.from.z + (h.z - h.from.z) * ease;
  position.y = h.from.y + (h.feet - h.from.y) * ease;
  h.moving = false;
  if (h.t < TRAVERSAL.catch) return;
  const toward = -(dirX * h.nx + dirZ * h.nz), side = dirX * -h.nz + dirZ * h.nx;
  if (toward > .5 && enabled(env, "climb")) {
    if (climbFromHang(s, position, env)) { events.push("climb"); return; }
  }
  if (toward < -.5 || input.crouchPressed) {
    // Let go: drop straight down the face.
    s.hang = null;
    s.regrab = TRAVERSAL.regrab;
    events.push("drop");
    return;
  }
  if (Math.abs(side) > .3 && enabled(env, "shimmy")) {
    const step = shimmyStep(env.course, h, Math.sign(side) * Math.min(1, Math.abs(side)) * TRAVERSAL.shimmy * dt);
    if (step) {
      Object.assign(h, step, { moving: true });
      h.from = { x: h.x, y: h.feet, z: h.z };
      position.x = h.x;
      position.z = h.z;
      position.y = h.feet;
    }
  }
}
