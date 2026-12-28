// Combat presentation model (package C2). Renderer-free maths behind the combatFx system:
// blade-trail sweep, attack poses, directional hit reactions, hit-stop, lock-on group framing and
// finisher shots. Everything here READS core snapshots and the core's MOVES table; nothing writes
// to a snapshot, so presentation can never change a combat result (see
// scripts/combat-fx-differential.mjs for the seeded on/off proof).
//
// Design in one line: the trail is a fan swept around the player over the core's own hit sector
// (facing ± arc, out to range) in step with the active window; poses key on the core's phase and
// timer; reactions lean an enemy along the core's push direction; lock-on frames the locked foe's
// group; executions and defeats cut to a side shot (a still caption under reduced motion).
import { MOVES } from "./combat-core.js";

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);
const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// Blade height (m above the feet) at the start and the end of the sweep, per swing style. The
// fan keeps a horizontal footprint (height changes along the sweep, the plane never tilts), so its
// ground-plane reach equals the core's range for every style.
export const SWING_STYLES = Object.freeze({
  slash: Object.freeze({ y0: 1.25, y1: 0.95 }),
  overhead: Object.freeze({ y0: 1.85, y1: 0.55 }),
  rising: Object.freeze({ y0: 0.45, y1: 1.8 }),
  thrust: Object.freeze({ y0: 1.15, y1: 1.15 }),
  spin: Object.freeze({ y0: 0.85, y1: 0.85 }),
});

// One entry per core attack. dir: +1 sweeps from the left of facing to the right (as seen from
// behind), -1 the other way. weight (0..1) scales hit-stop, reaction lean and pose amplitude.
// scripts/combat-fx.test.mjs fails if a MOVES entry is missing here.
export const ATTACK_FX = Object.freeze({
  // Blade
  light1: { style: "slash", dir: 1, weight: 0.25 },
  light2: { style: "slash", dir: -1, weight: 0.3 },
  light3: { style: "slash", dir: 1, weight: 0.55 },
  heavy: { style: "overhead", dir: 1, weight: 0.6 },
  launcher: { style: "rising", dir: -1, weight: 0.6 },
  finisher: { style: "slash", dir: -1, weight: 0.7 },
  crusher: { style: "overhead", dir: -1, weight: 0.85 },
  charged: { style: "slash", dir: 1, weight: 1 },
  airLight: { style: "slash", dir: -1, weight: 0.3 },
  // Wind
  wind1: { style: "slash", dir: 1, weight: 0.2 },
  wind2: { style: "slash", dir: -1, weight: 0.2 },
  wind3: { style: "slash", dir: 1, weight: 0.25 },
  windFlurry: { style: "slash", dir: -1, weight: 0.6 },
  windPierce: { style: "thrust", dir: 1, weight: 0.5 },
  windRise: { style: "rising", dir: 1, weight: 0.55 },
  // Mountain
  stone1: { style: "overhead", dir: 1, weight: 0.5 },
  stone2: { style: "slash", dir: -1, weight: 0.7 },
  cleave: { style: "overhead", dir: -1, weight: 0.75 },
  quake: { style: "spin", dir: 1, weight: 0.9 },
  breaker: { style: "rising", dir: -1, weight: 0.8 },
  // Posture finisher and traversal strikes
  execution: { style: "overhead", dir: 1, weight: 1 },
  plunge: { style: "spin", dir: -1, weight: 0.9 },
  sprintThrust: { style: "thrust", dir: -1, weight: 0.55 },
  slideStrike: { style: "rising", dir: 1, weight: 0.5 },
  wallKickStrike: { style: "slash", dir: -1, weight: 0.6 },
});

/** Presentation profile of a core attack: style, sweep direction, weight and the core spec. */
export function attackFx(name) {
  const spec = MOVES[name], fx = ATTACK_FX[name];
  if (!spec || !fx) return null;
  return { name, ...fx, spec, swing: SWING_STYLES[fx.style] };
}

/**
 * The core's phase for an attack `timer` seconds old, using the core's own rule
 * (startup → active → recovery by attack age). Used only to check alignment; the live
 * presentation reads the snapshot's phase directly.
 */
export function stageAt(name, timer) {
  const s = MOVES[name];
  if (!s) return null;
  return timer < s.startup ? "startup" : timer < s.startup + s.active ? "active" : "recovery";
}

// Trail fade-out time after the active window (s), capped by the attack's recovery.
export const TRAIL_FADE = 0.22;

/**
 * Where an attack is in its timing, from a core snapshot's player fields.
 * stage: startup | active | recovery | falling; t: 0..1 within the stage; sweep: 0..1 share of
 * the hit sector the trail has revealed (it reaches 1 exactly when the core's active window
 * ends); fade: trail opacity.
 */
