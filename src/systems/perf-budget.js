// Per-area performance budget for 60 fps at 1080p on the RTX 2070 desktop target.
// Draw calls, triangles and texture memory are hardware-independent counts that the browser
// suite enforces. Frame time is recorded, not enforced: SwiftShader gates say nothing about it,
// and headless GPU runs only approximate the player's browser. See DEVELOPMENT.md
// "Performance budget" for the measured table.
export const FRAME_TIME_TARGET_MS = 16.7;

// Camera framing per area: a journey position and yaw (yaw 0 looks toward -z).
export const PERF_AREAS = Object.freeze([
  { id: "spawn", label: "Spawn and first torii", position: [5, 0, 16], yaw: 0 },
  { id: "watch", label: "Watch marker and vault route", position: [11.6, 0, 6.5], yaw: 0 },
  { id: "pond", label: "Kōhaku pond", position: [-12, 0, -2], yaw: 0.46 },
  { id: "cedar", label: "Cedar court duels", position: [-14, 0, -21], yaw: 0 },
  { id: "cloister", label: "Cloister and free-run course", position: [-4, 0, -33], yaw: 0 },
  { id: "patrol", label: "Ashen Patrol, bamboo grove", position: [23.5, 0, -12], yaw: 0 },
  { id: "storm", label: "Celestial Storm, First Gate", query: "start=storm" },
  // Region boundary (E1): valley side looking south into Kiri Terrace, and terrace side looking north into the valley.
  { id: "terrace", label: "Kiri Terrace boundary", position: [9, 0, 46], yaw: Math.PI, pitch: .25 },
  { id: "terrace-north", label: "Kiri Terrace boundary (north-facing)", position: [9, 0, 52], yaw: 0, pitch: .25 },
]);

// Sprint route for the perf suite: north of the cedar court, running south (-z) past the two
// cedar wardens with the cedar crowns ahead.
export const PERF_SPRINT = Object.freeze({
  label: "through the cedar-court duels", start: [-14, 0, -8], yaw: 0, pitch: 0, seconds: 6,
});

// Ceilings per graphics tier for the busiest area. Every package states its cost against these.
// Basis (2026-12-01, 1920 x 1080, F0 head): busiest area 557 draw calls, 1.80 M triangles,
// 281 MB textures (609 MB at Ultra 4K). Draw calls are capped near 2x today because WebGL CPU
// cost grows with them; triangles at ~2.2x; textures allow 768 MB of scene textures plus each
// tier's measured render-target and framebuffer overhead (63 / 109 / 438 MB).
export const PERF_BUDGET = Object.freeze({
  balanced: Object.freeze({ drawCalls: 1200, triangles: 4000000, textureMB: 850 }),
  cinematic: Object.freeze({ drawCalls: 1200, triangles: 4000000, textureMB: 900 }),
  "ultra-4k": Object.freeze({ drawCalls: 1200, triangles: 4000000, textureMB: 1250 }),
});
