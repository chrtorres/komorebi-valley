// The ronin's whole outfit moves as cloth, in the same style as the scarf and the skirt:
//  - ribbons (ronin-scarf.js): scarf tails, the long hair from the crown knot, sash ends;
//  - kusazuri skirt panels: damped pendulums in warrior-motion.js (stepSkirt);
//  - kimono sleeves (here): each wide sleeve hangs from a shoulder pivot. One Verlet hem
//    particle swings under gravity and air drag, pulled back toward the sleeve's rest
//    shape by the cloth's stiffness, and limited to a cone so the forearm stays inside.
//    The pivot then turns so the sleeve hangs toward that hem.
// Raising an arm lets the sleeve droop toward the ground; a sprint trails it behind;
// a sharp swing or stop throws it forward and lets it settle.
import { createClothRibbons, HAIR, SASH, SCARF } from "./ronin-scarf.js";
import { HEAD_COVERING_RIBBONS } from "./head-covering.js";

const STEP = 1 / 120;

export const SLEEVE = Object.freeze({
  // Pivot to torn hem, model metres (v007 build: shoulder +.02 to hem -.35).
  length: .37,
  // Air drag on the hem (1/s) and the cloth's pull back to its rest shape (1/s²).
  drag: 1.4, stiffness: 30,
  // Widest swing from the arm's axis: the hem's 0.12 m opening clears the forearm.
  cone: .3,
});

/**
 * Advance one hanging hem. Pure on plain {x, y, z} objects (world metres), so it can be
 * tested without a renderer. `origin` is the pivot, `rest` the unit rest direction from
 * pivot to hem; `state` holds `p` (hem) and `q` (previous hem). Returns `state`.
 */
export function stepHem(state, { origin, rest, length, h }, tuning = SLEEVE) {
  const { p, q } = state;
  const tx = origin.x + rest.x * length, ty = origin.y + rest.y * length, tz = origin.z + rest.z * length;
  const drag = Math.exp(-tuning.drag * h), k = tuning.stiffness * h * h;
  const vx = (p.x - q.x) * drag, vy = (p.y - q.y) * drag, vz = (p.z - q.z) * drag;
  q.x = p.x; q.y = p.y; q.z = p.z;
  p.x += vx + k * (tx - p.x);
  p.y += vy + k * (ty - p.y) - 9.81 * h * h;
  p.z += vz + k * (tz - p.z);
  // Hold the sleeve's length and keep the hem within the cone about the arm.
  let dx = p.x - origin.x, dy = p.y - origin.y, dz = p.z - origin.z;
  let d = Math.hypot(dx, dy, dz) || 1e-9;
  dx /= d; dy /= d; dz /= d;
  const cos = Math.max(-1, Math.min(1, dx * rest.x + dy * rest.y + dz * rest.z));
  if (Math.acos(cos) > tuning.cone) {
    // Rotate the direction back to the cone's edge within the plane of rest and hem.
    let ox = dx - rest.x * cos, oy = dy - rest.y * cos, oz = dz - rest.z * cos;
    const o = Math.hypot(ox, oy, oz) || 1e-9;
    ox /= o; oy /= o; oz /= o;
    const c = Math.cos(tuning.cone), s = Math.sin(tuning.cone);
    dx = rest.x * c + ox * s; dy = rest.y * c + oy * s; dz = rest.z * c + oz * s;
  }
  p.x = origin.x + dx * length; p.y = origin.y + dy * length; p.z = origin.z + dz * length;
  return state;
}

