// Fast-travel shrine built from the shrine kit: a small torii (front faces +z, walked through
// along z) with a Kasuga stone lantern either side. The same layout gives the placements, the
// camera volumes and the body solids, so what you see is what blocks the camera and the body.
import { placeTorii } from "../shrine-kit.js";

const SPAN = 2.4, HEIGHT = 2.9;

export function placeTravelShrine(placer, shrine, height) {
  const y = height(shrine.x, shrine.z);
  placeTorii(placer, shrine.x, y, shrine.z, SPAN, HEIGHT, { thick: .55 });
  for (const s of [-1, 1])
    placer.place("Toro", [shrine.x + s * 2.3, height(shrine.x + s * 2.3, shrine.z + 1.1), shrine.z + 1.1], { rotationY: s * .4, scale: [.8, .8, .8] });
}

/** Camera boxes ({min, max}) and parkour solids for a travel shrine. */
export function travelShrineCollision(shrine, height) {
  const boxes = [], solids = [];
  for (const s of [-1, 1]) {
    const px = shrine.x + s * SPAN / 2, py = height(px, shrine.z);
    boxes.push({ min: { x: px - .2, y: py, z: shrine.z - .2 }, max: { x: px + .2, y: py + HEIGHT, z: shrine.z + .2 } });
    solids.push({ kind: "cyl", cx: px, cz: shrine.z, r: .2, y0: py, top: py + HEIGHT, standable: false, name: `${shrine.id} pillar` });
    const lx = shrine.x + s * 2.3, lz = shrine.z + 1.1, ly = height(lx, lz);
    solids.push({ kind: "cyl", cx: lx, cz: lz, r: .34, y0: ly, top: ly + 1.94, name: `${shrine.id} lantern` });
  }
  const beamY = height(shrine.x, shrine.z) + HEIGHT * .8;
  boxes.push({ min: { x: shrine.x - SPAN / 2 - 1, y: beamY - .1, z: shrine.z - .25 }, max: { x: shrine.x + SPAN / 2 + 1, y: beamY + .9, z: shrine.z + .25 } });
  return { boxes, solids };
}
