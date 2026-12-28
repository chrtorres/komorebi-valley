/**
 * Visuals only: positions and health always come from combat-core.
 * update({ enemies, player?, hits? }, dt):
 * enemies: [{id,x,y,z,health,maxHealth,phase,facing,attackTime?,duration?}]
 * player: core {phase, action, combo:[], timer}; legacy attackTime/duration accepted.
 * events: core per-update events; enemyHit positions come from enemy id.
 * hits: [{id,x,y,z}] also accepted; give each explicit hit a unique id.
 * Y-up, +Z forward, facing in radians. Call after locomotion pose updates.
 * Enemy phases: windup/telegraph, attack/active/strike, recover/recovery, dead.
 * Core enemy timer counts DOWN; player timer is total elapsed attack time.
 * Unknown phases are safe idle poses. This helper never changes gameplay state.
 * Archetypes reuse the warden model with placeholder differences (scale, a
 * coloured sashimono banner, spear / bow stand-ins); final models come later.
 * The nearest MAX_VISIBLE live enemies are drawn; projectiles use a fixed pool.
 */
import { loadShrineKit } from "./shrine-kit.js";
import { ARTS } from "./combat-core.js";

const MAX_VISIBLE = 5;
// Placeholder silhouettes per archetype until the dedicated models arrive.
const LOOKS = {
  spearman: { scale: 1, banner: 0xd9a441, weaponLength: 2.5 },
  archer: { scale: 0.94, banner: 0x6fae5a, bow: true },
  brute: { scale: 1.3, banner: 0xb8433a, weaponLength: 1.25 },
  duelist: { scale: 1, banner: 0x8a6fd1, weaponLength: 1 },
};