export function attackStage(pose) {
  const s = MOVES[pose?.action];
  if (!s) return null;
  const timer = Number.isFinite(pose.timer) ? pose.timer : 0;
  if (pose.phase === "falling") return { stage: "falling", t: 0, sweep: 0, fade: 0 };
  const stage = ["startup", "active", "recovery"].includes(pose.phase) ? pose.phase : stageAt(pose.action, timer);
  const start = stage === "startup" ? 0 : stage === "active" ? s.startup : s.startup + s.active;
  const length = s[stage];
  const t = length > 0 ? clamp01((timer - start) / length) : 1;
  const sweep = stage === "startup" ? 0 : stage === "active" ? t : 1;
  const fade = stage === "startup" ? 0 : stage === "active" ? 1
    : clamp01(1 - (timer - start) / Math.max(1e-3, Math.min(TRAIL_FADE, s.recovery)));
  return { stage, t, sweep, fade };
}

/**
 * Trail fan samples in the player's frame: angle a (radians from facing, the core's convention
 * atan2(dx, dz) − facing), height y, and inner/outer radius. `sweep` reveals the fan from its
 * start edge; at sweep 1 it spans facing ± arc out to the core's range.
 */
export const TRAIL_INNER = 0.55;
export function trailSamples(name, sweep, segments = 40) {
  const fx = attackFx(name);
  if (!fx) return [];
  // A full-circle attack (arc ≥ π) draws a full ring.
  const half = Math.min(Math.PI, fx.spec.arc);
  const a0 = -fx.dir * half, a1 = fx.dir * half;
  const reveal = clamp01(sweep);
  const out = [];
  for (let i = 0; i <= segments; i++) {
    const u = (i / segments) * reveal;
    out.push({ a: lerp(a0, a1, u), y: lerp(fx.swing.y0, fx.swing.y1, u), inner: TRAIL_INNER, outer: fx.spec.range, u: i / segments });
  }
  return out;
}

/**
 * Measures an arc from world-space points ordered along the sweep: angles relative to `origin`
 * and `facing` (unwrapped along the sweep, so a full ring measures π), horizontal reach.
 * Returns { half, centre, reach, from, to } in radians and metres.
 */
export function measureArc(points, origin, facing) {
  let prev = null, from = Infinity, to = -Infinity, reach = 0, unwrapped = 0;
  for (const p of points) {
    const a = wrap(Math.atan2(p.x - origin.x, p.z - origin.z) - facing);
    unwrapped = prev === null ? a : unwrapped + wrap(a - prev);
    prev = a;
    from = Math.min(from, unwrapped);
    to = Math.max(to, unwrapped);
    reach = Math.max(reach, Math.hypot(p.x - origin.x, p.z - origin.z));
  }
  if (prev === null) return null;
  // A full ring may start on either side of ±π; wrapping keeps its centre on the facing.
  return { half: (to - from) / 2, centre: wrap((to + from) / 2), reach, from, to };
}

// Pose deltas (radians) at the wind-up (end of startup) and the strike (end of active), per
// style. chestYaw/armRoll follow the sweep direction. Applied on top of the rig's own solve.
export const POSES = Object.freeze({
  slash: { windup: { chestYaw: 0.55, chestPitch: 0.05, armPitch: -0.55, armRoll: 0.65, forearm: -0.35 },
    strike: { chestYaw: -0.6, chestPitch: 0.12, armPitch: -0.35, armRoll: -0.55, forearm: 0.1 } },
  overhead: { windup: { chestYaw: 0.15, chestPitch: -0.22, armPitch: -1.55, armRoll: 0.2, forearm: -0.6 },
    strike: { chestYaw: -0.1, chestPitch: 0.3, armPitch: 0.35, armRoll: -0.1, forearm: 0.05 } },
  rising: { windup: { chestYaw: 0.3, chestPitch: 0.25, armPitch: 0.45, armRoll: 0.35, forearm: 0.05 },
    strike: { chestYaw: -0.25, chestPitch: -0.2, armPitch: -1.35, armRoll: -0.2, forearm: -0.4 } },
  thrust: { windup: { chestYaw: 0.4, chestPitch: 0, armPitch: 0.2, armRoll: 0.25, forearm: -0.9 },
    strike: { chestYaw: -0.25, chestPitch: 0.15, armPitch: -0.95, armRoll: 0, forearm: 0.05 } },
  spin: { windup: { chestYaw: 0.7, chestPitch: 0.15, armPitch: -0.45, armRoll: 0.8, forearm: -0.2 },
    strike: { chestYaw: -0.85, chestPitch: 0.15, armPitch: -0.45, armRoll: -0.8, forearm: 0 } },
});
const POSE_KEYS = ["chestYaw", "chestPitch", "armPitch", "armRoll", "forearm"];
const ZERO_POSE = Object.freeze(Object.fromEntries(POSE_KEYS.map((k) => [k, 0])));

/**
 * Attack pose for a snapshot's player: neutral → wind-up over startup, wind-up → strike over the
 * active window, strike → neutral over recovery. Key poses land exactly on the core's phase
 * boundaries. Returns null when the action is not an attack.
 */
