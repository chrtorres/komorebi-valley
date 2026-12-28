// Mission save, schema 2: one record per data-defined mission plus the tracked mission.
//
//   komorebi.missions.v2 = { version: 2, tracked, missions: { <id>: record } }
//
// Schema 1 (`komorebi-mission-v1`, the hard-coded Ridge Signal) is a legacy key: it is read and
// migrated while the v2 key is empty or unusable, and never rewritten or deleted, so an older
// build keeps reading its own last save. A v1 `stage` N (1..5) becomes the Nth objective of the
// Ridge Signal, 6 becomes complete, 0 means not started.
import { defineSave } from "./save-envelope.js";
import { RIDGE_SIGNAL } from "./missions/ridge-signal.js";

export const MISSION_KEY = "komorebi.missions.v2";
export const LEGACY_MISSION_KEY = "komorebi-mission-v1";

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const STATUSES = ["inactive", "active", "failed", "complete"];
const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

// v1 → v2. An out-of-range stage yields an unusable record that validation rejects, so a bad
// v1 save starts fresh exactly as before.
export function migrateMissionV1(data) {
  const ids = RIDGE_SIGNAL.objectives.map((o) => o.id);
  const stage = data.stage;
  const valid = Number.isInteger(stage) && stage >= 0 && stage <= ids.length + 1;
  const status = stage === ids.length + 1 ? "complete" : stage >= 1 ? "active" : "inactive";
  return {
    tracked: status === "active" ? RIDGE_SIGNAL.id : null,
    missions: {
      [RIDGE_SIGNAL.id]: {
        status: valid ? status : "invalid",
        objective: status === "active" ? ids[stage - 1] : null,
        path: status === "active" ? ids.slice(0, stage) : status === "complete" ? ids : [],
        time: num(data.time),
        best: num(data.best),
        runs: num(data.runs),
        completed: !!data.completed,
        // v1 never saved these: a resumed run counts them from zero, as it did.
        stats: {},
        rewards: data.completed || status === "complete" ? RIDGE_SIGNAL.rewards.map((r) => r.id) : [],
      },
    },
  };
}

const intMap = (v) => (isRecord(v) ? Object.fromEntries(Object.entries(v).filter(([, n]) => Number.isFinite(n)).map(([k, n]) => [k, n])) : {});

function validateRecord(raw) {
  if (!isRecord(raw) || !STATUSES.includes(raw.status)) return null;
  if (raw.status === "active" && typeof raw.objective !== "string") return null;
  // A failed run is only usable with the failure it names (the tracker and journal read it).
  if (raw.status === "failed" && !(isRecord(raw.failure) && typeof raw.failure.objective === "string")) return null;
  return {
    status: raw.status,
    objective: typeof raw.objective === "string" ? raw.objective : null,
    path: Array.isArray(raw.path) ? raw.path.filter((x) => typeof x === "string") : [],
    time: num(raw.time),
    objectiveTime: num(raw.objectiveTime),
    best: num(raw.best),
    runs: Math.floor(num(raw.runs)),
    completed: !!raw.completed,
    failures: Math.floor(num(raw.failures)),
    failure: isRecord(raw.failure) && typeof raw.failure.objective === "string"
      ? { objective: raw.failure.objective, reason: String(raw.failure.reason ?? "failed"), retry: ["objective", "mission", "none"].includes(raw.failure.retry) ? raw.failure.retry : "objective" }
      : null,
    stats: intMap(raw.stats),
    choices: isRecord(raw.choices) ? Object.fromEntries(Object.entries(raw.choices).filter(([, v]) => typeof v === "string")) : {},
    flags: isRecord(raw.flags) ? Object.fromEntries(Object.entries(raw.flags).map(([k, v]) => [k, !!v])) : {},
    rewards: Array.isArray(raw.rewards) ? raw.rewards.filter((x) => typeof x === "string") : [],
  };
}

export const MISSION_SAVE = defineSave({
  key: MISSION_KEY,
  version: 2,
  legacyKeys: [LEGACY_MISSION_KEY],
  migrations: { 1: migrateMissionV1 },
  validate: (data) => {
    if (!isRecord(data.missions)) return null;
    const missions = {};
    for (const [id, raw] of Object.entries(data.missions)) {
      const rec = validateRecord(raw);
      if (!rec) return null;
      missions[id] = rec;
    }
    return { tracked: typeof data.tracked === "string" ? data.tracked : null, missions };
  },
});

/** Stored records (or none) for the engine; a save with an unknown mission id is kept as is. */
export function readMissions(storage) {
  const read = MISSION_SAVE.read(storage);
  return { ...(read.data ?? { tracked: null, missions: {} }), status: read.status, source: read.source };
}
