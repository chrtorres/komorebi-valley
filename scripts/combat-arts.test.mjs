// Combat arts (C1): stances, posture, archetypes, group tactics and traversal attacks.
// Every mechanic is checked on the real core, then the same check runs against one
// injected fault and must fail, so each test is shown to detect a broken mechanic.
import test from "node:test";
import assert from "node:assert/strict";
import { createCombat, COMBAT_STEP as H, MOVES, ATTACKS, ARCHETYPES, PLUNGE_MIN_DROP } from "../src/combat-core.js";
import { createCombatControls } from "../src/combat-input.js";

const pos = { x: 0, y: 0, z: 0, facing: 0, grounded: true };
const dummy = { id: "dummy", x: 0, z: 1.8, health: 500 };
const make = (opts = {}) => createCombat({ enemies: [dummy], ai: false, ...opts });
const enemy = (s, id) => s.enemies.find((e) => e.id === id);
// Runs `seconds` of ticks and returns the last snapshot plus every event seen.
function run(c, seconds, input = {}, p = pos) {
  let s;
  const events = [];
  for (let i = 0; i < Math.round(seconds / H); i++) {
    s = c.update(H, input, p);
    events.push(...s.events);
  }
  return { s, events };
}
// Presses each kind as the current attack reaches its last 0.2 s; returns the attack names.
function chain(c, kinds, p = pos) {
  const names = [];
  let s = c.update(H, { [kinds[0]]: true }, p);
  const collect = () => names.push(...s.events.filter((e) => e.type === "attack").map((e) => e.attack));
  collect();
  for (let i = 1; i < kinds.length; i++) {
    for (let n = 0; n < 240; n++) {
      const spec = MOVES[s.player.action];
      if (spec && s.player.timer >= spec.startup + spec.active + spec.recovery - 0.2) break;
      s = c.update(H, {}, p);
      collect();
    }
    const started = names.length;
    s = c.update(H, { [kinds[i]]: true }, p);
    collect();
    // Wait for the buffered press to start its attack before the next press.
    for (let n = 0; n < 240 && names.length === started; n++) {
      s = c.update(H, {}, p);
      collect();
    }
  }
  // Play out the last attack (and anything it buffered) until the player is idle.
  for (let n = 0; n < 240 && (MOVES[s.player.action] || n < 2); n++) {
    s = c.update(H, {}, p);
    collect();
  }
  return names;
}
// Asserts the check passes on the real build and fails under the injected fault.
function detects(real, faulty, label) {
  assert.equal(real(), true, `${label}: real mechanic`);
  assert.equal(faulty(), false, `${label}: injected fault went unnoticed`);
}

test("blade stance reproduces the original combo tree exactly", () => {
  const trees = [["light", "light"], ["light", "heavy"], ["heavy", "light"], ["heavy", "heavy"],
    ["light", "light", "light"], ["light", "light", "heavy"]];
  for (const kinds of trees)
    assert.deepEqual(chain(make({ stances: true }), kinds), chain(make(), kinds), kinds.join(","));
  assert.deepEqual(chain(make({ stances: true }), ["light", "light", "heavy"]), ["light1", "light2", "launcher"]);
});

test("wind and mountain stances have distinct combo trees on the stance input", () => {
  const tree = (opts, stance, kinds) => {
    const c = make(opts);
    c.update(H, { stance }, pos);
    return chain(c, kinds).join(",");
  };
  const check = (opts) => () =>
    tree(opts, "wind", ["light", "light", "light", "light"]) === "wind1,wind2,wind3,windFlurry" &&
    tree(opts, "wind", ["light", "heavy"]) === "wind1,windRise" &&
    tree(opts, "mountain", ["heavy", "heavy"]) === "cleave,quake" &&
    tree(opts, "mountain", ["light", "heavy"]) === "stone1,breaker" &&
    tree(opts, "mountain", ["light", "light"]) === "stone1,stone2";
  detects(check({ stances: true }), check({ stances: false }), "stances");
});

test("a stance switch waits for the attack string to finish", () => {
  const check = (opts) => () => {
    const c = make(opts);
    c.update(H, { light: true }, pos);
    const s = c.update(H, { stance: "mountain" }, pos);
    // Still mid-swing: the old stance holds and the swing is not cut short.
    if (s.player.stance !== "blade" || s.player.action !== "light1") return false;
    const { s: after, events } = run(c, 0.5);
    if (after.player.stance !== "mountain") return false;
    const switches = events.filter((e) => e.type === "stance");
    if (switches.length !== 1 || switches[0].stance !== "mountain") return false;
    // The switch landed only once the swing was over.
    return c.setStance("bogus") === false && c.setStance("wind") === true && c.stance === "wind";
  };
  detects(check({ stances: true }), check({ stances: false }), "stance wait");
});