export function createHangingCloth(T, player, names, tuning = SLEEVE) {
  const origin = new T.Vector3(), rest = new T.Vector3(), hem = new T.Vector3();
  const world = new T.Quaternion(), parent = new T.Quaternion(), swing = new T.Quaternion();
  const scale = new T.Vector3();
  const pieces = names.map((name) => ({ name, node: null, rest: new T.Quaternion(), state: null }));
  let accumulator = 0;

  function update(dt) {
    accumulator = Math.min(accumulator + Math.max(0, dt), .1);
    const steps = Math.floor(accumulator / STEP);
    accumulator -= steps * STEP;
    for (const piece of pieces) {
      const node = player.getObjectByName(piece.name);
      if (node !== piece.node) {
        piece.node = node ?? null;
        piece.state = null;
        if (node) piece.rest.copy(node.quaternion);
      }
      if (!node || !player.visible) { piece.state = null; continue; }
      // Pose the pivot at rest under the freshly animated arm, then hang the hem from it.
      node.quaternion.copy(piece.rest);
      node.updateMatrixWorld(true);
      node.getWorldPosition(origin);
      node.getWorldQuaternion(world);
      node.getWorldScale(scale);
      rest.set(0, -1, 0).applyQuaternion(world).normalize();
      const length = tuning.length * scale.y;
      if (!piece.state || piece.state.p.distanceTo(origin) > length * 4) {
        hem.copy(origin).addScaledVector(rest, length);
        piece.state = { p: hem.clone(), q: hem.clone() };
      }
      for (let i = 0; i < steps; i++) stepHem(piece.state, { origin, rest, length, h: STEP }, tuning);
      // World-space swing from rest to the hem, expressed in the pivot's parent frame.
      hem.subVectors(piece.state.p, origin).normalize();
      swing.setFromUnitVectors(rest, hem);
      node.parent.getWorldQuaternion(parent);
      node.quaternion.copy(parent).invert().multiply(swing).multiply(parent).multiply(piece.rest);
      node.updateMatrixWorld(true);
    }
  }

  return {
    update,
    /** Hem positions in world space, for tests. */
    hems() { return pieces.map((piece) => piece.state?.p.clone() ?? null); },
    /** Current swing angle of each piece from its rest pose, radians. */
    swings() { return pieces.map((piece) => piece.node ? piece.node.quaternion.angleTo(piece.rest) : 0); },
  };
}

const tieSpec = {
  ...HAIR, group: "RoninCrownTie", mesh: "RoninCrownTieEnd", anchor: "RoninCrownTieAnchor",
  material: "crimson", fallback: "#7d1212", crossed: false, segments: 9, clearance: .008,
  tails: [{length: .16, side: -.012, width: .012, tip: .012}, {length: .12, side: .012, width: .011, tip: .010}],
};
// New v010 runtime ribbons (documented in cloth-anchors.json for the integration package).
const V010_RIBBONS = [
  ...[0, 1, 2, 3, 4, 5].map(i => ({
    group: `RoninTatter${i}`, mesh: "RoninTatterStrip", anchor: `RoninTatterAnchor${i}`, material: "black robe",
    fallback: "#151515", across: "tangent", seat: false, segments: 8, drag: 2.6, dragGrowth: .1, wind: .8,
    taper: .55, clearance: .02,
    tails: [{length: [.42, .36, .5, .46, .38, .33][i], side: 0, width: .045, tip: .05}],
  })),
  { group: "RoninSageo", mesh: "RoninSageoCord", anchor: "RoninSageoAnchor", material: "indigo", fallback: "#1c2436",
    across: "tangent", seat: false, segments: 8, drag: 2.0, dragGrowth: .08, wind: .4, taper: .1, clearance: .012,
    tails: [{length: .34, side: 0, width: .011, tip: .02}, {length: .27, side: .012, width: .011, tip: .02}] },
  { group: "RoninHimo", mesh: "RoninHimoEnd", anchor: "RoninHimoAnchor", material: "ash robe", fallback: "#333",
    across: "right", seat: true, segments: 8, drag: 2.4, dragGrowth: .1, wind: .5, taper: .2, clearance: .015,
    tails: [{length: .24, side: -.015, width: .024, tip: .02}, {length: .19, side: .015, width: .024, tip: .02}] },
  { group: "RoninKasaCord", mesh: "RoninKasaCordEnd", anchor: "RoninKasaCordAnchor", material: "wrap", fallback: "#998",
    across: "right", seat: false, segments: 8, drag: 2.0, dragGrowth: .08, wind: .5, taper: .1, clearance: .01,
    tails: [{length: .2, side: -.006, width: .006, tip: .01}, {length: .16, side: .006, width: .006, tip: .01}] },
];
const SLEEVE_V010 = { length: .52, drag: 1.4, stiffness: 24, cone: .32 };
const SODE_V010 = { length: .2, drag: 2.4, stiffness: 42, cone: .22 };

// The authored hair and knot ends are skinned. Aim each three-link chain along
// its world-space Verlet strand after the head has received its final pose.
function swayChains(T, player, kind, ribbons, segments, count) {
  const up = new T.Vector3(0, 1, 0), restAxis = new T.Vector3(), direction = new T.Vector3();
  const inverse = new T.Matrix4();
  const rows = Array.from({length: count}, (_, row) => Array.from({length: 3}, (_, i) => {
    const bone = player.getObjectByName(`${kind}_${row + 1}_${i + 1}`);
    return {bone, rest: bone.quaternion.clone()};
  }));
  return () => {
    if (!ribbons.group.visible) return;
    rows.forEach((chain, row) => chain.forEach(({bone, rest}, i) => {
      const first = i * segments / 3;
      inverse.copy(bone.parent.matrixWorld).invert();
      bone.position.copy(ribbons.particle(row, first)).applyMatrix4(inverse);
      direction.copy(ribbons.particle(row, first + segments / 3)).applyMatrix4(inverse).sub(bone.position).normalize();
      bone.quaternion.setFromUnitVectors(restAxis.copy(up).applyQuaternion(rest), direction).multiply(rest);
      bone.updateMatrixWorld(true);
    }));
  };
}

