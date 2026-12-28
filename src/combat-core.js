/**
 * Deterministic, renderer-free combat. All units are seconds/metres; facing is
 * atan2(dx,dz). createCombat({height(x,z), enemies:[{id,x,z,health?}], ai=true}).
 * update(dt,{light,heavy,dodge,guard,lock,heavyHeld?,heavyRelease?},
 *   {x,y,z,facing=0,grounded?,moveX=0,moveZ=0}) returns a detached snapshot.
 * light/heavy/dodge/lock are press edges, guard/optional heavyHeld are levels.
 * motion.dx/dz is the ONLY displacement to apply externally, through collision.
 * player.knockbackX/Z are velocities (do not apply them again). movementScale
 * scales normal locomotion. Engine owns player vertical movement/jump/terrain.
 * Fixed 120Hz simulation; dt in [0,1], remainder retained. Edges wait for a tick.
 * options.aggroRange defaults to 10. ai:false disables AI but retains physics.
 * One airLight per jump (15 stamina), rearmed on landing. Air light can cancel
 * grounded attack recovery, enabling launcher jump follow-ups; no infinite juggle.
 * Events last one update. Attack: startup -> active -> recovery. Last .24s
 * buffers one follow-up; LLL sweeps, LLH launches, LH/HL finish, HH crushes.
 * Optional charged heavy: heavy+heavyHeld starts charge, release or .9s fires.
 * serialize() persists progression ONLY, not an in-flight replay checkpoint.
 * restore({version:1,health,stamina,defeatedIds}) returns boolean, atomic on error.
 * respawn() resets live actors/resources, retaining defeated IDs. No storage IO.
 * Snapshot: {player:{health,maxHealth,stamina,maxStamina,action,phase,combo,
 * timer,charge,guarding,invulnerable,dodgeCooldown,knockbackX,knockbackZ,
 * movementScale}, enemies:[{id,x,y,z,health,maxHealth,phase,facing,vx,vy,vz,
 * timer}], targetId, defeatedIds, motion:{dx,dz}, events:[{type,id?,damage?,
 * attack?}]}. Enemy phases: idle/approach/telegraph/strike/recover/hitstun/dead.
 *
 * Combat arts (C1). Every addition is opt-in, so createCombat() without the new
 * options, with warden spawns, behaves exactly as before (the Storm relies on it):
 * - stances:true  input.stance ("blade"|"wind"|"mountain") switches combo trees
 *   between attacks (queued while one plays). Blade is the original tree.
 * - posture:true  enemies carry a posture meter; hits and perfect parries fill it,
 *   a full meter staggers (postureBreak) and the next grounded light/heavy facing
 *   the staggered enemy is an execution finisher.
 * - tactics:true  attack tokens (two at once, cooldown after a swing), waiting
 *   enemies circle to the player's flanks, hurt enemies retreat once.
 * - traversal:true heavy while falling with PLUNGE_MIN_DROP of clearance plunges;
 *   light while position.sprinting is a sprint thrust. slideStrike() and
 *   wallKickStrike() are entry points for the movement layer (queued like edges);
 *   spendStamina(n) lets sprint and roll costs draw from the same stamina pool.
 * - spawn.archetype: warden (default) | spearman | archer | brute | duelist, see
 *   ARCHETYPES; options.archetypes overrides fields per archetype.
 * Snapshot additions: player.stance, player.plungeVelocity (negative m/s the
 * engine should fall at while plunging, else 0); enemy archetype/posture/
 * maxPosture; projectiles:[{id,owner,x,y,z,vx,vy,vz,deflected}].
 */
export const COMBAT_STEP = 1 / 120;
export const ATTACKS = Object.freeze(
  Object.fromEntries(
    Object.entries({
      light1: [0.1, 0.12, 0.25, 10, 13, 2.5, 1.05, 3, 0],
      light2: [0.09, 0.13, 0.27, 11, 16, 2.7, 1.15, 4, 0],
      light3: [0.16, 0.16, 0.38, 16, 25, 3, 1.5, 7, 0],
      heavy: [0.3, 0.18, 0.42, 23, 29, 3, 1.1, 7, 0],
      launcher: [0.18, 0.16, 0.4, 22, 28, 2.8, 1.2, 4, 9],
      finisher: [0.21, 0.17, 0.38, 19, 24, 3.1, 1.3, 8, 0],
      crusher: [0.28, 0.2, 0.48, 27, 38, 3.2, 1.2, 10, 0],
      charged: [0.18, 0.22, 0.48, 32, 48, 3.5, 1.4, 12, 5],
      airLight: [0.08, 0.14, 0.28, 15, 18, 2.7, 1.2, 3, 3],
    }).map(([id, v]) => [
      id,
      Object.freeze(
        Object.fromEntries(
          [
            "startup",
            "active",
            "recovery",
            "cost",
            "damage",
            "range",
            "arc",
            "push",
            "lift",
          ].map((k, i) => [k, v[i]]),
        ),
      ),
    ]),
  ),
);
// Same columns as ATTACKS. Kept apart so ATTACKS keeps its original contents.
const makeSpec = (v) =>
  Object.freeze(
    Object.fromEntries(
      ["startup", "active", "recovery", "cost", "damage", "range", "arc", "push", "lift"].map(
        (k, i) => [k, v[i]],
      ),
    ),
  );