export function attackPose(pose) {
  const fx = attackFx(pose?.action), at = fx && attackStage(pose);
  if (!at) return null;
  const { windup, strike } = POSES[fx.style];
  const scale = 0.75 + 0.45 * fx.weight;
  const side = (k) => (k === "chestYaw" || k === "armRoll" ? fx.dir : 1);
  const [from, to] = at.stage === "startup" || at.stage === "falling" ? [ZERO_POSE, windup]
    : at.stage === "active" ? [windup, strike] : [strike, ZERO_POSE];
  const t = at.stage === "falling" ? 1 : ease(at.t);
  const out = { stage: at.stage, t: at.t };
  for (const k of POSE_KEYS) out[k] = lerp(from[k], to[k], t) * side(k) * scale;
  return out;
}

/** Presentation hit-stop (s) for one core event; 0 under reduced motion. */
export function hitStopFor(event, reduced = false) {
  if (reduced || !event) return 0;
  if (event.type === "execution") return 0.14;
  if (event.type === "parry" || event.type === "enemyParry") return 0.1;
  if (event.type === "enemyHit") {
    const w = ATTACK_FX[event.attack]?.weight ?? 0.3;
    return (event.armoured ? 0.02 : 0.03) + 0.07 * w;
  }
  return 0;
}

/**
 * Directional hit reaction: the enemy leans along the core's push direction (player → enemy),
 * expressed in its own frame. pitch tilts its top toward its local +Z (forward), roll toward its
 * local −X. from: front | back | left | right, the side the blow came from.
 */
export function hitReaction(enemy, attacker, event = {}) {
  const push = Math.atan2(enemy.x - attacker.x, enemy.z - attacker.z);
  const rel = wrap(push - (Number.isFinite(enemy.facing) ? enemy.facing : 0));
  const forward = Math.cos(rel), lateral = Math.sin(rel);
  const w = ATTACK_FX[event.attack]?.weight ?? 0.4;
  const k = (0.12 + 0.24 * w) * (event.armoured ? 0.3 : 1);
  const from = Math.abs(forward) >= Math.abs(lateral) ? (forward < 0 ? "front" : "back") : lateral > 0 ? "left" : "right";
  return { pitch: k * forward, roll: -k * lateral, from, duration: 0.32 + 0.25 * w, push };
}

/** Reaction envelope: fast rise, eased decay. age and duration in seconds. */
export function reactionEnvelope(age, duration) {
  if (age < 0 || age >= duration) return 0;
  const rise = 0.06;
  return age < rise ? age / rise : 1 - ease((age - rise) / Math.max(1e-3, duration - rise));
}

/**
 * Lock-on group framing. Members are the living foes within `radius` of the locked target. The
 * camera pivot moves part-way from the player to the group centroid and the orbit pulls back to
 * fit the spread. Returns null without a live target.
 */
export const GROUP_RADIUS = 8;
export function groupFraming(player, enemies, targetId, { radius = GROUP_RADIUS } = {}) {
  const live = (enemies ?? []).filter((e) => e && e.health > 0 && e.phase !== "dead" && e.phase !== "dormant");
  const target = live.find((e) => e.id === targetId);
  if (!target) return null;
  const members = live.filter((e) => Math.hypot(e.x - target.x, e.z - target.z) <= radius);
  const cx = members.reduce((s, e) => s + e.x, 0) / members.length;
  const cz = members.reduce((s, e) => s + e.z, 0) / members.length;
  // Lean toward the locked target when it stands alone; toward the group's middle otherwise.
  const share = members.length > 1 ? 0.5 : 0.4;
  const focus = { x: lerp(player.x, cx, share), y: player.y, z: lerp(player.z, cz, share) };
  const spread = Math.max(...[player, ...members].map((m) => Math.hypot(m.x - focus.x, m.z - focus.z)));
  const extra = Math.min(3.2, Math.max(0, (spread - 2.2) * 0.9));
  return { members: members.map((e) => e.id).sort(), focus, spread, extra };
}

/**
 * Finisher shot: a side camera on the player–victim line, looking at its midpoint. yaw follows
 * the orbit convention (the camera sits at pivot + (sin yaw, cos yaw) · distance).
 */
export const FINISHER_CUT = Object.freeze({ seconds: 0.9, distance: 3.4, pitch: 0.18, height: 1.1 });
export function finisherShot(player, victim, side = 1) {
  const g = Math.atan2(victim.x - player.x, victim.z - player.z);
  return {
    pivot: { x: (player.x + victim.x) / 2, y: Math.max(player.y, victim.y ?? player.y) + FINISHER_CUT.height, z: (player.z + victim.z) / 2 },
    yaw: g + (side >= 0 ? Math.PI / 2 : -Math.PI / 2),
    pitch: FINISHER_CUT.pitch,
    distance: FINISHER_CUT.distance,
  };
}

// Combat events that start a finisher cut, and the ones that throw parry sparks.
export const CUT_EVENTS = Object.freeze(["execution", "enemyDefeated"]);
export const PARRY_EVENTS = Object.freeze(["parry", "enemyParry", "block", "deflect"]);

/** Landing dust strength 0..1 from the fall speed (m/s, positive down) and the landing kind. */
export function dustStrength(fallSpeed, kind = "land") {
  const base = kind === "plunge" ? 1 : kind === "stagger" ? 0.8 : kind === "roll" ? 0.6 : 0;
  return clamp01(Math.max(base, (fallSpeed - 2.5) / 9));
}