function skirtHems(T, player) {
  const box = new T.Box3(), inverse = new T.Matrix4(), transform = new T.Matrix4();
  const panels = [];
  for (let i = 0; i < 8; i++) {
    const panel = player.getObjectByName("Kusazuri" + i);
    inverse.copy(panel.matrixWorld).invert();
    box.makeEmpty();
    panel.traverse(child => {
      if (!child.isMesh) return;
      const vertices = child.geometry.attributes.position;
      transform.multiplyMatrices(inverse, child.matrixWorld);
      const p = new T.Vector3();
      for (let v = 0; v < vertices.count; v++) box.expandByPoint(p.fromBufferAttribute(vertices, v).applyMatrix4(transform));
    });
    if (!box.isEmpty()) panels.push({panel, box: box.clone(), bearing: i * Math.PI / 4});
  }
  let phase = 0;
  return (dt, speed) => {
    phase += dt * (speed > 2 ? 2.6 : 1.9) * Math.PI * 2 * Math.min(1, speed / 1.2);
    for (const {panel, box, bearing} of panels) {
      const drag = -.055 * speed * Math.cos(bearing) + .035 * Math.min(1, speed / 3) * Math.sin(phase + bearing);
      panel.rotation.x -= Math.max(drag, drag * .25);
      const pose = panel.rotation.x;
      // The lowest world Y of a transformed box is attained at a corner.
      const heightAt = lift => {
        panel.rotation.x = pose - lift;
        panel.updateWorldMatrix(false, false);
        const m = panel.matrixWorld.elements;
        return m[13] + m[1] * (m[1] < 0 ? box.max.x : box.min.x) +
          m[5] * (m[5] < 0 ? box.max.y : box.min.y) + m[9] * (m[9] < 0 ? box.max.z : box.min.z);
      };
      const floor = player.position.y + .01;
      if (heightAt(0) < floor) {
        let low = 0, high = 1.2;
        for (let step = 0; step < 8; step++) {
          const mid = (low + high) / 2;
          if (heightAt(mid) < floor) low = mid;
          else high = mid;
        }
        heightAt(high);
      }
      panel.updateMatrixWorld(true);
    }
  };
}

export function createRoninCloth(T, scene, player) {
  const skinned = !!player.getObjectByName("RoninRig");
  const ribbon = spec => createClothRibbons(T, scene, player, {...spec, v010: skinned});
  const scarf = ribbon(SCARF), hair = ribbon(HAIR), sash = ribbon(SASH);
  const sleeves = createHangingCloth(T, player, ["RoninSleeveLeft", "RoninSleeveRight"], skinned ? SLEEVE_V010 : SLEEVE);
  const ribbons = [scarf, hair, sash];
  let sode, updateSkirt, updateHair, updateTie, coverings = [];
  if (skinned) {
    player.updateWorldMatrix(true, true);
    const tie = ribbon(tieSpec);
    ribbons.push(tie, ...V010_RIBBONS.map(ribbon));
    // Head coverings (bandana knot tails, long locks) when their asset is mounted.
    coverings = HEAD_COVERING_RIBBONS.filter((spec) => player.getObjectByName(spec.anchor)).map(ribbon);
    ribbons.push(...coverings);
    sode = createHangingCloth(T, player, ["RightSode"], SODE_V010);
    updateSkirt = skirtHems(T, player);
    updateHair = swayChains(T, player, "hair", hair, HAIR.segments, 3);
    updateTie = swayChains(T, player, "tie", tie, tieSpec.segments, 2);
  }
  return {
    scarf, hair, sash, sleeves,
    // Head-covering ribbons in HEAD_COVERING_RIBBONS order (only those whose anchor is mounted).
    get coverings() { return coverings; },
    update(dt, speed = 0) {
      player.updateMatrixWorld(true);
      updateSkirt?.(dt, speed);
      sleeves.update(dt);
      sode?.update(dt);
      for (const r of ribbons) r.update(dt, true);
      updateHair?.();
      updateTie?.();
    },
  };
}
