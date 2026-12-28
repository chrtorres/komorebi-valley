# Valley delivery contract

Work on `feature/*` branches. A feature is ready for local integration only after `npm run gate:valley` passes and another engineer reviews its implementation and tests. Keep review findings and captured evidence outside the repository under `creations/smoke-test/`. Resolve blockers and rerun affected tests before committing. Remote pushes require the Git workflow's final review gate.

## Product acceptance

The four hard functional requirements are Xbox controller support, third-person playable-character view, persistent saves across reloads, and detailed combat with related physics. Their authoritative agent instructions are in AGENTS.md. Modern AAA-comparable visual quality remains an additional qualitative target.

| Requirement | Automated coverage | Required additional evidence |
| --- | --- | --- |
| Xbox controller | Discovery profiles, activation/denial states, exploration/combat input, reconnect | Physical Xbox discovery and end-to-end play on the user's browser; mocked standard Gamepad input is insufficient |
| Third person | Character/camera contract, follow/orbit/lock and obstruction cases | Inspect settled gameplay frames |
| Persistent saves | Stored bytes, malformed/denied storage, reload, lantern/defeat/respawn retention | Same-origin player preview and explicit failure reporting |
| Combat and physics | Combo phases, timing, arc/range, launch/landing, inertia, capsule separation, guard/parry/dodge | Rendered encounters and controller handling |

The user confirmed the physical Xbox controller was back after a disconnect. Retest new campaign controls on hardware before release. Automated Xbox tests inject a standard-mapped Gamepad.

The traversal moveset (sprint, slide on LS click, high jump, wall-kick, ledge hang, shimmy and climb, roll) has only been driven by keyboard events and a synthetic pad. Its physical Xbox controller check is still open.

Single-player, third-person exploration through a Japanese mountain valley. Seven lantern restorations form the main journey. Keyboard and standard-mapped Xbox controllers support movement, orbit camera, jumping, running, and interaction. Holding jump slows descent and catches mountain thermals. Contemplation gives a wider scenic view. Progress, position, and camera yaw persist across reloads on the same browser origin. Malformed saves recover safely and storage failure must remain visible.

Visual targets include layered mountain silhouettes, golden-hour lighting and fog, weathered paths and torii, varied vegetation, koi water, drifting petals, an authored traveler, and restrained bloom. These are art-direction targets; automated checks do not establish equivalence to a AAA game's assets, animation, or rendering.

Combat acceptance adds buffered light/heavy chains, charging, launchers and one aerial follow-up per jump, stamina, timed guard/parry, dodge invulnerability, target lock, telegraphed enemy AI, knockback/gravity, capsule separation, death/respawn, and saved defeated identities, plus the combat arts (stances, posture and finishers, enemy archetypes, group tactics, traversal attacks; see Combat arts). Presentation (trails, poses, reactions, sparks, dust, group framing and finisher cuts; see Combat presentation) reads that core and does not change its results. Keyboard taps are latched between rendered frames. The visible character and attack arc use the same captured swing facing. Inactive tabs save and pause simulation.

## Regression gate

`npm run gate:valley` runs unit tests, a production build, and exploration, combat, Celestial Storm, Kōhaku pond, Watchkeeper and world-region browser checks against a dedicated temporary origin, then the performance probe suite (balanced tier, spawn, cedar court, and both Kiri Terrace boundary views plus a boundary load/release walk; see Performance probe). Keep the current player preview on port 5191 to retain its browser saves.

The traversal check (`scripts/traversal-browser.mjs`) plays every authored traversal route and move from the keyboard and from a simulated Xbox pad (see Traversal moveset).

The Ridge Signal mission check uses a simulated Xbox controller. After the third post, the character settles on the corridor floor, sprints along the cloister wall and kicks up to the roof. The check requires a new wall-run on that leg, beacon ignition, victory over the Hollow General, and saved completion after reload.

The journal check (`npm run test:journal`) seeds the save that the pre-change build wrote mid-mission (`scripts/fixtures/mission-v1-stage4.json`, made by `scripts/make-mission-fixture.mjs` against base commit `ff88c8d`) and requires the same stage after the change, the old key unchanged byte-for-byte, and the migrated v2 key. It then drives the journal from the keyboard and from a simulated standard pad (View, D-pad, stick, A, B): the game clock stops, presses never reach the character or combat, and an abandoned mission persists. The pad is synthetic; a physical Xbox controller has not been used for it.

CI runs the same gate and uploads screenshots and results. A local pass does not establish remote CI success. The fresh Valley repository contains the game and its tests; earlier Agent Town experiments and evidence remain outside this repository.

## System registry

`src/valley-next.js` is the composition root: it builds the renderer, scene, camera, world and
player group, then registers feature systems from `src/systems/` with the registry
(`src/systems/registry.js`). A system is a plain object with a unique `name` and any of six hooks:

| Hook | When it runs |
| --- | --- |
| `init(ctx)` | Once, in registration order. Creates the feature and may publish it on `ctx` (e.g. `ctx.combat`). |
| `load(ctx)` | Right after the same system's `init`, before later systems start, so they see restored state. |
| `fixedStep(ctx, dt)` | 0–6 times per frame at the system's frame slot, `dt = 1/120` s from a shared accumulator of simulation time. |
| `frame(ctx)` | Once per rendered frame at the system's slot. `ctx.clock` holds `dt` (after hit-stop), `realDt` and `elapsed`. |
| `save(ctx)` | In registration order on every save; must return `true` when its write succeeded. Any other value, or a throw, shows the storage-failure notice; the remaining hooks still run. |
| `dispose(ctx)` | Reverse registration order. |

A system with `frame` or `fixedStep` needs a numeric `order`; names and orders must be unique, and
the registry throws at startup otherwise. The frame sequence is fixed by `src/systems/order.js`:

| Order | System | File | Frame work |
| --- | --- | --- | --- |
| 100 | `player` | `systems/player.js` | Input, combat step, locomotion, vault, parkour, gravity, landing |
| 200 | `character` | `systems/character.js` | Rig animation, wall-run and bank lean, cloth (deferred to `combatFx` when present) |
| 300 | `journey` | `systems/journey.js` | Interaction prompt, notice expiry (also lanterns, interact, journey save) |
| 400 | `camera` | `systems/camera.js` | Third-person orbit, follow, obstruction |
| 450 | `combatFx` | `systems/combat-fx.js` | Combat presentation: trails, attack poses, reactions, sparks/dust, finisher cuts, cloth update |
| 500 | `world` | `systems/world.js` | World and koi pond animation |
| 550 | `regions` | `systems/regions.js` | Region streaming by distance, shrine attunement (also fast travel and the region save) |
| 600 | `storm` | `systems/storm.js` | Celestial Storm effects (also the Storm runtime and its save) |
| 700 | `combat` | `systems/combat.js` | Combat view; publishes `ctx.frame.combatEvents` (also the duel save) |
| 800 | `freeRun` | `systems/free-run.js` | Free-run course and beacon |
| 900 | `mission` | `systems/mission.js` | Data-driven missions (Ridge Signal), objective tracker, waypoint |
| 950 | `journal` | `systems/journal.js` | Journal menu: controller capture and navigation |
| 1000 | `polish` | `systems/polish.js` | Weather, embers, lightning, hit-stop |
| 1100 | `hud` | `systems/hud.js` | Interface overlays |
| 1150 | `lighting` | `systems/lighting.js` | Time of day, sun cascades, film look (also the look save) |
| 1200 | `presentation` | `systems/presentation.js` | Graphics tier, render (always last) |

