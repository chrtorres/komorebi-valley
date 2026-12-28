// Inventory of every browser-storage key the Valley reads or writes. A key that appears in
// src/ but not here fails scripts/save-envelope.test.mjs, so new save data cannot skip the
// envelope. Bytes of all five pre-envelope keys are unchanged.
import { defineSave } from "./save-envelope.js";
import { JOURNEY_SAVE } from "./journey.js";
import { MISSION_SAVE } from "./mission-save.js";
import { STORM_SAVE, readStorm } from "./storm-campaign.js";
import { COMBAT_ARTS_SAVE } from "./combat-arts-save.js";
import { TIME_OF_DAY } from "./valley-atmosphere.js";
import { REGION_SAVE } from "./regions/index.js";
import { HEAD_COVERING_SAVE } from "./head-covering.js";

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

// Envelope views of saves whose runtime reader is still the original module code. They accept
// exactly what that reader accepts, so the owning package can switch over when it first bumps
// the schema (new key + legacyKeys + migration).
export const COMBAT_SAVE = defineSave({
  key: "komorebi.combat.v1",
  version: 1,
  overwriteNewer: true,
  // createCombat().restore() validates fields and rejects other versions atomically.
  validate: (data) => data,
});
export const STORM_CAMPAIGN_SAVE = defineSave({
  key: STORM_SAVE,
  version: 1,
  overwriteNewer: true,
  validate: (data) => readStorm(data),
});
// Unversioned (schema 0): the Veiled Pass position to return to when leaving the Storm.
export const PASS_RETURN_SAVE = defineSave({
  key: "komorebi.pass-return.v1",
  version: 0,
  overwriteNewer: true,
  validate: (data) => isRecord(data) && Number.isFinite(data.x) && Number.isFinite(data.z) &&
    Math.abs(data.x) < 85 && Math.abs(data.z) < 85 ? data : null,
});

// Look settings (src/systems/lighting.js): time-of-day preset and the optional film look
// (grain, vignette, handheld sway). New in schema 1; there is no older key to migrate.
export const LOOK_SAVE = defineSave({
  key: "komorebi.look.v1",
  version: 1,
  validate: (data) => TIME_OF_DAY.includes(data.timeOfDay) && typeof data.film === "boolean"
    ? { timeOfDay: data.timeOfDay, film: data.film }
    : null,
});

export const SAVE_KEYS = Object.freeze([
  { save: JOURNEY_SAVE, owner: "src/journey.js", runtime: "envelope", holds: "position, restored lanterns, camera yaw/pitch" },
  { save: MISSION_SAVE, owner: "src/mission-save.js", runtime: "envelope", holds: "Mission records (status, objective, timer, best, completion, rewards); migrates komorebi-mission-v1" },
  { save: COMBAT_SAVE, owner: "src/combat-runtime.js", runtime: "original reader", holds: "vitality, spirit, defeated warden ids" },
  { save: COMBAT_ARTS_SAVE, owner: "src/combat-runtime.js", runtime: "envelope", holds: "combat stance, defeated Ashen Patrol ids" },
  { save: STORM_CAMPAIGN_SAVE, owner: "src/storm-runtime.js", runtime: "original reader", holds: "Celestial Storm campaign progression" },
  { save: PASS_RETURN_SAVE, owner: "src/storm-runtime.js", runtime: "original reader", holds: "Veiled Pass return point" },
  { save: LOOK_SAVE, owner: "src/systems/lighting.js", runtime: "envelope", holds: "time-of-day preset, film look toggle" },
  { save: REGION_SAVE, owner: "src/systems/regions.js", runtime: "envelope", holds: "current region, attuned fast-travel shrines" },
  { save: HEAD_COVERING_SAVE, owner: "src/systems/character.js", runtime: "envelope", holds: "head covering option (none, bandana, long hair, kasa)" },
]);
