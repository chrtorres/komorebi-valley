// The ronin's free-hanging cloth and hair: ribbons simulated in world space so they trail
// behind a run, lift in a leap and settle against the body when standing. Three sets share
// one engine: the crimson scarf tails at the collar, the long hair falling from the crown
// knot, and the sash ends at the right hip.
//
// Verlet particles under gravity and air drag (still air plus a light valley breeze),
// with segment-length constraints and a body collider the cloth cannot pass through.
// Units: metres, seconds. Each set hangs from a named GLB anchor node.
//
// The collider is the ronin's measured silhouette, not a fixed cylinder: per height, an
// ellipse whose half-width and back/front depths come from the v007 mesh (kimono, skirt,
// legs, head and hair, in model units). It rides the animated chest and pelvis bones, so
// it follows the running lean, the bank into turns, crouches and the authored 1.8 m scale.

const STEP = 1 / 120;
// Measured body ellipses in model metres [height, back, width, front].
const PROFILE = [
  [.05, .065, .15, .27], [.40, .082, .17, .25], [.45, .12, .20, .22], [.55, .16, .22, .22],
  [.80, .17, .21, .20], [.90, .15, .32, .17], [1.05, .12, .34, .14], [1.15, .12, .30, .14],
  [1.30, .13, .30, .14], [1.35, .13, .26, .13], [1.40, .115, .13, .11], [1.47, .145, .11, .11],
  [1.52, .15, .123, .11], [1.58, .145, .12, .10], [1.63, .135, .10, .08], [1.67, .10, .07, .07],
];
export const PROFILE_010 = [
  // v010: re-measured from the v010 GLB with measure_body_profile.py (arms kept; kasa, swords,
  // sleeves, sode and the eight swinging panels excluded). The hakama makes 0.45-0.9 m wide.
  [.05, .095, .152, .155], [.10, .073, .166, .058], [.15, .052, .149, .045], [.20, .061, .156, .048],
  [.25, .077, .167, .059], [.30, .082, .168, .059], [.35, .083, .17, .063], [.40, .101, .19, .082],
  [.45, .157, .255, .158], [.50, .191, .287, .20], [.55, .204, .30, .214], [.60, .205, .311, .218],
  [.65, .206, .318, .221], [.70, .205, .314, .22], [.75, .197, .304, .214], [.80, .188, .304, .207],
  [.85, .176, .302, .197], [.90, .163, .301, .189], [.95, .151, .30, .179], [1.00, .139, .297, .176],
  [1.05, .129, .296, .174], [1.10, .129, .272, .165], [1.15, .11, .267, .177], [1.20, .115, .266, .18],
  [1.25, .119, .264, .174], [1.30, .117, .267, .158], [1.35, .107, .259, .138], [1.40, .107, .218, .131],
  [1.45, .107, .119, .149], [1.50, .075, .093, .154], [1.55, .075, .098, .153], [1.60, .075, .085, .147],
  [1.65, .064, .079, .127],
];
// Ribbon half-thickness plus the sideways reach of its edges over the curved back.
const CLEARANCE = .03;
// Rest heights of the bone pivots in model space.
export const CHEST_PIVOT = 1.055, PELVIS_PIVOT = .91;

/** Body ellipse at a model-space height, or null above or below the clothed body. */
export function bodyProfile(y, clearance = CLEARANCE, profile = PROFILE) {
  if (y < profile[0][0] || y > profile.at(-1)[0]) return null;
  let i = 1;
  while (profile[i][0] < y) i++;
  const a = profile[i - 1], b = profile[i], t = (y - a[0]) / (b[0] - a[0]);
  const at = (k) => a[k] + (b[k] - a[k]) * t + clearance;
  return { back: at(1), side: at(2), front: at(3) };
}

/**
 * Push a model-space point (x, z at height y) out of the body ellipse. `fromX/fromZ`, the
 * point's previous position, picks the exit side so fast cloth cannot tunnel through the
 * torso and pop out of the chest. `clearance` is the ribbon's half-thickness (hair lies
 * closer than silk). Returns true when the point was moved.
 */