`sound` is init-only. Registration order (character, journey, player, sound, presentation, combat,
storm, camera, polish, hud, freeRun, mission, journal, world, combatFx) reproduces the construction order from before
the registry, which fixes scene-graph and event-listener order. `regions` follows `world` (it needs
the free-run course's solids and the restored journey position). `lighting` registers last, after
everything it lights and the Storm and polish services it calls. `scripts/system-registry.test.mjs`
pins both orders and the registry rules; the perf suite checks `window.valley.systems` in the browser.

To add a feature, write `src/systems/<feature>.js` exporting a factory and register it with one line
(plus its import) in the hub:

```js
// src/systems/lighting.js
import { ORDER } from "./order.js";
export function createLightingSystem() {
  return {
    name: "lighting",
    order: ORDER.presentation - 50, // a free slot: after hud, before the render
    init(ctx) { /* ctx.scene, ctx.renderer, ctx.world, ctx.storm … */ },
    frame(ctx) { /* ctx.clock.dt, ctx.clock.elapsed, ctx.state, ctx.player … */ },
  };
}
// src/valley-next.js
systems.register(createLightingSystem());
```

`ctx` carries the shared services (`T`, `root`, `$`, `scene`, `renderer`, `camera`, `world`,
`height`, `presentation`, `player`, `storage`, `notice`, `save`, `quality`, `reducedMotion`), what
systems publish in `init` (`combat`, `storm`, `polish`, `hud`, `freeRun`, `mission`, `interact`,
`contemplate`, `sound`, `refreshLanterns`), the player state `ctx.state` (velocity, grounded, vault,
wall-run, yaw/pitch, keys…) and per-frame outputs `ctx.frame` (`pad`, `mx`, `mz`, `speed`,
`mayVault`, `wind`, `motion` for the rig, `combatEvents`). Combat respawn and Storm moves change
`ctx.state` in the middle of a frame, so read its fields when needed rather than caching them.

## Save envelope and storage keys

`src/save-envelope.js` defines versioned saves. `defineSave({ key, version, legacyKeys, migrations,
validate })` returns `read(storage)` → `{ status, data, source, version }` (status `empty`, `ok`,
`migrated`, `invalid`, `newer` or `unavailable`; never throws) and `write(storage, data)` → `true`
only when the bytes reached storage. A payload is `{ "version": n, ...data }`, the shape every
existing save already had; a payload without `version` is schema 0. `migrations[n]` turns a version
`n` payload into version `n + 1`; a missing step rejects the save rather than guessing.

**Compatibility policy.** A schema bump writes a new key (`komorebi.<feature>.v2`) and names the old
key in `legacyKeys`. The old keys are read and migrated, newest first, only while the new key is
empty or its payload fails parsing, migration or validation (a `newer` payload is never masked by
an older one), and they are never rewritten or deleted, so an older build keeps reading its own last
save. New saves refuse to overwrite a payload with a newer version than they know, and also refuse
when the stored payload cannot be read to check (the write reports failure, and the player sees the
storage notice). The five existing keys keep their historic behaviour (`overwriteNewer`):
a wrong-version payload falls back to defaults and is replaced on the next save.

Every key is listed in `src/save-keys.js`; `scripts/save-envelope.test.mjs` fails if `src/` uses a
`komorebi…vN` key that is not in the inventory. `window.valley.saves` reports each key's read status.

| Key | Owner | Schema | Read through | Holds |
| --- | --- | --- | --- | --- |
| `komorebi.journey.v1` | `journey.js` | 1 | envelope | Position, restored lanterns, camera yaw and pitch |
| `komorebi.missions.v2` | `mission-save.js` | 2 | envelope | One record per mission: status, objective, path, timer, best, runs, failures, choices, rewards; the tracked mission |
| `komorebi-mission-v1` | `mission-save.js` | 1 (legacy) | read and migrated into `komorebi.missions.v2`, never rewritten | Ridge Signal stage, timer, best time, completion |
| `komorebi.combat.v1` | `combat-runtime.js` | 1 | original reader | Vitality, spirit, defeated warden ids |
| `komorebi.combat-arts.v1` | `combat-runtime.js` | 1 | envelope | Combat stance, defeated Ashen Patrol ids |
| `komorebi.storm.v1` | `storm-runtime.js` | 1 | original reader | Celestial Storm campaign progression |
| `komorebi.pass-return.v1` | `storm-runtime.js` | 0 (unversioned) | original reader | Veiled Pass return point |
| `komorebi.look.v1` | `systems/lighting.js` | 1 | envelope | Time-of-day preset, film look toggle (new in V1; no legacy key) |
| `komorebi.regions.v1` | `systems/regions.js` | 1 | envelope | Current region, attuned fast-travel shrines (new in E1; no legacy key) |

The bytes written for the other keys are unchanged; `komorebi-mission-v1` is no longer written (see Missions and the journal), and `komorebi.combat.v1` never
receives patrol ids, so a build that predates the patrol still restores it. The last three have envelope definitions in
`save-keys.js` that accept exactly what their readers accept; the owning package moves its reader
onto the envelope when it first bumps that schema. A system that saves new data defines its own
save with `defineSave`, reads it in `load`, writes it in `save`, and adds it to `SAVE_KEYS`.

## World regions

The world is a set of regions (`src/regions/`). Each supplies its height, collision (camera volumes
and parkour solids), a spawn list and assets, and a fast-travel shrine. `src/regions/index.js` lists
them; `src/systems/regions.js` streams them.

- **Region one** is the Veiled Pass valley (`regions/valley.js`), unchanged: its height is the
  original single-valley function and its assets are everything `createWorld` builds, so it is the
  base region (it owns every point no other region claims) and is always resident.
- **Region two** is the Kiri Terrace (`regions/terrace.js`), a small test region south of the
  valley: footprint x −36…46, z ≥ 50 (corners rounded), simple rolling ground and placeholder props
  (standing stones, boulders, a paver walk, a boundary plinth, spirit wisps as its spawn list).
  Real region kits and layouts come in later packages.

**Height.** `terrainHeight(x, z)` (still exported from `valley-world.js`, same signature) returns the
valley's own value everywhere outside a 10 m band centred on a region edge; across the band it eases
(smoothstep of the rounded-rectangle distance) to the neighbour's height, so height and slope are
continuous over every boundary, corners included. Heights are pure and always available, so
movement, camera collision, parkour and headless tests never wait on streaming. The valley's far
ground mesh is built from the same function and tinted toward the neighbour's ground colour.
`regionAt(x, z)` gives the owner (the boundary line is the footprint edge).

**Streaming.** A footprint region loads when the traveler is within `stream.near` (24 m) of it and
is released beyond `stream.far` (34 m); the gap is hysteresis. A load builds the region's group,
adds its camera boxes to `world.cameraObstacles` and its solids to the free-run course (the lists
the camera and player already read), and shows the group once `renderer.compileAsync` resolves. A
release removes exactly those entries and disposes the region's geometry, textures and instance
buffers. The region's two materials live for the session; their programs are compiled on the first
frame, so a load never compiles shaders mid-walk. The shrine kit's geometry and materials are
shared with the valley and never disposed by a region.

**Fast travel.** Each region has a shrine built from the shrine kit (small torii and two Toro):
the Pass Shrine east of the path south of the spawn (11.5, 24) and the Terrace Shrine (8, 60).
Walking within 4 m attunes a shrine. E or Xbox X within 2.6 m travels to the next attuned shrine,
loads the destination first, and saves.

**Save.** The journey save keeps its v1 shape (`komorebi.journey.v1` stays the position authority;
the walkable box still fits in its ±70 m validation), so every existing save loads in place in
region one. `komorebi.regions.v1` (new) holds the region the traveler was in and the attuned
shrines; on load the region is derived from the position and the stored id is a cross-check
(`saveStatus: "region-mismatch"` in `window.valley.state.regions` if they disagree).
`scripts/fixtures/journey-v1-valley.json` is the journey save the pre-region build (`f68e97a`)
wrote, made by `scripts/make-region-fixture.mjs`.

**Checks.** `scripts/regions.test.mjs`: valley height unchanged against the full pre-region `f68e97a` formula (including `pondHeight` and the northern slope term) over >80,000 seeded outside-band points, no height step or slope break along every boundary, ownership, streamer hysteresis, positive and negative-pitch camera clearance against `cameraFloor` around the boundary and plinth, mantle/grade queries, plinth save/reload, immediate shrine attunement saves with concurrent-tab unioning, lifecycle cleanup (dispose colliders, 1×1 stub texture swap, Storm release, `ready` + `compileAsync` ordering), fast-travel resets and gamepad same-frame suppression, and the v1 fixture. `scripts/region-browser.mjs` (in the gate): the v1 fixture loads in place; a keyboard walk across every walkable boundary edge (north→south, east edge, NE corner, south→north, and streaming release, plus a west edge and NW corner walk) with the full-window probe (`window: Infinity`) sampling every frame (draw calls, triangles, per-frame texture memory against the balanced ceilings; CPU frame time and rAF interval judged on hardware GL only; height under the feet; camera clearance against standable surfaces); a mantle onto the boundary plinth, negative-pitch camera check and plinth save/reload; a save in the terrace reloads in place; simulated-pad X and keyboard E travel and save; two identical load/release cycles leave geometry, textures, listeners, camera volumes and solids unchanged. `scripts/perf-browser.mjs` also checks south-facing (`terrace`) and north-facing (`terrace-north`) boundary views and a boundary load/cross/release walk. The pad is synthetic; a physical Xbox controller has not been used for regions.

**Cost (E1)**, measured 2026-12-02 at 1920 × 1080 on the RTX 2070 (`BROWSER_GPU=1`, headless Chrome).
The terrace load adds 5 geometries, one 256² texture (0.3 MB), 10 camera boxes and 11 solids, all
returned on release (with the singleton stone material restored to a 1×1 stub texture). Stationary
snapshot of the south-facing `terrace` perf area (after load):

| Area | Tier | Draw calls | Triangles | Texture MB | CPU ms mean / p95 | rAF interval ms |
| --- | --- | --- | --- | --- | --- | --- |
| Kiri Terrace boundary | Balanced | 368 | 1,486,474 | 241 | 3.6 / 4.2 | 16.7 |
| Kiri Terrace boundary | Cinematic | 377 | 1,538,412 | 308 | 3.9 / 4.5 | 16.7 |
| Kiri Terrace boundary | Ultra 4K | 407 | 1,521,934 | 696 | 3.7 / 4.8 | 16.7 |

Note: the table above reflects stationary post-load frames on the south-facing `terrace` camera;
`gate:valley` (`perf/results.json`) additionally measures the north-facing `terrace-north` view, a
full-window boundary load/cross/release walk (`boundaryWalks`), and the multi-edge `region-browser`
walk (balanced tier). Full-tier (`cinematic` / `ultra-4k`) `terrace-north` and boundary-walk
measurements require running `scripts/perf-browser.mjs` across all three tiers (`PERF_TIERS=balanced,cinematic,ultra-4k`).

## Missions and the journal

A mission is data. `src/missions/engine.js` runs definitions (no DOM, no Three.js); `src/missions/ridge-signal.js` is the Ridge Signal as data; `src/mission.js` is the runtime (tracker, waypoint beam and screen marker, mission cards, the adapter that resolves `post:<n>`, `roof`, `beacon`, `enemy:<id>` against the live course and combat state); `src/mission-save.js` is the save.

A definition is `{ id, title, kanji, giver, stats, onStart, objectives, onComplete, onFail, rewards, journal }`. An objective is `{ id, title, hint, trigger, next, branches, fail, waypoint, choice, onEnter, onExit }`:

- `trigger` completes the objective: `near`, `standOn`, `onRoof`, `interact` (only an interact press satisfies it; its `prompt` is the HUD text), `defeat`, `playerDown`, `elapsed`, `choice`, `flag`, and the combinators `all`, `any`, `not`. Add a type in `TRIGGERS`; an unknown type fails at startup.
- `branches: [{ trigger, goto }]` are alternative exits checked before `trigger`; `goto` is an objective id or `"complete"`. `next` picks the objective after the main trigger (default: the next in the list).
- `fail: [{ trigger, reason, retry }]` ends the run as `failed`; `retry` is `"objective"`, `"mission"` or `"none"`. The journal offers Retry; the tracker shows the failure.
- `choice: { id, prompt, options }` shows decision buttons in the journal; `{ type: "choice" }` triggers read them.
- Actions (`card`, `beacon`, `awaken`, `sleep`, and rewards) run on start, enter, exit, complete and fail. On a resumed save they run silently, so cards are not replayed.
- `rewards: [{ id, type: "entry" | "mark", title, text }]` unlock journal entries the first time a mission completes (ids are saved, so a replay does not grant them again).

At most one transition happens per mission per frame. The numeric stage the browser suites read (`window.valley.state.mission.stage`) is derived from the objective list: 0 not started, N the Nth objective, objectives + 1 complete.

**Save.** `komorebi.missions.v2` replaces `komorebi-mission-v1` (listed in `legacyKeys`). A v1 stage N becomes the Nth Ridge Signal objective, 6 becomes complete; an out-of-range stage is rejected exactly as before. The v1 key is read only while the v2 key is empty or unusable and is never rewritten.

**Journal** (`src/journal.js`, system `journal` at 950). L, the Journal button or Xbox View opens it (not in the Storm or over the title card). It is modal: the game clock stops (`ctx.menu.open` zeroes the frame delta in `valley-next.js`), keys are swallowed in the capture phase, and `capturePad()` in `journey.js` makes `connectedGamepad()` return an idle pad so gameplay and combat see nothing while the menu reads the real pad through `physicalGamepad()`. Closing keeps the capture until every button is released. Keys: arrows, Enter/Space, Esc. Xbox: D-pad or left stick to move (left/right switch between the mission list and the actions), A activates, B or View closes, LB/RB switch mission.

## Performance probe

`window.valley.perf.sample()` returns the last frame's draw calls, triangles, points and lines summed
over every render pass (shadow, scene, bloom, grade, output, FXAA), the number of passes, rolling
CPU frame time and rAF interval statistics (`mean`, `p95`, `max` over 120 frames), `renderer.info`
memory counts, the drawing-buffer size and a texture-memory estimate (scene textures reachable from
the scene graph at uncompressed texel size with a ⅓ mip chain, post-processing targets, and the
default framebuffer). `window.valley.perf.reset()` clears the timing windows; pass
`{ textures: false }` to skip the scene traversal. The probe wraps `renderer.render` to add up the
passes and leaves `renderer.info` itself unchanged.

`node scripts/perf-browser.mjs` (with `BASE_URL` and `EVIDENCE_DIR` outside the repository) frames
each area in `src/systems/perf-budget.js` at 1920 × 1080 in each graphics tier and compares draw
calls, triangles and texture memory with the budget. `PERF_TIERS` and `PERF_AREAS` narrow the run.

## Performance budget

Target: 60 fps at 1080p on the RTX 2070 desktop. Ceilings live in `src/systems/perf-budget.js`; each
package reports its draw-call, triangle and texture-memory cost against them.

| Tier | Draw calls | Triangles | Texture memory (estimate) | Frame time |
| --- | --- | --- | --- | --- |
| Balanced | ≤ 1200 | ≤ 4.0 M | ≤ 850 MB | Target 16.7 ms rAF interval, CPU ≤ 8 ms mean |
| Cinematic | ≤ 1200 | ≤ 4.0 M | ≤ 900 MB | Target 16.7 ms rAF interval, CPU ≤ 8 ms mean |
| Ultra 4K | ≤ 1200 | ≤ 4.0 M | ≤ 1250 MB | Best effort (UHD drawing buffer) |

Measured 2026-12-01 at 1920 × 1080 (package F0, behaviour identical to `76fdd64`). Counts include the
shadow pass and every post-processing pass. Frame times come from headless Chrome on this
workstation's RTX 2070 (ANGLE over OpenGL, `BROWSER_GPU=1`). The rAF interval is the frame pacing
headless Chrome delivered and CPU time is the main-thread time inside `frame()`. GPU time was not
measured separately, and the player's own browser still needs a hands-on check. SwiftShader (Balanced)
gives the same counts in the pass; in the Storm, random sky strikes vary them by a few draw calls. Its
rAF interval is 2.8–3.5 s per frame, about 200× slower, so a software gate never judges frame time.

| Area | Tier | Draw calls | Triangles | Texture MB | CPU ms mean / p95 | rAF interval ms |
| --- | --- | --- | --- | --- | --- | --- |
| Spawn and first torii | Balanced | 541 | 1,790,974 | 226 | 3.3 / 4.1 | 16.7 |
| Watch marker and vault route | Balanced | 477 | 1,459,974 | 226 | 3.8 / 4.2 | 16.7 |
| Kōhaku pond | Balanced | 504 | 1,672,814 | 234 | 4.6 / 5.1 | 16.7 |
| Cedar court duels | Balanced | 513 | 1,803,604 | 234 | 4.2 / 4.7 | 16.7 |
| Cloister and free-run course | Balanced | 403 | 1,455,820 | 234 | 5.0 / 9.4 | 16.7 |
| Celestial Storm, First Gate | Balanced | 504 | 1,673,056 | 234 | 5.3 / 6.7 | 16.7 |
| Spawn and first torii | Cinematic | 557 | 1,790,990 | 273 | 3.9 / 4.2 | 16.7 |
| Watch marker and vault route | Cinematic | 493 | 1,459,990 | 273 | 4.9 / 6.0 | 16.7 |
| Kōhaku pond | Cinematic | 520 | 1,672,830 | 281 | 6.8 / 8.2 | 16.7 |
| Cedar court duels | Cinematic | 529 | 1,803,620 | 281 | 5.2 / 5.8 | 16.7 |
| Cloister and free-run course | Cinematic | 419 | 1,455,836 | 281 | 4.3 / 4.9 | 16.7 |
| Celestial Storm, First Gate | Cinematic | 520 | 1,673,072 | 281 | 5.3 / 6.1 | 16.7 |
| Spawn and first torii | Ultra 4K | 557 | 1,790,990 | 601 | 3.7 / 5.9 | 16.7 |
| Watch marker and vault route | Ultra 4K | 493 | 1,459,990 | 601 | 3.4 / 3.9 | 16.7 |
| Kōhaku pond | Ultra 4K | 520 | 1,672,830 | 609 | 4.7 / 5.1 | 16.7 |
| Cedar court duels | Ultra 4K | 529 | 1,803,620 | 609 | 4.6 / 5.1 | 16.7 |
| Cloister and free-run course | Ultra 4K | 419 | 1,455,836 | 609 | 4.1 / 4.7 | 16.7 |
| Celestial Storm, First Gate | Ultra 4K | 520 | 1,673,072 | 609 | 4.7 / 5.4 | 16.7 |

Cinematic and Ultra 4K add 16 post-processing passes (bloom, grade, output, FXAA); their scene
draw calls match Balanced. Texture memory is scene textures (163–171 MB) plus post targets (46 MB at
1080p, 185 MB at UHD) plus the framebuffer (63 MB, 253 MB at UHD). Budget basis: draw calls about 2×
today's busiest area, because WebGL CPU cost grows with each call; triangles about 2.2×; texture memory
768 MB of scene textures plus each tier's measured target and framebuffer overhead, within the
2070's 8 GB shared with the browser and desktop.

## Combat arts

Package C1 extends `combat-core.js` while keeping it a deterministic 120 Hz core. Every addition is
opt-in through `createCombat` options (`stances`, `posture`, `tactics`, `traversal`) or a spawn's
`archetype`; without them the core behaves exactly as before, which is how the Celestial Storm still
runs. The Veiled Pass runtime turns all four on.

- **Stances** (D-pad up / left / right, keys 1 / 2 / 3; `createCombatControls().stance()` keeps
  `sample()` unchanged): Blade is the original tree; Wind is a fast four-cut string with a launcher on
  any heavy follow-up and a long thrust opener; Mountain is slow, with a 360° quake and a posture
  breaker. A switch waits for the current attack string. The stance is saved.
- **Posture**: hits and perfect parries fill an enemy's posture (amber line under its health bar,
  "Foe posture" on the HUD). A full meter staggers it for 2.2 s (gold ring); the next grounded light or
  heavy facing it is an execution (60 damage). Posture drains after 1.4 s without pressure.
