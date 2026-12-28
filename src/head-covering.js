// Head covering toggle (package H1): the ronin wears no head covering, a bandana, long hair or the kasa,
// switched from the keyboard (B), the Xbox controller (D-pad down) or the footer button.
//
// The bandana and long hair are authored for this character in
// creations/komorebi-valley/version-012 (src/assets/head-coverings.glb). Their nodes are in the
// `head` bone's frame and are parented at identity to WarriorHead, the control node that drives
// the skinned head, so they cannot drift from it. Their free ends (the bandana's knot tails and
// the long locks) are world-space ribbons in the shared cloth engine (src/ronin-scarf.js).
//
// The choice is saved in its own versioned key. Old saves have no such key and read as the
// default, no head covering.
//
// The kasa inside warrior.glb rested its small inner ring on top of the skull, 8 cm forward of the
// head, so it looked detached although it never moved from the head bone. mountHeadCoverings puts
// the version-012 hat in its place: a headband on the hair, a cone over the crown knot, chin cords.
import { defineSave } from "./save-envelope.js";

export const HEAD_COVERINGS = Object.freeze(["none", "bandana", "long-hair", "kasa"]);
export const DEFAULT_HEAD_COVERING = "none";
export const HEAD_COVERING_LABELS = Object.freeze({ none: "none", bandana: "bandana", "long-hair": "long hair", kasa: "kasa" });
export const HEAD_COVERING_KEY = "KeyB";
// Standard-mapping D-pad down; up, left and right pick combat stances.
export const HEAD_COVERING_BUTTON = 13;
// Character node shown for each option.
export const HEAD_COVERING_NODES = Object.freeze({ bandana: "HeadBandana", "long-hair": "HeadLongHair", kasa: "RoninKasa" });

export const HEAD_COVERING_SAVE = defineSave({
  key: "komorebi.head-covering.v1",
  version: 1,
  validate: (data) => (HEAD_COVERINGS.includes(data.covering) ? { covering: data.covering } : null),
});

/** The saved option, or the default for a new, old, unreadable or unknown save. */
export function readHeadCovering(storage) {
  return HEAD_COVERING_SAVE.read(storage).data?.covering ?? DEFAULT_HEAD_COVERING;
}
export function writeHeadCovering(storage, covering) {
  return HEAD_COVERING_SAVE.write(storage, { covering });
}
export function nextHeadCovering(current) {
  const i = HEAD_COVERINGS.indexOf(current);
  return HEAD_COVERINGS[(i + 1) % HEAD_COVERINGS.length];
}

/** Parent the authored coverings to the head control at identity (they are built in its frame). */
export function mountHeadCoverings(character, coverings) {
  const head = character.getObjectByName("WarriorHead");
  if (!head) return [];
  const mounted = [];
  for (const name of new Set(Object.values(HEAD_COVERING_NODES))) {
    if (character.getObjectByName(name)) continue;
    const node = coverings.getObjectByName(name);
    if (!node) continue;
    node.removeFromParent();
    node.position.set(0, 0, 0);
    node.quaternion.identity();
    node.scale.set(1, 1, 1);
    node.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
    });
    head.add(node);
    mounted.push(node);
  }
  const kasa = fitKasa(character, coverings);
  if (kasa) mounted.push(kasa);
  return mounted;
}

// Replace the shell under RoninKasa (which keeps its name, its place in the rig and its cord anchor)
// with the fitted hat, wearing the character's own straw and cloth materials.
function fitKasa(character, coverings) {
  const kasa = character.getObjectByName("RoninKasa"), fitted = coverings.getObjectByName("HeadKasa");
  if (!kasa || !fitted) return null;
  const old = [], materials = new Map();
  kasa.traverse((o) => {
    if (!o.isMesh) return;
    old.push(o);
    for (const m of [o.material].flat()) materials.set(m.name, m);
  });
  kasa.position.set(0, 0, 0);
  kasa.quaternion.identity();
  const cord = kasa.getObjectByName("RoninKasaCordAnchor"), chin = fitted.getObjectByName("HeadKasaCordAnchor");
  if (cord && chin) {
    kasa.add(cord);
    cord.position.copy(chin.position);
  }
  for (const mesh of old) {
    mesh.removeFromParent();
    mesh.geometry.dispose();
  }
  fitted.traverse((o) => {
    if (!o.isMesh) return;
    const own = materials.get(o.material.name);
    if (own) {
      o.material = own.clone();
      o.material.vertexColors = false; // the fitted hat carries no baked colour
    }
    o.castShadow = true;
    o.receiveShadow = true;
  });
  fitted.removeFromParent();
  kasa.add(fitted);
  return kasa;
}

/** Show exactly the chosen option's node; hide the others. */
export function applyHeadCovering(character, option) {
  for (const [key, name] of Object.entries(HEAD_COVERING_NODES)) {
    const node = character.getObjectByName(name);
    if (node) node.visible = key === option;
  }
}

/**
 * Edge-triggered toggle input. `poll({ pad, menuOpen })` returns true on a fresh D-pad-down press;
 * `key(event)` returns true on a fresh B press. Both ignore input while a menu is open.
 */
export function createHeadCoveringInput() {
  let padHeld = false;
  return {
    key(event, menuOpen = false) {
      return event.code === HEAD_COVERING_KEY && !event.repeat && !menuOpen &&
        !event.ctrlKey && !event.metaKey && !event.altKey && !event.target?.matches?.("input, textarea");
    },
    poll({ pad, menuOpen = false }) {
      const down = !!pad?.buttons?.[HEAD_COVERING_BUTTON]?.pressed;
      const fresh = down && !padHeld;
      padHeld = down;
      return fresh && !menuOpen;
    },
  };
}

// Free ends in the shared ribbon engine. `head: true` collides them with the measured head
// shell (HEAD_SHELL in ronin-scarf.js) as well as the body silhouette.
export const BANDANA_TAILS = Object.freeze({
  group: "HeadBandanaTails", mesh: "HeadBandanaTail", anchor: "HeadBandanaTailAnchor",
  material: "bandana", fallback: "#26324f", across: "tangent", seat: false, head: true,
  segments: 8, drag: 2.6, dragGrowth: .1, wind: .7, taper: .35, clearance: .012,
  tails: [{ length: .21, side: -.014, width: .042, tip: .03 }, { length: .17, side: .014, width: .038, tip: .028 }],
});
const lock = (anchor, tails) => Object.freeze({
  group: `HeadLongHairLocks${anchor}`, mesh: "HeadLongHairLock", anchor: `HeadLongHairAnchor${anchor}`,
  material: "long hair", fallback: "#1a1410", across: "tangent", seat: false, crossed: true, head: true,
  segments: 10, drag: 2.1, dragGrowth: .08, wind: .55, taper: .5, clearance: .014, stiffness: 12, rake: .22,
  tails,
});
export const LONG_HAIR_LOCKS = Object.freeze([
  lock("L", [{ length: .34, side: -.018, width: .062, tip: .05 }, { length: .3, side: .018, width: .055, tip: .05 }]),
  lock("C", [{ length: .46, side: -.034, width: .072, tip: .06 }, { length: .5, side: 0, width: .08, tip: .06 },
    { length: .44, side: .034, width: .072, tip: .06 }]),
  lock("R", [{ length: .34, side: -.018, width: .062, tip: .05 }, { length: .3, side: .018, width: .055, tip: .05 }]),
]);
export const HEAD_COVERING_RIBBONS = Object.freeze([BANDANA_TAILS, ...LONG_HAIR_LOCKS]);
