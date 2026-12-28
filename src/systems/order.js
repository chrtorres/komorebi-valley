// Frame order of the Valley's systems. This is the update sequence the monolithic frame()
// ran before the registry existed; scripts/system-order.test.mjs pins it.
// A new system takes a free slot between two of these (e.g. ORDER.polish + 50).
export const ORDER = Object.freeze({
  player: 100, // input, combat step, locomotion, vault, parkour, gravity and landing
  character: 200, // rig animation, wall/bank lean, cloth
  journey: 300, // interaction prompt and notice expiry
  camera: 400, // third-person orbit, follow and obstruction
  combatFx: 450, // combat presentation: trails, attack poses, reactions, sparks, dust, lock-on framing, finisher cuts
  world: 500, // world and koi pond animation
  regions: 550, // region streaming by distance, shrine attunement
  storm: 600, // Celestial Storm effects
  combat: 700, // combat view; publishes this frame's combat events
  freeRun: 800, // free-run course and beacon
  mission: 900, // data-driven missions (Ridge Signal) and the objective tracker
  journal: 950, // journal menu: controller capture and navigation
  polish: 1000, // weather, embers, lightning, hit-stop
  hud: 1100, // interface overlays
  lighting: 1150, // time of day, sun cascades, film look (after the final camera move)
  presentation: 1200, // render: always last
});

// Each Valley system is named after its ORDER key. This is the sequence frame() must keep.
export const VALLEY_FRAME_SEQUENCE = Object.freeze([
  "player", "character", "journey", "camera", "combatFx", "world", "regions", "storm",
  "combat", "freeRun", "mission", "journal", "polish", "hud", "lighting", "presentation",
]);