test("stance and traversal entry points do nothing while their option is off", () => {
  const off = make();
  assert.equal(off.setStance("wind"), false);
  assert.equal(off.slideStrike(), false);
  assert.equal(off.wallKickStrike(), false);
  let s = off.update(H, {}, pos);
  assert.equal(s.player.stance, "blade");
  assert.equal(s.player.action, "idle");
  s = off.update(H, {}, { ...pos, y: 1.5, grounded: false });
  assert.equal(s.player.action, "idle");
  assert.equal(enemy(run(off, 0.4).s, "dummy").health, 500);
  // Each flag opens only its own entry points.
  assert.equal(make({ traversal: true }).setStance("wind"), false);
  assert.equal(make({ stances: true }).slideStrike(), false);
  assert.equal(make({ stances: true }).wallKickStrike(), false);
});

test("hits fill posture, a full meter staggers and the next strike is an execution finisher", () => {
  const scenario = (opts) => () => {
    // Anchored: knockback would carry the target out of reach between strings.
    const c = make({ stances: true, posture: true, anchored: () => true, ...opts });
    c.update(H, { stance: "mountain" }, pos);
    chain(c, ["light", "light"]);
    chain(c, ["light", "heavy"]);
    let s = c.update(0, {}, pos);
    const broken = enemy(s, "dummy");
    if (broken.phase !== "staggered" || broken.posture !== broken.maxPosture) return false;
    const before = broken.health;
    const opening = c.update(H, { light: true }, pos).events;
    const { s: done, events } = run(c, 0.4);
    return opening.some((e) => e.type === "attack" && e.attack === "execution") &&
      events.some((e) => e.type === "execution" && e.id === "dummy") &&
      enemy(done, "dummy").health === before - 60 && enemy(done, "dummy").posture === 0;
  };
  detects(scenario({}), scenario({ posture: false }), "posture");
});

test("an ordinary hit on a staggered enemy keeps the stagger window open", () => {
  const scenario = (opts) => () => {
    const c = make({ posture: true, ...opts });
    c.spell(["dummy"], { damage: 140, push: 0, lift: 0 }, pos, "test");
    let s = run(c, 0.5).s;
    const window = enemy(s, "dummy").timer;
    if (enemy(s, "dummy").phase !== "staggered") return false;
    c.spell(["dummy"], { damage: 10, push: 0, lift: 0 }, pos, "test");
    s = c.update(0, {}, pos);
    // Not knocked into hitstun, and the stagger clock is not restarted or cut short.
    return enemy(s, "dummy").phase === "staggered" && enemy(s, "dummy").timer === window &&
      enemy(s, "dummy").health === 500 - 150;
  };
  detects(scenario({}), scenario({ posture: false }), "stagger window");
});

test("an execution ignores brute armour, even as the stagger runs out", () => {
  const brute = { id: "brute", archetype: "brute", x: 0, z: 1.8, health: 400 };
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: [brute], ai: false, posture: true, ...opts });
    c.spell(["brute"], { damage: 220, push: 0, lift: 0 }, pos, "test");
    // Start the finisher 0.1 s before the 2.2 s stagger ends; it lands after it ends.
    let s = run(c, 2.1).s;
    if (enemy(s, "brute").phase !== "staggered") return false;
    const before = enemy(s, "brute").health;
    const opening = c.update(H, { light: true }, pos).events;
    const { s: done, events } = run(c, 0.5);
    return opening.some((e) => e.type === "attack" && e.attack === "execution") &&
      events.some((e) => e.type === "enemyHit" && e.attack === "execution" && e.damage === 60 && !e.armoured) &&
      enemy(done, "brute").health === before - 60;
  };
  detects(scenario({}), scenario({ archetypes: { brute: { maxPosture: 400 } } }), "execution armour");
});