- **Archetypes** (`ARCHETYPES`): warden (original values), spearman (3.6 m reach), archer (keeps
  4.5–11 m, arrows a timed guard deflects back for damage and posture), brute (0.6× damage taken,
  no flinch below 24 damage, every other swing an unblockable grab that a dodge evades), duelist
  (parries an opening blow while ready and ripostes; parry-proof: execution, plunge, charged, crusher,
  quake, breaker). The Ashen Patrol (one of each) stands in the bamboo grove east of the path, about
  (20–28, −20 to −27). They reuse the warden model with placeholder differences: scale, a coloured
  back banner, a long spear or a bow stand-in. Models come in a later package.
- **Group tactics**: two attack tokens, 1.2 s token cooldown after a swing, enemies without a token
  hold flank slots at the player's sides and back, and an enemy below 35 % health retreats once.
- **Traversal**: heavy while falling with at least 2.5 m of clearance plunges (the engine falls at
  `player.plungeVelocity`, an all-round impact on landing); light while sprinting is a lunging
  thrust. `core.slideStrike()` and `core.wallKickStrike()` are the entry points for the movement
  package's slide and wall kick. Below 2.5 m, heavy still requires ground.

Tests: `scripts/combat-arts.test.mjs` (core; each mechanic also runs against one injected fault that
the test must catch), `scripts/combat-arts-runtime.test.mjs` (saves through the runtime), and
`scripts/combat-arts-browser.mjs` (real engine with synthetic Xbox input; not part of the gate):

    BROWSER_GPU=1 BASE_URL=http://127.0.0.1:<port> EVIDENCE_DIR=<outside repo> node scripts/combat-arts-browser.mjs

Synthetic gamepad input is not a physical controller check, and passing tests do not establish the
visual target for the placeholder archetypes.

Cost (Balanced, 1920 × 1080, `BROWSER_GPU=1`, 2026-12-01, F0 head `ff88c8d` against C1). The view
draws the nearest five live enemies (it drew the first three before), so the patrol can show from
spawn. Texture memory is unchanged (+0.1 MB).

| Area | Draw calls | Triangles | CPU ms mean / p95 |
| --- | --- | --- | --- |
| Spawn and first torii | 541 → 586 | 1,790,974 → 1,872,674 | 3.5 / 4.2 → 3.9 / 4.4 |
| Cedar court duels | 513 → 508 | 1,803,604 → 1,823,036 | 4.7 / 6.0 → 4.8 / 5.1 |
| Ashen Patrol, bamboo grove (new area) | 345 → 424 | 1,152,540 → 1,276,088 | 2.7 / 3.2 → 4.3 / 5.0 |

All stay under the 1200 draw-call, 4.0 M triangle and 850 MB ceilings.

## Combat presentation