export function createCombatView(T, scene, player, { playerWeapon = true } = {}) {
  const geometries = new Set(),
    materials = new Set(),
    textures = new Set();
  const ownGeometry = (g) => (geometries.add(g), g);
  const ownMaterial = (m) => (materials.add(m), m);
  const geo = {
    box: ownGeometry(new T.BoxGeometry(1, 1, 1)),
    sphere: ownGeometry(new T.IcosahedronGeometry(1, 1)),
    cone: ownGeometry(new T.ConeGeometry(1, 1, 6)),
    ring: ownGeometry(new T.RingGeometry(0.93, 1, 48)),
    spark: ownGeometry(new T.OctahedronGeometry(1, 0)),
    bow: ownGeometry(new T.TorusGeometry(0.55, 0.018, 4, 18, Math.PI)),
  };
  const material = (color, emissive = color, intensity = 0.18) =>
    ownMaterial(
      new T.MeshStandardMaterial({
        color,
        emissive,
        emissiveIntensity: intensity,
        roughness: 0.65,
      }),
    );
  const mat = {
    spirit: material(0x476a71, 0x5bc7b2, 0.35),
    armor: material(0x233e4a, 0x4caca4, 0.18),
    trim: material(0xabcfc4, 0x69d9c6, 0.45),
    steel: material(0xd2e0de, 0x94d5cf, 0.12),
    gold: material(0xb99b54, 0x58401f, 0.15),
    grip: material(0x513e36, 0x000000, 0),
    glow: ownMaterial(new T.MeshBasicMaterial({ color: 0xa3ffee })),
    trail: ownMaterial(
      new T.MeshBasicMaterial({
        color: 0xbaf9e4,
        transparent: true,
        opacity: 0.35,
        depthWrite: false,
      }),
    ),
  };
  const root = new T.Group();
  root.name = "CombatVisuals";
  scene.add(root);
  const mesh = (parent, geometry, m, position, scale) => {
    const o = new T.Mesh(geometry, m);
    o.position.set(...position);
    o.scale.set(...scale);
    // Small combat details intentionally do not add shadow passes.
    o.castShadow = false;
    o.receiveShadow = false;
    parent.add(o);
    return o;
  };
  // Katana: curved (sori) steel blade with a ridge line, round iron tsuba and a
  // black-wrapped tsuka. Grip at the origin, blade along +Y; length about .77 m.
  const katana = (() => {
    const shape = new T.Shape();
    const base = 0.145, length = 0.74, sori = (t) => 0.026 * t * t;
    const spine = [], edge = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16, y = base + length * t;
      spine.push([-0.004 - sori(t), y]);
      edge.push([0.027 * (1 - 0.22 * t) - sori(t), y]);
    }
    shape.moveTo(...spine[0]);
    for (const p of spine.slice(1)) shape.lineTo(...p);
    // Kissaki: the edge sweeps up to meet the spine in a gentle curve.
    const tipY = base + length + 0.055;
    shape.quadraticCurveTo(-0.006 - sori(1), tipY, edge.at(-1)[0] - 0.006, base + length + 0.02);
    for (const p of edge.slice().reverse()) shape.lineTo(...p);
    shape.closePath();
    const blade = ownGeometry(new T.ExtrudeGeometry(shape, {
      depth: 0.0045, bevelEnabled: true, bevelThickness: 0.0016, bevelSize: 0.0014, bevelSegments: 1, curveSegments: 8,
    }));
    blade.translate(0, 0, -0.00225);
    blade.computeVertexNormals();
    return {
      blade,
      tsuka: ownGeometry(new T.CylinderGeometry(0.0165, 0.0175, 0.19, 12)),
      tsuba: ownGeometry(new T.CylinderGeometry(0.041, 0.041, 0.008, 28)),
      cap: ownGeometry(new T.SphereGeometry(0.019, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2)),
      habaki: ownGeometry(new T.BoxGeometry(0.034, 0.025, 0.012)),
      steel: ownMaterial(new T.MeshStandardMaterial({ color: 0xd7dcdf, metalness: 0.92, roughness: 0.22 })),
      wrap: ownMaterial(new T.MeshStandardMaterial({ color: 0x1b1918, roughness: 0.9 })),
      iron: ownMaterial(new T.MeshStandardMaterial({ color: 0x2c2b2a, metalness: 0.7, roughness: 0.45 })),
      brass: ownMaterial(new T.MeshStandardMaterial({ color: 0x8a6a35, metalness: 0.85, roughness: 0.35 })),
    };
  })();
  function sword(parent, name) {
    const pivot = new T.Group();
    pivot.name = name;
    parent.add(pivot);
    mesh(pivot, katana.tsuka, katana.wrap, [0, 0.03, 0], [1, 1, 0.82]);
    const cap = mesh(pivot, katana.cap, katana.iron, [0, -0.065, 0], [1, 1, 0.82]);
    cap.rotation.x = Math.PI;
    mesh(pivot, katana.tsuba, katana.iron, [0, 0.13, 0], [1, 1, 1]);
    mesh(pivot, katana.habaki, katana.brass, [0.009, 0.147, 0], [1, 1, 1]);
    mesh(pivot, katana.blade, katana.steel, [0, 0, 0], [1, 1, 1]);
    // Diamond wrap: alternating light knots along the grip.
    for (let i = 0; i < 5; i++)
      mesh(pivot, geo.box, katana.iron, [0, -0.04 + i * 0.035, 0.0145], [0.02, 0.006, 0.004]);
    return pivot;
  }
  const held = new T.Group();
  held.name = "PilgrimCombatWeapon";
  const blade = sword(held, "PilgrimSwordSwing");
  const trail = mesh(
    blade,
    geo.box,
    mat.trail,
    [0.055, 0.52, 0],
    [0.045, 0.64, 0.007],
  );
  trail.visible = false;
  let attachedArm = null;
  function attachSword() {
    const grip = player.getObjectByName("RightGrip");
    const arm = grip || player.getObjectByName("RightArm");
    if (arm === attachedArm && held.parent === arm) return;
    held.removeFromParent();
    attachedArm = arm || null;
    if (arm) {
      arm.add(held);
      held.position.set(grip ? 0 : 0.14, grip ? 0 : -0.36, grip ? 0 : 0.025);
      held.rotation.set(0, 0, -0.12);
    }
  }
  const wardens = new Map();
  function healthSprite() {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 24;
    const texture = new T.CanvasTexture(canvas);
    texture.colorSpace = T.SRGBColorSpace;
    textures.add(texture);
    const m = ownMaterial(
      new T.SpriteMaterial({
        map: texture,
        transparent: true,
        depthWrite: false,
      }),
    );
    const sprite = new T.Sprite(m);
    sprite.scale.set(1.1, 0.21, 1);
    sprite.position.y = 2.25;
    return { sprite, canvas, texture, ratio: -1 };
  }
  // The authored war-worn warden replaces the primitive stand-in once the kit loads.
  // Its cloth gains a faint spectral emission so wardens stay readable in mist and storm.
  let wardenKit = null;
  const browser = typeof window !== "undefined" && typeof window.document !== "undefined";
  if (browser) loadShrineKit(T).then((parts) => {
    const part = parts.get("Warden");
    if (!part || disposed) return;
    wardenKit = part.primitives.map(({ geometry, material, local }) => {
      const m = ownMaterial(material.clone());
      if (/WardenCloth|WardenScarf/.test(m.name)) {
        m.emissive = new T.Color(/Scarf/.test(m.name) ? 0x3a0a0e : 0x0e2a2a);
        m.emissiveIntensity = 1;
      }
      return { geometry, material: m, local };
    });
    for (const v of wardens.values()) dressWarden(v);
  }).catch(() => {
    // Keep the primitive stand-in if the asset cannot load.
  });
  function dressWarden(v) {
    if (!wardenKit || v.dressed) return;
    v.dressed = true;
    v.body.visible = false;
    for (const { geometry, material, local } of wardenKit) {
      const o = new T.Mesh(geometry, material);
      o.applyMatrix4(local);
      o.castShadow = true;
      v.node.add(o);
    }
  }
  const bannerMaterials = new Map();
  const bannerMaterial = (color) => {
    if (!bannerMaterials.has(color)) bannerMaterials.set(color, material(color, color, 0.35));
    return bannerMaterials.get(color);
  };
  function makeWarden(id, archetype = "warden") {
    const node = new T.Group();
    node.name = `SpiritWarden_${id}`;
    root.add(node);
    const body = new T.Group();
    body.name = "WardenStandIn";
    node.add(body);
    mesh(body, geo.cone, mat.spirit, [0, 0.7, 0], [0.34, 1.2, 0.26]);
    mesh(body, geo.box, mat.armor, [0, 1.23, 0], [0.52, 0.42, 0.29]);
    mesh(body, geo.sphere, mat.trim, [0, 1.66, 0], [0.17, 0.19, 0.16]);
    mesh(body, geo.box, mat.armor, [0, 1.69, 0.12], [0.34, 0.1, 0.12]);
    mesh(body, geo.box, mat.glow, [0, 1.68, 0.189], [0.2, 0.025, 0.012]);
    for (const side of [-1, 1]) {
      mesh(body, geo.box, mat.armor, [side * 0.32, 1.3, 0], [0.22, 0.15, 0.32]);
      const horn = mesh(
        body,
        geo.cone,
        mat.trim,
        [side * 0.18, 1.88, 0],
        [0.05, 0.28, 0.05],
      );
      horn.rotation.z = -side * 0.5;
    }
    const weapon = sword(node, "WardenSword");
    weapon.position.set(0.43, 1.06, 0.1);
    const telegraphMaterial = ownMaterial(
      new T.MeshBasicMaterial({
        color: 0xefb458,
        transparent: true,
        opacity: 0.7,
        side: T.DoubleSide,
        depthWrite: false,
      }),
    );
    const ring = mesh(
      root,
      geo.ring,
      telegraphMaterial,
      [0, 0, 0],
      [1.3, 1.3, 1.3],
    );
    ring.rotation.x = -Math.PI / 2;
    ring.visible = false;
    const health = healthSprite();
    node.add(health.sprite);
    const look = LOOKS[archetype];
    if (look) {
      node.scale.setScalar(look.scale);
      // Sashimono: a small back banner in the archetype's colour, with its pole.
      mesh(node, geo.box, bannerMaterial(look.banner), [0, 2.05, -0.24], [0.02, 0.62, 0.3]);
      mesh(node, geo.box, mat.grip, [0, 1.85, -0.2], [0.025, 1.0, 0.025]);
      if (look.weaponLength) weapon.scale.set(1, look.weaponLength, 1);
      if (look.bow) {
        weapon.visible = false;
        const bow = mesh(node, geo.bow, mat.grip, [0.38, 1.15, 0.18], [1, 1, 1]);
        bow.rotation.set(0, Math.PI / 2, Math.PI / 2);
      }
    }
    const v = { node, weapon, ring, health, body, dressed: false, archetype };
    dressWarden(v);
    return v;
  }
  function removeWarden(v) {
    v.node.removeFromParent();
    v.ring.removeFromParent();
    for (const m of [v.ring.material, v.health.sprite.material]) {
      m.dispose();
      materials.delete(m);
    }
    v.health.texture.dispose();
    textures.delete(v.health.texture);
  }
  const sparks = [];
  for (let i = 0; i < 12; i++) {
    const node = mesh(
      root,
      geo.spark,
      mat.glow,
      [0, 0, 0],
      [0.022, 0.022, 0.022],
    );
    node.visible = false;
    sparks.push({ node, life: 0, velocity: new T.Vector3() });
  }
  // Arrow pool: thin shafts shown only while a projectile is in flight.
  const arrows = [];
  for (let i = 0; i < 6; i++) {
    const node = mesh(root, geo.box, mat.steel, [0, 0, 0], [0.025, 0.025, 0.72]);
    node.visible = false;
    arrows.push(node);
  }
  const seenHits = new Set(),
    seenEventBatches = new WeakSet();
  let eventCounter = 0,
    sparkCursor = 0,
    disposed = false,
    clock = 0;
  const number = (v, fallback = 0) => (Number.isFinite(v) ? v : fallback);
  // Visual timing mirrors the core checkpoint; an explicit duration overrides phase length.
  const attackTiming = {
    airLight: [0.08, 0.14, 0.28],
    light1: [0.1, 0.12, 0.25],
    light2: [0.09, 0.13, 0.27],
    light3: [0.16, 0.16, 0.38],
    heavy: [0.3, 0.18, 0.42],
    launcher: [0.18, 0.16, 0.4],
    finisher: [0.21, 0.17, 0.38],
    crusher: [0.28, 0.2, 0.48],
    charged: [0.18, 0.22, 0.48],
    ...Object.fromEntries(
      Object.entries(ARTS).map(([name, a]) => [name, [a.startup, a.active, a.recovery]]),
    ),
  };
  const isAttack = (phase) => ["attack", "active", "strike"].includes(phase);
  const isWindup = (phase) =>
    ["windup", "telegraph", "start", "startup", "charging"].includes(phase);
  function phaseProgress(state, enemy = false) {
    const phase = state.phase || state.action;
    if (Number.isFinite(state.attackTime))
      return T.MathUtils.clamp(
        state.attackTime / Math.max(0.01, number(state.duration, 0.65)),
        0,
        1,
      );
    if (enemy) {
      const duration = number(
        state.duration,
        phase === "strike"
          ? 0.12
          : ["recover", "recovery"].includes(phase)
            ? 0.75
            : 0.65,
      );
      return T.MathUtils.clamp(
        1 - number(state.timer, duration) / Math.max(0.01, duration),
        0,
        1,
      );
    }
    if (state.action === "charging")
      return T.MathUtils.clamp(number(state.charge) / 0.9, 0, 1);
    const [startup, active, recovery] = attackTiming[state.action] || [
      0.1, 0.12, 0.25,
    ];
    const offset = isAttack(phase)
      ? startup
      : ["recovery", "recover"].includes(phase)
        ? startup + active
        : 0;
    const duration = number(
      state.duration,
      isAttack(phase)
        ? active
        : ["recovery", "recover"].includes(phase)
          ? recovery
          : startup,
    );
    return T.MathUtils.clamp(
      (number(state.timer) - offset) / Math.max(0.01, duration),
      0,
      1,
    );
  }
  function update(combatState = {}, dt = 0) {
    if (disposed) return;
    dt = T.MathUtils.clamp(number(dt), 0, 0.1);
    clock += dt;
    if (playerWeapon) attachSword();
    const pose = combatState.player || {};
    const phase = pose.phase || pose.action || "idle",
      progress = phaseProgress(pose);
    const combo = Array.isArray(pose.combo)
      ? Math.max(0, pose.combo.length - 1)
      : Math.max(0, Math.floor(number(pose.combo)));
    held.visible = pose.action !== "dead";
    // Animate only the weapon's private pivot; do not overwrite locomotion arm rotations.
    blade.position.set(0, 0, 0);
    blade.rotation.set(attachedArm?.name === "RightGrip" ? 1.05 : -0.35, 0, -0.15);
    if (isWindup(phase) || pose.action === "charging")
      blade.rotation.set(-1.1, 0.2, -0.6);
    if (isAttack(phase)) {
      const arc = Math.sin(progress * Math.PI);
      blade.rotation.set(
        -1.1 + progress * 2.4,
        combo % 2 ? -arc : arc,
        -0.7 + arc * 1.4,
      );
    }
    trail.visible = isAttack(phase) && progress > 0.1 && progress < 0.9;
    if (pose.guarding) {
      // Raise the blade across the chest using only the private weapon pivot.
      if (!player.getObjectByName("RightGrip")) blade.position.set(-0.22, 0.38, 0.2);
      blade.rotation.set(0.45, 0, 0.65);
      trail.visible = false;
    }
    const visibleIds = new Set();
    const px = player.position.x,
      pz = player.position.z;
    // Nearest live enemies first so a large roster never draws far-off foes.
    const roster = (Array.isArray(combatState.enemies) ? combatState.enemies : [])
      .filter((e) => e && Number.isFinite(e.x) && Number.isFinite(e.z))
      .sort((a, b) => Math.hypot(a.x - px, a.z - pz) - Math.hypot(b.x - px, b.z - pz));
    for (const e of roster) {
      if (!e || e.id == null || visibleIds.has(e.id) || visibleIds.size >= MAX_VISIBLE)
        continue;
      if (
        !Number.isFinite(e.x) ||
        !Number.isFinite(e.y) ||
        !Number.isFinite(e.z)
      )
        continue;
      if (number(e.health) <= 0 || e.phase === "dead") continue;
      visibleIds.add(e.id);
      let v = wardens.get(e.id);
      if (!v) {
        v = makeWarden(e.id, e.archetype);
        wardens.set(e.id, v);
      }
      v.node.position.set(e.x, e.y, e.z);
      v.node.rotation.y = number(e.facing);
      const windup = isWindup(e.phase);
      const t = phaseProgress(e, true);
      v.weapon.rotation.set(
        windup
          ? -0.4 - t * 0.7
          : isAttack(e.phase)
            ? -1.2 + t * 2.5
            : ["recover", "recovery"].includes(e.phase)
              ? 1.3 - t * 1.5
              : -0.2,
        0,
        windup ? -0.5 : -0.15,
      );
      const staggered = e.phase === "staggered";
      v.ring.visible = windup || isAttack(e.phase) || staggered || e.phase === "grab";
      v.ring.position.set(e.x, e.y + 0.035, e.z);
      v.ring.scale.setScalar(staggered ? 1.25 + 0.08 * Math.sin(clock * 9) : windup ? 1.1 + t * 0.5 : 1.6);
      // Gold: posture broken. Crimson: unblockable grab. Amber: telegraph. Red: strike.
      v.ring.material.color.setHex(
        staggered ? 0xfff0b0 : e.phase === "grab" || (windup && e.move === "grab") ? 0xd2202f : windup ? 0xefb458 : 0xf27759,
      );
      v.ring.material.opacity = windup ? 0.45 + 0.25 * t : 0.7;
      const ratio = Math.round(
        T.MathUtils.clamp(
          number(e.health) / Math.max(1, number(e.maxHealth, 100)),
          0,
          1,
        ) * 100,
      );
      const posture = Math.round(
        T.MathUtils.clamp(number(e.posture) / Math.max(1, number(e.maxPosture, 100)), 0, 1) * 20,
      );
      if (ratio !== v.health.ratio || posture !== v.health.posture) {
        const ctx = v.health.canvas.getContext("2d");
        if (ctx) {
          ctx.clearRect(0, 0, 128, 24);
          ctx.fillStyle = "#142e35";
          ctx.fillRect(1, 3, 126, 18);
          ctx.fillStyle = "#8fe0c8";
          ctx.fillRect(4, 6, (120 * ratio) / 100, 12);
          // Posture fills from the centre outwards, Sekiro-style, below the health bar.
          if (posture) {
            ctx.fillStyle = posture >= 20 ? "#fff0b0" : "#e8a640";
            ctx.fillRect(64 - (60 * posture) / 20, 18, (120 * posture) / 20, 3);
          }
          v.health.texture.needsUpdate = true;
        }
        v.health.ratio = ratio;
        v.health.posture = posture;
      }
    }
    const shots = Array.isArray(combatState.projectiles) ? combatState.projectiles : [];
    arrows.forEach((node, i) => {
      const r = shots[i];
      node.visible = Boolean(r && [r.x, r.y, r.z, r.vx, r.vz].every(Number.isFinite));
      if (!node.visible) return;
      node.position.set(r.x, r.y, r.z);
      node.rotation.set(-Math.atan2(number(r.vy), Math.hypot(r.vx, r.vz)), Math.atan2(r.vx, r.vz), 0);
      node.material = r.deflected ? mat.glow : mat.steel;
    });
    for (const [id, v] of wardens)
      if (!visibleIds.has(id)) {
        removeWarden(v);
        wardens.delete(id);
      }
    const hits = Array.isArray(combatState.hits) ? [...combatState.hits] : [];
    const events = combatState.events;
    // Core events last one update. Array identity avoids replay if the same snapshot is rendered twice.
    if (Array.isArray(events) && !seenEventBatches.has(events)) {
      seenEventBatches.add(events);
      const batch = ++eventCounter;
      events.forEach((event, index) => {
        if (event?.type !== "enemyHit") return;
        const enemy = combatState.enemies?.find((e) => e.id === event.id);
        if (enemy)
          hits.push({
            id: `core:${batch}:${index}:${event.id}`,
            x: enemy.x,
            y: enemy.y + 1.1,
            z: enemy.z,
          });
      });
    }
    for (const hit of hits) {
      if (
        !hit ||
        hit.id == null ||
        seenHits.has(hit.id) ||
        ![hit.x, hit.y, hit.z].every(Number.isFinite)
      )
        continue;
      seenHits.add(hit.id);
      // Bounded recent-event cache and fixed spark pool prevent unbounded allocations.
      if (seenHits.size > 256) seenHits.delete(seenHits.values().next().value);
      for (let i = 0; i < 4; i++) {
        const s = sparks[sparkCursor++ % sparks.length],
          angle = (i * Math.PI) / 2 + clock;
        s.life = 0.18;
        s.node.visible = true;
        s.node.position.set(hit.x, hit.y, hit.z);
        s.velocity.set(
          Math.cos(angle) * 1.2,
          0.5 + i * 0.16,
          Math.sin(angle) * 1.2,
        );
      }
    }
    for (const s of sparks)
      if (s.life > 0) {
        s.life -= dt;
        s.node.visible = s.life > 0;
        s.node.position.addScaledVector(s.velocity, dt);
        s.velocity.y -= dt * 3;
        s.node.scale.setScalar((0.025 * Math.max(0, s.life)) / 0.18);
      }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    held.removeFromParent();
    root.removeFromParent();
    for (const v of wardens.values()) removeWarden(v);
    wardens.clear();
    seenHits.clear();
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    geometries.clear();
    materials.clear();
    textures.clear();
  }
  return { update, dispose };
}
