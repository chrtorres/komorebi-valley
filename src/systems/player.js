// Player system: keyboard, pointer and Xbox input and the combat step around the traversal
// body step (src/traversal.js: locomotion, vault, parkour, gravity and landing), which the
// headless feasibility check drives with the same rules.
import { steerFacing } from "../locomotion-physics.js";
import {
  createTraversalState, endTraversalMoves, integrateTraversal, traversalIntent, traversalMove, traversalPose,
} from "../traversal.js";
import { orbitPitch } from "../camera-orbit.js";
import { deadzone, connectedGamepad } from "../journey.js";
import { ORDER } from "./order.js";

// Player state shared by the hub's callbacks (respawn, Storm moves, visibility) and the
// player, character, journey and camera systems. Callbacks mutate it mid-frame, so systems
// read and write these fields directly rather than caching them.
export function createPlayerState() {
  return {
    restored: [],
    yaw: 0,
    pitch: 0,
    saveError: false,
    contemplating: false,
    landingDip: 0,
    // Horizontal body velocity (m/s); input accelerates it instead of setting it.
    bodyVelocity: { x: 0, z: 0 },
    keys: new Set(),
    padJumpNeedsRelease: false,
    resetWarriorMotion: false,
    traveledThisFrame: false,
    previous: [],
    // Manual look input pauses the camera's lazy follow behind the direction of travel.
    lastLook: -Infinity,
    crouchRequested: false,
    traversalEvents: [],
    ...createTraversalState(),
  };
}

// Slide / crouch binding: X on the keyboard, left-stick click on an Xbox pad.
export const CROUCH_KEY = "KeyX";
export const CROUCH_BUTTON = 10;

/** The world, combat and mission hooks the traversal step reads (built once per player system). */
function traversalEnv(ctx) {
  return {
    course: null,
    height: ctx.height,
    barriers: ctx.world.vaultBarriers,
    stormHeight: ctx.storm.height,
    stormLanding: () => ctx.storm.landing(),
    wind: (x, z) => WIND_ZONES.some((w) => Math.hypot(w.x - x, w.z - z) < w.radius),
    record: (name) => ctx.mission.record(name),
    // One stamina pool: sprint and roll costs go through the combat core.
    stamina: { get value() { return ctx.combat.core.stamina; }, spend: (n) => ctx.combat.core.spendStamina(n) },
    // Traversal strikes are combat-core entry points, queued like input edges.
    strikes: { slide: () => ctx.combat.core.slideStrike(), wallKick: () => ctx.combat.core.wallKickStrike() },
  };
}

/** Refresh the per-frame fields of the shared traversal env, as a fresh build would read them. */
function refreshTraversalEnv(env, ctx) {
  env.course = ctx.storm.active ? null : ctx.freeRun.course;
  env.height = ctx.height;
  env.barriers = ctx.world.vaultBarriers;
  env.stormHeight = ctx.storm.height;
  return env;
}

/** True when the latched duel input holds any combat action (or the core has one queued). */
function hasCombatIntent(input, core) {
  return Boolean(input && (input.light || input.heavy || input.heavyHeld ||
    input.heavyRelease || input.guard || input.dodge || input.lock || core.hasPendingAction));
}

const WIND_ZONES = [
  { x: 10, z: -20, radius: 8 },
  { x: -28, z: -50, radius: 7 }, // matches the second current in valley-world.js
];