test("posture drains after a pause in pressure", () => {
  const check = (opts) => () => {
    const c = make({ posture: true, ...opts });
    c.update(H, { heavy: true }, pos);
    if (enemy(run(c, 0.6).s, "dummy").posture !== 18) return false;
    // Held through the pause, then drains.
    if (enemy(run(c, 0.7).s, "dummy").posture !== 18) return false;
    const drained = enemy(run(c, 1.0).s, "dummy").posture;
    return drained < 18 && drained > 0 && enemy(run(c, 4).s, "dummy").posture === 0;
  };
  detects(check({}), check({ posture: false }), "posture drain");
});

test("a perfect parry does posture damage", () => {
  const scenario = (opts) => () => {
    const c = make({ ai: true, posture: true, ...opts });
    run(c, 0.57);
    const { s, events } = run(c, 0.12, { guard: true });
    return s.player.health === 100 && events.some((e) => e.type === "parry") && enemy(s, "dummy").posture === 34;
  };
  detects(scenario({}), scenario({ archetypes: { warden: { parryPosture: 0 } } }), "parry posture");
});

test("spearman strikes from beyond a warden's reach", () => {
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: [{ id: "spear", archetype: "spearman", x: 0, z: 3.3, health: 90 }], ...opts });
    const { s } = run(c, 1.2);
    return s.player.health === 100 - ARCHETYPES.spearman.damage && enemy(s, "spear").z > 3;
  };
  detects(scenario({}), scenario({ archetypes: { spearman: { reach: 2.5, engage: 2 } } }), "spear reach");
});

test("archer arrows hit an open player and a timed guard deflects them back", () => {
  const archer = { id: "bow", archetype: "archer", x: 0, z: 8, health: 60 };
  const open = createCombat({ enemies: [archer] });
  let impact = -1;
  for (let i = 0; i < 400 && impact < 0; i++) {
    const s = open.update(H, {}, pos);
    if (s.projectiles.length) assert.equal(s.projectiles[0].owner, "bow");
    if (s.events.some((e) => e.type === "playerHit")) impact = i;
  }
  assert.ok(impact > 0, "arrow reached the player");
  assert.equal(open.update(0, {}, pos).player.health, 100 - ARCHETYPES.archer.damage);
  // Guard pressed `lead` ticks before impact: 6 ticks is a perfect deflection, 60 is a held block.
  const scenario = (lead) => () => {
    const c = createCombat({ enemies: [archer], posture: true });
    const events = [];
    let s;
    for (let i = 0; i < impact + 120; i++) {
      s = c.update(H, { guard: i >= impact - lead }, pos);
      events.push(...s.events);
    }
    return s.player.health === 100 && events.some((e) => e.type === "deflect") &&
      enemy(s, "bow").health === 60 - 14 && enemy(s, "bow").posture === 30;
  };
  detects(scenario(6), scenario(60), "deflect");
});

test("brute armour shrugs off light blows; heavy blows still stagger", () => {
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: [{ id: "brute", archetype: "brute", x: 0, z: 1.8, health: 160 }], ai: false, ...opts });
    c.update(H, { light: true }, pos);
    const { s, events } = run(c, 0.2);
    const light = enemy(s, "brute");
    if (light.health !== 160 - Math.round(13 * 0.6) || light.phase === "hitstun") return false;
    if (!events.some((e) => e.type === "enemyHit" && e.armoured)) return false;
    run(c, 0.6);
    c.update(H, { heavy: true }, pos);
    return enemy(run(c, 0.5).s, "brute").phase === "hitstun";
  };
  detects(scenario({}), scenario({ archetypes: { brute: { armour: 1 } } }), "armour");
});

test("brute alternates strike and an unblockable grab that a dodge evades", () => {
  const brute = { id: "brute", archetype: "brute", x: 0, z: 1.8, health: 160 };
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: [brute], ...opts });
    const { s, events } = run(c, 4.2, { guard: true });
    const types = events.map((e) => e.type);
    return types.includes("block") && types.includes("grabbed") && types.includes("throw") &&
      s.player.health === 100 - 4 - ARCHETYPES.brute.grabDamage;
  };
  detects(scenario({}), scenario({ archetypes: { brute: { grab: false } } }), "grab");
  // The grab telegraph is flagged, and a dodge into it evades.
  const c = createCombat({ enemies: [brute] });
  let grabTelegraph = -1;
  const seen = [];
  for (let i = 0; i < 600; i++) {
    const s = c.update(H, { guard: true, dodge: grabTelegraph >= 0 && i === grabTelegraph + 70 }, pos);
    seen.push(...s.events);
    if (s.events.some((e) => e.type === "telegraph" && e.move === "grab")) grabTelegraph = i;
  }
  assert.ok(grabTelegraph > 0);
  assert.ok(seen.some((e) => e.type === "evade"));
  assert.ok(!seen.some((e) => e.type === "grabbed"));
});

