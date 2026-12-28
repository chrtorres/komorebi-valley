// Mission engine: runs data-defined missions. No DOM, no Three.js, no storage, so every rule
// is unit-testable (scripts/mission-engine.test.mjs).
//
// A mission definition is plain data (see src/missions/ridge-signal.js):
//   { id, title, kanji, giver, stats: [names], objectives: [...], onStart, onComplete, rewards, journal }
// An objective is:
//   { id, title, hint, trigger, next?, branches?, fail?, waypoint?, choice?, onEnter?, onExit? }
//   trigger    what completes the objective (see TRIGGERS); `next` names the objective that follows
//              (default: the following one in the list; the last objective completes the mission)
//   branches   [{ trigger, goto, label }] alternative exits, checked before `trigger`; goto is an
//              objective id or "complete"
//   fail       [{ trigger, reason, retry }] fail states; retry is "objective" | "mission" | "none"
//   choice     { id, prompt, options: [{ id, label }] } decisions the player makes in the journal;
//              satisfied by { type: "choice", id, option } triggers
// Triggers are plain objects tested against a "world view" the game supplies each frame:
//   { player: {x,y,z}, grounded, events, combat: {enemies, defeatedIds, health}, target(name),
//     onRoof(x,y,z) }
// Actions (onStart, onEnter, onExit, onComplete, onFail) are handed to effects.run(action, info);
// info.silent is true while a saved mission is resumed, so one-time presentation (cards) is skipped.

const dist2 = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** Trigger types. `test(trigger, world, record, mission)` returns a boolean. */
export const TRIGGERS = {
  // Within `radius` metres on the ground plane of a named target.
  near: (t, w) => {
    const target = w.target(t.target);
    return !!target && dist2(w.player, target) < t.radius;
  },
  // Grounded on top of a named post-like target (its footprint radius `r` and height `y`).
  standOn: (t, w) => {
    const target = w.target(t.target);
    return !!target && w.grounded && Math.abs(w.player.y - target.top) < .12 &&
      dist2(w.player, target) <= target.r + .05;
  },
  onRoof: (t, w) => w.grounded && w.onRoof(w.player.x, w.player.y, w.player.z),
  // Interaction at a named target; only satisfied by engine.interact(), never by the frame update.
  interact: (t, w) => {
    if (!w.interacting) return false;
    const target = w.target(t.target);
    return !!target && w.grounded && dist2(w.player, target) <= t.radius &&
      w.player.y >= target.y + (t.minHeight ?? -Infinity);
  },
  defeat: (t, w) => !!w.events?.some((e) => e.type === "enemyDefeated" && e.id === t.enemy) ||
    !!w.combat?.defeatedIds?.includes(t.enemy),
  playerDown: (t, w) => (w.combat?.health ?? 1) <= 0,
  elapsed: (t, w, record) => (t.scope === "objective" ? record.objectiveTime : record.time) >= t.seconds,
  choice: (t, w, record) => record.choices[t.id] === t.option,
  flag: (t, w, record) => !!record.flags[t.name],
  all: (t, w, record, m) => t.of.every((x) => test(x, w, record, m)),
  any: (t, w, record, m) => t.of.some((x) => test(x, w, record, m)),
  not: (t, w, record, m) => !test(t.of, w, record, m),
};

/** Action types the runtime (src/mission.js effects) implements; validateMission rejects any other. */
export const ACTIONS = ["card", "beacon", "awaken", "sleep", "reward", "notice"];

function test(trigger, world, record, mission) {
  const fn = TRIGGERS[trigger?.type];
  if (!fn) throw new Error(`Unknown mission trigger type: ${trigger?.type}`);
  return !!fn(trigger, world, record, mission);
}

/** Static checks so a malformed definition fails at startup, not mid-mission. */
export function validateMission(def) {
  const fail = (msg) => { throw new Error(`Mission ${def?.id ?? "?"}: ${msg}`); };
  if (!def || typeof def.id !== "string" || !def.id) fail("needs an id");
  if (!Array.isArray(def.objectives) || !def.objectives.length) fail("needs objectives");
  const ids = new Set();
  for (const o of def.objectives) {
    if (!o.id || ids.has(o.id)) fail(`duplicate or missing objective id ${o.id}`);
    ids.add(o.id);
  }
  const known = (id) => id === "complete" || ids.has(id);
  const checkTrigger = (t, where) => {
    if (!TRIGGERS[t?.type]) fail(`${where}: unknown trigger ${t?.type}`);
    for (const sub of t.of ? [].concat(t.of) : []) checkTrigger(sub, where);
  };
  // An unknown action would throw from effects.run in the middle of a frame, so reject it now.
  const checkActions = (list, where) => {
    if (list !== undefined && !Array.isArray(list)) fail(`${where}: actions must be a list`);
    for (const a of list ?? []) if (!ACTIONS.includes(a?.do)) fail(`${where}: unknown action "${a?.do}" (known: ${ACTIONS.join(", ")})`);
  };
  for (const key of ["onStart", "onComplete", "onFail"]) checkActions(def[key], key);
  def.objectives.forEach((o, i) => {
    checkActions(o.onEnter, `${o.id}.onEnter`);
    checkActions(o.onExit, `${o.id}.onExit`);
    checkTrigger(o.trigger, o.id);
    if (o.next !== undefined && !known(o.next)) fail(`${o.id}: next ${o.next} is not an objective`);
    for (const b of o.branches ?? []) { checkTrigger(b.trigger, o.id); if (!known(b.goto)) fail(`${o.id}: branch to ${b.goto}`); }
    for (const f of o.fail ?? []) checkTrigger(f.trigger, o.id);
    if (i === def.objectives.length - 1 && o.next === undefined) o.next = "complete";
  });
  return def;
}