`combatFx` (`src/systems/combat-fx.js`, frame slot 450, after the camera and the skinned rig's solve, updating outfit cloth after its attack poses) and the renderer-free model in `src/combat-fx.js` draw combat without writing it. The trail is a fan swept around the player over the core's own hit sector, in step with the active window; poses key on the core's phase and timer; reactions lean an enemy along the core's push; lock-on frames the locked foe's group; executions and defeats cut to a side shot, or show a still caption when reduced motion is on.

The system reads the combat snapshot, player state and traversal landing events. It writes the trail and particle meshes, a lean on enemy view nodes, the Ronin's arm and chest controls, and the camera, then triggers `ctx.updateCloth?.()` so sleeve, sode and ribbon cloth respond to the attack pose. It does not write the snapshot, `ctx.state` or the player transform, and it adds no save key. Character outfit, face and cloth anchors are untouched. The polish hit-stop (`timeScale` in `aaa-polish.js`) is unchanged; this package's hit-stop holds the enemy impact lean and finisher cut clock while sparks continue to spread, and it is off under reduced motion.

Every attack in `MOVES` has a profile: blade, wind and mountain strings, the charged heavy, the aerial light, the execution, and the traversal strikes (plunge, sprint thrust, slide strike, wall-kick strike). The visible-arc check is `ARC_TOLERANCE` in `scripts/combat-browser.mjs` (0.05 radians, 0.10 metres). Combat browser case 12 measures the drawn trail against the core's arc and range for every attack (25 attacks total). Twenty-four attacks are driven with a simulated Xbox pad; `wallKickStrike` has no input route in that case and is drawn through the same mesh. Case 13 locks the cedar warden pair (the orbit pulls back to frame both) and checks the defeat cut, then the same defeat with `prefers-reduced-motion`, which must show the caption and must not move the camera. Pose stage is required to equal the core phase on every recorded attack frame.

`scripts/combat-fx-differential.mjs` runs the core with presentation off and on (six seeds, 5000 steps, plus a scripted route that performs every attack) and compares the full snapshot each step. A one-constant core mutant and a presentation write into an enemy position are both caught. `npm run gate:valley` with `BROWSER_GPU=1` passed on this tree (375 unit tests, exit 0) after revision 1 fixes; this documentation note does not change runtime.

Cost on 2026-12-02 at 1920 × 1080, RTX 2070, headless Chrome, `BROWSER_GPU=1` (`evidence` outside the repo, `scripts/perf-browser.mjs`, all areas and tiers). Still frames are idle, so the hidden trail is not in the count. An active trail is one mesh (80 triangles); sparks and dust are one point draw while particles are alive. The busiest frame is the cedar-court sprint. Ceilings are 1200 draw calls, 4.0 M triangles, and 850 / 900 / 1250 MB.

| Tier | Worst draw calls | Worst triangles | Highest texture MB | Ceiling |
| --- | --- | --- | --- | --- |
| Balanced | 895 | 2.88 M | 266.5 | 1200 / 4.0 M / 850 MB |
| Cinematic | 932 | 2.89 M | 333.6 | 1200 / 4.0 M / 900 MB |
| Ultra 4K | 943 | 2.89 M | 721.8 | 1200 / 4.0 M / 1250 MB |

The rAF interval stayed at 16.7 ms. CPU time is the main-thread `frame()` mean (about 6–8 ms; the Kōhaku pond at Ultra 4K averaged 8.2 ms). GPU time was not measured, and a physical Xbox controller was not used. Passing these checks does not establish the visual target. Captured frames show the heavy and light trails and a landing puff; they do not show parry sparks, the finisher side shot, or a clear enemy lean.

## Celestial Storm verification

The Celestial Storm is the main game and the Veiled Pass is its tutorial. `src/start-mode.js` picks the opening world: `?start=storm|pass` wins; automated browsers (`navigator.webdriver`) open the pass so the exploration, combat, koi, warrior, vault and mission suites keep their contracts; a player with no `komorebi.storm.v1` save opens the Storm; otherwise the saved campaign's `active` flag decides. Leave the Storm with the HUD button, T, or Xbox View (ignored while a shrine menu is open); return with Menu/Start or the Enter button.

Storm lightning: `storm-effects.js` draws a wide three-helix crown (2.4–3.8 m) while hovering, airborne or ascending, throws pooled forked strikes to a 4–9 m ring and a 10 m shockwave on ascension. `storm-lightning.js` generates forked bolts; `aaa-polish.js` uses it for visible sky and cloud strikes 15–70 m out with proximity-scaled light, flash and shake. Reduced motion holds the crown still and suppresses strikes and flashes.

- `storm-campaign.js` coordinates progression, the aerial resource budget, the two trial state machines, and guardian telegraph/counter phases. It uses the existing fixed-step combat core for melee, hits and enemy physics.
- `storm-runtime.js` owns shrine menus and input routing, campaign storage, character movement requests, and procedural sound. `storm-scene.js` and `storm-effects.js` generate and animate the campaign environment and effects.
- `npm run test:storm` opens the application in Chromium and exercises game inputs and menus. Set `BASE_URL` to the running preview and `EVIDENCE_DIR` outside the repository to retain results and captures. Unit tests also exercise both repeatable trials and guardian victory, defeat and reload.
- Physical Xbox release check covers Menu to enter, View to return to the tutorial, X to open a shrine, D-pad and A to equip, B to exit the menu, sticks to move/look, RB/LB melee, Y lightning, aerial B and left-stick click, and LT to parry. Verify controller reconnect and recheck movement and one combat action afterward.


## Kōhaku pond

The stepping stones west of the main path lead to the pond at world coordinates
`(-15, -8)`. The same habitat appears in both exploration modes. Move or turn
with the existing keyboard or Xbox controls. Entering the shallows disturbs the
water, and reduced-motion mode holds the fish and surface in a still pose.

The game uses the version 008 pond study’s rig, textures, cranial bindings and
swimming simulation. The browser loads the compressed GLB on approach. The
basin shares its elevation with the player, and the water samples the wave field
for wakes and adjusts its reflection palette in Celestial Storm. The pond
remains playable if the model fails to load. Asset hash and the offline
conversion commands are in `src/assets/kohaku-metadata.json`.

Run `node scripts/koi-browser.mjs` against the player preview, or run the full
delivery gate against a production build. The pond suite checks the shipped GLB,
visible pigment and rig movement, traversal and save reload at the shore, Storm
lighting and clear tree placement, asset recovery, and reduced motion.


## Watchkeeper and sprint leaps

The Veiled Pass opens with seven extinguished signal lanterns. The Watchkeeper
is a meter-scale, dō-maru inspired character used in the pass and Celestial
Storm. The authored GLB provides hip, knee, ankle, elbow, grip and skirt pivots.
The pose follows the player’s movement and current combat phase. The game still
owns translation, collision and saves.

In the pass, hold Shift or Xbox RT while moving and press Space or A to make a
sprint leap. The launch boost fades and follows the current steering input.
Release jump to land without gliding. Celestial Storm has its own aerial
movement controls. Run `node scripts/warrior-browser.mjs` against the player
preview to check the loaded rig, grip attachment, keyboard and simulated Xbox
leaps, controller disconnect in midair, and position after reload.

## Watchkeeper vault route

The side path east of the first torii leads over two low stone walls to a
watch marker. Move toward the face of a wall and press Space or Xbox A to
vault. The same input remains a jump in open ground and becomes a sprint
leap when running. Read the marker with E or Xbox X.

The route's two walls block movement and support landings. The vault clears
the character's collision radius and runs from either side. Journey saves
taken mid-vault use the safe launch side. Saves made after landing retain
the landing position, including when standing on a wall cap. The production gate checks
keyboard and simulated Xbox traversal, wall collision, and saves.

A jump pressed together with combat input remains a combat jump. The test
suite checks an angled jump and aerial light attack at 240 Hz. On reconnect,
release A before using it to jump or vault again.

## Traversal moveset

Movement runs in `src/traversal.js`: `traversalIntent` (sprint, slide, jumps, wall-jumps,
wall-kicks, ledge climbs and the traversal strikes) before the combat step and
`integrateTraversal` (locomotion, collision, ledges, wall-runs, gravity, landing) after it.
The player system only reads input and steps combat around these two calls. The headless
feasibility check runs the same two calls, so a route that completes there completes in the game.

| Move | Keyboard | Xbox | Rule |
| --- | --- | --- | --- |
| Sprint | Shift + move | RT + stick | Force-velocity acceleration in three phases (drive below 60 % of top speed, transition, maximal velocity from 95 %), exposed as `state.traversal.sprintPhase`. Costs 6 stamina/s from the combat core's pool through `spendStamina`. An empty pool drops to a run until it refills past 25. |
| Long jump | Space / A while running | | Takeoff rises from the 2.7 m/s standing jump to the 3.3 m/s running leap by 3 m/s of run-up. All horizontal speed is kept, so distance follows the run-up. With `longJump` disabled the base rule returns: sprint held with a direction takes off at 3.3 m/s, otherwise 2.7 m/s. |
| High jump | hold X + Space | hold LS + A | A lowered penultimate step converts the run-up into lift: v² = 2.7² + 0.15·u², about 3.97 m/s (0.80 m rise) from a sprint. The plant keeps half the horizontal speed. Pressing X while running also starts a slide; jumping out of it is the same high jump. |
| Coyote time, jump buffer | | | Gameplay exceptions: a jump up to 0.1 s after running off an edge still takes off, and a press up to 0.12 s before touchdown jumps on landing. Jump held while falling glides from that frame, as before, except a press still waiting in the buffer that reaches the ground before the buffer runs out: that press is the jump on landing and does not glide. |
| Ledge grab, climb, shimmy | move into a lip while airborne; W climbs, A/D shimmy, S or X lets go | stick toward / sideways / away, LS lets go | A lip above shoulder height (1.48 m over the feet) is caught and hung from, with the feet 2.29 m below it. Lower lips pull straight over, as before. Climbing needs an open lip and room to stand. A parapet blocks it, so shimmy (0.5 m/s) to an open part. |
| Wall-run, wall-jump | sprint and jump along a tagged face; Space on the wall | RT + A | Any solid tagged `wallrun` (box or round, the cloister wall keeps its legacy `runnable`). |
| Wall-kick | Space beside a tagged face in the air | A | Any solid tagged `wallkick`: one wall step away (2.8 m/s) and up (3.5 m/s). Each face can be kicked once per flight, and alternate faces climb a chimney. |
| Slide | X while running (≥ 3 m/s) | LS click | The body drops to 0.85 m and decays at μk·g (μk = 0.35) for up to 1 s. Under a low gap it scoots on at 0.8 m/s until there is headroom. |
| Roll, stagger | hold a direction through a hard landing | | Landing faster than a 2 m drop with a direction held rolls (10 stamina, keeps 90 % of the speed) for drops up to 5 m. Above 3.5 m without a roll, or above 5 m in any case, the landing staggers for 0.7 s. Plunge landings are exempt. |
| Slide strike, wall-kick strike | J during a slide / within 0.35 s of a wall-kick | RB | The press calls the combat core's `slideStrike()` / `wallKickStrike()` entry points instead of an ordinary light attack. |

The new moves have no clips yet. Hang, shimmy, slide and roll drive the procedural vault layer
(`traversalPose`). The visible body leans back during a slide, and the player system keeps owning
root travel. `src/ronin-animation.js` switches idle and walk with hysteresis (enter above 0.16 m/s,
leave below 0.08 m/s around the old 0.12 m/s threshold). Falling faster than 1 m/s, it hands the
legs back from the flight clip to the planted-stride solver with a critically damped ease (ω = 28/s),
so the soles plant where they land. `scripts/skinned-ronin.test.mjs` bounds every bone step at the
14 rad/s display rate and bounds clip weights to one crossfade per step. It also checks that hard
cuts break that bound at 20 Hz. It measures sole travel over the landing stride (under 5 cm; before
the hand-back it was 34 cm at 20 Hz and 42 cm at 60 Hz).

**Traversal yard.** South of the cloister wall, one station per move: a timber beam with 1 m
clearance (slide), a 1.08 m bamboo hurdle (high jump), a 0.6 m × 3.4 m sasa hedge (long jump), a
2.8 m stone terrace with a parapet over most of its lip (ledge grab, shimmy, climb), and a 1.2 m
chimney between a 4.6 m kick wall and a 3.6 m terrace (wall-kicks, then a 4.5 m drop to roll from).
The yard is plain shaded meshes in the course palette: 14 meshes (4,200 triangles), no textures.
Measured cost (`scripts/perf-browser.mjs`, Balanced, 1920 × 1080, RTX 2070, base `47a6d87` → this
change): +28 draw calls (the meshes plus their shadow pass), +8,400 triangles and +0 MB of textures
at both the spawn (571 → 599) and the cloister (400 → 428). The busier area, the spawn, now uses
599 of the 1200 draw calls (50 %) and 1.94 M of the 4.0 M triangles (49 %). The rAF interval stayed
at 16.7 ms.

**Routes and checks.** `src/traversal-routes.js` holds eight authored routes as data: the yard
stations, the cloister wall-run to the roof, and the post hops. `node scripts/traversal-feasibility.mjs`
plays each route through the real movement code on the real course and terrain, with a real combat
core, and requires it to complete. It also requires each route to fail when any move the route
lists is disabled. The unit suite runs the same check. `scripts/traversal-browser.mjs` (in the gate)
plays every route, plus the slide strike, wall-kick strike, stagger, coyote and buffered jumps, in
the running game twice: once from keyboard events and once from a synthetic standard-mapped pad. That is simulated input; a
physical Xbox controller has not been used for these moves.

**Movement parameter table.** Generated from `src/movement-parameters.js` by
`node scripts/movement-parameters.mjs --write`, and kept identical by a unit test.
`EVIDENCE_DIR=<dir> node scripts/movement-parameters.mjs` writes the machine-readable copy.
Kinds: measured, derived (formula given), estimate (a real-world estimate without a single
citation), or gameplay exception (with the reason).

<!-- movement-parameters:start -->
| Parameter | Value | Unit | Kind | Source or reason |
| --- | --- | --- | --- | --- |
| BODY.g | 9.81 | m/s² | measured | Standard gravity 9.80665 m/s², rounded. |
| BODY.height | 1.8 | m | measured | The ronin's authored stature, an adult male height. |
| BODY.reach | 2.394 | m | measured | Standing overhead fingertip reach ≈ 1.33 × stature (Drillis & Contini 1966 segment proportions). |
| BODY.walk | 1.4 | m/s | measured | Preferred walking speed ≈ 1.4 m/s (Bohannon 1997; Browning et al. 2006). |
| BODY.run | 3.5 | m/s | estimate | Easy recreational running pace ≈ 3.5 m/s (≈ 4:45 per km). |
| BODY.sprint | 7.5 | m/s | estimate | Top speed of a fit recreational sprinter ≈ 7.5 m/s (elite 11–12 m/s). |
| BODY.a0 | 8 | m/s² | measured | Sprint force-velocity profile, F0 ≈ 8 N/kg for recreational sprinters (Samozino et al. 2016). |
| BODY.v0 | 8.5 | m/s | measured | Sprint force-velocity profile, v0 ≈ 8.5 m/s; τ = v0/a0 ≈ 1.06 s (Samozino et al. 2016). |
| BODY.mu | 0.6 | — | measured | Rubber sole on dry stone, μ ≈ 0.5–0.7 (slip-resistance testing). |
| BODY.stop | 4.5 | m/s² | estimate | Comfortable deceleration when a runner stops, ≈ 4–5 m/s². |
| BODY.dragK | 0.0045 | 1/m | derived | ½ρCdA/m: ρ 1.225 kg/m³, CdA 0.55 m², m 75 kg; gives a 47 m/s terminal speed (skydivers 50–55 m/s). |
| BODY.jump | 2.7 | m/s | measured | Countermovement jump of a fit adult, 0.37 m: v = √(2gh) = 2.7 m/s. |
| BODY.leap | 3.3 | m/s | measured | Reference tricking footage: 0.667 s flight (20 frames at 29.97 fps) → 3.27 m/s takeoff. |
| BODY.push | 2.6 | m/s | measured | Standing broad jump ≈ 2.1–2.2 m (fitness norms) → 2.6 m/s horizontal at takeoff. |
| LOCOMOTION.minAccel | 0.6 | m/s² | gameplay exception | Floor on the force-velocity drive so speed still reaches its target near v0, where real propulsion tends to zero. |
| LOCOMOTION.brake | 4.5 | m/s² | derived | = BODY.stop. |
| LOCOMOTION.skid | 5.886 | m/s² | derived | = μg: a planted reversal is friction-limited. |
| LOCOMOTION.airAccel | 0 | m/s² | measured | 0: the centre of mass is ballistic in flight (no air control). |
| LOCOMOTION.uphillResist | 1.5 | — | gameplay exception | Speed loss per unit grade climbing; tuned to the shape of the rise in cost of transport with grade (Minetti et al. 2002), not measured. |
| LOCOMOTION.downhillAssist | 0.5 | — | gameplay exception | Speed gain per unit grade descending; tuned, not measured (see uphillResist). |
| LOCOMOTION.maxAssist | 0.22 | — | gameplay exception | Cap on the downhill gain so steep descents stay controllable. |
| LOCOMOTION.hardLanding | 6.2642 | m/s | derived | √(2g · 2 m): drops above 2 m stop being absorbable by an untrained landing. |
| LOCOMOTION.lateralGrip | 5.886 | m/s² | derived | = μg: cornering force limited by sole friction. |
| LOCOMOTION.maxTurnRate | 9 | rad/s | gameplay exception | Ceiling on the turn rate at walking pace, where μg/v would allow an instant pivot. |
| LOCOMOTION.reverseAngle | 2.3 | rad | gameplay exception | Turns sharper than ≈ 130° plant and skid instead of curving. |
| LOCOMOTION.cutFloor | 0.3 | — | estimate | A 70°+ cut slows a runner to about 30 % of top speed (cutting-manoeuvre studies, approximate). |
| LOCOMOTION.forceRise | 0.08 | s | measured | Leg force development: ≈ 80–100 ms to peak ground force (rate-of-force-development studies). |
| LOCOMOTION.pivotRate | 10 | rad/s | estimate | Fastest planted body turn: 180° in ≈ 0.3 s. |
| STEP_DOWN.base | 0.2 | m | measured | Stair riser height ≈ 0.18–0.2 m (building codes). |
| STEP_DOWN.grade | 1 | m/m | derived | A 45° grade drops 1 m per metre travelled (geometry). |
| STEP_DOWN.max | 0.45 | m | gameplay exception | Cap on ground following per step; anything larger is treated as a real drop. |
| PARKOUR.radius | 0.32 | m | estimate | Shoulder half-breadth ≈ 0.23 m plus the robe. |
| PARKOUR.step | 0.5 | m | measured | Knee height ≈ 0.28 × stature ≈ 0.5 m: stepped onto without hands. |
| PARKOUR.mantleMax | 2.394 | m | derived | = BODY.reach: the hands catch any top within overhead reach. |
| PARKOUR.kickMax | 2.994 | m | estimate | BODY.reach + 0.6 m: one step up a wall raises the hands about 0.6 m. |
| PARKOUR.kickSpeed | 3.5 | m/s | derived | √(2g · 0.6 m) ≈ 3.4, rounded to 3.5: one wall step. |
| PARKOUR.runMin | 3.5 | m/s | gameplay exception | Speed needed for the feet to hold a wall; set at easy running pace. |
| PARKOUR.runTime | 0.7 | s | estimate | Two or three steps along a wall (parkour footage). |
| PARKOUR.runGravity | 6.867 | m/s² | gameplay exception | 0.7 g: wall friction carries part of the weight while stepping along the face. |
| PARKOUR.runLift | 2 | m/s | estimate | The first wall step lifts about 0.2 m. |
| PARKOUR.jumpAway | 2.8 | m/s | estimate | Single-leg push away from a wall, of the order of a broad-jump push-off (2.6 m/s). |
| PARKOUR.jumpUp | 3.5 | m/s | derived | = kickSpeed: one step on the wall. |
| PARKOUR.rollFall | 6.2642 | m/s | derived | = LOCOMOTION.hardLanding: a hard landing with a direction held becomes a roll. |
| PARKOUR.stand | 1.75 | m | measured | Body height that scenery blocks: stature minus the crown of the head. |
| TRAVERSAL.sprintDrive | 0.6 | — | derived | Nagahara et al. 2014 divide accelerated sprinting into initial acceleration, transition and maximal velocity; here the first section ends at 60 % of top speed, t = τ ln(v0 / (v0 − 0.6 vmax)) ≈ 0.8 s on the F-v curve. |
| TRAVERSAL.sprintTop | 0.95 | — | derived | Maximal-velocity section from 95 % of top speed, t = τ ln(v0 / (v0 − 0.95 vmax)) ≈ 1.9 s on the F-v curve. |
| TRAVERSAL.sprintCost | 6 | 1/s | gameplay exception | Stamina is a game resource: 100 points ≈ 16 s of sprinting, the order of the 10–20 s phosphocreatine supports near-maximal running. |
| TRAVERSAL.sprintResume | 25 | — | gameplay exception | Hysteresis: an empty pool must refill to 25 before sprinting again, so sprint does not flicker on and off. |
| TRAVERSAL.leapRunUp | 3 | m/s | estimate | Approach speed by which an approach jump reaches its full gain over a standing jump (volleyball approach jumps use 3–4 m/s). |
| TRAVERSAL.highGain | 0.15 | — | derived | High-jump plant (Dapena): 7.5–8 m/s approach → 4.5–4.7 m/s vertical with a 3.4 m/s standing jump: k = (4.6² − 3.4²) / 8² ≈ 0.15. |
| TRAVERSAL.highKeep | 0.5 | — | measured | High-jump plant (Dapena): horizontal speed falls from ≈ 7.5 to ≈ 3.5–4 m/s. |
| TRAVERSAL.coyote | 0.1 | s | gameplay exception | Coyote time: a jump pressed up to 0.1 s after running off an edge still takes off; the feet have already left the ground. |
| TRAVERSAL.jumpBuffer | 0.12 | s | gameplay exception | Jump buffering: a press up to 0.12 s before touchdown jumps on landing; a real body cannot pre-load a jump in flight. |
| TRAVERSAL.hangMin | 1.476 | m | measured | Shoulder height ≈ 0.82 × stature (Drillis & Contini 1966): a lip above it is caught and hung from. |
| TRAVERSAL.hangReach | 2.294 | m | derived | BODY.reach − 0.1 m of finger grip: the feet hang this far below the lip. |
| TRAVERSAL.catch | 0.18 | s | estimate | Bent arms absorb a ledge catch in about 0.2 s. |
| TRAVERSAL.shimmy | 0.5 | m/s | estimate | Hand-over-hand traverse along a ledge, 0.3–0.6 m/s (climbing traverse speeds). |
| TRAVERSAL.regrab | 0.35 | s | gameplay exception | After letting go the hands cannot catch again for 0.35 s, so a drop is not undone by the same ledge. |
| TRAVERSAL.kickStrikeWindow | 0.35 | s | gameplay exception | Combat timing: a light attack up to 0.35 s after a wall-kick becomes the wall-kick strike. |
| TRAVERSAL.slideMin | 3 | m/s | estimate | A feet-first slide needs a running entry, ≈ 3 m/s. |
| TRAVERSAL.slideFriction | 0.35 | — | measured | Kinetic friction of cotton or hemp cloth on stone or packed earth, μk ≈ 0.3–0.4. |
| TRAVERSAL.slideHeight | 0.85 | m | estimate | Leaning back on one hip, the body is ≈ 0.45–0.5 × stature tall. |
| TRAVERSAL.slideMax | 1 | s | gameplay exception | Caps a slide at 1 s; friction alone would carry a sprinter for ≈ 1.8 s. |
| TRAVERSAL.slideEnd | 1.4 | m/s | derived | = BODY.walk: slower than a walk the slide is over. |
| TRAVERSAL.crawl | 0.8 | m/s | estimate | Scooting on through a low gap, 0.5–1 m/s. |
| TRAVERSAL.rollCost | 10 | — | gameplay exception | A roll costs 10 stamina from the combat pool. |
| TRAVERSAL.roll | 0.55 | s | estimate | A parkour roll takes about 0.5–0.6 s (footage). |
| TRAVERSAL.rollKeep | 0.9 | — | estimate | A roll turns the impact into forward rotation and keeps most horizontal speed. |
| TRAVERSAL.rollMax | 9.9045 | m/s | estimate | √(2g · 5 m): practised rolls absorb drops up to about 5 m. |
| TRAVERSAL.staggerFall | 8.2867 | m/s | estimate | √(2g · 3.5 m): unrolled landings from 3–4 m exceed what flexed legs absorb. |
| TRAVERSAL.stagger | 0.7 | s | gameplay exception | Recovery time after an unrolled hard landing. |
<!-- movement-parameters:end -->

## Ronin appearance and animation

The v007 GLB dresses the player character as a wandering ronin. He wears a straw kasa and a cloth face wrap over UV-mapped skin, eyes and brows, and the face has a blink target. The outfit is a slim, tattered black kimono with torn wide sleeves, an obi with a crimson cord, hakama, and a crimson neck wrap. His long black hair is combed back into a crown knot bound with crimson cord. The hair geometry keeps the `WarriorStormHood` node name. The materials for skin, iron, kimono, crimson, straw, wrap and hair embed color and normal maps. The ronin wears the same attire in both exploration modes.

The whole outfit moves as cloth (`src/ronin-cloth.js`). World-space Verlet ribbons (`src/ronin-scarf.js`) hang from three anchors:

- two crimson scarf tails from `RoninScarfAnchor`;
- three crossed-ribbon hair locks from the knot at `RoninHairAnchor`, with a little spring from the tie;
- two sash ends from `RoninSashAnchor` at the right rear hip.

The ribbons react to gravity, drag and a light breeze. They collide with the ronin's measured v007 silhouette, which follows the chest and pelvis bones through running lean, bank and crouch. The hair also stays below the kasa. The kimono sleeves hang from `RoninSleeve{Left,Right}`: one hem particle per sleeve is pulled back toward its rest shape and limited to a 0.3 rad cone. The sleeves droop under a raised arm and trail behind a sprint. The kusazuri skirt panels swing as damped pendulums (`stepSkirt`). The ribbons replace the Storm's cloth scarf. The held weapon is a curved katana with tsuba, habaki and wrapped tsuka. The asset's provenance and runtime hash are in `src/assets/warrior-metadata.json`. The Blender source is in the workspace's `creations/valley-warrior/version-007/`.

Free running faces the body's velocity. At speed, ground turns curve the
velocity within a lateral-grip limit (`LOCOMOTION.lateralGrip`) and scrub a
little speed in tight corners. Only near-reversals (beyond about 130°) plant
and skid. The visible body banks into curves (lean = atan(v·ω / g), capped),
and the lazy camera follow recentres only on a straight-ahead stick, so
diagonal running does not spiral.

The stride solver rolls the support foot around the heel or toe, holds its
contact through changes of pace, and adjusts the next swing to the new speed.
The grounded swing eases position and yaw at both contacts. Reduced swing
height, vertical pelvis travel and upper-body sway soften the walk and sprint.
Free forward running blends from the walk to a measured cadence and contact
duration curve. The normal 3.5 m/s gait has alternating stance and flight.
The swing accounts for root travel, and pelvis height eases when target lock
changes the footwork. `node --test scripts/athletic-running.test.mjs` scores
the shipped rig's flat-ground timing and stance against the running rubric.
The reported 99.68% uses published track means and project pose targets.
The user's recordings and hands-on Xbox play remain required for personal
motion matching and controller acceptance.
The head counterbalances the chest. The vault uses distinct reach, tuck and
landing poses over the existing collision path. An interruption fades the
vault pose while the attack starts on its regular combat tick. Ground stance
anchors track both horizontal axes. The legs reach sideways during strafes,
the pelvis shifts toward the supporting leg, and the torso responds to
acceleration and braking. Free traversal eases the visible heading through
turns. Locked, guarded and committed actions align with gameplay facing.
The procedural feet use the player's local floor plane. The game owns
traversal, hit detection and saves.

Since version-010 the GLB is a skinned rig (`src/ronin-animation.js`). Each
core bone sits under its gameplay control (the sockets above, or a
`Control_<bone>` node) and keeps its Blender rest pose in `extras.rest`. The
GLB holds no animation: `src/ronin-clips.js` builds the idle, walk, jump, air
and land clips at load from hand-written poses, and an `AnimationMixer` state
machine plays them. The walk clip reads the stride solver's phase, so the arms
always oppose the legs. Run stays the procedural v008 run. On the ground, the legs
and pelvis follow the stride solver. The clips drive the upper body, with
head counterbalance retained, and drive the legs in flight. Land starts on
the player system's ground contact. The game sets the raised face wrap
(`WarriorMask`) visible and hides `WarriorMaskDown`. B, Xbox D-pad down and
the footer's Head button cycle the head covering (`src/head-covering.js`, saved
in `komorebi.head-covering.v1`, default none); its authored parts are in
`src/assets/head-coverings.glb` (`creations/komorebi-valley/version-012/`).
The kasa is one of the options: `mountHeadCoverings` replaces the shell under
`RoninKasa` with one fitted to the measured head, and `KASA_FIT` in
`src/ronin-scarf.js` keeps simulated hair under it while it is worn. Version-010 adds ribbon cloth to the six tattered hem
strips, the sageo, the hakama himo, the kasa cords and the crown tie. It also
adds a hanging sode and a floor-clamped kusazuri hem. Values come from the
version's `cloth-anchors.json`. A ribbon hides when any ancestor of its
anchor is hidden. `scripts/skinned-ronin.test.mjs` covers pose continuity at
20 and 60 Hz, planted-sole travel per stride, grip, blink and cloth on the
skinned rig.