test("duelist parries an opening blow and ripostes; a charged heavy is parry-proof", () => {
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: [{ id: "duel", archetype: "duelist", x: 0, z: 2.9, health: 110 }], ...opts });
    c.update(H, { light: true }, pos);
    let s,
      events = [];
    for (let i = 0; i < 40; i++) {
      s = c.update(H, {}, pos);
      events.push(...s.events);
      if (events.some((e) => e.type === "enemyParry")) break;
    }
    if (enemy(s, "duel").health !== 110 || s.player.phase !== "parried") return false;
    if (!events.some((e) => e.type === "telegraph" && e.move === "riposte")) return false;
    const riposte = run(c, 0.8).s;
    return riposte.player.health === 100 - ARCHETYPES.duelist.damage;
  };
  detects(scenario({}), scenario({ archetypes: { duelist: { parries: false } } }), "parry back");
  const c = createCombat({ enemies: [{ id: "duel", archetype: "duelist", x: 0, z: 6, health: 110 }] });
  c.update(H, { heavy: true, heavyHeld: true }, pos);
  const { events } = run(c, 1.2, { heavyHeld: true });
  assert.ok(events.some((e) => e.type === "enemyHit" && e.id === "duel" && e.attack === "charged"));
  assert.ok(!events.some((e) => e.type === "enemyParry"));
});

test("attack tokens let at most two enemies attack at once and everyone gets a turn", () => {
  const trio = [-0.7, 0, 0.7].map((x, i) => ({ id: `w${i}`, x, z: 1.8, health: 300 }));
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: trio, ...opts });
    let most = 0;
    const turns = new Set();
    for (let i = 0; i < Math.round(3 / H); i++) {
      const s = c.update(H, {}, pos);
      most = Math.max(most, s.enemies.filter((e) => ["telegraph", "strike"].includes(e.phase)).length);
      for (const e of s.events) if (e.type === "telegraph") turns.add(e.id);
    }
    return most === 2 && turns.size === 3;
  };
  detects(scenario({ tactics: true }), scenario({ tactics: false }), "tokens");
});

// Two enemies take both tokens; a third waits. `hit` interrupts the first holder.
function tokenHandOver(opts, hit, archetype = "warden") {
  const trio = [-0.7, 0, 0.7].map((x, i) => ({ id: `w${i}`, archetype, x, z: 1.8, health: 300 }));
  const c = createCombat({ enemies: trio, ...opts });
  const early = [];
  let s;
  for (let i = 0; i < 5; i++) {
    s = c.update(H, {}, pos);
    for (const e of s.events) if (e.type === "telegraph") early.push(e.id);
  }
  if (early.join() !== "w0,w1") return { waited: false };
  const late = [];
  for (let i = 0; i < Math.round(0.3 / H); i++) {
    hit(c, i);
    s = c.update(H, {}, pos);
    for (const e of s.events) if (e.type === "telegraph") late.push(e.id);
  }
  // The other holder is still mid-swing, so only a released token lets w2 in.
  return { waited: true, w2: late.includes("w2"), w0: enemy(s, "w0").phase, w1: enemy(s, "w1").phase };
}

test("an enemy knocked into hitstun gives its attack token to a waiting enemy", () => {
  // Small hits every quarter second keep w0 stunned for the whole window.
  const check = (opts) => () => {
    const r = tokenHandOver(opts, (c, i) => i % 30 === 0 && c.spell(["w0"], { damage: 1, push: 0, lift: 0 }, pos, "test"));
    return r.waited && r.w2 && r.w0 === "hitstun" && ["telegraph", "strike"].includes(r.w1);
  };
  detects(check({ tactics: true }), check({ tactics: false }), "hitstun token");
});

test("a posture break gives the attack token to a waiting enemy", () => {
  // Brutes with a low posture meter: a blow under their poise breaks posture without
  // the hitstun that would otherwise free the token, so only the break can release it.
  const check = (opts) => () => {
    const r = tokenHandOver(
      { tactics: true, archetypes: { brute: { maxPosture: 15 } }, ...opts },
      (c, i) => i === 0 && c.spell(["w0"], { damage: 20, push: 0, lift: 0 }, pos, "test"),
      "brute",
    );
    return r.waited && r.w2 && r.w0 === "staggered" && ["telegraph", "strike"].includes(r.w1);
  };
  detects(check({ posture: true }), check({ posture: false }), "break token");
});