export function pushOutOfBody(local, fromX, fromZ, clearance = CLEARANCE, profile = PROFILE) {
  const e = bodyProfile(local.y, clearance, profile);
  if (!e) return false;
  const depth = (z) => (z < 0 ? e.back : e.front);
  const inside = (x, z) => (x / e.side) ** 2 + (z / depth(z)) ** 2;
  if (inside(local.x, local.z) >= 1) return false;
  // Exit along the previous position's bearing when it was outside, else radially.
  const useFrom = fromX !== undefined && inside(fromX, fromZ) >= 1;
  let dx = useFrom ? fromX : local.x, dz = useFrom ? fromZ : local.z;
  if (Math.hypot(dx, dz) < 1e-6) { dx = 0; dz = -1; }
  const k = 1 / Math.sqrt(inside(dx, dz));
  local.x = dx * k;
  local.z = dz * k;
  return true;
}

// Underside of the straw kasa in the head frame (three.js axes, model metres): the cone
// from the v007 build less its woven wall. Beyond the brim the ceiling stays at brim
// height, so hair thrown forward by a stop swings under the hat, never up over it.
// v010 kasa: wider (0.37 m brim radius) and flatter coiled cone; underside in the head frame.
const KASA_BRIM = .37, KASA_REACH = 1.2;
export function kasaUnderside(r) {
  if (r > KASA_REACH) return null;
  const at = Math.min(r, KASA_BRIM);
  return .341 - .52 * at + .16 * at * at - .012;
}

// The fitted kasa (version-012, PARAMS kasa_* and export-report.json kasa.apex_m), head frame: a cone
// on an axis through (0, 0, axisZ), front raised by `tilt`; underside h = apex - wall - slope r + curve r².
export const KASA_FIT = Object.freeze({
  axisZ: .036, tilt: 5 * Math.PI / 180, apex: .3478, wall: .007, slope: .6, curve: .16, rim: .37,
});

/** Height of a head-frame point above the fitted straw's underside, or null outside the brim's reach. */
export function aboveKasa(local, fit = KASA_FIT) {
  const c = Math.cos(fit.tilt), s = Math.sin(fit.tilt), z = local.z - fit.axisZ;
  const r = Math.hypot(local.x, local.y * s + z * c);
  if (r > KASA_REACH) return null;
  const at = Math.min(r, fit.rim);
  return local.y * c - z * s - (fit.apex - fit.wall - fit.slope * at + fit.curve * at * at);
}

/** Lower a head-frame point to `gap` below the straw, along the hat's axis. True when it moved. */
export function pushUnderKasa(local, gap = .005, fit = KASA_FIT) {
  const above = aboveKasa(local, fit);
  if (above === null || above <= -gap) return false;
  local.y -= (above + gap) * Math.cos(fit.tilt);
  local.z += (above + gap) * Math.sin(fit.tilt);
  return true;
}

// Measured head for ribbons that hang from the head (package H1 head coverings): the largest
// radius of the skull, face, mask and hair shell from a centre in the WarriorHead frame (model
// metres), per 30° of azimuth (0 = face, 90 = +X) and 15° of elevation from -30° to +90°: the
// cranium; below it the neck, collar and back are the body silhouette's (PROFILE_010).
// Source: creations/komorebi-valley/version-012/inputs/head-fit.json, each coarse cell the
// maximum of the fine cells it spans; the crown knot is left out (the crown row is the skull).
export const HEAD_SHELL = Object.freeze({
  centre: Object.freeze([0, .09, .036]), el0: -30, elStep: 15, azStep: 30,
  radius: Object.freeze([
    [.154, .141, .129, .092, .090, .093, .096, .092, .087, .091, .118, .142],
    [.137, .128, .122, .098, .092, .098, .101, .097, .090, .098, .114, .129],
    [.131, .117, .115, .099, .095, .104, .105, .103, .094, .098, .111, .116],
    [.118, .115, .102, .097, .098, .115, .118, .116, .098, .092, .099, .116],
    [.119, .123, .110, .099, .112, .121, .124, .121, .111, .100, .109, .120],
    [.133, .129, .124, .112, .124, .128, .129, .127, .122, .112, .122, .131],
    [.134, .131, .128, .125, .126, .130, .130, .130, .127, .125, .127, .132],
    [.132, .132, .130, .128, .128, .128, .128, .127, .127, .128, .131, .132],
    [.135, .135, .135, .135, .135, .135, .135, .135, .135, .135, .135, .135],
  ].map(Object.freeze)),
});