export function createPlayerSystem() {
  const windZones = WIND_ZONES;
  let freeFacing = null;
  let drag = null;
  // Built on the first frame (every system has initialised by then) and mutated after.
  let env = null, combatStep = null, resolveDuelBody = null;

  return {
    name: "player",
    order: ORDER.player,
    init(ctx) {
      const s = ctx.state;
      ctx.contemplate = () => {
        s.contemplating = !s.contemplating;
        ctx.notice(
          s.contemplating
            ? "Breathe. There is nowhere else you need to be."
            : "The path is waiting.",
        );
      };
      addEventListener("keydown", (e) => {
        if (["Space", "ArrowUp", "ArrowDown", "AltLeft", "AltRight"].includes(e.code))
          e.preventDefault();
        if (e.repeat) return;
        s.keys.add(e.code);
        if (ctx.storm.active) ctx.storm.keyDown(e.code);
        else ctx.combat.keyDown(e.code);
        if (e.code === "KeyE") ctx.interact();
        // Airborne presses are buffered; the traversal step decides what a press does.
        if (e.code === "Space" && !ctx.storm.active && ctx.combat.alive)
          s.jumpRequested = true;
        if (e.code === CROUCH_KEY && !ctx.storm.active) s.crouchRequested = true;
        if (e.code === "KeyC") ctx.contemplate();
        if (e.code === "KeyT" && ctx.storm.active && !ctx.storm.menuOpen) ctx.hud.transition(() => ctx.storm.leave(), "pass");
      });
      addEventListener("keyup", (e) => {
        s.keys.delete(e.code);
        ctx.combat.keyUp(e.code);
        ctx.storm.keyUp(e.code);
      });
      addEventListener("blur", () => {
        s.keys.clear();
        s.jumpRequested = false;
        s.crouchRequested = false;
        ctx.combat.resetInputs();
        ctx.storm.resetInputs();
        drag = null;
      });
      const canvas = ctx.renderer.domElement;
      canvas.style.touchAction = "none";
      canvas.addEventListener("pointerdown", (event) => {
        if (drag || event.button !== 0) return;
        drag = { id: event.pointerId, x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
      });
      function endDrag(event) {
        if (drag?.id === event.pointerId) drag = null;
      }
      canvas.addEventListener("pointerup", endDrag);
      canvas.addEventListener("pointercancel", endDrag);
      canvas.addEventListener("lostpointercapture", endDrag);
      canvas.addEventListener("pointermove", (event) => {
        if (drag?.id !== event.pointerId) return;
        s.yaw -= (event.clientX - drag.x) * .005;
        s.lastLook = ctx.clock.elapsed;
        s.pitch = orbitPitch(s.pitch + (event.clientY - drag.y) * .006);
        drag.x = event.clientX;
        drag.y = event.clientY;
      });
    },
    frame(ctx) {
      const { player, $, storm, combat: combatRuntime, hud } = ctx;
      const s = ctx.state, bodyVelocity = s.bodyVelocity, keys = s.keys;
      const { dt, elapsed } = ctx.clock;
      let pad = connectedGamepad(navigator);
      if (pad && s.padJumpNeedsRelease) {
        if (pad.buttons[0]?.pressed) {
          const buttons = Array.from(pad.buttons);
          buttons[0] = { pressed: false, touched: false, value: 0 };
          pad = { axes: pad.axes, buttons };
        } else s.padJumpNeedsRelease = false;
      }
      const verticalLook = Number(keys.has("ArrowDown")) - Number(keys.has("ArrowUp"));
      s.pitch = orbitPitch(s.pitch + (verticalLook + deadzone(pad?.axes?.[3])) * dt * 1.75);
      let mx = (keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0),
        mz = (keys.has("KeyS") ? 1 : 0) - (keys.has("KeyW") ? 1 : 0);
      // Standard Xbox button edges prevent a held X from activating repeatedly.
      if (pad) {
        if (!storm.active && pad.buttons[9]?.pressed && !s.previous[9]) hud.transition(() => storm.enter(), "storm");
        else if (storm.active && !storm.menuOpen && pad.buttons[8]?.pressed && !s.previous[8]) hud.transition(() => storm.leave(), "pass");
        mx += deadzone(pad.axes[0]);
        mz += deadzone(pad.axes[1]);
        s.yaw -= deadzone(pad.axes[2]) * dt * 2;
        if (deadzone(pad.axes[2]) || deadzone(pad.axes[3])) s.lastLook = elapsed;
        if (pad.buttons[0]?.pressed && !s.previous[0] && !storm.active)
          s.jumpRequested = true;
        // Left-stick click: slide from a run (and, held into a jump, a high jump).
        if (pad.buttons[CROUCH_BUTTON]?.pressed && !s.previous[CROUCH_BUTTON] && !storm.active)
          s.crouchRequested = true;
        if (!storm.active && pad.buttons[2]?.pressed && !s.previous[2]) ctx.interact();
        if (!storm.active && pad.buttons[3]?.pressed && !s.previous[3]) ctx.contemplate();
        s.previous = pad.buttons.map((b) => b.pressed);
        $("#controller").textContent =
          "Xbox connected · A jump · RT sprint · LS slide · X restore · Y contemplate";
      } else {
        // A reconnect may report A already held. Wait for a release before accepting a jump edge.
        if (s.previous.length) s.padJumpNeedsRelease = true;
        // Losing the controller is a loss of intent: shed carried momentum rather than drift on.
        if (s.previous.length) bodyVelocity.x = bodyVelocity.z = bodyVelocity.ax = bodyVelocity.az = 0;
        s.previous = [];
        $("#controller").textContent = "Keyboard ready · connect Xbox controller";
      }
      if (mx || mz) s.contemplating = false;
      const traveled = Boolean(s.traveledThisFrame);
      if (traveled) {
        mx = mz = 0;
        s.jumpRequested = false;
        s.contemplating = false;
      }
      const yaw = s.yaw;
      const sprintHeld = !traveled && (keys.has("ShiftLeft") || keys.has("ShiftRight") || !!pad?.buttons[7]?.pressed);
      const crouchHeld = !traveled && (keys.has(CROUCH_KEY) || !!pad?.buttons[CROUCH_BUTTON]?.pressed);
      const crouchPressed = !traveled && s.crouchRequested;
      s.crouchRequested = false;
      const len = Math.max(1, Math.hypot(mx, mz)),
        dx = (mx * Math.cos(yaw) + mz * Math.sin(yaw)) / len,
        dz = (-mx * Math.sin(yaw) + mz * Math.cos(yaw)) / len;
      const duel = combatRuntime.state;
      // Read latched edges once. A press may still be queued between fixed combat ticks.
      const duelInput = storm.active || traveled ? null : combatRuntime.readInput(keys, pad);
      let combatIntent = hasCombatIntent(duelInput, combatRuntime.core);
      const mayVault = !traveled && !storm.active && s.grounded && duel.player.health > 0 &&
        duel.player.action === "idle" && !duel.player.guarding && !duel.targetId && !combatIntent;
      const alive = combatRuntime.alive;
      let intent;
      if (traveled) {
        intent = { speed: 0, sprinting: false, consumeLight: false, events: [] };
      } else {
        refreshTraversalEnv(env ??= traversalEnv(ctx), ctx);
        // Jumps, slides, wall-kicks and the traversal strikes they hand to combat.
        intent = traversalIntent(s, player.position, bodyVelocity, {
          dirX: dx, dirZ: dz, sprintHeld, crouchHeld, crouchPressed, lightPressed: Boolean(duelInput?.light),
          alive, mayVault, storm: storm.active, dt,
        }, env);
      }
      const speed = intent.speed;
      if (intent.consumeLight) {
        // The slide or wall-kick strike replaces this light press.
        duelInput.light = false;
        combatIntent = hasCombatIntent(duelInput, combatRuntime.core);
      }
      if (intent.events.some((e) => /jump|wallKick|climb/i.test(e))) s.contemplating = false;
      const vaultHeading = !traveled && s.vault && !combatIntent ? Math.sign(s.vault.toZ - s.vault.fromZ) : null;
      // Free running faces the way the body travels, so turns curve instead of side-slipping.
      const carried = Math.hypot(bodyVelocity.x, bodyVelocity.z);
      const freeStance = storm.active
        ? !storm.state.combat?.targetId && !storm.state.combat?.player?.guarding
        : duel.player.action === "idle" && !duel.player.guarding && !duel.targetId;
      // Facing turns toward travel (or the stick when nearly still) at a planted-pivot rate,
      // so reversals and slow cuts rotate the body instead of snapping it. Combat input keeps
      // aiming at the stick, so a swing never captures a half-turned facing. On a ledge the
      // body faces the wall.
      const steering = !traveled && freeStance && !combatIntent && vaultHeading === null && !s.wallRun && !s.hang &&
        (Math.hypot(dx, dz) > .05 || s.slide);
      freeFacing = steering
        ? steerFacing(freeFacing ?? player.rotation.y,
          carried > .8 ? Math.atan2(bodyVelocity.x, bodyVelocity.z) : Math.atan2(dx, dz), dt)
        : null;
      const hangFacing = !traveled && s.hang && !combatIntent ? { faceX: -s.hang.nx, faceZ: -s.hang.nz } : null;
      const movement = {
        grounded: traveled ? true : s.grounded,
        moveX: vaultHeading === null ? dx : 0,
        moveZ: vaultHeading ?? dz,
        // Combat arts: light while sprinting becomes a sprint thrust.
        sprinting: intent.sprinting,
        ...(steering ? { faceX: Math.sin(freeFacing), faceZ: Math.cos(freeFacing) } : hangFacing ?? {}),
      };
      const travelX = player.position.x, travelY = player.position.y, travelZ = player.position.z;
      const travelRotY = player.rotation.y;
      const combatState = storm.active
        ? storm.step(dt, keys, pad, movement)
        : combatRuntime.step(dt, traveled ? new Set() : keys, traveled ? null : pad, movement, duelInput ?? {});
      if (storm.active || combatState.player.action !== "idle")
        s.contemplating = false;
      if (combatState.targetId) {
        const behind = player.rotation.y + Math.PI;
        s.yaw +=
          Math.atan2(Math.sin(behind - s.yaw), Math.cos(behind - s.yaw)) *
          Math.min(1, dt * 10);
      }
      // One events list per player, refilled each frame (readers copy what they keep).
      const events = s.traversalEvents;
      events.length = 0;
      let landed = false, vaultFrame = null, wind = false, beforeX = travelX, beforeZ = travelZ;
      if (traveled) {
        // Fast-travel happened on or just before this frame: hold exact shrine landing.
        endTraversalMoves(s);
        player.position.set(travelX, travelY, travelZ);
        player.rotation.y = travelRotY;
        s.vy = 0;
        s.grounded = true;
        s.vault = null;
        s.leapDirection = null;
        bodyVelocity.x = bodyVelocity.z = bodyVelocity.ax = bodyVelocity.az = 0;
      } else {
        const stormPose = storm.active ? storm.state.combat?.player : combatState.player;
        const jumpHeld = keys.has("Space") || !!pad?.buttons[0]?.pressed;
        // The combat hand-off is one object, refilled each frame.
        combatStep ??= { motion: null, movementScale: 1, stance: false, plungeVelocity: 0, cancelVault: false, resolveBody: null };
        resolveDuelBody ??= () => combatRuntime.resolveBody();
        combatStep.motion = combatState.motion;
        combatStep.movementScale = storm.active ? combatState.movementScale : combatState.player.movementScale;
        combatStep.stance = Boolean(combatState.targetId || stormPose?.guarding || (stormPose?.action ?? "idle") !== "idle");
        combatStep.plungeVelocity = storm.active ? 0 : combatState.player.plungeVelocity;
        combatStep.cancelVault = !storm.active && (combatState.player.action !== "idle" || combatState.player.guarding ||
          combatState.targetId || combatState.events.some(event => event.type === "playerHit"));
        combatStep.resolveBody = storm.active ? null : resolveDuelBody;
        const step = integrateTraversal(s, player.position, bodyVelocity, {
          dirX: dx, dirZ: dz, speed, jumpHeld, crouchPressed: crouchPressed && !intent.events.includes("slide"),
          storm: storm.active, alive, dt,
        }, env, combatStep);
        ({ landed, vaultFrame, beforeX, beforeZ } = step);
        for (const e of intent.events) events.push(e);
        for (const e of step.events) events.push(e);
        if (step.events.includes("stagger")) ctx.notice?.("Hard landing · roll it next time: hold a direction as you land.");
        wind = windZones.some((w) => Math.hypot(w.x - player.position.x, w.z - player.position.z) < w.radius);
        if (!ctx.reducedMotion && landed && !vaultFrame)
          s.landingDip = Math.min(.45, Math.max(s.landingDip, -step.fallSpeed * .028));
      }
      // (The procedural limb swing that sat here only touches limb rotations; it now runs in
      // the character system, which reads the same mx, mz, speed and elapsed.)
      const traveledX = player.position.x - beforeX, traveledZ = player.position.z - beforeZ;
      const travel = Math.hypot(traveledX, traveledZ);
      const heading = player.rotation.y;
      const sinHeading = Math.sin(heading), cosHeading = Math.cos(heading);
      const pose = storm.active ? storm.state.combat.player : combatState.player;
      // Rig input for the character system, captured before leapRecovery decays below.
      // Moves without clips yet (hang, shimmy, slide, roll) drive the procedural vault layer;
      // the player system keeps owning root travel.
      const motion = {
        dt, distance: travel, heading,
        forward: travel > .0001 ? (traveledX * sinHeading + traveledZ * cosHeading) / travel : 1,
        sideways: travel > .0001 ? (traveledX * cosHeading - traveledZ * sinHeading) / travel : 0,
        grounded: s.grounded || !!s.wallRun || !!s.hang, vertical: s.wallRun || s.hang ? 0 : s.vy,
        leap: !!s.leapDirection || s.leapRecovery > 0, landed,
        vault: vaultFrame?.progress ?? (s.mantle ? s.mantle.t : traversalPose(s)), pose, reset: s.resetWarriorMotion,
        traversal: traversalMove(s), sprintPhase: s.sprintPhase,
        committedFacing: Boolean(vaultFrame || pose?.guarding || s.hang ||
          (pose?.action && pose.action !== "idle") || combatState.targetId),
      };
      s.resetWarriorMotion = false;
      s.traveledThisFrame = false;
      s.leapRecovery = Math.max(0, s.leapRecovery - dt);
      Object.assign(ctx.frame, { pad, mx, mz, speed, mayVault, wind, motion });
    },
  };
}