test("a duelist's riposte waits for a free attack token", () => {
  const enemies = [
    { id: "w0", x: -0.7, z: -1.8, health: 300 },
    { id: "w1", x: 0.7, z: -1.8, health: 300 },
    { id: "duel", archetype: "duelist", x: 0, z: 2, health: 110 },
  ];
  const play = (list, press = 2) => {
    const c = createCombat({ enemies: list, tactics: true });
    let most = 0;
    const events = [];
    for (let i = 0; i < 240; i++) {
      const s = c.update(H, { light: i === press }, pos);
      most = Math.max(most, s.enemies.filter((e) => ["telegraph", "strike"].includes(e.phase)).length);
      events.push(...s.events);
    }
    return { most, events };
  };
  const { most, events } = play(enemies);
  // The wardens behind hold both tokens: the parry still lands but no third attacker.
  assert.ok(events.some((e) => e.type === "enemyParry" && e.id === "duel"));
  assert.ok(!events.some((e) => e.type === "telegraph" && e.move === "riposte"));
  assert.equal(most, 2);
  // Control: with the wardens out of the fight a token is free and the parry ripostes
  // (the duelist starts out of reach so it is still closing in when the blow comes).
  const away = enemies.map((e) => (e.id === "duel" ? { ...e, z: 2.9 } : { ...e, z: -40 }));
  assert.ok(play(away, 0).events.some((e) => e.type === "telegraph" && e.move === "riposte"));
});

test("sleep gives back the attack token and awaken starts a clean fight", () => {
  const sleepers = () => [
    { id: "g1", x: 0, z: 1.8, health: 300, dormant: true },
    { id: "g2", x: 0.7, z: 1.5, health: 300, dormant: true },
    { id: "w", x: -1, z: 4, health: 300 },
  ];
  const firstTelegraph = (sleep) => {
    const c = createCombat({ enemies: sleepers(), tactics: true });
    c.awaken("g1");
    c.awaken("g2");
    let s = c.update(0, {}, pos);
    for (let i = 0; i < 3; i++) s = c.update(H, {}, pos);
    assert.deepEqual(s.enemies.filter((e) => e.phase === "telegraph").map((e) => e.id), ["g1", "g2"]);
    if (sleep) {
      c.sleep("g1");
      c.sleep("g2");
    }
    for (let i = 0; i < Math.round(10 / H); i++)
      if (c.update(H, {}, pos).events.some((e) => e.type === "telegraph" && e.id === "w")) return i * H;
    return Infinity;
  };
  // Sleeping both holders frees both tokens: w goes in as soon as it reaches them,
  // well before the holders would have finished their swings.
  assert.ok(firstTelegraph(true) < 1.2, "w attacks once the sleepers release their tokens");
  assert.ok(firstTelegraph(false) > 1.2, "control: holders keep their tokens through the swing");

  // A General slept mid-fight wakes with no posture, move, retreat or token cooldown.
  const c = createCombat({ enemies: [{ id: "g", x: 0, z: 1.8, health: 100, dormant: true }], tactics: true, posture: true });
  c.awaken("g");
  c.spell(["g"], { damage: 70, push: 0, lift: 0 }, pos, "test");
  let { s, events } = run(c, 3.4);
  assert.equal(events.filter((e) => e.type === "retreat").length, 1);
  // Play on until a swing ends in a token cooldown.
  let recovered = false;
  for (let i = 0; i < 1200 && !recovered; i++) {
    const was = enemy(s, "g").phase;
    s = c.update(H, {}, pos);
    recovered = was === "recover" && enemy(s, "g").phase === "idle";
  }
  assert.ok(recovered && enemy(s, "g").posture > 0 && enemy(s, "g").move !== null);
  assert.equal(c.sleep("g"), true);
  assert.equal(c.awaken("g"), true);
  s = c.update(0, {}, pos);
  assert.equal(enemy(s, "g").posture, 0);
  assert.equal(enemy(s, "g").move, null);
  // No token cooldown carried over: it engages on the first tick.
  assert.ok(c.update(H, {}, pos).events.some((e) => e.type === "telegraph" && e.id === "g"));
  // And it can retreat again in the new fight.
  c.spell(["g"], { damage: 70, push: 0, lift: 0 }, pos, "test");
  assert.equal(run(c, 3.4).events.filter((e) => e.type === "retreat").length, 1);
});