The production gate checks the served asset bytes, live eyelid motion, the
kasa, face wrap and scarf in both modes, airborne scarf-tail cloth geometry,
hair, sash and sleeve cloth (`scripts/ronin-cloth.test.mjs`), combat grip parenting,
and the existing keyboard, simulated Xbox and save regressions. Motion
coverage includes lateral foot contacts and reversal at 20 and 60 Hz and an
in-game synthetic stick turn through the shipped model. Visual review
uses studio close-ups and gameplay captures. End-to-end physical Xbox play
remains a separate acceptance check.

## Cinematic graphics and Ultra 4K

The Graphics button cycles through Balanced, Cinematic, and Ultra 4K.
Cinematic adds restrained bloom, a scene-specific color grade, and FXAA at
the physical buffer size. Devices without HDR render targets use direct tone mapping. Ultra 4K uses the same pipeline up to 3840 × 2160,
fitting the viewport aspect ratio and the WebGL device limits. A 16:9
viewport can render UHD on a smaller display. The Graphics button tooltip
reports the actual render size. Deployment can open the same save origin
with `?quality=ultra-4k` to start in that mode.

The Veiled Pass uses depth-layered dawn mist, textured ground and vegetation,
and beveled stone and joinery. Celestial Storm uses a separate sky and grade,
rough wet stone, and softer effect edges. Camera composition eases into
contemplation and returns promptly to traversal. Reduced motion removes the
camera easing. Orbit input and the obstacle solve continue on every frame.

