import * as T from "three";
import { VAULT_SECONDS } from "./vault.js";
import { traversalMove } from "./traversal.js";
import { createWorld } from "./valley-world.js";
import { enhanceAtmosphere } from "./valley-atmosphere.js";
import { createValleyRender, GRAPHICS_TIERS } from "./valley-render.js";
import { resolveStartMode } from "./start-mode.js";
import { STORM_SAVE } from "./storm-campaign.js";
import { SAVE_KEYS } from "./save-keys.js";
import { frameDelta, connectedGamepad } from "./journey.js";
import { createSystemRegistry } from "./systems/registry.js";
import { createPerfProbe } from "./systems/perf-probe.js";
import { createPlayerState, createPlayerSystem } from "./systems/player.js";
import { createCharacterSystem } from "./systems/character.js";
import { createJourneySystem } from "./systems/journey.js";
import { createSoundSystem } from "./systems/sound.js";
import { createPresentationSystem } from "./systems/presentation.js";
import { createCombatSystem } from "./systems/combat.js";
import { createStormSystem } from "./systems/storm.js";
import { createCameraSystem } from "./systems/camera.js";
import { createPolishSystem } from "./systems/polish.js";
import { createHudSystem } from "./systems/hud.js";
import { createFreeRunSystem } from "./systems/free-run.js";
import { createMissionSystem } from "./systems/mission.js";
import { createJournalSystem } from "./systems/journal.js";
import { createWorldSystem } from "./systems/world.js";
import { createLightingSystem } from "./systems/lighting.js";
import { createCombatFxSystem } from "./systems/combat-fx.js";
import { createRegionsSystem } from "./systems/regions.js";
import "./aaa.css";
import "./valley.css";
import "./valley-polish.css";
import "./journal.css";

// Composition root. Features live in src/systems/*.js and plug in through the registry;
// see DEVELOPMENT.md "System registry" for the hooks and the frame order.
const root = document.querySelector("#app");
root.innerHTML = `<header><small>木漏れ日 · KOMOREBI</small><h1>Tutorial · The Veiled Pass</h1><p>Learn the path, then enter the Celestial Storm.</p></header><aside><small>THE WATCHKEEPER’S JOURNAL</small><h2>The lights went out</h2><p>Seven signal lanterns went dark in one night.<br>Relight them and find what crossed the pass.</p><strong id="progress"></strong></aside><div id="notice" role="status"></div><div id="prompt"></div><footer><span id="controller">Keyboard ready · connect Xbox controller</span><p>WASD / LS · travel &nbsp; Drag / RS / ↑↓ · look &nbsp; Shift / RT · sprint<br>Space / A · jump, hold to glide &nbsp; X / LS · slide &nbsp; E / X · restore &nbsp; C / Y · contemplate &nbsp; B / D-pad ↓ · head covering</p><button id="save">Save journey</button><button id="quality">Graphics: balanced</button><button id="head-covering" hidden>Head: none</button><button id="sound">Sound: off</button><span id="saved"></span></footer>`;
const $ = (s) => document.querySelector(s),
  scene = new T.Scene();
const motionPreference = matchMedia("(prefers-reduced-motion: reduce)");
const renderer = new T.WebGLRenderer({
  antialias: true,
  powerPreference: "high-performance",
});
// Tone mapping, exposure and shadow filtering are set by createValleyRender (valley-render.js).
root.prepend(renderer.domElement);
const probe = createPerfProbe(T, renderer);
const camera = new T.PerspectiveCamera(54, innerWidth / innerHeight, 0.15, 700),
  world = createWorld(T, scene);
const atmosphere = enhanceAtmosphere(T, scene, world);
// Authored shrine kit (torii, lanterns, halls) streams in behind the title card; its stone,
// timber, plaster and roof materials take the world-space surface detail.
let kitReady = false;
world.kit.attach(atmosphere.userData.surfaces.kitMaterial)
  .then(() => { kitReady = true; })
  .catch((error) => console.warn("Shrine kit unavailable:", error.message));
const presentation = createValleyRender(renderer, scene, camera);
const player = new T.Group();
scene.add(player);
let storage;
try {
  storage = localStorage;
} catch {
  storage = {
    getItem: () => null,
    setItem: () => {
      throw Error("Storage denied");
    },
  };
}
const requestedQuality = new URLSearchParams(location.search).get("quality");
const state = createPlayerState();
// Shared context handed to every system hook. Systems publish their runtimes on it in init
// (combat, storm, polish, hud, freeRun, mission, interact, contemplate, sound, refreshLanterns).
const ctx = {
  T, root, $, scene, renderer, camera, world, height: world.height, presentation, player, storage,
  state,
  clock: { elapsed: 0, dt: 0, realDt: 0 },
  frame: {},
  ui: { noticeUntil: 0 },
  reducedMotion: motionPreference.matches,
  quality: GRAPHICS_TIERS.includes(requestedQuality) ? requestedQuality : "balanced",
  notice(text) {
    $("#notice").textContent = text;
    ctx.ui.noticeUntil = ctx.clock.elapsed + 5;
  },
  save,
};
motionPreference.addEventListener("change", (e) => {
  ctx.reducedMotion = e.matches;
});
function save() {
  state.saveError = !systems.save(ctx);
  ctx.refreshLanterns();
  $("#saved").textContent = state.saveError
    ? "Storage unavailable · progress cannot be saved"
    : "Journey saved";
  return !state.saveError;
}

