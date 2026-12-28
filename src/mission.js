// Mission runtime: plays the data-defined missions (src/missions/) in the Veiled Pass.
//
// The engine (src/missions/engine.js) owns the rules and the saved record; this module owns what
// the player sees and touches: the objective tracker, the world waypoint (a light column plus an
// edge-clamped screen marker), the mission cards, and the adapter that resolves the names a
// definition uses (post:<n>, roof, beacon, enemy:<id>) against the live course and combat state.
// Presentation only reads gameplay state, except for waking/sleeping dormant mission enemies
// through the combat core API.

import { createMissionEngine } from "./missions/engine.js";
import { RIDGE_SIGNAL } from "./missions/ridge-signal.js";
import { MISSION_SAVE, readMissions } from "./mission-save.js";

export { MISSION_SAVE, MISSION_KEY, LEGACY_MISSION_KEY, readMissions } from "./mission-save.js";
export const MISSIONS = [RIDGE_SIGNAL];

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** Resolves the target names mission data uses against the live course and combat state. */
export function createWorldView({ course, combat }) {
  return (player, grounded, events, combatState) => ({
    player: player.position, grounded, events, combat: combatState,
    onRoof: (x, y, z) => course.onRoof(x, y, z),
    target(name) {
      const [kind, arg] = name.split(":");
      if (kind === "post") {
        const s = course.posts[Number(arg)];
        return s ? { x: s.cx, y: s.top, z: s.cz, top: s.top, r: s.r } : null;
      }
      if (kind === "roof") return { x: course.roofSpot.x, y: course.hallY + 4.6, z: course.roofSpot.z };
      if (kind === "beacon") return course.beacon;
      if (kind === "enemy") {
        const e = combatState?.enemies?.find((x) => x.id === arg);
        return e ? { x: e.x, y: e.y, z: e.z, alive: e.health > 0 } : null;
      }
      return null;
    },
  });
}

