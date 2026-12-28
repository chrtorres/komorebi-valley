// Input routes that make the real combat core perform each attack in MOVES, one 120 Hz tick at a
// time through a caller-supplied `step(input, position)` (which calls core.update). Shared by the
// combat presentation unit test and the seeded differential.
import { MOVES, COMBAT_STEP } from "../src/combat-core.js";

export const H = COMBAT_STEP;
const L = "light", Hv = "heavy";
// stance (null = blade) and the press string that ends on the attack.
const CHAINS = {
  light1: [null, [L]], light2: [null, [L, L]], light3: [null, [L, L, L]], heavy: [null, [Hv]],
  launcher: [null, [L, L, Hv]], finisher: [null, [L, Hv]], crusher: [null, [Hv, Hv]],
  wind1: ["wind", [L]], wind2: ["wind", [L, L]], wind3: ["wind", [L, L, L]],
  windFlurry: ["wind", [L, L, L, L]], windPierce: ["wind", [Hv]], windRise: ["wind", [L, Hv]],
  stone1: ["mountain", [L]], stone2: ["mountain", [L, L]], cleave: ["mountain", [Hv]],
  quake: ["mountain", [Hv, Hv]], breaker: ["mountain", [L, Hv]],
};
export const ROUTED = Object.freeze([...Object.keys(CHAINS), "charged", "airLight", "execution", "plunge", "sprintThrust", "slideStrike", "wallKickStrike"]);
// Core options a route needs (posture only for the execution, so other strings never stagger).
export const routeOptions = (name) => ({ stances: true, traversal: true, posture: name === "execution" });

function chain(kinds, step, pos) {
  let s = step({ [kinds[0]]: true }, pos);
  for (let i = 1; i < kinds.length; i++) {
    for (let n = 0; n < 240; n++) {
      const spec = MOVES[s.player.action];
      if (spec && s.player.timer >= spec.startup + spec.active + spec.recovery - 0.2) break;
      s = step({}, pos);
    }
    s = step({ [kinds[i]]: true }, pos);
    // Wait for the buffered press to start its attack before the next press.
    for (let n = 0; n < 240 && !s.events.some((e) => e.type === "attack"); n++) s = step({}, pos);
  }
  return s;
}
function playOut(step, pos) {
  let s;
  for (let n = 0; n < 360; n++) {
    s = step({}, pos);
    if (n > 2 && s.player.action === "idle") break;
  }
  return s;
}

/**
 * Performs `name`. pos: the player's position {x,y,z,facing}; options.executionPos: where the
 * player stands for the execution press (the posture break always happens at pos). The core
 * must have the enemy to break in front of pos for the execution route.
 */
export function performRoute(name, core, step, pos, { executionPos = pos } = {}) {
  const grounded = { ...pos, grounded: true };
  if (CHAINS[name]) {
    const [stance, kinds] = CHAINS[name];
    step({ stance: stance ?? "blade" }, grounded);
    chain(kinds, step, grounded);
    return playOut(step, grounded);
  }
  switch (name) {
    case "charged": {
      step({ stance: "blade" }, grounded);
      step({ heavy: true, heavyHeld: true }, grounded);
      for (let n = 0; n < Math.round(0.7 / H); n++) step({ heavyHeld: true }, grounded);
      step({ heavyRelease: true }, grounded);
      return playOut(step, grounded);
    }
    case "airLight": {
      const air = { ...pos, grounded: false };
      step({ light: true }, air);
      return playOut(step, air);
    }
    case "plunge": {
      const high = { ...pos, y: pos.y + 4, grounded: false };
      step({ heavy: true }, high);
      for (let n = 0; n < 12; n++) step({}, high);
      return playOut(step, grounded);
    }
    case "sprintThrust": {
      const sprint = { ...grounded, sprinting: true };
      step({ light: true }, sprint);
      return playOut(step, sprint);
    }
    case "slideStrike":
      core.slideStrike();
      return playOut(step, grounded);
    case "wallKickStrike": {
      const air = { ...pos, y: pos.y + 1, grounded: false };
      core.wallKickStrike();
      return playOut(step, air);
    }
    case "execution": {
      // Mountain strings fill posture to a stagger (stone1, stone2 then stone1, breaker).
      step({ stance: "mountain" }, grounded);
      chain([L, L], step, grounded);
      playOut(step, grounded);
      chain([L, Hv], step, grounded);
      playOut(step, grounded);
      const at = { ...executionPos, grounded: true };
      step({ light: true }, at);
      return playOut(step, at);
    }
    default:
      throw Error(`no route for ${name}`);
  }
}