// Registration order is init order (scene-graph and listener order depend on it); each
// system's `order` fixes its place in the frame (src/systems/order.js).
const systems = createSystemRegistry();
systems.register(createCharacterSystem());
systems.register(createJourneySystem());
systems.register(createPlayerSystem());
systems.register(createSoundSystem());
systems.register(createPresentationSystem());
systems.register(createCombatSystem());
systems.register(createStormSystem());
systems.register(createCameraSystem());
systems.register(createPolishSystem());
systems.register(createHudSystem());
systems.register(createFreeRunSystem());
systems.register(createMissionSystem());
systems.register(createJournalSystem());
systems.register(createWorldSystem());
systems.register(createCombatFxSystem());
systems.register(createRegionsSystem());
systems.register(createLightingSystem());
systems.start(ctx);
// Sampled after character init and journey restoration (as before the registry), so setup
// time never lands in the first frame's movement and combat step.
let last = performance.now(),
  frames = 0;
// The Celestial Storm is the main game; the Veiled Pass is its tutorial.
let stormSave = null;
try { stormSave = storage.getItem(STORM_SAVE); } catch {}
if (resolveStartMode({ params: new URLSearchParams(location.search), webdriver: navigator.webdriver, stormSave }) === "storm" && !ctx.storm.active)
  ctx.storm.enter();
function frame(now) {
  requestAnimationFrame(frame);
  // Hit-stop briefly slows simulation time; the real frame delta still drives presentation.
  const realDt = frameDelta(now, last);
  // The journal is a modal menu: the simulation clock stops while it is open.
  const dt = ctx.menu?.open ? 0 : realDt * ctx.polish.timeScale;
  last = now;
  // Inactive tabs retain progress without advancing enemy AI or consuming GPU work.
  if (document.hidden) return;
  probe.beginFrame(now);
  ctx.clock.elapsed += dt;
  ctx.clock.dt = dt;
  ctx.clock.realDt = realDt;
  systems.frame(ctx);
  frames++;
  probe.endFrame();
}
requestAnimationFrame(frame);
setInterval(save, 5000);
addEventListener("pagehide", save);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    state.keys.clear();
    state.bodyVelocity.x = state.bodyVelocity.z = state.bodyVelocity.ax = state.bodyVelocity.az = 0;
    state.jumpRequested = false;
    // A disconnect can occur while the animation loop is paused.
    state.padJumpNeedsRelease = true;
    ctx.combat.resetInputs();
    ctx.storm.resetInputs();
    save();
  }
});
window.valley = {
  player,
  camera,
  lanterns: world.lanterns,
  interact: ctx.interact,
  save,
  world,
  freeRun: ctx.freeRun,
  journal: ctx.journal,
  // Head covering toggle (src/head-covering.js): option, change count, set and cycle.
  headCovering: ctx.headCovering,
  // The controller as gameplay reads it (idle while the journal owns the pad).
  gameplayPad: () => connectedGamepad(navigator),
  missions: ctx.mission,
  // World regions: live state, shrine travel and the composite ground height.
  regions: ctx.regions,
  renderer,
  combat: ctx.combat.core,
  // Combat presentation (trails, poses, reactions, framing, cuts); see DEVELOPMENT.md "Combat presentation".
  combatFx: ctx.combatFx,
  respawn: ctx.combat.respawn,
  // Frame order as data: [{ name, order, hooks }].
  systems: systems.describe(),
  // Surface maps and the kit's materials (scripts/surfaces-browser.mjs waits on these).
  surfaces: {
    get loaded() { return atmosphere.userData.surfaces.maps.loaded; },
    get failed() { return [...atmosphere.userData.surfaces.maps.failed]; },
    get kitReady() { return kitReady; },
    // Shared shader uniforms (rock thresholds, colours): tuning and the layer-isolation captures.
    uniforms: atmosphere.userData.surfaces.uniforms,
    get ready() { return atmosphere.userData.surfaces.uniforms.surfReady.value === 1; },
    // Off shows the plain materials (before/after captures); only meaningful once loaded.
    set enabled(on) { atmosphere.userData.surfaces.uniforms.surfReady.value = on && atmosphere.userData.surfaces.maps.loaded ? 1 : 0; },
  },
  // Performance probe for the browser suites; see DEVELOPMENT.md "Performance probe".
  perf: {
    sample: (options = {}) => probe.sample({ scene, renderTargets: presentation.renderTargets, ...options }),
    reset: (options) => probe.reset(options),
  },
  // Every storage key with its schema version and how this origin's copy reads.
  get saves() {
    return SAVE_KEYS.map(({ save: def, owner, runtime }) => {
      const read = def.read(storage);
      return { key: def.key, version: def.version, owner, runtime, status: read.status, storedVersion: read.version ?? null };
    });
  },
  get state() {
    return {
      lit: [...state.restored],
      position: player.position.toArray(),
      saveError: state.saveError,
      vault: state.vault ? { id: state.vault.id, progress: Math.min(1, state.vault.elapsed / VAULT_SECONDS) } : null,
      yaw: state.yaw,
      frames,
      quality: ctx.quality,
      graphics: presentation.resolution,
      combat: ctx.combat.state,
      storm: ctx.storm.state,
      grounded: state.grounded,
      vertical: state.vy,
      mission: ctx.mission.state,
      lighting: ctx.lighting.state,
      parkour: { wallRun: !!state.wallRun, mantle: !!state.mantle, kickUsed: state.kickUsed },
      // Traversal moveset (src/traversal.js): current move, this frame's events, sprint phase.
      traversal: {
        move: traversalMove(state), events: [...state.traversalEvents], sprintPhase: state.sprintPhase,
        sprinting: state.sprinting, exhausted: state.sprintExhausted, lastJump: state.lastJump && { ...state.lastJump },
        speed: Math.hypot(state.bodyVelocity.x, state.bodyVelocity.z),
      },
      regions: ctx.regions.state,
    };
  },
};