test("waiting enemies circle to the player's flank", () => {
  const trio = [-0.7, 0, 0.7].map((x, i) => ({ id: `w${i}`, x, z: 1.8, health: 300 }));
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: trio, ...opts });
    for (let i = 0; i < Math.round(1.4 / H); i++) {
      const s = c.update(H, {}, pos);
      const flanker = s.enemies.find((e) => e.phase === "circle" && Math.abs(Math.atan2(e.x, e.z)) > 1.2);
      if (flanker && Math.hypot(flanker.x, flanker.z) > 2.5) return true;
    }
    return false;
  };
  detects(scenario({ tactics: true }), scenario({ tactics: false }), "flank");
});

test("a badly hurt enemy retreats once", () => {
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: [{ id: "w", x: 0, z: 1.8, health: 100 }], tactics: true, ...opts });
    c.spell(["w"], { damage: 70, push: 0, lift: 0 }, pos, "test");
    const { s, events } = run(c, 1.4);
    if (!events.some((e) => e.type === "retreat") || Math.hypot(enemy(s, "w").x, enemy(s, "w").z) <= 3) return false;
    // Still badly hurt, it comes back and fights instead of retreating again.
    const later = run(c, 6).events;
    return events.filter((e) => e.type === "retreat").length === 1 &&
      !later.some((e) => e.type === "retreat") && later.some((e) => e.type === "telegraph" && e.id === "w");
  };
  detects(scenario({}), scenario({ archetypes: { warden: { retreats: false } } }), "retreat");
});

test("plunge from height drives the fall and lands an all-round impact", () => {
  const ring = [{ id: "front", x: 0, z: 1.8, health: 200 }, { id: "back", x: 0, z: -1.8, health: 200 }];
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: ring, ai: false, ...opts });
    let p = { ...pos, y: 4, grounded: false };
    let s = c.update(H, { heavy: true }, p);
    if (s.player.action !== "plunge" || s.player.phase !== "falling") return false;
    const events = [];
    for (let i = 0; i < 200; i++) {
      const y = Math.max(0, p.y + s.player.plungeVelocity * H);
      p = { ...p, y, grounded: y === 0 };
      s = c.update(H, {}, p);
      events.push(...s.events);
    }
    return events.some((e) => e.type === "plunge") &&
      enemy(s, "front").health === 170 && enemy(s, "back").health === 170 && s.player.plungeVelocity === 0;
  };
  detects(scenario({ traversal: true }), scenario({ traversal: false }), "plunge");
  // Below PLUNGE_MIN_DROP the original rule holds: heavy requires ground.
  const low = make({ traversal: true });
  assert.ok(2 < PLUNGE_MIN_DROP);
  assert.equal(low.update(H, { heavy: true }, { ...pos, y: 2, grounded: false }).player.action, "idle");
});

test("light while sprinting is a lunging sprint thrust", () => {
  const scenario = (opts) => () => {
    const c = createCombat({ enemies: [{ id: "far", x: 0, z: 3.2, health: 200 }], ai: false, ...opts });
    const p = { ...pos, sprinting: true };
    let s = c.update(H, { light: true }, p),
      travel = s.motion.dz;
    for (let i = 0; i < 40; i++) {
      s = c.update(H, {}, p);
      travel += s.motion.dz;
    }
    return enemy(s, "far").health === 200 - MOVES.sprintThrust.damage && travel > 0.5;
  };
  detects(scenario({ traversal: true }), scenario({ traversal: false }), "sprint thrust");
});

test("slideStrike entry point launches from the ground only", () => {
  const scenario = (opts) => () => {
    const c = make({ traversal: true, ...opts });
    if (!c.slideStrike()) return false;
    const s = c.update(H, {}, pos);
    if (s.player.action !== "slideStrike") return false;
    return run(c, 0.25).s.enemies[0].y > 0.3;
  };
  detects(scenario({}), scenario({ attackSpec: (n, b) => (n === "slideStrike" ? { ...b, lift: 0 } : b) }), "slide");
  const air = make({ traversal: true });
  assert.equal(air.slideStrike(), true);
  assert.equal(air.update(H, {}, { ...pos, y: 1, grounded: false }).player.action, "idle");
});