export const ARTS = Object.freeze(
  Object.fromEntries(
    Object.entries({
      // Wind: quick four-cut string; any heavy follow-up rises into a launcher.
      wind1: [0.07, 0.1, 0.2, 8, 9, 2.4, 1.0, 2, 0],
      wind2: [0.07, 0.1, 0.21, 8, 10, 2.4, 1.0, 2, 0],
      wind3: [0.08, 0.11, 0.22, 9, 11, 2.5, 1.1, 3, 0],
      windFlurry: [0.12, 0.2, 0.34, 14, 22, 2.7, 1.6, 6, 0],
      windPierce: [0.12, 0.12, 0.3, 14, 18, 3.6, 0.45, 5, 0],
      windRise: [0.14, 0.14, 0.36, 18, 20, 2.6, 1.1, 3, 9],
      // Mountain: slow, heavy blows built to break posture.
      stone1: [0.2, 0.16, 0.38, 14, 20, 2.8, 1.2, 6, 0],
      stone2: [0.24, 0.18, 0.46, 18, 28, 3.0, 1.4, 9, 0],
      cleave: [0.38, 0.2, 0.5, 26, 32, 3.1, 1.1, 9, 0],
      quake: [0.42, 0.22, 0.6, 32, 34, 3.2, Math.PI, 11, 2],
      breaker: [0.3, 0.18, 0.5, 24, 26, 2.9, 0.9, 7, 0],
      // Posture finisher and traversal attacks.
      execution: [0.14, 0.16, 0.5, 0, 60, 2.6, 1.2, 4, 0],
      plunge: [0, 0.12, 0.45, 20, 30, 3.2, Math.PI, 7, 5],
      sprintThrust: [0.1, 0.14, 0.34, 16, 20, 3.4, 0.5, 6, 0],
      slideStrike: [0.06, 0.18, 0.34, 14, 16, 2.6, 1.3, 2, 8],
      wallKickStrike: [0.06, 0.16, 0.3, 14, 20, 2.8, 1.5, 6, 2],
    }).map(([id, v]) => [id, makeSpec(v)]),
  ),
);
/** Every player attack by name: the original ATTACKS plus the combat arts. */
export const MOVES = Object.freeze({ ...ATTACKS, ...ARTS });
// Posture each attack adds to an enemy's meter (unlisted: 3/4 of its damage).
export const POSTURE = Object.freeze({
  light1: 8, light2: 9, light3: 14, heavy: 18, launcher: 14, finisher: 16,
  crusher: 26, charged: 34, airLight: 8, wind1: 6, wind2: 6, wind3: 7,
  windFlurry: 16, windPierce: 14, windRise: 12, stone1: 16, stone2: 24,
  cleave: 28, quake: 30, breaker: 55, execution: 0, plunge: 40,
  sprintThrust: 20, slideStrike: 14, wallKickStrike: 18, deflectedArrow: 30,
});
/**
 * Combo trees. opener: first press; chains: whole combo string -> attack; any
 * other follow-up is the fallback; links: attacks that accept a buffered press.
 * Blade reproduces the original selection exactly.
 */
export const STANCES = Object.freeze({
  blade: Object.freeze({
    label: "Blade",
    opener: { light: "light1", heavy: "heavy" },
    chains: { lightlight: "light2", lightlightlight: "light3", lightlightheavy: "launcher", heavyheavy: "crusher" },
    fallback: "finisher",
    links: ["light1", "light2", "heavy"],
  }),
  wind: Object.freeze({
    label: "Wind",
    opener: { light: "wind1", heavy: "windPierce" },
    chains: { lightlight: "wind2", lightlightlight: "wind3", lightlightlightlight: "windFlurry" },
    fallback: "windRise",
    links: ["wind1", "wind2", "wind3", "windPierce"],
  }),
  mountain: Object.freeze({
    label: "Mountain",
    opener: { light: "stone1", heavy: "cleave" },
    chains: { lightlight: "stone2", heavyheavy: "quake" },
    fallback: "breaker",
    links: ["stone1", "cleave"],
  }),
});
/**
 * Enemy archetypes. warden carries the original constants. reach/arc: strike
 * hit test; engage: distance that starts a telegraph. Brutes take armour x
 * damage and do not flinch from attacks under `poise` damage; every other swing
 * of theirs is an unblockable grab. Duelists parry the opening of any attack not
 * in PARRY_PROOF while ready, then riposte. Archers keep their distance and loose
 * arrows a timed guard deflects back.
 */
export const ARCHETYPES = Object.freeze({
  warden: { reach: 2.5, arc: 0.95, engage: 2, telegraph: 0.65, strikeTime: 0.12, recover: 0.75, damage: 18, push: 5, speed: 2.2, maxPosture: 100, parryPosture: 34, armour: 1, retreats: true },
  spearman: { reach: 3.6, arc: 0.45, engage: 3.2, telegraph: 0.7, strikeTime: 0.14, recover: 0.85, damage: 16, push: 6, speed: 2.0, maxPosture: 90, parryPosture: 34, armour: 1, retreats: true },
  archer: { ranged: true, sight: 14, keepAway: 4.5, range: 11, telegraph: 0.8, strikeTime: 0.12, recover: 1.1, damage: 12, push: 2, speed: 2.0, arrowSpeed: 16, arrowLife: 1.6, maxPosture: 60, parryPosture: 34, armour: 1, retreats: true },
  brute: { reach: 2.6, arc: 1.1, engage: 2.2, telegraph: 0.85, strikeTime: 0.16, recover: 1.0, damage: 26, push: 8, speed: 1.6, maxPosture: 160, parryPosture: 30, armour: 0.6, poise: 24, grab: true, grabReach: 1.9, grabTime: 1.0, grabDamage: 24, retreats: false },
  duelist: { reach: 2.6, arc: 0.95, engage: 2.2, telegraph: 0.45, strikeTime: 0.1, recover: 0.55, damage: 15, push: 4, speed: 2.6, maxPosture: 110, parryPosture: 34, armour: 1, parries: true, parryCooldown: 1.6, riposte: 0.55, recoil: 0.28, retreats: true },
});
export const PARRY_PROOF = Object.freeze(["execution", "plunge", "charged", "crusher", "quake", "breaker"]);
export const PLUNGE_MIN_DROP = 2.5;
export const PLUNGE_FALL_SPEED = 16;
const STAGGER_TIME = 2.2;
const ATTACK_TOKENS = 2;
const TOKEN_COOLDOWN = 1.2;
const FLANKS = [Math.PI / 2, -Math.PI / 2, (3 * Math.PI) / 4, (-3 * Math.PI) / 4];
const DEFLECTED = makeSpec([0, 0, 0, 0, 14, 0, 0, 2, 0]);
export const DEFAULT_ENEMIES = Object.freeze([
  Object.freeze({ id: "warden-cedar", x: 9, z: 12 }),
  Object.freeze({ id: "warden-stream", x: -9, z: -8 }),
  Object.freeze({ id: "warden-ridge", x: 16, z: -35 }),
]);
const finite = Number.isFinite;
const distance = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
const angle = (a, b) => Math.atan2(b.x - a.x, b.z - a.z);
const inArc = (a, b, f, range, arc) =>
  distance(a, b) <= range &&
  Math.abs(Math.atan2(Math.sin(angle(a, b) - f), Math.cos(angle(a, b) - f))) <=
    arc;

