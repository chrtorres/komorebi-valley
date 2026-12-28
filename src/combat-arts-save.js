// Combat-arts progression, saved beside the original duel save. komorebi.combat.v1 keeps
// only the ids its original reader accepts (the wardens and the Hollow General), so a build
// that predates the patrol still loads it; patrol defeats and the chosen stance live here.
import { defineSave } from "./save-envelope.js";
import { STANCES } from "./combat-core.js";

export const COMBAT_ARTS_SAVE = defineSave({
  key: "komorebi.combat-arts.v1",
  version: 1,
  validate(data) {
    const ids = data.defeatedIds;
    if (!Array.isArray(ids) || ids.length > 64 || ids.some((id) => typeof id !== "string" || !id))
      return null;
    return {
      version: 1,
      stance: Object.hasOwn(STANCES, data.stance ?? "") ? data.stance : "blade",
      defeatedIds: [...new Set(ids)].sort(),
    };
  },
});