On a WebGL-capable GPU run `BROWSER_GPU=1 npm run gate:valley` to include
the UHD production check. The gate reads the active drawing buffer and
post-processing targets, exercises orbit, and captures a 3840 × 2160 frame.
CI without a hardware request runs the tier, cap, and gameplay checks.
Set `VALLEY_VERIFY_4K=1` to run the full UHD check with software rendering.

## Light, shadows and time of day

`src/systems/lighting.js` (frame slot 1150, after the HUD and before the render) owns the sun, the
ambient lights, the sun shadows and the film look. The footer's **Light** button cycles dawn → noon
→ golden hour → dusk (default golden hour) and **Film** toggles grain, a stronger vignette and
handheld sway. Both settings persist in `komorebi.look.v1` (`LOOK_SAVE` in `src/save-keys.js`).
`window.valley.state.lighting` reports the preset, film/sway/grain state, EV100, illuminance and the
cascade settings.

**Tone mapping and exposure.** ACES filmic (`createValleyRender`) with the existing display
calibration `toneMappingExposure = 1.05`. Each preset lists illuminance in lux and an EV100; a light's
renderer intensity is `lux × 1 / (1.2 · 2^EV100)` (Frostbite camera exposure), so sun, sky and
bounce keep physical ratios while the "camera" adapts per preset. Lantern, lightning and Storm
lights are unchanged.