test("wallKickStrike entry point strikes in the air only", () => {
  const air = { ...pos, y: 1.5, grounded: false };
  const scenario = (opts) => () => {
    const c = make({ traversal: true, ...opts });
    c.wallKickStrike();
    if (c.update(H, {}, air).player.action !== "wallKickStrike") return false;
    return run(c, 0.3, {}, air).s.enemies[0].health === 500 - MOVES.wallKickStrike.damage;
  };
  detects(scenario({}), scenario({ attackSpec: (n, b) => (n === "wallKickStrike" ? { ...b, damage: 0 } : b) }), "wall kick");
  const ground = make({ traversal: true });
  assert.equal(ground.wallKickStrike(), true);
  assert.equal(ground.update(H, {}, pos).player.action, "idle");
});

test("combat arts are deterministic across host frame partitions", () => {
  const patrol = [
    { id: "s", archetype: "spearman", x: 1, z: 4, health: 90 },
    { id: "b", archetype: "brute", x: -2, z: 3, health: 160 },
    { id: "d", archetype: "duelist", x: 2.5, z: 2.5, health: 110 },
    { id: "a", archetype: "archer", x: 0, z: 9, health: 60 },
  ];
  const base = { enemies: patrol, posture: true, tactics: true, stances: true, traversal: true };
  // Inputs keyed by simulation tick and only changing on 4-tick boundaries, so a host
  // running one tick per frame and one running four ticks per frame see the same input.
  const script = (tick) => ({
    light: tick % 52 === 0,
    heavy: tick % 132 === 8,
    guard: Math.floor(tick / 4) % 22 > 17,
    dodge: tick === 100,
    stance: tick === 240 ? "mountain" : tick === 480 ? "wind" : undefined,
  });
  // `fault(frame)` returns extra options built per host frame, so a fault can depend on it.
  const play = (frameTicks, fault) => {
    let frame = 0;
    const c = createCombat({ ...base, ...fault?.(() => frame) });
    const shots = [];
    let s;
    for (let tick = 0; tick < 720; tick += frameTicks) {
      const input = {};
      for (let k = tick; k < tick + frameTicks; k++)
        for (const [key, v] of Object.entries(script(k))) if (v) input[key] = v;
      s = c.update(H * frameTicks, input, pos);
      frame++;
      if ((tick + frameTicks) % 120 === 0) shots.push(JSON.stringify([s.player, s.enemies, s.projectiles]));
    }
    return { s, shots };
  };
  const check = (fault) => () => {
    const one = play(1, fault);
    if (!one.s.enemies.some((e) => e.health < e.maxHealth)) return false;
    if (!one.shots.some((shot) => shot.includes('"owner":"a"'))) return false;
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    return same(play(1, fault).shots, one.shots) && same(play(4, fault).shots, one.shots);
  };
  // Injected fault: damage that depends on the host frame count, not the simulation tick.
  const frameDamage = (frame) => ({ enemyDamage: (id, d) => d + (frame() % 2) });
  detects(check(), check(frameDamage), "determinism");
});

test("default options keep the original roster and attack table", () => {
  assert.deepEqual(Object.keys(ATTACKS), ["light1", "light2", "light3", "heavy", "launcher", "finisher", "crusher", "charged", "airLight"]);
  const s = createCombat().update(0);
  assert.ok(s.enemies.every((e) => e.archetype === "warden" && e.posture === 0));
  assert.equal(s.player.stance, "blade");
  assert.deepEqual(s.projectiles, []);
  assert.throws(() => createCombat({ enemies: [{ id: "x", x: 0, z: 0, archetype: "dragon" }] }), TypeError);
});

test("stance edges come from D-pad up/left/right and 1/2/3, once per press", () => {
  const pad = (i) => ({ buttons: Array.from({ length: 17 }, (_, n) => ({ pressed: n === i })) });
  const check = (button) => () => {
    const c = createCombatControls();
    if (c.stance(new Set(), pad(button)) !== "wind") return false;
    if (c.stance(new Set(), pad(button)) !== null) return false;
    c.stance(new Set(), pad(-1));
    if (c.stance(new Set(), pad(12)) !== "blade") return false;
    c.keyDown("Digit3");
    if (c.stance(new Set(), pad(-1)) !== "mountain") return false;
    c.keyUp("Digit3");
    // sample() keeps its original shape.
    return !("stance" in c.sample(new Set(), pad(-1)));
  };
  detects(check(14), check(13), "stance input");
});