/** Head radius (model metres) along a direction from HEAD_SHELL.centre, or null below the cranium. */
export function headShellRadius(azimuth, elevation, shell = HEAD_SHELL) {
  const fi = (elevation - shell.el0) / shell.elStep;
  if (fi < 0) return null;
  const rows = shell.radius, cols = rows[0].length;
  const i0 = Math.min(rows.length - 1, Math.floor(fi)), i1 = Math.min(rows.length - 1, i0 + 1);
  const ti = Math.min(1, fi - i0);
  const fj = (((azimuth % 360) + 360) % 360) / shell.azStep;
  const j0 = Math.floor(fj) % cols, j1 = (j0 + 1) % cols, tj = fj - Math.floor(fj);
  const a = rows[i0][j0] + (rows[i0][j1] - rows[i0][j0]) * tj;
  const b = rows[i1][j0] + (rows[i1][j1] - rows[i1][j0]) * tj;
  return a + (b - a) * ti;
}

/** Push a WarriorHead-frame point out of the measured head. Returns true when it moved. */
export function pushOutOfHead(local, clearance = CLEARANCE, shell = HEAD_SHELL) {
  const [cx, cy, cz] = shell.centre;
  const dx = local.x - cx, dy = local.y - cy, dz = local.z - cz;
  const r = Math.hypot(dx, dy, dz);
  if (r < 1e-6) return false;
  const R = headShellRadius(Math.atan2(dx, dz) * 180 / Math.PI, Math.asin(dy / r) * 180 / Math.PI, shell);
  if (R === null || r >= R + clearance) return false;
  const k = (R + clearance) / r;
  local.x = cx + dx * k; local.y = cy + dy * k; local.z = cz + dz * k;
  return true;
}

/**
 * Hair and cloth hanging from the head lie on the back: a point inside the body leaves it
 * straight backward. (Leaving radially, as sashes do, splays the locks out over the shoulders.)
 */
export function drapeOnBack(local, clearance = CLEARANCE, profile = PROFILE_010) {
  const e = bodyProfile(local.y, clearance, profile);
  if (!e) return false;
  const depth = local.z < 0 ? e.back : e.front;
  if ((local.x / e.side) ** 2 + (local.z / depth) ** 2 >= 1) return false;
  local.z = -e.back * Math.sqrt(Math.max(0, 1 - (local.x / e.side) ** 2));
  return true;
}

export const SCARF = Object.freeze({
  group: "RoninScarfTails", mesh: "RoninScarfTail", anchor: "RoninScarfAnchor",
  material: "crimson", fallback: "#7d1212", across: "right", seat: true,
  segments: 14, folds: .020, drag: 3.6, dragGrowth: .12, wind: 1, taper: .45,
  tails: [
    { length: 1.12, side: -.056, width: .169, tip: .15 },
    { length: .86, side: .057, width: .134, tip: .128 },
  ],
});

// Hair is heavier for its area than silk, so it falls faster and trails less, and the
// tie at the knot gives the tail some spring back toward hanging down the back
// (`stiffness`, 1/s², toward a line tipped `rake` rad behind vertical). Each lock is drawn
// as two crossed ribbons so it keeps its volume from any camera angle.
export const HAIR = Object.freeze({
  group: "RoninHairTail", mesh: "RoninHairLock", anchor: "RoninHairAnchor",
  material: "hair", fallback: "#120e0b", across: "right", seat: false, crossed: true, clearance: .016,
  segments: 12, drag: 2.1, dragGrowth: .08, wind: .55, taper: .55, kasa: true,
  stiffness: 16, rake: .3,
  tails: [
    { length: .64, side: 0, width: .1, tip: .08 },
    { length: .57, side: -.026, width: .078, tip: .07 },
    { length: .5, side: .028, width: .07, tip: .06 },
  ],
});

// The obi's knotted ends hang at the right rear hip and lie flat along the body's curve.
export const SASH = Object.freeze({
  group: "RoninSashTails", mesh: "RoninSashEnd", anchor: "RoninSashAnchor",
  material: "crimson", fallback: "#7d1212", across: "tangent", seat: true,
  segments: 10, drag: 3.2, dragGrowth: .1, wind: .7, taper: .3,
  tails: [
    { length: .56, side: -.018, width: .07, tip: .06 },
    { length: .46, side: .02, width: .062, tip: .05 },
  ],
});

