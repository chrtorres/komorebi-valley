// Versioned save envelope. Every save is a JSON object whose `version` field names its
// schema, which is the shape all existing Valley saves already use ({ version: 1, ...data }).
//
// Compatibility policy: a schema bump writes to a NEW key and lists the old key in
// legacyKeys. The old keys are read (and migrated), newest first, only while the new key is
// empty or its payload fails parsing, migration or validation; a newer-schema payload is never
// masked by an older one. Old keys are never rewritten or deleted, so an older build keeps
// reading its own last save.

const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * @param {object} spec
 * @param {string} spec.key                 key this build writes
 * @param {number} spec.version             schema version this build writes
 * @param {string[]} [spec.legacyKeys]      older keys read when `key` is empty or unusable
 *   (newest first)
 * @param {Record<number, (data: object) => object>} [spec.migrations]
 *   migrations[n] turns a version-n payload into a version n+1 payload
 * @param {(data: object) => any} [spec.validate]  returns normalized data, or null to reject
 * @param {boolean} [spec.overwriteNewer]   false (default) refuses to replace a save written
 *   by a newer schema; the pre-envelope saves keep their historic overwrite behaviour
 */
export function defineSave({
  key, version, legacyKeys = [], migrations = {}, validate = (data) => data, overwriteNewer = false,
}) {
  if (typeof key !== "string" || !key) throw new Error("Save needs a key");
  if (!Number.isInteger(version) || version < 0) throw new Error(`Save ${key} needs an integer version`);

  function upgrade(payload) {
    // Unversioned payloads are schema 0.
    let from = payload.version === undefined ? 0 : payload.version;
    if (!Number.isInteger(from)) return { status: "invalid" };
    if (from > version) return { status: "newer", version: from };
    const original = from;
    let data = payload;
    while (from < version) {
      const step = migrations[from];
      if (typeof step !== "function") return { status: "invalid", version: original };
      data = step(data);
      if (!isRecord(data)) return { status: "invalid", version: original };
      from += 1;
      data = { ...data, version: from };
    }
    return { status: original === version ? "ok" : "migrated", version: original, data };
  }

  // Parses, upgrades and validates one stored payload. Never throws.
  function decode(raw, source) {
    try {
      const payload = JSON.parse(raw);
      if (!isRecord(payload)) return { status: "invalid", data: null, source };
      const result = upgrade(payload);
      if (!result.data) return { status: result.status, data: null, source, version: result.version };
      const data = validate(result.data);
      if (data === null || data === undefined) return { status: "invalid", data: null, source, version: result.version };
      return { status: source === key ? result.status : "migrated", data, source, version: result.version };
    } catch {
      return { status: "invalid", data: null, source };
    }
  }

  // The envelope owns `version`; a stale one in data (e.g. passed back from read) is dropped.
  function serialize(data) {
    const { version: _stale, ...rest } = data;
    return JSON.stringify({ version, ...rest });
  }

  return {
    key,
    version,
    legacyKeys: [...legacyKeys],
    /**
     * Never throws. status: "empty" | "ok" | "migrated" | "invalid" | "newer" | "unavailable".
     * `data` is the validated payload (including `version`) for "ok" and "migrated", else null.
     */
    // When nothing is usable, the first stored payload's failure is reported.
    read(storage) {
      let failure = null;
      for (const candidate of [key, ...legacyKeys]) {
        let raw;
        try {
          raw = storage.getItem(candidate);
        } catch {
          return { status: "unavailable", data: null, source: null };
        }
        if (raw === null || raw === undefined) continue;
        const result = decode(raw, candidate);
        // A newer schema is intact progress this build cannot read; stop rather than mask it.
        if (result.data || result.status === "newer") return result;
        failure ??= result;
      }
      return failure ?? { status: "empty", data: null, source: null };
    },
    serialize,
    // Returns true only when the bytes reached storage. Callers surface false to the player.
    write(storage, data) {
      try {
        if (!overwriteNewer) {
          // A read error leaves the stored version unknown, so it may be newer: fail (the outer
          // catch). A malformed old save must never block replacing it with valid progress.
          const raw = storage.getItem(key);
          let stored = null;
          try {
            stored = JSON.parse(raw ?? "null");
          } catch {}
          if (isRecord(stored) && Number.isInteger(stored.version) && stored.version > version) return false;
        }
        storage.setItem(key, serialize(data));
        return true;
      } catch {
        return false;
      }
    },
  };
}
