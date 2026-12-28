/** Which world a page load opens in: the Celestial Storm (main game) or the Veiled Pass (tutorial).
 * `?start=` wins; automation keeps its Veiled Pass contracts; a saved campaign keeps its own mode. */
export function resolveStartMode({ params, webdriver = false, stormSave = null }) {
  const requested = params?.get?.("start");
  if (requested === "storm" || requested === "pass") return requested;
  // ?start=player lets automation exercise the real player rule.
  if (webdriver && requested !== "player") return "pass";
  if (stormSave == null) return "storm";
  try {
    return JSON.parse(stormSave)?.active === true ? "storm" : "pass";
  } catch {
    return "storm";
  }
}
