import { defineSave } from "./save-envelope.js";

export const SAVE_KEY = "komorebi.journey.v1";
// Schema 1 is the original journey save; any other version falls back, then is overwritten.
export const JOURNEY_SAVE = defineSave({
  key: SAVE_KEY,
  version: 1,
  overwriteNewer: true,
  validate(data) {
    if (
      !Array.isArray(data.position) ||
      data.position.length !== 3 ||
      !data.position.every(Number.isFinite) ||
      Math.abs(data.position[0]) > 70 ||
      Math.abs(data.position[2]) > 70 ||
      Math.abs(data.position[1]) > 100
    )
      return null;
    return {
      position: data.position,
      lit: [
        ...new Set(
          (Array.isArray(data.lit) ? data.lit : []).filter(
            (i) => Number.isInteger(i) && i >= 0 && i < 7,
          ),
        ),
      ],
      yaw: Number.isFinite(data.yaw) ? data.yaw % (Math.PI * 2) : 0,
      ...(Number.isFinite(data.pitch) ? { pitch: data.pitch } : {}),
    };
  },
});
export function readJourney(storage, fallback) {
  return JOURNEY_SAVE.read(storage).data ?? fallback;
}

// Browser storage may be disabled or full. Callers surface failure and keep playing.
export function writeJourney(storage, state) {
  return JOURNEY_SAVE.write(storage, state);
}
export function deadzone(value) {
  if (!Number.isFinite(value) || Math.abs(value) < 0.16) return 0;
  return (Math.max(-1, Math.min(1, value)) - Math.sign(value) * 0.16) / 0.84;
}
const isStandardPad = (p) => p?.mapping === "standard" && p.connected !== false;
function findGamepad(navigatorObject) {
  try {
    return Array.from(navigatorObject.getGamepads?.() || []).find(isStandardPad);
  } catch {
    return undefined;
  }
}
// While a menu owns the controller (the journal), gameplay code sees a connected pad with every
// button released and sticks centred, so no press reaches the character or combat. Menus read
// the real pad through physicalGamepad().
let padCaptured = false;
export function capturePad(on) {
  padCaptured = !!on;
}
export function physicalGamepad(navigatorObject) {
  return findGamepad(navigatorObject);
}
export function connectedGamepad(navigatorObject) {
  const pad = findGamepad(navigatorObject);
  if (!pad || !padCaptured) return pad;
  return {
    id: pad.id, index: pad.index, mapping: pad.mapping, connected: true, timestamp: pad.timestamp,
    axes: Array.from(pad.axes, () => 0),
    buttons: Array.from(pad.buttons, () => ({ pressed: false, touched: false, value: 0 })),
  };
}
export function frameDelta(now, previous) {
  if (!Number.isFinite(now) || !Number.isFinite(previous)) return 0;
  // The first RAF timestamp can predate initialization work within that frame.
  return Math.max(0, Math.min((now-previous)/1000, .05));
}