**One sun parameter set.** `sunParameters(name)` in `src/valley-atmosphere.js` resolves a preset
(elevation, azimuth, clearness, sun and sky colour temperature, sky illuminance, EV100, fog, sky
dome and mist colours) into the sun direction and colour, the hemisphere (sky above, tinted ground
bounce below), the anti-sun fill, the sky dome, the haze and the hero peak's light. Beam
illuminance comes from the sun's elevation (Meinel clear-sky model, Kasten–Young air mass),
colours from black-body temperatures (Kim et al. 2002), normalized to unit luminance. The Celestial
Storm keeps its authored rig (the `storm` rows) whatever the preset; the preset returns on exit.

### Lighting table

No lighting reference was supplied, so every value is labelled "inferred" with the basis it was
inferred from. The table lives in code as `LIGHTING_TABLE`; `scripts/valley-lighting.test.mjs`
fails if any value lacks a source. Colours are art-directed (sky hue at that elevation), not
measured.

| Value | dawn | noon | golden hour | dusk | Source |
| --- | --- | --- | --- | --- | --- |
| elevation | 4° | 62° | 10° | 2° | dawn — inferred: sunrise light, sun a few degrees over the eastern ridge; noon — inferred: summer noon at about 35°N (90° − latitude + 23.4° declination ≈ 78°), lowered for a mid-season day; golden hour — inferred: golden hour, sun below ~10° (photographic convention); dusk — inferred: sun touching the western ridge |
| azimuth | 80° | 170° | -26.6° | -48° | dawn — inferred: rising east of the valley axis (clockwise from the hero peak); noon — inferred: due south of the valley axis; golden hour — inferred: keeps the authored back-lit view toward the hero peak (sun at -31, 33, -62); dusk — inferred: setting further around than golden hour |
| clearness | 0.6 | 0.85 | 0.75 | 0.7 | dawn — inferred: morning valley mist removes ~40% of the clear-sky beam; noon — inferred: light haze in a mountain valley; golden hour — inferred: late-afternoon haze over the valley; dusk — inferred: evening haze |
| sunTemperature | 2,900 K | 5,600 K | 3,400 K | 2,300 K | dawn — inferred: sunrise sunlight 2,000–3,500 K (photographic CCT tables); noon — inferred: noon sunlight 5,500–6,000 K (CCT tables); golden hour — inferred: golden-hour sunlight 3,000–3,500 K; dusk — inferred: sunset sunlight ~2,000–2,500 K |
| skyIlluminance | 3,000 lx | 20,000 lx | 8,000 lx | 1,500 lx | dawn — inferred: sunrise ambient ~400 lx at 0°, rising quickly; Lux table (Wikipedia); noon — inferred: daylight, not direct sun, 10–25 klx (Lux table, Wikipedia); golden hour — inferred: diffuse daylight at 10° elevation, between 400 lx (sunset) and 10 klx; dusk — inferred: sunset ambient ~400 lx at 0° (Lux table, Wikipedia), sun still 2° up |
| skyTemperature | 10,000 K | 12,000 K | 9,000 K | 12,000 K | dawn — inferred: blue-hour sky 9,000–12,000 K; noon — inferred: clear blue sky 10,000–20,000 K; golden hour — inferred: clear sky away from the sun 8,000–10,000 K; dusk — inferred: blue-hour sky above 10,000 K |
| ev100 | 11 EV | 15 EV | 12.5 EV | 10 EV | dawn — inferred: EV 9–11 just after sunset / before sunrise (exposure value tables); noon — inferred: typical scene in full sunlight EV 15 (sunny 16 rule); golden hour — inferred: EV 12–14 just before sunset (exposure value tables); dusk — inferred: EV 12 at sunset, 9–11 just after (exposure value tables) |
| fogDensity | 0.009 | 0.005 | 0.006 | 0.007 | dawn — inferred: dawn radiation fog is the densest of the day; noon — inferred: noon thermals lift and thin the valley haze; golden hour — inferred: slightly thinner than the authored 0.0068 so long shadows read; dusk — inferred: cooling air thickens the haze |
| fogColor | `#d0c8c6` | `#c2d3de` | `#c4ccca` | `#9a93a0` | inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |
| zenith | `#4d6a99` | `#2f6ec2` | `#3d76b8` | `#2b3a63` | dawn — inferred: art-directed to the sky hue at this sun elevation (no reference supplied); noon — inferred: art-directed to the sky hue at this sun elevation (no reference supplied); golden hour — inferred: authored Veiled Pass zenith, kept; dusk — inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |
| horizon | `#f1c9ae` | `#d6e3ea` | `#ebdcc6` | `#e8a07a` | inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |
| lowerSky | `#bdb8bb` | `#bfccd2` | `#c4cccb` | `#827a86` | inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |
| glow | `#ff9e70` | `#fff1da` | `#ffac70` | `#ff7c48` | inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |
| mistAir | `#c3c8d2` | `#b9cddb` | `#b4cad6` | `#a3a5b6` | dawn — inferred: art-directed to the sky hue at this sun elevation (no reference supplied); noon — inferred: art-directed to the sky hue at this sun elevation (no reference supplied); golden hour — inferred: authored Veiled Pass mist, kept; dusk — inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |
| mistWarm | `#f6c0a0` | `#f3e2c8` | `#f3c49c` | `#f2a27a` | inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |
| mistFloor | `#d5d2cd` | `#cbd0c8` | `#c6cbc1` | `#b0abaf` | dawn — inferred: art-directed to the sky hue at this sun elevation (no reference supplied); noon — inferred: art-directed to the sky hue at this sun elevation (no reference supplied); golden hour — inferred: authored Veiled Pass mist, kept; dusk — inferred: art-directed to the sky hue at this sun elevation (no reference supplied) |

| Shared value | Value | Source |
| --- | --- | --- |
| solarIlluminance | 133,800 | inferred: luminous solar constant 133.8 klx (Darula, Kittler & Gueymard 2005) |
| groundAlbedo | 0.18 | inferred: grass and soil albedo 0.15–0.25 (broadband surface albedo tables) |
| fillShare | 0.35 | inferred: stand-in for multi-bounce light the renderer does not trace; same sky/fill ratio as the authored rig (0.55 / 1.5) |
| fillElevation | 30 | inferred: stand-in for multi-bounce light the renderer does not trace; same sky/fill ratio as the authored rig (0.55 / 1.5) |
| storm.direction | -31, 33, -62 | inferred: authored Veiled Pass sun position (valley-world.js), kept for the Storm |
| storm.sunColor | `#ffd8a6` | inferred: authored Veiled Pass sun colour |
| storm.sunIntensity | 1.184 | inferred: authored sun 3.7 × the Storm's 0.32 light scale (storm-scene.js) |
| storm.skyIntensity | 0.48 | inferred: authored hemisphere 1.5 × 0.32 |
| storm.fillIntensity | 0.176 | inferred: authored fill 0.55 × 0.32 |

| Derived | dawn | noon | golden hour | dusk |
| --- | --- | --- | --- | --- |
| Sun beam (lx) | 11,358 | 77,161 | 31,933 | 6,510 |
| Ground bounce (lx) | 143 | 12,263 | 998 | 41 |
| Sun light intensity | 4.62 | 1.96 | 4.59 | 5.30 |
| Hemisphere intensity | 1.22 | 0.51 | 1.15 | 1.22 |
| Fill intensity | 0.43 | 0.18 | 0.40 | 0.43 |

### Cascaded sun shadows

Three cascades (three.js CSM with fixed per-tier split distances and fade between cascades) follow
the camera; the world's original single 4096² sun shadow (fixed ±65 m around the origin, 3.17 cm
texels) is off and its light is a hidden name marker. Soft edges come from PCF with a per-cascade
radius. Cascade 0 ends a few metres past the follow camera (6.6 m; 10.65 m contemplating), so the
character always sits in the finest map.

| Tier | Map per cascade | Cascade far distances | PCF radius (texels, near → far) | Cascade 0 texel, walk / sprint |
| --- | --- | --- | --- | --- |
| Balanced | 1536² | 12, 42, 140 m | 2.4 → 1.5 | 1.70 / 1.88 cm |
| Cinematic | 2048² | 14, 52, 180 m | 3.0 → 1.9 | 1.49 / 1.65 cm |
| Ultra 4K | 3072² | 16, 62, 220 m | 3.6 → 2.3 | 1.13 / 1.25 cm |

Every tier's cascade 0 is sharper than the old map: 0.36–0.59 of its texel walking or sprinting.

**Fit.** The cascades are fitted to a field-of-view bucket (`shadowFitFov`: 56°, 61°, 66°, …), not
to the camera's eased FOV. The run FOV (54° + 1.1° per m/s over 3.6 m/s) moves the fit up a bucket
at once and back down only once it is 1.5° inside the lower one, so a sprint refits twice (in and
out), and the cascade extents and texel snapping stay fixed while the FOV eases. Before this, the
fit followed `camera.fov` and every sprint frame refitted and redrew all three cascades.

**Offsets.** Each cascade's offsets come from its texel size and are stated in metres
(`settings.depthOffset`, `settings.normalOffset`): a constant depth offset of 0.5 texel along the
light (`shadow.bias = −offset / (light far − near)`, the light depth range being 519 m) and a normal
offset of 0.8 texel (`shadow.normalBias`). At the walk fit:

| Tier | Cascade 0 depth / normal | Cascade 1 | Cascade 2 |
| --- | --- | --- | --- |
| Balanced | 0.85 / 1.36 cm | 2.99 / 4.78 cm | 10.1 / 16.2 cm |
| Cinematic | 0.74 / 1.19 cm | 2.78 / 4.44 cm | 9.8 / 15.7 cm |
| Ultra 4K | 0.57 / 0.91 cm | 2.21 / 3.54 cm | 8.1 / 12.9 cm |