const blankRecord = (def) => ({
  status: "inactive", // inactive | active | failed | complete
  objective: null,
  path: [], // objective ids entered this run, in order (the journal's checklist)
  time: 0,
  objectiveTime: 0,
  best: 0,
  runs: 0,
  completed: false,
  failures: 0,
  failure: null, // { objective, reason, retry } while status is "failed"
  stats: Object.fromEntries((def.stats ?? []).map((k) => [k, 0])),
  choices: {},
  flags: {},
  rewards: [], // reward ids ever granted
});

export function createMissionEngine({ missions, records = {}, effects, persist = () => true, onEvent = () => {} }) {
  const defs = new Map();
  for (const def of missions) {
    if (defs.has(def.id)) throw new Error(`Duplicate mission id ${def.id}`);
    defs.set(def.id, validateMission(def));
  }
  const state = {
    tracked: null,
    missions: Object.fromEntries([...defs.values()].map((d) => {
      const blank = blankRecord(d), saved = records.missions?.[d.id] ?? {};
      return [d.id, { ...blank, ...saved, stats: { ...blank.stats, ...saved.stats } }];
    })),
  };
  // `records` is a stored save: { tracked, missions }. A mission in progress or failed (waiting for a
  // retry) can be tracked; the tracker keeps showing a failed mission until it is retried or abandoned.
  if (defs.has(records.tracked) && ["active", "failed"].includes(state.missions[records.tracked].status)) state.tracked = records.tracked;
  const record = (id) => state.missions[id];
  const def = (id) => defs.get(id);
  const objectiveOf = (d, r) => d.objectives.find((o) => o.id === r.objective) ?? null;
  const emit = (type, id, extra = {}) => onEvent({ type, mission: id, ...extra });
  const run = (actions, id, silent = false) => {
    for (const action of actions ?? []) effects.run(action, { mission: id, record: record(id), silent });
  };

  function enter(d, r, objectiveId, silent = false) {
    const o = d.objectives.find((x) => x.id === objectiveId);
    r.status = "active";
    r.objective = objectiveId;
    r.objectiveTime = 0;
    r.failure = null;
    if (!r.path.includes(objectiveId)) r.path.push(objectiveId);
    run(o.onEnter, d.id, silent);
    persist();
    emit("enter", d.id, { objective: objectiveId, silent });
  }

  function start(id) {
    const d = def(id), r = record(id);
    Object.assign(r, { ...blankRecord(d), best: r.best, runs: r.runs + 1, completed: r.completed, failures: r.failures, rewards: r.rewards });
    state.tracked = id;
    run(d.onStart, id);
    emit("start", id);
    enter(d, r, d.objectives[0].id);
  }

  function complete(d, r) {
    r.completed = true;
    r.best = r.best ? Math.min(r.best, r.time) : r.time;
    r.status = "complete";
    r.objective = null;
    if (state.tracked === d.id) state.tracked = null;
    run(d.onComplete, d.id);
    for (const reward of d.rewards ?? []) {
      if (r.rewards.includes(reward.id)) continue;
      r.rewards.push(reward.id);
      effects.run({ do: "reward", reward }, { mission: d.id, record: r, silent: false });
      emit("reward", d.id, { reward: reward.id });
    }
    persist();
    emit("complete", d.id);
  }

  function failRun(d, r, o, f) {
    r.status = "failed";
    r.failures += 1;
    r.failure = { objective: o.id, reason: f.reason ?? "failed", retry: f.retry ?? "objective" };
    run(d.onFail, d.id);
    persist();
    emit("fail", d.id, { objective: o.id, reason: r.failure.reason });
  }

  function advance(d, r, o, goto) {
    run(o.onExit, d.id);
    if (goto === "complete") return complete(d, r);
    enter(d, r, goto);
  }

  // The objective after `o` when its main trigger fires.
  function nextOf(d, o) {
    if (o.next !== undefined) return o.next;
    const i = d.objectives.indexOf(o);
    return d.objectives[i + 1]?.id ?? "complete";
  }

  /** Checks one active mission; at most one transition per call (a branch outranks the trigger). */
  function evaluate(d, r, world) {
    const o = objectiveOf(d, r);
    if (!o) return false;
    for (const f of o.fail ?? []) if (test(f.trigger, world, r, d)) { failRun(d, r, o, f); return true; }
    for (const b of o.branches ?? []) if (test(b.trigger, world, r, d)) { advance(d, r, o, b.goto); return true; }
    if (test(o.trigger, world, r, d)) { advance(d, r, o, nextOf(d, o)); return true; }
    return false;
  }

  // Resume a saved run: re-apply an objective's state effects without cards or re-saving.
  function resume() {
    for (const d of defs.values()) {
      const r = record(d.id);
      if (r.status === "active") {
        if (!objectiveOf(d, r)) { Object.assign(r, blankRecord(d), { best: r.best, runs: r.runs, completed: r.completed, rewards: r.rewards }); continue; }
        enter(d, r, r.objective, true);
      } else if (r.status === "complete") run(d.onComplete, d.id, true);
      else if (r.status === "failed" && !d.objectives.some((o) => o.id === r.failure?.objective)) {
        // A failure naming an objective this build no longer has cannot be shown or retried.
        Object.assign(r, blankRecord(d), { best: r.best, runs: r.runs, completed: r.completed, failures: r.failures, rewards: r.rewards });
      } else if (r.status === "failed") emit("fail", d.id, { objective: r.failure?.objective, reason: r.failure?.reason, silent: true });
    }
  }

  return {
    defs,
    state,
    record,
    def,
    resume,
    start,
    /** A giver (a place in the world) offers its missions; starts the first one not in progress. */
    offer(giver) {
      for (const d of defs.values()) {
        if (d.giver !== giver || record(d.id).status === "active") continue;
        start(d.id);
        return d.id;
      }
      return null;
    },
    /** Retry after a failure: the failed objective again, or the whole mission. */
    retry(id) {
      const d = def(id), r = record(id);
      if (r.status !== "failed" || r.failure?.retry === "none") return false;
      if (r.failure.retry === "mission") start(id);
      else enter(d, r, r.failure.objective);
      emit("retry", id);
      return true;
    },
    abandon(id) {
      const d = def(id), r = record(id);
      if (r.status !== "active" && r.status !== "failed") return false;
      Object.assign(r, blankRecord(d), { best: r.best, runs: r.runs, completed: r.completed, failures: r.failures, rewards: r.rewards });
      if (state.tracked === id) state.tracked = null;
      persist();
      emit("abandon", id);
      return true;
    },
    track(id) {
      if (!defs.has(id) || record(id).status !== "active") return false;
      state.tracked = id;
      persist();
      emit("track", id);
      return true;
    },
    /** The player picks a branch option for the current objective; the trigger sees it next update. */
    choose(id, choiceId, option) {
      const d = def(id), r = record(id), o = objectiveOf(d, r);
      const choice = o?.choice;
      if (r.status !== "active" || !choice || choice.id !== choiceId || !choice.options.some((x) => x.id === option)) return false;
      r.choices[choiceId] = option;
      persist();
      emit("choose", id, { choice: choiceId, option });
      return true;
    },
    get activeIds() { return [...defs.keys()].filter((id) => record(id).status === "active"); },
    /** Frame update: advances the clocks and checks every active mission. */
    update(dt, world) {
      for (const d of defs.values()) {
        const r = record(d.id);
        if (r.status !== "active") continue;
        r.time += dt;
        r.objectiveTime += dt;
        evaluate(d, r, world);
      }
    },
    /** Interaction press: the first active objective whose interact trigger is satisfied takes it. */
    interact(world) {
      const w = { ...world, interacting: true };
      for (const d of defs.values()) {
        const r = record(d.id);
        if (r.status === "active" && evaluate(d, r, w)) return true;
      }
      return false;
    },
    /** Prompt text when an interact trigger of an active objective could fire right now. */
    prompt(world) {
      const w = { ...world, interacting: true };
      for (const d of defs.values()) {
        const r = record(d.id), o = r.status === "active" ? objectiveOf(d, r) : null;
        if (!o) continue;
        for (const t of [o.trigger, ...(o.branches ?? []).map((b) => b.trigger)])
          if (t.type === "interact" && test(t, w, r, d)) return t.prompt ?? "Interact";
      }
      return null;
    },
    recordEvent(event) {
      for (const d of defs.values()) {
        const r = record(d.id);
        if (r.status === "active" && event in r.stats) r.stats[event] += 1;
      }
    },
    /** World position the tracked objective points at, or null. */
    waypoint(id, world) {
      const d = def(id), r = record(id), o = r.status === "active" ? objectiveOf(d, r) : null;
      const spec = o?.waypoint;
      if (!spec) return null;
      let target = null;
      if (spec.climb) {
        const list = spec.climb.map((n) => world.target(n)).filter(Boolean);
        target = list.find((t) => world.player.y < t.y - .2) ?? list[list.length - 1] ?? null;
      } else target = world.target(spec.target);
      if (!target || (spec.aliveOnly && !target.alive)) return null;
      return { x: target.x, y: target.y + (spec.lift ?? 0), z: target.z };
    },
    /** Numeric stage view used by the saved-game readers and the browser suites. */
    stageOf(id) {
      const d = def(id), r = record(id);
      if (r.status === "complete") return d.objectives.length + 1;
      if (r.status === "inactive") return 0;
      const i = d.objectives.findIndex((o) => o.id === (r.status === "failed" ? r.failure?.objective : r.objective));
      return i + 1;
    },
  };
}