export function createCombat(options = {}) {
  const aggroRange = options.aggroRange ?? 10;
  if (!finite(aggroRange) || aggroRange < 0)
    throw new TypeError("Invalid aggro range");
  const height = options.height ?? (() => 0);
  const attackSpec = (name) =>
    options.attackSpec?.(name, MOVES[name]) ?? MOVES[name];
  const airLimit = options.airLimit ?? 1;
  const usePosture = options.posture === true,
    useTactics = options.tactics === true,
    useStances = options.stances === true,
    useTraversal = options.traversal === true;
  const archetypes = Object.fromEntries(
    Object.entries(ARCHETYPES).map(([k, a]) => [
      k,
      Object.freeze({ ...a, ...(options.archetypes?.[k] ?? {}) }),
    ]),
  );
  const ground = (x, z) => {
    const y = height(x, z);
    if (!finite(y)) throw new TypeError("Nonfinite terrain");
    return y;
  };
  const spawns = (options.enemies ?? DEFAULT_ENEMIES).map((e) => ({
    ...e,
    health: e.health ?? 65,
  }));
  if (
    spawns.some(
      (e) =>
        typeof e.id !== "string" ||
        !e.id ||
        !finite(e.x) ||
        !finite(e.z) ||
        !finite(e.health) ||
        e.health <= 0 ||
        (e.archetype !== undefined && !Object.hasOwn(ARCHETYPES, e.archetype)),
    ) ||
    new Set(spawns.map((e) => e.id)).size !== spawns.length
  )
    throw new TypeError("Invalid enemy spawns");
  const externalEvents = [];
  const awake = new Set();
  const tokens = new Set();
  let arrows = [],
    arrowSeq = 0,
    stance = "blade",
    stanceQueued = null;
  let defeated = new Set(),
    enemies,
    p,
    attack,
    buffer,
    pending = {},
    accumulator = 0,
    targetId = null,
    events = [];
  function reset(health = 100, stamina = 100) {
    externalEvents.length = 0;
    p = {
      health,
      stamina,
      action: health > 0 ? "idle" : "dead",
      phase: "idle",
      combo: [],
      vx: 0,
      vz: 0,
      timer: 0,
      cooldown: 0,
      regenDelay: 0,
      guardTime: 0,
      guarding: false,
      charge: 0,
      airUsed: 0,
    };
    enemies = spawns.map((e) => ({
      ...e,
      maxHealth: e.health,
      y: ground(e.x, e.z),
      vx: 0,
      vy: 0,
      vz: 0,
      phase: defeated.has(e.id) ? "dead" : "idle",
      timer: 0,
      facing: 0,
      arch: archetypes[e.archetype ?? "warden"],
      posture: 0,
      postureDelay: 0,
      parryCooldown: 0,
      tokenCooldown: 0,
      pattern: 0,
      move: null,
      retreated: false,
    }));
    tokens.clear();
    arrows = [];
    stanceQueued = null;
    for (const e of enemies) if (defeated.has(e.id)) e.health = 0;
    // Dormant spawns (mission encounters) wait inactive at zero health without being
    // defeated; every combat system already skips actors with health <= 0.
    for (const e of enemies) if (e.dormant && !defeated.has(e.id) && !awake.has(e.id)) {
      e.health = 0;
      e.phase = "dormant";
    }
    attack = null;
    buffer = null;
    pending = {};
    accumulator = 0;
    targetId = null;
  }
  reset();
  const emit = (type, extra = {}) => events.push({ type, ...extra });
  function spend(n) {
    if (p.stamina + 1e-9 < n) return false;
    p.stamina = Math.max(0, p.stamina - n);
    p.regenDelay = 0.8;
    return true;
  }
  function start(kind, pos, charged = false) {
    const combo = [...p.combo, kind];
    const aerial = kind === "airLight";
    const tree = STANCES[stance];
    let name = aerial
      ? "airLight"
      : charged
        ? "charged"
        : tree.opener[kind];
    if (!charged && !aerial && p.combo.length)
      name = tree.chains[combo.join("")] ?? tree.fallback;
    return begin(name, pos, combo);
  }
  // Starts a named attack. Returns false (and changes nothing) without stamina.
  function begin(name, pos, combo = []) {
    const spec = attackSpec(name);
    if (!spend(spec.cost)) return false;
    if (name === "airLight") p.airUsed++;
    p.combo = combo;
    p.action = name;
    p.phase = "startup";
    p.timer = 0;
    attack = { name, age: 0, facing: pos.facing, hit: new Set(), spec, stance };
    buffer = null;
    emit("attack", { attack: name });
    return true;
  }
  // Lunging attacks carry the body forward through the engine's collision.
  function lunge(facing, speed) {
    p.vx = Math.sin(facing) * speed;
    p.vz = Math.cos(facing) * speed;
  }
  function releaseToken(e, cooldown = false) {
    if (tokens.delete(e.id) && cooldown) e.tokenCooldown = TOKEN_COOLDOWN;
  }
  function takeToken(e) {
    if (!useTactics || tokens.has(e.id)) return true;
    if (e.tokenCooldown > 0 || tokens.size >= ATTACK_TOKENS) return false;
    tokens.add(e.id);
    return true;
  }
  function addPosture(e, amount) {
    if (!usePosture || e.health <= 0 || e.phase === "staggered" || amount <= 0)
      return;
    e.posture = Math.min(e.arch.maxPosture, e.posture + amount);
    e.postureDelay = 1.4;
    if (e.posture >= e.arch.maxPosture) {
      e.phase = "staggered";
      e.timer = STAGGER_TIME;
      releaseToken(e);
      emit("postureBreak", { id: e.id });
    }
  }
  function hitEnemy(e, spec, pos, name) {
    let damage =
      options.enemyDamage?.(e.id, spec.damage, pos, name) ?? spec.damage;
    if (damage <= 0) return;
    // Armour reduces damage and light blows do not interrupt (hyper armour).
    const armoured =
      e.arch.armour < 1 && name !== "execution" && e.phase !== "staggered";
    if (armoured) damage = Math.max(1, Math.round(damage * e.arch.armour));
    e.health = Math.max(0, e.health - damage);
    const f = angle(pos, e);
    const holds = armoured && spec.damage < e.arch.poise && e.health > 0;
    if (holds) {
      e.vx = Math.sin(f) * spec.push * 0.2;
      e.vz = Math.cos(f) * spec.push * 0.2;
    } else {
      e.vx = Math.sin(f) * spec.push;
      e.vz = Math.cos(f) * spec.push;
      e.vy = options.anchored?.(e.id) ? 0 : Math.max(e.vy, spec.lift);
      if (options.anchored?.(e.id)) e.vx = e.vz = 0;
      // A staggered enemy stays open for the finisher.
      if (e.phase !== "staggered") {
        e.timer = 0.34;
        e.phase = "hitstun";
        if (useTactics) releaseToken(e);
      }
    }
    emit("enemyHit", { id: e.id, damage, attack: name, ...(holds ? { armoured: true } : {}) });
    if (e.health === 0) {
      e.phase = "dead";
      defeated.add(e.id);
      releaseToken(e);
      emit("enemyDefeated", { id: e.id });
      if (targetId === e.id) targetId = null;
    } else if (name === "execution") {
      e.posture = 0;
      e.phase = "hitstun";
      e.timer = 0.6;
      emit("execution", { id: e.id });
    } else addPosture(e, POSTURE[name] ?? Math.round(spec.damage * 0.75));
  }
  // Duelists turn aside the first blow of an attack they are ready for.
  function parriesBack(e, pos, name) {
    return (
      e.arch.parries === true &&
      e.parryCooldown <= 0 &&
      ["idle", "approach", "circle"].includes(e.phase) &&
      !PARRY_PROOF.includes(name) &&
      inArc(e, pos, angle(e, pos), 4, Math.PI) &&
      options.ai !== false &&
      !options.anchored?.(e.id)
    );
  }
  function parryBack(e, pos) {
    const a = e.arch;
    e.parryCooldown = a.parryCooldown;
    e.facing = angle(e, pos);
    emit("enemyParry", { id: e.id, attack: attack.name });
    attack = null;
    buffer = null;
    p.combo = [];
    p.charge = 0;
    p.action = "hitstun";
    p.phase = "parried";
    p.timer = a.recoil;
    lunge(angle(e, pos), 3);
    e.phase = "telegraph";
    e.timer = a.riposte;
    // The riposte is an attack, so it needs a token like any other; with both
    // taken the duelist still turns the blow aside but does not counter.
    if (useTactics && !tokens.has(e.id) && tokens.size >= ATTACK_TOKENS) {
      e.phase = "idle";
      e.timer = 0;
      e.move = null;
      return;
    }
    e.move = "riposte";
    if (useTactics) tokens.add(e.id);
    emit("telegraph", { id: e.id, move: "riposte" });
  }
  // Brute grab: unblockable, dodge it. Holds the player, then throws.
  function grab(e, pos) {
    const a = e.arch;
    if (
      p.health <= 0 ||
      !inArc(e, pos, e.facing, a.grabReach, 0.8) ||
      Math.abs(e.y - pos.y) > 1.8
    )
      return;
    if (p.action === "dodge" && p.timer >= 0.04 && p.timer < 0.3) {
      emit("evade", { id: e.id });
      return;
    }
    attack = null;
    buffer = null;
    p.combo = [];
    p.charge = 0;
    p.guarding = false;
    p.vx = p.vz = 0;
    p.action = "grabbed";
    p.phase = "grabbed";
    p.timer = a.grabTime;
    e.phase = "grab";
    e.timer = a.grabTime;
    emit("grabbed", { id: e.id });
  }
  function loose(e, pos) {
    const a = e.arch,
      d = Math.max(0.01, distance(e, pos)),
      flight = d / a.arrowSpeed,
      y = e.y + 1.4;
    arrows.push({
      id: `${e.id}:${++arrowSeq}`,
      owner: e.id,
      x: e.x,
      y,
      z: e.z,
      vx: ((pos.x - e.x) / d) * a.arrowSpeed,
      vy: (pos.y + 1.1 - y) / flight,
      vz: ((pos.z - e.z) / d) * a.arrowSpeed,
      age: 0,
      deflected: false,
      evaded: false,
    });
    emit("arrow", { id: e.id });
  }
  function stepArrows(pos, h) {
    const kept = [];
    for (const r of arrows) {
      r.x += r.vx * h;
      r.y += r.vy * h;
      r.z += r.vz * h;
      r.age += h;
      const owner = enemies.find((e) => e.id === r.owner);
      if (r.age > (owner?.arch.arrowLife ?? 1.6)) continue;
      if (r.deflected) {
        const victim = enemies.find(
          (e) =>
            e.health > 0 &&
            Math.hypot(e.x - r.x, e.z - r.z) < 0.8 &&
            r.y >= e.y - 0.2 &&
            r.y <= e.y + 2.2,
        );
        if (victim) {
          hitEnemy(victim, DEFLECTED, { x: r.x - r.vx * 0.05, y: r.y, z: r.z - r.vz * 0.05 }, "deflectedArrow");
          continue;
        }
        kept.push(r);
        continue;
      }
      if (
        r.evaded ||
        p.health <= 0 ||
        Math.hypot(pos.x - r.x, pos.z - r.z) >= 0.6 ||
        r.y < pos.y - 0.2 ||
        r.y > pos.y + 2
      ) {
        kept.push(r);
        continue;
      }
      // Incoming direction: a point just behind the arrow along its flight.
      const from = { id: r.owner, x: r.x - r.vx * 0.1, z: r.z - r.vz * 0.1 };
      if (p.action === "dodge" && p.timer >= 0.04 && p.timer < 0.3) {
        r.evaded = true;
        emit("evade", { id: r.owner, arrow: true });
        kept.push(r);
        continue;
      }
      const facing = inArc(pos, from, pos.facing, 3, 1.25);
      if (p.guarding && facing && p.guardTime <= 0.14) {
        const back = owner && owner.health > 0 ? owner : from;
        const d = Math.max(0.01, Math.hypot(back.x - r.x, back.z - r.z)),
          speed = 20;
        r.vx = ((back.x - r.x) / d) * speed;
        r.vz = ((back.z - r.z) / d) * speed;
        r.vy = ((back.y ?? r.y) + 1.2 - r.y) / (d / speed);
        r.deflected = true;
        r.age = 0;
        p.stamina = Math.min(100, p.stamina + 6);
        emit("deflect", { id: r.owner });
        kept.push(r);
        continue;
      }
      let damage = owner?.arch.damage ?? 12,
        push = owner?.arch.push ?? 2;
      if (p.guarding && facing) {
        if (spend(8)) {
          damage = 2;
          push = 0.5;
          emit("block", { id: r.owner, arrow: true });
        } else {
          p.guarding = false;
          emit("guardBreak", { id: r.owner });
        }
      }
      hurt(damage, push, from, pos);
    }
    arrows = kept;
  }
  function strike(e, pos) {
    const a = e.arch;
    if (
      p.health <= 0 ||
      !inArc(e, pos, e.facing, a.reach, a.arc) ||
      Math.abs(e.y - pos.y) > 1.8
    )
      return;
    if (p.action === "dodge" && p.timer >= 0.04 && p.timer < 0.3) {
      emit("evade", { id: e.id });
      return;
    }
    const facingEnemy = inArc(pos, e, pos.facing, Math.max(3, a.reach + 0.5), 1.25);
    if (p.guarding && facingEnemy && p.guardTime <= 0.14) {
      e.phase = "hitstun";
      e.timer = 0.9;
      p.stamina = Math.min(100, p.stamina + 12);
      emit("parry", { id: e.id });
      if (useTactics) releaseToken(e, true);
      // A perfect parry is posture damage; it can break the attacker open.
      addPosture(e, a.parryPosture);
      return;
    }
    let damage = a.damage,
      push = a.push;
    if (p.guarding && facingEnemy) {
      if (spend(16)) {
        damage = 4;
        push = 1;
        emit("block", { id: e.id });
      } else {
        p.guarding = false;
        emit("guardBreak", { id: e.id });
      }
    }
    hurt(damage, push, e, pos);
  }
  function hurt(damage, push, e, pos) {
    if (!p.health) return;
    p.health = Math.max(0, p.health - damage);
    p.regenDelay = 0.8;
    const f = angle(e, pos);
    p.vx = Math.sin(f) * push;
    p.vz = Math.cos(f) * push;
    p.action = p.health ? "hitstun" : "dead";
    p.phase = p.action;
    p.timer = 0.35;
    attack = null;
    buffer = null;
    p.combo = [];
    emit("playerHit", { id: e.id, damage });
    if (!p.health) {
      p.guarding = false;
      emit("playerDeath");
    }
  }
  // Moves an enemy along its facing (negative speed backs away while facing).
  function walk(e, speed, h) {
    e.x += Math.sin(e.facing) * speed * h;
    e.z += Math.cos(e.facing) * speed * h;
    e.y = ground(e.x, e.z);
  }
  // Waiting enemies hold a flank slot around the player instead of crowding in.
  function circle(e, pos, slot, h) {
    const theta = pos.facing + FLANKS[slot % FLANKS.length],
      ring = e.arch.engage + 1.2,
      tx = pos.x + Math.sin(theta) * ring,
      tz = pos.z + Math.cos(theta) * ring,
      dist = Math.hypot(tx - e.x, tz - e.z);
    e.phase = "circle";
    if (dist > 0.15) {
      const step = Math.min(dist, e.arch.speed * 0.85 * h);
      e.x += ((tx - e.x) / dist) * step;
      e.z += ((tz - e.z) / dist) * step;
      e.y = ground(e.x, e.z);
    }
    e.facing = angle(e, pos);
  }
  function staggeredVictim(pos) {
    const a = ARTS.execution;
    return enemies
      .filter(
        (e) =>
          e.health > 0 &&
          e.phase === "staggered" &&
          Math.abs(e.y - pos.y) < 1.8 &&
          inArc(pos, e, pos.facing, a.range, a.arc),
      )
      .sort((a, b) => distance(a, pos) - distance(b, pos) || a.id.localeCompare(b.id))[0];
  }
  // Attacks that replace the ordinary opener. Returns true when one started.
  function special(input, pos, grounded, kind) {
    if (useTraversal && input.slideStrike && grounded && !p.guarding) {
      if (!begin("slideStrike", pos)) return false;
      lunge(pos.facing, 6);
      return true;
    }
    if (useTraversal && input.wallKickStrike && !grounded) return begin("wallKickStrike", pos);
    if (
      useTraversal &&
      kind === "heavy" &&
      !grounded &&
      pos.y - ground(pos.x, pos.z) >= PLUNGE_MIN_DROP
    ) {
      if (!begin("plunge", pos)) return false;
      attack.falling = true;
      p.phase = "falling";
      return true;
    }
    if (useTraversal && kind === "light" && grounded && !p.guarding && pos.sprinting === true) {
      if (!begin("sprintThrust", pos)) return false;
      lunge(pos.facing, 7);
      return true;
    }
    if (usePosture && kind && grounded && !p.guarding) {
      const victim = staggeredVictim(pos);
      if (victim && begin("execution", pos)) {
        attack.target = victim.id;
        return true;
      }
    }
    return false;
  }
  function tick(input, pos, h) {
    p.cooldown = Math.max(0, p.cooldown - h);
    p.regenDelay = Math.max(0, p.regenDelay - h);
    const grounded =
      pos.grounded ?? Math.abs(pos.y - ground(pos.x, pos.z)) < 0.18;
    if (grounded) p.airUsed = 0;
    if (input.lock) {
      const alive = enemies
        .filter((e) => e.health > 0 && distance(e, pos) < 24)
        .sort(
          (a, b) =>
            distance(a, pos) - distance(b, pos) || a.id.localeCompare(b.id),
        );
      targetId = targetId ? null : (alive[0]?.id ?? null);
    }
    // A stance change waits for the current attack string to finish.
    if (useStances && Object.hasOwn(STANCES, input.stance ?? ""))
      stanceQueued = input.stance === stance ? null : input.stance;
    if (stanceQueued && p.health > 0 && !attack && p.action === "idle") {
      stance = stanceQueued;
      stanceQueued = null;
      p.combo = [];
      emit("stance", { stance });
    }
    const canGuard =
      p.health > 0 &&
      grounded &&
      !attack &&
      !["dodge", "hitstun", "charging", "grabbed"].includes(p.action);
    const guarding = Boolean(input.guard && canGuard);
    p.guardTime = guarding ? (p.guarding ? p.guardTime + h : 0) : 0;
    p.guarding = guarding;
    if (p.health > 0) {
      if (
        input.dodge &&
        grounded &&
        p.cooldown === 0 &&
        p.action !== "hitstun" &&
        p.action !== "dodge" &&
        p.action !== "grabbed" &&
        spend(22)
      ) {
        attack = null;
        buffer = null;
        p.combo = [];
        p.action = "dodge";
        p.phase = "dodge";
        p.timer = 0;
        p.cooldown = 0.75;
        p.guarding = false;
        const len = Math.hypot(pos.moveX, pos.moveZ),
          f = len ? Math.atan2(pos.moveX, pos.moveZ) : pos.facing;
        p.vx = Math.sin(f) * 10;
        p.vz = Math.cos(f) * 10;
        emit("dodge");
      }
      if (p.action === "dodge") {
        p.timer += h;
        if (p.timer >= 0.42) {
          p.action = "idle";
          p.phase = "idle";
        }
      } else if (p.action === "hitstun") {
        p.timer -= h;
        if (p.timer <= 0) {
          p.action = "idle";
          p.phase = "idle";
        }
      } else if (p.action === "grabbed") {
        // The brute's throw ends the hold; this only covers a vanished brute.
        p.timer -= h;
        if (p.timer <= -0.5) {
          p.action = "idle";
          p.phase = "idle";
        }
      } else if (p.action === "charging") {
        p.charge += h;
        if (!grounded) {
          p.action = "idle";
          p.phase = "idle";
          p.charge = 0;
        } else if (input.heavyRelease || !input.heavyHeld || p.charge >= 0.9) {
          const charged = p.charge >= 0.6;
          p.action = "idle";
          p.phase = "idle";
          start("heavy", pos, charged);
          p.charge = 0;
        }
      } else {
        const kind = input.heavy ? "heavy" : input.light ? "light" : null;
        if (!attack && special(input, pos, grounded, kind)) {
          // A traversal attack or finisher replaced the ordinary opener.
        } else if (attack?.falling && !grounded) {
          p.phase = "falling";
          p.timer = 0;
        } else {
          if (attack?.falling) {
            attack.falling = false;
            emit("plunge");
          }
          if (attack && kind === "light" && !grounded && p.airUsed < airLimit) {
            const a = attack.spec;
            if (
              attack.age >= a.startup + a.active &&
              p.stamina >= ATTACKS.airLight.cost
            ) {
              p.combo = [];
              start("airLight", pos);
            }
          }
          if (attack) {
            const a = attack.spec,
              duration = a.startup + a.active + a.recovery;
            if (
              kind &&
              grounded &&
              attack.age >= duration - 0.24 &&
              STANCES[attack.stance].links.includes(attack.name)
            )
              buffer = { kind };
            if (
              kind === "light" &&
              !grounded &&
              p.airUsed < airLimit &&
              attack.age >= duration - 0.24
            )
              buffer = { kind: "airLight" };
            const before = attack.age;
            attack.age += h;
            p.phase =
              attack.age < a.startup
                ? "startup"
                : attack.age < a.startup + a.active
                  ? "active"
                  : "recovery";
            p.timer = attack.age;
            // Intersect the active interval, including a tick that crosses its end.
            if (attack.age >= a.startup && before < a.startup + a.active)
              for (const e of enemies)
                if (
                  e.health > 0 &&
                  !attack.hit.has(e.id) &&
                  (!attack.target || e.id === attack.target) &&
                  Math.abs(e.y - pos.y) < 2.8 &&
                  inArc(pos, e, attack.facing, a.range, a.arc)
                ) {
                  attack.hit.add(e.id);
                  if (parriesBack(e, pos, attack.name)) {
                    parryBack(e, pos);
                    break;
                  }
                  hitEnemy(e, a, pos, attack.name);
                }
            if (attack && attack.age + 1e-9 >= duration) {
              const next = buffer?.kind;
              attack = null;
              buffer = null;
              p.action = "idle";
              p.phase = "idle";
              if (
                !next ||
                (next === "airLight"
                  ? grounded || p.airUsed >= airLimit
                  : !grounded) ||
                !start(next, pos)
              )
                p.combo = [];
            }
          } else if (
            kind &&
            !p.guarding &&
            (grounded || (kind === "light" && p.airUsed < airLimit))
          ) {
            p.combo = [];
            if (
              kind === "heavy" &&
              input.heavyHeld &&
              p.stamina >= ATTACKS.heavy.cost
            ) {
              p.action = "charging";
              p.phase = "charging";
              p.charge = 0;
            } else start(grounded ? kind : "airLight", pos);
          }
        }
      }
      if (!attack && p.action === "idle" && !p.guarding && p.regenDelay === 0)
        p.stamina = Math.min(100, p.stamina + 24 * h);
    }
    let circling = 0;
    for (const e of enemies) {
      // Exponential drag is independent of host frame partition. Vertical gravity
      // remains active during stun/death; terrain always resolves penetration.
      e.x += e.vx * h;
      e.z += e.vz * h;
      e.vx *= Math.exp(-6 * h);
      e.vz *= Math.exp(-6 * h);
      e.vy -= 24 * h;
      e.y += e.vy * h;
      const floor = ground(e.x, e.z);
      if (e.y <= floor) {
        e.y = floor;
        e.vy = 0;
      }
      if (e.health <= 0) continue;
      if (e.parryCooldown > 0) e.parryCooldown = Math.max(0, e.parryCooldown - h);
      if (e.tokenCooldown > 0) e.tokenCooldown = Math.max(0, e.tokenCooldown - h);
      // Posture drains after a pause in pressure, slower when the enemy is hurt.
      if (usePosture && e.phase !== "staggered") {
        if (e.postureDelay > 0) e.postureDelay = Math.max(0, e.postureDelay - h);
        else if (e.posture > 0)
          e.posture = Math.max(
            0,
            e.posture - 14 * (0.35 + (0.65 * e.health) / e.maxHealth) * h,
          );
      }
      if (e.phase === "hitstun") {
        e.timer -= h;
        if (e.timer <= 0 && e.y <= floor + 0.01) e.phase = "idle";
        continue;
      }
      if (e.phase === "staggered") {
        e.timer -= h;
        if (e.timer <= 0 && e.y <= floor + 0.01) {
          e.phase = "idle";
          e.posture = 0;
        }
        continue;
      }
      if (options.ai === false || options.anchored?.(e.id) || p.health <= 0)
        continue;
      const a = e.arch,
        d = distance(e, pos);
      if (e.phase === "telegraph") {
        e.timer -= h;
        if (e.timer <= 0) {
          e.phase = "strike";
          e.timer = a.strikeTime;
          if (e.move === "grab") grab(e, pos);
          else if (a.ranged) loose(e, pos);
          else strike(e, pos);
          emit("enemyStrike", { id: e.id });
        }
      } else if (e.phase === "strike") {
        e.timer -= h;
        if (e.timer <= 0) {
          e.phase = "recover";
          e.timer = a.recover;
        }
      } else if (e.phase === "grab") {
        e.timer -= h;
        if (p.action !== "grabbed") {
          e.phase = "recover";
          e.timer = a.recover;
        } else if (e.timer <= 0) {
          e.phase = "recover";
          e.timer = a.recover;
          emit("throw", { id: e.id });
          hurt(a.grabDamage, 8, e, pos);
        }
      } else if (e.phase === "recover") {
        e.timer -= h;
        if (e.timer <= 0) {
          e.phase = "idle";
          releaseToken(e, true);
        }
      } else if (e.phase === "retreat") {
        e.timer -= h;
        e.facing = angle(e, pos);
        walk(e, -a.speed * 1.2, h);
        if (e.timer <= 0) e.phase = "idle";
      } else if (d < (a.sight ?? aggroRange)) {
        e.facing = angle(e, pos);
        if (useTactics && a.retreats && !e.retreated && e.health <= e.maxHealth * 0.35) {
          e.retreated = true;
          e.phase = "retreat";
          e.timer = 1.6;
          releaseToken(e);
          emit("retreat", { id: e.id });
        } else if (a.ranged) {
          if (d < a.keepAway) {
            e.phase = "reposition";
            walk(e, -a.speed, h);
          } else if (d > a.range) {
            e.phase = "approach";
            walk(e, a.speed, h);
          } else if (takeToken(e)) {
            e.phase = "telegraph";
            e.timer = a.telegraph;
            e.move = "arrow";
            emit("telegraph", { id: e.id, move: "arrow" });
          } else e.phase = "idle";
        } else if (d <= a.engage && takeToken(e)) {
          e.phase = "telegraph";
          e.timer = a.telegraph;
          e.move = a.grab && e.pattern++ % 2 === 1 ? "grab" : "strike";
          emit("telegraph", e.move === "grab" ? { id: e.id, move: "grab" } : { id: e.id });
        } else if (
          useTactics &&
          !tokens.has(e.id) &&
          d <= a.engage + 4 &&
          (e.tokenCooldown > 0 || tokens.size >= ATTACK_TOKENS)
        ) {
          // No token free: hold a flank slot; a free token sends it back in.
          circle(e, pos, circling++, h);
        } else {
          e.phase = "approach";
          walk(e, a.speed, h);
        }
      } else {
        e.phase = "idle";
        releaseToken(e);
      }
    }
    if (arrows.length) stepArrows(pos, h);
    const drag = p.action === "dodge" ? 3 : 8;
    const decay = Math.exp(-drag * h),
      factor = (1 - decay) / drag;
    const dx = p.vx * factor,
      dz = p.vz * factor;
    p.vx *= decay;
    p.vz *= decay;
    return { dx, dz };
  }
  function snapshot(motion) {
    return {
      player: {
        health: p.health,
        maxHealth: 100,
        stamina: p.stamina,
        maxStamina: 100,
        action: p.action,
        phase: p.phase,
        combo: [...p.combo],
        timer: p.timer,
        charge: p.charge,
        guarding: p.guarding,
        invulnerable: p.action === "dodge" && p.timer >= 0.04 && p.timer < 0.3,
        dodgeCooldown: p.cooldown,
        knockbackX: p.vx,
        knockbackZ: p.vz,
        movementScale:
          p.health <= 0 || ["hitstun", "charging", "dodge", "grabbed"].includes(p.action)
            ? 0
            : attack
              ? 0.35
              : p.guarding
                ? 0.45
                : 1,
        stance,
        plungeVelocity: attack?.falling ? -PLUNGE_FALL_SPEED : 0,
      },
      enemies: enemies.map((e) => ({
        id: e.id,
        x: e.x,
        y: e.y,
        z: e.z,
        health: e.health,
        maxHealth: e.maxHealth,
        phase: e.phase,
        facing: e.facing,
        vx: e.vx,
        vy: e.vy,
        vz: e.vz,
        timer: e.timer,
        archetype: e.archetype ?? "warden",
        move: e.move,
        posture: e.posture,
        maxPosture: e.arch.maxPosture,
      })),
      projectiles: arrows.map((r) => ({
        id: r.id,
        owner: r.owner,
        x: r.x,
        y: r.y,
        z: r.z,
        vx: r.vx,
        vy: r.vy,
        vz: r.vz,
        deflected: r.deflected,
      })),
      targetId,
      defeatedIds: [...defeated].sort(),
      motion,
      events: events.map((e) => ({ ...e })),
    };
  }
  return {
    get hasPendingAction() {
      return Boolean(pending.light || pending.heavy || pending.dodge || pending.lock || pending.heavyRelease ||
        pending.slideStrike || pending.wallKickStrike);
    },
    update(dt, input = {}, position = { x: 0, y: 0, z: 0 }) {
      if (!finite(dt) || dt < 0 || dt > 1)
        throw new RangeError("dt must be in [0,1]");
      const pos = { facing: 0, moveX: 0, moveZ: 0, ...position };
      if (
        !["x", "y", "z", "facing", "moveX", "moveZ"].every((k) =>
          finite(pos[k]),
        )
      )
        throw new TypeError("Invalid player position");
      events = externalEvents.splice(0);
      for (const k of ["light", "heavy", "dodge", "lock", "heavyRelease"])
        if (input[k]) pending[k] = true;
      if (input.stance) pending.stance = input.stance;
      accumulator += dt;
      let dx = 0,
        dz = 0;
      while (accumulator + 1e-12 >= COMBAT_STEP) {
        // Press edges are consumed once, even when one host frame spans many ticks.
        const m = tick(
          { guard: input.guard, heavyHeld: input.heavyHeld, ...pending },
          pos,
          COMBAT_STEP,
        );
        pending = {};
        dx += m.dx;
        dz += m.dz;
        accumulator = Math.max(0, accumulator - COMBAT_STEP);
      }
      return snapshot({ dx, dz });
    },
    /** Current stance name; setStance queues a valid one (applied between attacks). */
    get stance() {
      return stance;
    },
    setStance(name) {
      // Opt-in: with stances off this entry point does nothing.
      if (!useStances || !Object.hasOwn(STANCES, name ?? "")) return false;
      stanceQueued = name === stance ? null : name;
      if (stanceQueued && !attack && p.action === "idle") {
        stance = stanceQueued;
        stanceQueued = null;
      }
      return true;
    },
    /** Movement-layer entry point: a grounded slide becomes a launching sweep on the next tick. */
    slideStrike() {
      // Opt-in: with traversal off this entry point does nothing.
      if (!useTraversal || p.health <= 0) return false;
      pending.slideStrike = true;
      return true;
    },
    /** Movement-layer entry point: a wall kick becomes an aerial spin strike on the next tick. */
    wallKickStrike() {
      if (!useTraversal || p.health <= 0) return false;
      pending.wallKickStrike = true;
      return true;
    },
    /** Current stamina (the one pool attacks, guards, dodges and traversal share). */
    get stamina() {
      return p.stamina;
    },
    /**
     * Movement-layer entry point: sprint and roll costs come out of the same stamina pool
     * through the same rule as attacks (all or nothing, delays regeneration).
     */
    spendStamina(amount) {
      if (!useTraversal || p.health <= 0 || !finite(amount) || amount < 0) return false;
      return spend(amount);
    },
    spell(ids, spec, position, name) {
      events = [];
      for (const enemy of enemies) {
        if (enemy.health > 0 && ids.includes(enemy.id))
          hitEnemy(enemy, spec, position, name);
      }
      externalEvents.push(...events);
    },
    hazard(damage, source, position) {
      events = [];
      hurt(damage, 5, source, position);
      externalEvents.push(...events);
    },
    serialize() {
      return {
        version: 1,
        health: p.health,
        stamina: p.stamina,
        defeatedIds: [...defeated].sort(),
      };
    },
    restore(data) {
      if (
        !data ||
        data.version !== 1 ||
        !finite(data.health) ||
        data.health < 0 ||
        data.health > 100 ||
        !finite(data.stamina) ||
        data.stamina < 0 ||
        data.stamina > 100 ||
        !Array.isArray(data.defeatedIds) ||
        data.defeatedIds.length > spawns.length ||
        new Set(data.defeatedIds).size !== data.defeatedIds.length ||
        data.defeatedIds.some((id) => !spawns.some((e) => e.id === id))
      )
        return false;
      defeated = new Set(data.defeatedIds);
      reset(data.health, data.stamina);
      events = [];
      return true;
    },
    respawn() {
      reset();
      events = [];
      return snapshot({ dx: 0, dz: 0 });
    },
    /** Wake a dormant spawn at full health. Returns false if unknown, defeated or already awake. */
    awaken(id) {
      const e = enemies.find((enemy) => enemy.id === id);
      if (!e || !e.dormant || defeated.has(id) || e.phase !== "dormant") return false;
      awake.add(id);
      Object.assign(e, { health: e.maxHealth, phase: "idle", timer: 0, vx: 0, vy: 0, vz: 0, y: ground(e.x, e.z) });
      // Each wake is a fresh fight: no posture, retreat, token or move carried over.
      releaseToken(e);
      Object.assign(e, { posture: 0, postureDelay: 0, parryCooldown: 0, tokenCooldown: 0, pattern: 0, move: null, retreated: false });
      return true;
    },
    /** Return an awakened spawn to dormancy (mission restart). */
    sleep(id) {
      const e = enemies.find((enemy) => enemy.id === id);
      if (!e || !e.dormant || defeated.has(id)) return false;
      awake.delete(id);
      // A sleeping enemy cannot attack, so it gives back any attack token it holds.
      releaseToken(e);
      Object.assign(e, { health: 0, phase: "dormant" });
      if (targetId === id) targetId = null;
      return true;
    },
  };
}
