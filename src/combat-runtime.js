import { createCombat, MOVES, STANCES } from "./combat-core.js";
import { separateCapsules } from "./combat-physics.js";
import { createCombatControls, STANCE_BINDINGS } from "./combat-input.js";
import { COMBAT_ARTS_SAVE } from "./combat-arts-save.js";
import { createCombatView } from "./combat-view.js";
import "./combat.css";

const KEY = "komorebi.combat.v1";
export function createCombatRuntime(
  T,
  scene,
  player,
  height,
  storage,
  notice,
  onRespawn = () => {},
) {
  const enemies = [
    { id: "warden-cedar", x: -16, z: -29, health: 85 },
    { id: "warden-stream", x: -22, z: -31, health: 85 },
    { id: "warden-ridge", x: 17, z: -54, health: 105 },
    // Mission encounter: the Hollow General wakes when the ridge signal is lit.
    { id: "hollow-general", x: -1, z: -48, health: 170, dormant: true }, // open field south of the cloister
    // The Ashen Patrol: one of each archetype in the bamboo grove east of the path,
    // near the (10, -20) thermal that lifts the player for a plunge.
    { id: "patrol-spearman", archetype: "spearman", x: 22, z: -22, health: 90 },
    { id: "patrol-brute", archetype: "brute", x: 20, z: -27, health: 160 },
    { id: "patrol-duelist", archetype: "duelist", x: 25, z: -20, health: 110 },
    { id: "patrol-archer", archetype: "archer", x: 28, z: -27, health: 60 },
  ];
  // The original reader only knows these ids; the rest persist in COMBAT_ARTS_SAVE.
  const legacyIds = new Set(enemies.filter((e) => !e.archetype).map((e) => e.id));
  const artsIds = new Set(enemies.filter((e) => e.archetype).map((e) => e.id));
  const core = createCombat({
    height,
    enemies,
    aggroRange: 8,
    posture: true,
    tactics: true,
    stances: true,
    traversal: true,
  });
  const arts = COMBAT_ARTS_SAVE.read(storage);
  const artsDefeated = (arts.data?.defeatedIds ?? []).filter((id) => artsIds.has(id));
  let restored = false;
  try {
    const raw = storage.getItem(KEY);
    if (raw) {
      const data = JSON.parse(raw);
      restored = core.restore(
        artsDefeated.length && Array.isArray(data?.defeatedIds)
          ? { ...data, defeatedIds: [...data.defeatedIds, ...artsDefeated] }
          : data,
      );
    }
  } catch {}
  if (!restored && artsDefeated.length)
    core.restore({ version: 1, health: 100, stamina: 100, defeatedIds: artsDefeated });
  if (arts.data) core.setStance(arts.data.stance);
  const controls = createCombatControls(),
    view = createCombatView(T, scene, player);
  const panel = document.createElement("section");
  panel.id = "combat-hud";
  panel.setAttribute("aria-label", "Combat status");
  panel.innerHTML = `<small>THE CEDAR WARDENS · OPTIONAL DUELS</small><div class="combat-bars"><label>Vitality <progress id="vitality" max="100" value="100"></progress></label><label>Spirit <progress id="stamina" max="100" value="100"></progress></label><label id="posture-row" hidden>Foe posture <progress id="posture" max="100" value="0"></progress></label></div><div id="combat-stance" role="status"></div><div id="combo" role="status"></div><div id="combat-phase"></div><details><summary>Combat guide · J / K or RB / LB</summary><p>J / RB · light &nbsp; K / LB · heavy (hold to charge)<br>Alt / B · dodge &nbsp; Q / LT · guard; tap before impact to parry<br>F / RS click · lock target &nbsp; Space / A · jump / aerial follow-up<br>${STANCE_BINDINGS.map((b) => `${b.label} · ${STANCES[b.stance].label} stance`).join(" &nbsp; ")}</p><p>Blade: light → light → light sweeps; light → light → heavy launches; light → heavy / heavy → light finish; heavy → heavy crushes.<br>Wind: four quick lights end in a flurry; any heavy follow-up rises into a launcher; heavy opens with a long thrust.<br>Mountain: light → light hammers; heavy → heavy quakes all around; any mixed pair is a posture breaker.<br>Buffer the next press late in recovery. One aerial light per jump.</p><p>Hits and perfect parries fill a foe's posture. When it breaks, strike to finish. Heavy while falling from a height plunges; light while sprinting thrusts.</p><p>The Ashen Patrol camps east of the path: the spearman out-reaches you, the archer's arrows can be parried back, the brute shrugs off light blows and grabs (dodge it), and the duelist turns aside an opening blow unless it is a heavy art.</p><p>The wardens wait off the lantern path at the cedar courtyard. Amber rings telegraph attacks; dodge or parry as the strike arrives. Attacks, blocks and dodges spend spirit; it regenerates after a brief rest.</p></details><button id="respawn" hidden>Return to the path · A / Space</button>`;
  document.querySelector("#app").append(panel);
  const q = (s) => panel.querySelector(s);
  let snapshot = core.update(0, {}, position()),
    respawnWasHeld = false,
    impact = 0,
    swingFacing = player.rotation.y,
    viewHidden = false;
  function position() {
    return {
      x: player.position.x,
      y: player.position.y,
      z: player.position.z,
      facing: player.rotation.y,
    };
  }
  function save() {
    try {
      const data = core.serialize();
      let prior;
      // A malformed old save must not prevent replacing it with valid progress.
      try {
        prior = JSON.parse(storage.getItem(KEY) || "null");
      } catch {}
      const all = data.defeatedIds;
      data.defeatedIds = all.filter((id) => legacyIds.has(id));
      if (prior?.version === 1 && Array.isArray(prior.defeatedIds))
        data.defeatedIds = [
          ...new Set([
            ...data.defeatedIds,
            ...prior.defeatedIds.filter((id) => legacyIds.has(id)),
          ]),
        ];
      storage.setItem(KEY, JSON.stringify(data));
      const priorArts = COMBAT_ARTS_SAVE.read(storage).data?.defeatedIds ?? [];
      return COMBAT_ARTS_SAVE.write(storage, {
        stance: core.stance,
        defeatedIds: [...new Set([...all, ...priorArts].filter((id) => artsIds.has(id)))].sort(),
      });
    } catch {
      return false;
    }
  }
  function respawn() {
    snapshot = core.respawn();
    player.position.set(5, height(5, 16), 16);
    controls.reset();
    onRespawn();
    save();
    notice("You return to the path. The lights you restored remain.");
    return snapshot;
  }
  q("#respawn").onclick = respawn;
  function readInput(keys, pad) {
    const input = controls.sample(keys, pad);
    const stance = controls.stance(keys, pad);
    if (stance) input.stance = stance;
    return input;
  }
  function step(dt, keys, pad, movement, input = readInput(keys, pad)) {
    const respawnHeld = keys.has("Space") || !!pad?.buttons?.[0]?.pressed;
    if (snapshot.player.health <= 0 && respawnHeld && !respawnWasHeld) {
      respawn();
      movement = { ...movement, grounded: true, moveX: 0, moveZ: 0 };
    }
    respawnWasHeld = respawnHeld;
    const previous = snapshot.player;
    const spec = MOVES[previous.action];
    const finishing =
      spec && previous.timer + dt >= spec.startup + spec.active + spec.recovery;
    let targetId = snapshot.targetId;
    if (input.lock)
      targetId = targetId
        ? null
        : snapshot.enemies
            .filter(
              (e) =>
                e.health > 0 &&
                Math.hypot(e.x - player.position.x, e.z - player.position.z) <
                  24,
            )
            .sort(
              (a, b) =>
                Math.hypot(a.x - player.position.x, a.z - player.position.z) -
                  Math.hypot(
                    b.x - player.position.x,
                    b.z - player.position.z,
                  ) || a.id.localeCompare(b.id),
            )[0]?.id;
    const locked = snapshot.enemies.find(
      (e) => e.id === targetId && e.health > 0,
    );
    let desired = player.rotation.y;
    if (locked)
      desired = Math.atan2(
        locked.x - player.position.x,
        locked.z - player.position.z,
      );
    else if (movement.faceX !== undefined)
      desired = Math.atan2(movement.faceX, movement.faceZ);
    else if (Math.hypot(movement.moveX, movement.moveZ) > 0.001)
      desired = Math.atan2(movement.moveX, movement.moveZ);
    // Capture one facing for the whole swing. A finishing buffered attack may capture a new facing.
    const mayTurn = !spec || finishing || input.dodge;
    player.rotation.y = mayTurn ? desired : swingFacing;
    snapshot = core.update(dt, input, { ...position(), ...movement });
    if (MOVES[snapshot.player.action]) {
      if (
        !spec ||
        snapshot.player.action !== previous.action ||
        snapshot.player.combo.length !== previous.combo.length
      )
        swingFacing = player.rotation.y;
      player.rotation.y = swingFacing;
    }
    impact = Math.max(0, impact - dt);
    for (const event of snapshot.events) {
      if (event.type === "enemyHit") impact = 0.08;
      if (event.type === "parry")
        notice("Perfect parry · the warden is staggered.");
      if (event.type === "postureBreak")
        notice("Posture broken · strike now for a finisher.");
      if (event.type === "execution") impact = 0.16;
      if (event.type === "enemyParry")
        notice("The duelist turns your blade aside · guard the riposte.");
      if (event.type === "grabbed")
        notice("The brute seizes you · dodge its reach next time.");
      if (event.type === "deflect") notice("Arrow deflected back to the archer.");
      if (event.type === "stance") {
        notice(`${STANCES[event.stance].label} stance.`);
        save();
      }
      if (event.type === "enemyDefeated") {
        save();
        notice(
          artsIds.has(event.id)
            ? `The patrol ${event.id.replace("patrol-", "")} yields. Your victory is remembered.`
            : "A warden yields. Your victory is remembered.",
        );
      }
      if (event.type === "playerDeath") {
        save();
        notice("Take a breath. Press A / Space to return to the path.");
      }
    }
    const nearest = snapshot.enemies.reduce(
      (d, e) =>
        e.health > 0
          ? Math.min(
              d,
              Math.hypot(e.x - player.position.x, e.z - player.position.z),
            )
          : d,
      Infinity,
    );
    panel.classList.toggle(
      "engaged",
      nearest < 12 ||
        snapshot.player.action !== "idle" ||
        snapshot.player.health < 100,
    );
    q("#vitality").value = snapshot.player.health;
    q("#stamina").value = snapshot.player.stamina;
    // Posture of the locked foe, else of the nearest engaged one.
    const foe =
      snapshot.enemies.find((e) => e.id === snapshot.targetId && e.health > 0) ??
      snapshot.enemies
        .filter(
          (e) =>
            e.health > 0 &&
            Math.hypot(e.x - player.position.x, e.z - player.position.z) < 6,
        )
        .sort(
          (a, b) =>
            Math.hypot(a.x - player.position.x, a.z - player.position.z) -
            Math.hypot(b.x - player.position.x, b.z - player.position.z),
        )[0];
    q("#posture-row").hidden = !foe;
    if (foe) q("#posture").value = (100 * foe.posture) / foe.maxPosture;
    q("#combat-stance").textContent = `${STANCES[snapshot.player.stance].label} stance${snapshot.player.phase === "falling" ? " · plunging" : ""}`;
    q("#combo").textContent = snapshot.player.combo
      .map((c) =>
        c === "light" ? "LIGHT" : c === "airLight" ? "AIR LIGHT" : "HEAVY",
      )
      .join("  →  ");
    const action = snapshot.player.guarding
      ? "guarding"
      : snapshot.player.action.replace(/([a-z])(\d)/g, "$1 $2");
    q("#combat-phase").textContent =
      snapshot.player.health <= 0
        ? "Rest, then return."
        : `${snapshot.targetId ? "LOCKED · " : ""}${action} · ${snapshot.player.phase}${snapshot.player.phase === "recovery" ? " · buffer next strike" : ""}`;
    q("#respawn").hidden = snapshot.player.health > 0;
    return snapshot;
  }
  function resolveBody() {
    const resolved = separateCapsules(player.position, snapshot.enemies);
    player.position.x = resolved.x;
    player.position.z = resolved.z;
  }
  return {
    core,
    readInput,
    step,
    save,
    respawn,
    resolveBody,
    keyDown(code) {
      controls.keyDown(code);
    },
    keyUp(code) {
      controls.keyUp(code);
    },
    resetInputs() {
      controls.reset();
    },
    render(dt, hidden = false) {
      if (hidden && viewHidden) return;
      viewHidden = hidden;
      view.update(
        hidden ? { enemies: [], player: { action: "dead" } } : snapshot,
        dt,
      );
    },
    get state() {
      return snapshot;
    },
    get impact() {
      return impact;
    },
    get alive() {
      return snapshot.player.health > 0;
    },
    dispose() {
      view.dispose();
      panel.remove();
    },
  };
}