export function createMission({ T, root, camera, storage, course, combat, notice, missions = MISSIONS }) {
  const stored = readMissions(storage);
  // Records for missions this build does not define are written back untouched.
  const foreign = Object.fromEntries(Object.entries(stored.missions).filter(([id]) => !missions.some((d) => d.id === id)));
  const view = createWorldView({ course, combat });
  let stats = null;
  let lastEnv = { events: [], combatState: null };

  // ---------------------------------------------------------------- HUD
  const tracker = document.createElement("section");
  tracker.id = "mission-tracker";
  tracker.setAttribute("aria-live", "polite");
  tracker.innerHTML = `<small></small><h3></h3><p></p><span class="mission-step"></span>`;
  root.append(tracker);
  const marker = document.createElement("div");
  marker.id = "mission-marker";
  marker.innerHTML = `<i></i><b></b>`;
  root.append(marker);
  const card = document.createElement("section");
  card.id = "mission-card";
  card.innerHTML = `<small></small><h2></h2><p></p><dl></dl>`;
  root.append(card);

  // A soft column of light marks the waypoint in the world.
  const beam = new T.Mesh(
    new T.CylinderGeometry(.35, .35, 40, 24, 1, true),
    new T.ShaderMaterial({
      transparent: true, depthWrite: false, blending: T.AdditiveBlending, side: T.DoubleSide,
      uniforms: { time: { value: 0 }, color: { value: new T.Color("#ffcf8a") } },
      vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
      fragmentShader: `uniform float time; uniform vec3 color; varying vec2 vUv;
        void main(){ float fade = (1. - vUv.y) * (1. - vUv.y);
          float pulse = .65 + .35 * sin(time * 2. - vUv.y * 20.);
          gl_FragColor = vec4(color, fade * .28 * pulse); }`,
    }),
  );
  beam.name = "Mission waypoint";
  beam.visible = false;
  beam.frustumCulled = false;

  let cardTimer = 0;
  function showCard(kicker, title, line, rows = []) {
    card.querySelector("small").textContent = kicker;
    card.querySelector("h2").textContent = title;
    card.querySelector("p").textContent = line;
    card.querySelector("dl").innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
    card.classList.remove("show");
    void card.offsetWidth;
    card.classList.add("show");
    cardTimer = rows.length ? 9 : 4.2;
  }

  // ---------------------------------------------------------------- engine
  const effects = {
    run(action, { record, silent }) {
      switch (action.do) {
        case "card": {
          if (silent) return;
          const rows = (action.rows ?? []).map((row) => {
            const [kind, key] = row.from.split(":");
            const value = kind === "stat" ? record.stats[key] ?? 0 : record[kind];
            return [row.label, row.format === "clock" ? clock(value) : value];
          });
          showCard(action.kicker, action.title, action.line, rows);
          break;
        }
        case "beacon": course.setBeacon(action.lit); break;
        case "awaken": combat.core.awaken(action.enemy); break;
        case "sleep": combat.core.sleep?.(action.enemy); break;
        case "reward": notice?.(`Journal updated · ${action.reward.title}`); break;
        case "notice": notice?.(action.text); break;
        default: throw new Error(`Unknown mission action: ${action.do}`);
      }
    },
  };
  let saveOk = true;
  const persist = () => {
    saveOk = MISSION_SAVE.write(storage, { tracked: engine.state.tracked, missions: { ...foreign, ...engine.state.missions } });
    return saveOk;
  };
  const changed = new Set();
  const engine = createMissionEngine({
    missions, records: stored, effects, persist,
    onEvent(event) { renderTracker(event.type === "enter" || event.type === "start" || event.type === "track"); changed.forEach((fn) => fn(event)); },
  });

  function renderTracker(pulse = false) {
    const id = engine.state.tracked, r = id ? engine.record(id) : null;
    const showing = !!r && (r.status === "active" || r.status === "failed");
    tracker.classList.toggle("active", showing);
    tracker.classList.toggle("failed", r?.status === "failed");
    if (!showing) return;
    const d = engine.def(id);
    const o = d.objectives.find((x) => x.id === (r.status === "failed" ? r.failure.objective : r.objective));
    tracker.querySelector("small").textContent = `${d.kanji ? `${d.kanji} · ` : ""}${d.title.toUpperCase()}`;
    tracker.querySelector("h3").textContent = o.title;
    tracker.querySelector("p").textContent = r.status === "failed"
      ? `Failed: ${r.failure.reason}. Open the journal to retry.`
      : o.hint;
    tracker.querySelector(".mission-step").textContent = r.status === "failed"
      ? "Mission failed"
      : `Objective ${d.objectives.indexOf(o) + 1} of ${d.objectives.length}`;
    if (!pulse) return;
    tracker.classList.remove("pulse");
    void tracker.offsetWidth;
    tracker.classList.add("pulse");
  }

  // Resume: an in-progress mission continues where it was saved.
  engine.resume();
  renderTracker(true);

  const projected = new T.Vector3();
  function waypoint(target, dt, time) {
    beam.visible = !!target;
    marker.classList.toggle("on", !!target);
    if (!target) return;
    beam.position.set(target.x, target.y + 20, target.z);
    beam.material.uniforms.time.value = time;
    projected.set(target.x, target.y + 1.2, target.z).project(camera);
    const behind = projected.z > 1;
    let sx = (projected.x * .5 + .5) * innerWidth, sy = (-projected.y * .5 + .5) * innerHeight;
    if (behind) { sx = innerWidth - sx; sy = innerHeight - 40; }
    const m = 48;
    const off = behind || sx < m || sx > innerWidth - m || sy < m || sy > innerHeight - m;
    sx = Math.min(innerWidth - m, Math.max(m, sx));
    sy = Math.min(innerHeight - m, Math.max(m, sy));
    marker.style.transform = `translate(${sx.toFixed(1)}px, ${sy.toFixed(1)}px)`;
    marker.classList.toggle("edge", off);
    const d = Math.hypot(target.x - camera.position.x, target.y - camera.position.y, target.z - camera.position.z);
    marker.querySelector("b").textContent = `${Math.round(d)} m`;
  }

  const trackedActive = () => {
    const id = engine.state.tracked;
    return id && engine.record(id).status === "active" ? id : null;
  };
  const primary = () => engine.state.tracked ?? engine.defs.keys().next().value;

  return {
    engine,
    defs: engine.defs,
    /** Legacy-shaped view of the tracked mission (stage 0 = not started, N = Nth objective, last + 1 = done). */
    get state() {
      const id = primary(), r = engine.record(id);
      return {
        id, status: r.status, objective: r.objective, stage: engine.stageOf(id),
        time: r.time, best: r.best, completed: r.completed, runs: r.runs, failures: r.failures,
        stats: { ...r.stats },
        missions: Object.fromEntries([...engine.defs.keys()].map((k) => [k, { status: engine.record(k).status, stage: engine.stageOf(k) }])),
      };
    },
    get active() { return engine.activeIds.length > 0; },
    /** Mission beats (cards) frame the shot with the cinematic letterbox. */
    get cinematic() { return cardTimer > 0; },
    /** The watch marker offers its mission; returns true when it started one. */
    offer(giver = "watch-marker") { return engine.offer(giver) !== null; },
    restart() { engine.start(primary()); },
    /** Interact press: an objective's interact trigger consumes it. Returns true when consumed. */
    interact(player, grounded) {
      return engine.interact(view(player, grounded, lastEnv.events, lastEnv.combatState));
    },
    /** Prompt text when an interact objective is within reach, else null. */
    prompt(player, grounded) {
      return engine.prompt(view(player, grounded, lastEnv.events, lastEnv.combatState));
    },
    record(event) { engine.recordEvent(event); },
    update(dt, time, { player, grounded, events, combatState }) {
      lastEnv = { events, combatState };
      if (cardTimer > 0) {
        cardTimer -= dt;
        if (cardTimer <= 0) card.classList.remove("show");
      }
      engine.update(dt, view(player, grounded, events, combatState));
      const id = trackedActive();
      waypoint(id ? engine.waypoint(id, view(player, grounded, events, combatState)) : null, dt, time);
    },
    /** Subscribe to engine events (start, enter, complete, fail, retry, ...). */
    onChange(fn) { changed.add(fn); return () => changed.delete(fn); },
    renderTracker,
    save() { return persist(); },
    get saveOk() { return saveOk; },
    attachScene(scene) { scene.add(beam); },
  };
}