The previous cascades used a 0.13 m constant offset (−0.00025 × 519 m) everywhere and 1.1 texel of
normal offset (up to 0.21 m); the old single map used 6.6 cm + 5.5 cm. The graphics browser suite
captures the feet and a 17 cm post (a bamboo culm's width) on open ground at noon from 7, 30 and
70 m (`contact-*.png`) and checks that the ground just past each base on the shadow side is darker
than the sunlit side at 7 and 30 m. No acne was seen on the captures at noon, golden hour and
dusk. At noon the same capture with the old 0.13 m offset also shows no visible gap (the gap is
about offset × cos(elevation), 6 cm at noon, inside the PCF filter), so the capture guards contact,
not the old defect; the low-sun case rests on the stated offsets.

Rules for later packages (foliage, surfaces):

- The cascade lights (`Sun cascade 0–2`) must stay the only shadow-casting directional lights; the
  shader takes the first three shadowed directional lights as cascades. Add sun-like lights with
  `castShadow = false`.
- Cascade selection is installed once into the built-in lit shader chunks (`lights_pars_begin`,
  `lights_fragment_begin`) with a shared `CSM_cascades` uniform, so every standard, physical,
  lambert, phong and toon material (including `onBeforeCompile` variants and streamed GLBs) is
  covered without a setup call. A `ShaderMaterial` with `lights: true` gets the sun once, unshadowed.
- To cast, set `castShadow`. Every caster also receives (the lighting system sets
  `receiveShadow`, re-checked each second for streamed meshes). Alpha-tested cards need a
  `customDepthMaterial`; `foliageDepthMaterial(material, geometry)` builds one (Veiled Pass crowns
  use it, including the per-instance `leafRow` atlas row).
- Refresh schedule: cascade 0 every frame, cascade 1 every second frame, cascade 2 every fourth
  (never together with cascade 1). Casters moving in the far cascades lag by up to three frames. A
  sun, tier, aspect/clip change or FOV-bucket change refreshes all three; FOV easing within a bucket
  does not. `settings.refreshes` counts frames, all-cascade frames and refits.

### Film look

Grain (luminance-weighted, 24 Hz) and the stronger vignette live in the grade pass, so they apply
in Cinematic and Ultra 4K; Balanced has no post-processing pass and shows only the sway. The sway
rotates the view for the render only (input, collision and aiming never see it) and is off under
reduced motion. The graphics browser suite checks the toggle, reduced motion and persistence.

### Cost (V1)

Same RTX 2070, headless Chrome (`BROWSER_GPU=1`), 1920 × 1080, F0 head (`ff88c8d`) → V1 after
revision 1 (fixed-split cascades fitted to FOV buckets). One frame per area at a still pose; with
the staggered refresh a frame renders one, two or (on a sun, tier or fit change) three cascades.
Texture memory includes shadow maps (3 × 1536² Balanced, 3 × 3072² Ultra 4K, replacing one 4096²).
CPU time is the main-thread `frame()` mean; it is noisy on this workstation (±1.5 ms between runs).

| Area | Tier | Draw calls | Triangles | Texture MB | CPU ms mean |
| --- | --- | --- | --- | --- | --- |
| Spawn and first torii | Balanced | 541 → 736 | 1,790,974 → 2,260,256 | 226 → 189 | 5.0 → 4.2 |
| Watch marker and vault route | Balanced | 477 → 503 | 1,459,974 → 1,460,594 | 226 → 189 | 4.7 → 4.4 |
| Kōhaku pond | Balanced | 504 → 665 | 1,672,814 → 2,136,588 | 234 → 197 | 7.5 → 5.3 |
| Cedar court duels | Balanced | 513 → 703 | 1,803,604 → 2,273,394 | 234 → 197 | 6.4 → 6.2 |
| Cloister and free-run course | Balanced | 403 → 595 | 1,455,820 → 1,884,110 | 234 → 197 | 7.2 → 4.4 |
| Celestial Storm, First Gate | Balanced | 505 → 499 | 1,673,376 → 1,692,958 | 234 → 197 | 6.7 → 5.5 |
| Spawn and first torii | Cinematic | 557 → 580 | 1,790,990 → 1,812,896 | 273 → 257 | 5.4 → 4.4 |
| Watch marker and vault route | Cinematic | 493 → 702 | 1,459,990 → 1,908,566 | 273 → 257 | 5.3 → 4.0 |
| Kōhaku pond | Cinematic | 520 → 691 | 1,672,830 → 2,138,292 | 281 → 265 | 7.2 → 5.2 |
| Cedar court duels | Cinematic | 529 → 728 | 1,803,620 → 2,274,458 | 281 → 265 | 6.9 → 5.0 |
| Cloister and free-run course | Cinematic | 419 → 436 | 1,455,836 → 1,453,432 | 281 → 265 | 5.5 → 4.6 |
| Celestial Storm, First Gate | Cinematic | 520 → 519 | 1,673,072 → 1,712,772 | 281 → 265 | 7.1 → 5.8 |
| Spawn and first torii | Ultra 4K | 557 → 778 | 1,790,990 → 2,265,636 | 601 → 645 | 5.2 → 4.3 |
| Watch marker and vault route | Ultra 4K | 493 → 709 | 1,459,990 → 1,929,012 | 601 → 645 | 5.2 → 4.3 |
| Kōhaku pond | Ultra 4K | 520 → 693 | 1,672,830 → 2,138,844 | 609 → 653 | 7.9 → 6.1 |
| Cedar court duels | Ultra 4K | 529 → 738 | 1,803,620 → 2,276,674 | 609 → 653 | 7.0 → 5.6 |
| Cloister and free-run course | Ultra 4K | 419 → 442 | 1,455,836 → 1,457,500 | 609 → 653 | 5.3 → 4.9 |
| Celestial Storm, First Gate | Ultra 4K | 520 → 656 | 1,673,072 → 2,155,846 | 609 → 653 | 6.4 → 5.3 |

**Worst case: sprint through the cedar-court duels.** `scripts/perf-browser.mjs` holds Shift+W for
6 s from (−14, −8) south past the cedar and stream wardens (dressed: every kit mesh casts) with the
cedar crowns in view (7 foliage casters inside the frustum), reading every rendered frame (361 per
tier). The run reached 57.4° FOV over 25.6 m. Every tier redrew all three cascades on 2 of 361
frames (entering the 61° fit bucket, and leaving it when the run was stopped at z −33.6 by the
duel), so the throttle holds during the sprint.
The worst frame is the refit frame entering the run bucket, with all three cascades drawn:

| Tier | Worst draw calls | Worst triangles | Mean draw calls | Mean triangles |
| --- | --- | --- | --- | --- |
| Balanced | 869 | 2,685,730 | 575 | 1,893,914 |
| Cinematic | 900 | 2,687,494 | 600 | 1,895,592 |
| Ultra 4K | 909 | 2,689,070 | 609 | 1,896,494 |

The real worst case is therefore 909 draw calls (Ultra 4K) and 2.69 M triangles, leaving 291 draw
calls and 1.31 M triangles under the ceilings. The earlier 969-call figure was one still frame with all three
cascades; it is not a sprint measurement. The perf suite runs this sprint per tier and fails it on
a ceiling breach or on more than 3 all-cascade frames.

All areas and tiers stay within the ceilings (1200 draw calls, 4.0 M triangles, 850/900/1250 MB).
Automated checks do not establish the visual target; the presets and shadows were judged by eye on
captured frames only.

## Surfaces

Package V2 adds tileable detail maps and a shared water shader. Design: world-space dual-tile
blending (second copy rotated and scaled by φ) so no map repeats visibly inside 5 m at character
scale.

**Maps.** `tools/make_surface_maps.py` writes `src/assets/surfaces/<kind>-albedo.webp` (RGB
multiplier, linear = texel×2, mean 1) and `<kind>-nr.webp` (RG tangent normal, B roughness) for
grass, soil, rock, mud, stone, timber, plaster and roof. Tile sizes live in `SURFACE_METRES`
(`src/surface-maps.js`) and in `manifest.json`. Maps are ordinary WebP: no KTX2 encoder is on the
workstation, so the three.js `KTX2Loader` is unused; large maps stay within the texture ceilings as
WebP. `createSurfaceMaps` loads them; until decode finishes `surfReady` is 0 and materials keep
their plain look.

**Terrain.** The ground plane is a four-layer splat (`surface-shading.js`): rock by slope and
altitude (`surfRock`: slope 0.018→0.030, altitude from 4.5 m at 0.0025 per metre), path wear along
`PATH` in `terrain-features.js` (packed earth under the flagstones, scuffed verge), and wet mud in
a ring around the pond and a band along the brook. Grass, soil and mud are planar; rock is
triplanar. The brook channel is carved in `terrainHeight` so collision and rendering agree.

**Props.** Stone, timber, plaster and roof use the same dual-tile sample, triplanar in world space
(`shadeSurface` in `valley-atmosphere.js`). Canvas-mapped wood/stone props and the shrine kit
(Stone/Wood/Vermilion/BlackLacquer/Plaster/Roof) take these materials through `kitMaterial`.

**Water.** `src/water.js` shades the Kōhaku pond and the brook: depth tint over the bed, shore foam
with lapping swash, and reflections through `valleySky()` from `sky-glsl.js`. `bindWaterToSky`
points each water material at the sky dome's own uniform objects, so every time-of-day preset
reaches the reflection. The Celestial Storm still paints water with its authored `stormLight`.

**Checks.** `scripts/surfaces.test.mjs` pins the metres table, assets, brook carve and sky binding.
`scripts/surfaces-browser.mjs` waits for the maps, places a close third-person camera (1.7 m eye,
subject within 5 m) at fourteen spots across every surface kind, and writes PNGs plus `captures.log`
under `EVIDENCE_DIR`. Passing tests do not establish the visual target.

## Sakura plantings

The Veiled Pass and Celestial Storm use the authored Sakura v002 Somei
Yoshino, Kanzan, and Shidarezakura GLBs from the local Sakura study. Solitary
trees mark arrival points and gates. Mixed pairs and trios frame the koi
shore and shrine approaches. The trees share the scene's lighting and ground
height. Matching pink understory accents and fallen petals tie the plantings
into the cedar and bamboo landscape.

The trees stream from same-origin Draco and WebP assets. At most two use
full detail near the player. A limited number of nearby trees retain their
main limbs and sampled crowns, while distant trees use lighter silhouettes.
The dormant campaign's plantings stay hidden. Branch sway follows the
graphics motion preference. The sakura browser suite compares served asset
bytes and checks placement, detail limits, and mode switching. The existing
pond browser check also verifies dry roots.