export function createClothRibbons(T, scene, player, spec) {
  const SEGMENTS = spec.segments;
  const group = new T.Group();
  group.name = spec.group;
  scene.add(group);
  const fallback = new T.MeshStandardMaterial({ color: spec.fallback, roughness: .86, side: T.DoubleSide });
  let material = fallback, anchor = null, wasVisible = false, accumulator = 0, time = 0;
  const anchorWorld = new T.Vector3(), right = new T.Vector3(), lastAnchor = new T.Vector3();
  const tmp = new T.Vector3(), dir = new T.Vector3(), side = new T.Vector3(), body = new T.Vector3();
  const local = new T.Vector3(), from = new T.Vector3(), normal = new T.Vector3(), hang = new T.Vector3();
  const frames = [
    { name: "WarriorChest", pivot: CHEST_PIVOT, node: null, inverse: new T.Matrix4() },
    { name: "WarriorPelvis", pivot: PELVIS_PIVOT, node: null, inverse: new T.Matrix4() },
  ];
  let kasaWorn = false;
  const headFrame = { node: null, inverse: new T.Matrix4() };
  const profile = spec.v010 || spec.head ? PROFILE_010 : PROFILE;
  const clearance = spec.clearance ?? CLEARANCE;

  // Collide one particle with the body in the bone frame covering its height.
  function collide(p, q) {
    for (const f of frames) {
      if (!f.node) continue;
      local.copy(p).applyMatrix4(f.inverse);
      const y = local.y + f.pivot;
      if (f.pivot === CHEST_PIVOT && y < 1.0) continue;
      from.copy(q).applyMatrix4(f.inverse);
      local.y = y;
      if (spec.head ? drapeOnBack(local, clearance, profile) : pushOutOfBody(local, from.x, from.z, clearance, profile)) {
        local.y -= f.pivot;
        p.copy(local.applyMatrix4(f.node.matrixWorld));
      }
      return;
    }
  }

  // Ribbons that hang from the head (head coverings) cannot pass through it.
  function outOfHead(p, gap = clearance) {
    if (!headFrame.node) return;
    local.copy(p).applyMatrix4(headFrame.inverse);
    if (pushOutOfHead(local, gap)) p.copy(local.applyMatrix4(headFrame.node.matrixWorld));
  }

  // Keep a particle beneath the kasa: hair lifted by a fall cannot pierce the hat.
  function underKasa(p) {
    if (!headFrame.node) return;
    local.copy(p).applyMatrix4(headFrame.inverse);
    const ceiling = kasaUnderside(Math.hypot(local.x, local.z - .004));
    let moved = ceiling !== null && local.y > ceiling;
    if (moved) local.y = ceiling;
    if (kasaWorn && pushUnderKasa(local)) moved = true;
    if (!moved) return;
    p.copy(local.applyMatrix4(headFrame.node.matrixWorld));
  }

  const sheets = spec.crossed ? 2 : 1;
  const cols = spec.folds ? 5 : 3;
  const tails = spec.tails.map((tail) => {
    const points = Array.from({ length: SEGMENTS + 1 }, () => new T.Vector3());
    const previous = points.map((p) => p.clone());
    const geometry = new T.BufferGeometry();
    const perSheet = (SEGMENTS + 1) * cols;
    const positions = new Float32Array(perSheet * sheets * 3);
    const uv = [], index = [];
    for (let s = 0; s < sheets; s++) {
      for (let r = 0; r <= SEGMENTS; r++) {
        for (let c = 0; c < cols; c++) {
          uv.push(c / (cols - 1) * .5 + s * .5, r / SEGMENTS * tail.length * 3);
          if (r < SEGMENTS && c < cols - 1) {
            const a = s * perSheet + r * cols + c;
            index.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1);
          }
        }
      }
    }
    geometry.setAttribute("position", new T.BufferAttribute(positions, 3).setUsage(T.DynamicDrawUsage));
    geometry.setAttribute("uv", new T.Float32BufferAttribute(uv, 2));
    geometry.setIndex(index);
    const mesh = new T.Mesh(geometry, material);
    mesh.name = spec.mesh;
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    group.add(mesh);
    // A torn end: each edge thread stops at its own length.
    const tear = spec.folds ? [.42, 1, .31, .83, .45] : [.55, 1, .3];
    return { spec: tail, points, previous, mesh, positions, tear, segment: tail.length / SEGMENTS };
  });

  function rootOf(tail) {
    tmp.copy(anchorWorld).addScaledVector(right, tail.spec.side);
    // Roots spread along a curved head: keep each on the surface, not on the flat tangent.
    if (spec.head) outOfHead(tmp, .004);
    return tmp;
  }

  function reset() {
    for (const tail of tails) {
      const root = rootOf(tail).clone();
      tail.points.forEach((p, i) => p.set(root.x, root.y - i * tail.segment, root.z));
      tail.previous.forEach((p, i) => p.copy(tail.points[i]));
    }
  }

  function step(h) {
    time += h;
    const gust = (.35 + .25 * Math.sin(time * .7) + .15 * Math.sin(time * 2.3)) * spec.wind;
    body.copy(player.position);
    // Rest line for stiff tails: straight down, raked back behind the body.
    hang.set(-Math.sin(player.rotation.y) * Math.sin(spec.rake ?? 0), -Math.cos(spec.rake ?? 0),
      -Math.cos(player.rotation.y) * Math.sin(spec.rake ?? 0));
    const spring = (spec.stiffness ?? 0) * h * h;
    for (const tail of tails) {
      const { points, previous, segment } = tail;
      points[0].copy(rootOf(tail));
      previous[0].copy(points[0]);
      for (let i = 1; i < points.length; i++) {
        const p = points[i], q = previous[i];
        // Light silk has a low terminal speed (about 2 m/s), so still air holds the tails
        // out behind a sprint; drag is linear in velocity relative to the breeze.
        const vx = p.x - q.x, vy = p.y - q.y, vz = p.z - q.z;
        const drag = Math.exp(-(spec.drag + i * spec.dragGrowth) * h);
        q.copy(p);
        p.x += vx * drag + (gust * .6) * h * h;
        p.y += vy * drag - 9.81 * h * h;
        p.z += vz * drag + (gust * .3 + .25 * spec.wind * Math.sin(time * 3.1 + i * .6)) * h * h;
        if (spring) {
          const reach = segment * i;
          p.x += spring * (points[0].x + hang.x * reach - p.x);
          p.y += spring * (points[0].y + hang.y * reach - p.y);
          p.z += spring * (points[0].z + hang.z * reach - p.z);
        }
      }
      for (let pass = 0; pass < 6; pass++) {
        for (let i = 1; i < points.length; i++) {
          const a = points[i - 1], b = points[i];
          dir.subVectors(b, a);
          const d = dir.length() || 1e-6;
          const k = (d - segment) / d;
          if (i === 1) b.addScaledVector(dir, -k);
          else { a.addScaledVector(dir, k * .5); b.addScaledVector(dir, -k * .5); }
        }
        for (let i = 1; i < points.length; i++) collide(points[i], previous[i]);
        if (spec.head) for (let i = 1; i < points.length; i++) outOfHead(points[i]);
        if (spec.kasa) for (let i = 1; i < points.length; i++) underKasa(points[i]);
        for (let i = 1; i < points.length; i++) if (points[i].y < body.y + .03) points[i].y = body.y + .03;
      }
    }
  }

  function writeMesh(tail) {
    const { points, positions, spec: shape, tear } = tail;
    const perSheet = (SEGMENTS + 1) * cols;
    for (let r = 0; r <= SEGMENTS; r++) {
      const p = points[r];
      const prev = points[Math.max(0, r - 1)], next = points[Math.min(SEGMENTS, r + 1)];
      dir.subVectors(next, prev).normalize();
      // Ribbon width lies across the body, kept perpendicular to the tail.
      side.copy(right).addScaledVector(dir, -right.dot(dir)).normalize();
      normal.crossVectors(dir, side).normalize();
      const v = r / SEGMENTS;
      const seatedWidth = spec.folds ? .47 + .53 * Math.min(1, v * 7) : 1;
      const half = shape.width * (1 - spec.taper * v) * seatedWidth / 2;
      for (let s = 0; s < sheets; s++) {
        const across = s === 0 ? side : normal;
        const width = s === 0 ? half : half * .45;
        for (let c = 0; c < cols; c++) {
          const u = 2 * c / (cols - 1) - 1;
          let x = p.x + across.x * width * u, y = p.y + across.y * width * u, z = p.z + across.z * width * u;
          if (spec.folds) {
            // Curl the surface around the simulated centreline. The same
            // particles still own stretch, gravity and collision.
            const fold = spec.folds * Math.sin(Math.PI * v) *
              (Math.cos(u * Math.PI * 1.9 + v * 4) - Math.cos(v * 4)) * .6;
            x += normal.x * fold; y += normal.y * fold; z += normal.z * fold;
          }
          if (r === SEGMENTS) {
            // Pull each edge thread back along the tail for a ragged end.
            const back = shape.tip * (1 - tear[c]);
            x -= dir.x * back; y -= dir.y * back; z -= dir.z * back;
          }
          const o = (s * perSheet + r * cols + c) * 3;
          positions[o] = x; positions[o + 1] = y; positions[o + 2] = z;
        }
      }
    }
    tail.mesh.geometry.attributes.position.needsUpdate = true;
    tail.mesh.geometry.computeVertexNormals();
  }

  return {
    group,
    update(dt, matricesCurrent = false) {
      anchor = player.getObjectByName(spec.anchor);
      let visible = !!anchor;
      for (let node = anchor; visible && node; node = node.parent) visible = node.visible;
      group.visible = visible;
      if (!visible) { wasVisible = false; return; }
      if (material === fallback) {
        // Share the GLB's own material so the free ends match the attached cloth or hair.
        player.traverse((o) => {
          if (material !== fallback || !o.isMesh) return;
          const found = (Array.isArray(o.material) ? o.material : [o.material]).find((m) => m?.name === spec.material);
          if (found) {
            material = found.clone();
            material.side = T.DoubleSide;
            // v010 GLB materials carry baked AO as COLOR_0; the ribbons have no colour attribute.
            material.vertexColors = false;
            for (const tail of tails) tail.mesh.material = material;
          }
        });
      }
      if (!matricesCurrent) player.updateMatrixWorld(true);
      for (const f of frames) {
        f.node = player.getObjectByName(f.name) ?? null;
        if (f.node) f.inverse.copy(f.node.matrixWorld).invert();
      }
      kasaWorn = !!spec.kasa && !!player.getObjectByName("HeadKasa")?.parent.visible;
      if (spec.kasa || spec.head) {
        headFrame.node = player.getObjectByName("WarriorHead") ?? null;
        if (headFrame.node) headFrame.inverse.copy(headFrame.node.matrixWorld).invert();
      }
      anchor.getWorldPosition(anchorWorld);
      // The GLB anchor sits inside the wrap or knot; seat the tail roots on its outer surface.
      const owner = anchorWorld.y - player.position.y > 1.1 * (frames[0].node?.matrixWorld.getMaxScaleOnAxis() ?? 1)
        ? frames[0] : frames[1];
      if (spec.seat && owner.node) {
        local.copy(anchorWorld).applyMatrix4(owner.inverse);
        local.y += owner.pivot;
        if (pushOutOfBody(local, undefined, undefined, CLEARANCE, profile)) {
          local.y -= owner.pivot;
          anchorWorld.copy(local.applyMatrix4(owner.node.matrixWorld));
        }
      }
      right.set(Math.cos(player.rotation.y), 0, -Math.sin(player.rotation.y));
      if (spec.across === "tangent") {
        // Horizontal tangent to the body at the anchor, so the ends lie along the hip.
        tmp.subVectors(anchorWorld, player.position).setY(0);
        if (tmp.lengthSq() > 1e-8) right.set(-tmp.z, 0, tmp.x).normalize();
        if (spec.head && headFrame.node) {
          // On the head the tangent is the head's own: up x (centre to anchor), in its frame, so
          // the roots stay side by side on the scalp however the neck leans.
          local.copy(anchorWorld).applyMatrix4(headFrame.inverse);
          const out = [local.x - HEAD_SHELL.centre[0], local.z - HEAD_SHELL.centre[2]];
          right.set(-out[1], 0, out[0]).transformDirection(headFrame.node.matrixWorld);
        }
      }
      if (!wasVisible || anchorWorld.distanceTo(lastAnchor) > 2) { reset(); accumulator = 0; }
      wasVisible = true;
      lastAnchor.copy(anchorWorld);
      accumulator = Math.min(accumulator + Math.max(0, dt), .1);
      while (accumulator >= STEP) { step(STEP); accumulator -= STEP; }
      for (const tail of tails) writeMesh(tail);
    },
    /** Tail tip positions, for tests. */
    tips() { return tails.map((t) => t.points.at(-1).clone()); },
    /** Every simulated particle, for tests. */
    particles() { return tails.flatMap((t) => t.points.map((p) => p.clone())); },
    particle(tail, index) { return tails[tail].points[index]; },
    reset,
  };
}

export const createRoninScarf = (T, scene, player) => createClothRibbons(T, scene, player, SCARF);
export const createRoninHair = (T, scene, player) => createClothRibbons(T, scene, player, HAIR);
export const createRoninSash = (T, scene, player) => createClothRibbons(T, scene, player, SASH);
