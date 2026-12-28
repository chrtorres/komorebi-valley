// Combat presentation system (package C2): blade trails over the core's hit sector, attack poses on
// the skinned Ronin, directional hit reactions, presentation hit-stop, parry sparks, landing dust,
// lock-on group framing and finisher camera cuts (a still caption under reduced motion).
// It reads core snapshots and player state and writes only its own meshes, enemy view nodes' lean,
// the rig's arm/chest controls after the character system has solved them (the skinned rig resets
// them every frame) and the camera after the camera system has placed it. It never writes to a
// combat snapshot, ctx.state or the player transform, so combat results cannot change.
import { ORDER } from "./order.js";
import { placeOrbitCamera, orbitLookAngle } from "../camera-orbit.js";
import { topAt } from "../parkour.js";
import {
  attackFx, attackStage, trailSamples, measureArc, attackPose, hitStopFor, hitReaction,
  reactionEnvelope, groupFraming, finisherShot, FINISHER_CUT, CUT_EVENTS, PARRY_EVENTS,
  dustStrength,
} from "../combat-fx.js";

const SEGMENTS = 40;
const PARTICLES = 96;
const BASE_DISTANCE = 6.6; // the camera system's combat orbit distance
const REACTION_IMPACT_AGE = 0.06; // peak of reactionEnvelope(age, duration) held during hit-stop
const STANCE_TINT = { blade: [0.73, 0.98, 0.89], wind: [0.82, 0.94, 1], mountain: [1, 0.85, 0.62] };
const EXECUTION_TINT = [1, 0.94, 0.69];

export function createCombatFxSystem() {
  let fx;
  return {
    name: "combatFx",
    order: ORDER.combatFx,
    init(ctx) {
      fx = createCombatFx(ctx);
      ctx.combatFx = fx.api;
    },
    frame(ctx) {
      fx.frame(ctx);
    },
    dispose() {
      fx.dispose();
    },
  };
}

export function createCombatFx(ctx) {
  const { T, scene, player, camera } = ctx;

  // Trail: one fan mesh, (SEGMENTS + 1) inner/outer vertex pairs with per-vertex alpha.
  const trailGeometry = new T.BufferGeometry();
  const trailPositions = new Float32Array((SEGMENTS + 1) * 2 * 3);
  const trailColors = new Float32Array((SEGMENTS + 1) * 2 * 4);
  trailGeometry.setAttribute("position", new T.BufferAttribute(trailPositions, 3).setUsage(T.DynamicDrawUsage));
  trailGeometry.setAttribute("color", new T.BufferAttribute(trailColors, 4).setUsage(T.DynamicDrawUsage));
  const index = [];
  for (let i = 0; i < SEGMENTS; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    index.push(a, b, c, b, d, c);
  }
  trailGeometry.setIndex(index);
  const trailMaterial = new T.MeshBasicMaterial({
    vertexColors: true, transparent: true, depthWrite: false, side: T.DoubleSide,
    blending: T.AdditiveBlending, toneMapped: false,
  });
  const trail = new T.Mesh(trailGeometry, trailMaterial);
  trail.name = "CombatFxTrail";
  trail.frustumCulled = false;
  trail.castShadow = trail.receiveShadow = false;
  trail.visible = false;
  trail.renderOrder = 2;
  scene.add(trail);

  // Particles: parry sparks and landing dust share one point cloud (one draw call while alive).
  const particleGeometry = new T.BufferGeometry();
  const pPos = new Float32Array(PARTICLES * 3), pTint = new Float32Array(PARTICLES * 3);
  const pAlpha = new Float32Array(PARTICLES), pSize = new Float32Array(PARTICLES);
  particleGeometry.setAttribute("position", new T.BufferAttribute(pPos, 3).setUsage(T.DynamicDrawUsage));
  particleGeometry.setAttribute("tint", new T.BufferAttribute(pTint, 3).setUsage(T.DynamicDrawUsage));
  particleGeometry.setAttribute("alpha", new T.BufferAttribute(pAlpha, 1).setUsage(T.DynamicDrawUsage));
  particleGeometry.setAttribute("size", new T.BufferAttribute(pSize, 1).setUsage(T.DynamicDrawUsage));
  const particleMaterial = new T.ShaderMaterial({
    uniforms: { scale: { value: 600 } },
    vertexShader: `attribute vec3 tint; attribute float alpha; attribute float size; uniform float scale;
      varying vec3 vTint; varying float vAlpha;
      void main() {
        vTint = tint; vAlpha = alpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_PointSize = size * scale / max(0.1, -mv.z);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `varying vec3 vTint; varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.12, d) * vAlpha;
        if (a < 0.01) discard;
        gl_FragColor = vec4(vTint, a);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
  });
  const particles = new T.Points(particleGeometry, particleMaterial);
  particles.name = "CombatFxParticles";
  particles.frustumCulled = false;
  particles.visible = false;
  scene.add(particles);
  const pool = Array.from({ length: PARTICLES }, () => ({
    life: 0, max: 1, kind: "spark", x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0, tint: [1, 1, 1],
  }));
  let cursor = 0;

  // Reduced-motion fallback for the finisher cut: a still caption, no camera move.
  let caption = null;
  if (ctx.root && typeof document !== "undefined") {
    caption = document.createElement("div");
    caption.id = "combat-fx-caption";
    caption.setAttribute("role", "status");
    caption.hidden = true;
    caption.textContent = "介錯 · Finisher";
    caption.style.cssText = "position:absolute;left:50%;top:22%;transform:translateX(-50%);pointer-events:none;" +
      "font:600 15px/1.2 'DM Sans Variable',system-ui,sans-serif;letter-spacing:.22em;color:#fff0c8;" +
      "text-shadow:0 1px 6px rgba(0,0,0,.65);z-index:6";
    ctx.root.append(caption);
  }

  const seenEvents = new WeakSet();
  const reactions = new Map(); // enemy id -> { r, age, node }
  const arcs = {}; // attack name -> last measured visible arc (world space)
  let stopLeft = 0, framingWeight = 0, framing = null, cut = null, captionLeft = 0;
  let flinch = null, airborneVy = 0, slideDust = 0, attackInstance = 0, measuredInstance = 0;
  let rig = null, lastPose = null, trailState = { visible: false, attack: null, sweep: 0, fade: 0 };
  const tmp = new T.Vector3(), lookDir = new T.Vector3(), baseDir = new T.Vector3();

  const floor = (x, z) => {
    const h = ctx.height(x, z);
    const course = ctx.freeRun?.course;
    return course ? Math.max(h, topAt(course, x, z)) : h;
  };
  const obstacles = () => ctx.world?.cameraObstacles ?? [];

  function emit(kind, x, y, z, count, strength = 1) {
    for (let i = 0; i < count; i++) {
      const p = pool[cursor++ % PARTICLES];
      // Deterministic spread (golden-angle), so effects never depend on Math.random.
      const a = (cursor * 2.39996) % (Math.PI * 2);
      p.kind = kind;
      p.x = x; p.y = y; p.z = z;
      if (kind === "spark") {
        const speed = 2.2 + 2.6 * ((i * 0.618) % 1) * strength;
        p.vx = Math.cos(a) * speed; p.vz = Math.sin(a) * speed; p.vy = 1 + 2.4 * ((i * 0.37) % 1);
        p.max = p.life = 0.22 + 0.18 * ((i * 0.41) % 1);
        p.size = 0.05 + 0.03 * strength;
        p.tint = i % 3 ? [1, 0.86, 0.5] : [1, 0.98, 0.9];
      } else {
        const speed = 0.6 + 1.5 * strength * (0.6 + 0.4 * ((i * 0.53) % 1));
        p.vx = Math.cos(a) * speed; p.vz = Math.sin(a) * speed; p.vy = 0.25 + 0.35 * ((i * 0.29) % 1);
        p.x += Math.cos(a) * 0.25; p.z += Math.sin(a) * 0.25; p.y += 0.08;
        p.max = p.life = 0.75 + 0.35 * strength;
        p.size = 0.35 + 0.35 * strength;
        p.tint = [0.6, 0.53, 0.42];
      }
    }
  }
  function stepParticles(dt) {
    let alive = 0;
    for (let i = 0; i < PARTICLES; i++) {
      const p = pool[i];
      if (p.life > 0) {
        p.life = Math.max(0, p.life - dt);
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.kind === "spark") p.vy -= 9 * dt;
        else {
          const drag = Math.exp(-3 * dt);
          p.vx *= drag; p.vz *= drag; p.vy *= drag;
        }
      }
      const k = p.max > 0 ? p.life / p.max : 0;
      pPos[i * 3] = p.x; pPos[i * 3 + 1] = p.y; pPos[i * 3 + 2] = p.z;
      pTint.set(p.tint, i * 3);
      pAlpha[i] = p.life > 0 ? (p.kind === "spark" ? k : 0.42 * k ** 1.5 * Math.min(1, (1 - k) * 8)) : 0;
      pSize[i] = p.life > 0 ? (p.kind === "spark" ? p.size * (0.4 + 0.6 * k) : p.size * (1 + 2.2 * (1 - k))) : 0;
      if (p.life > 0) alive++;
    }
    for (const name of ["position", "tint", "alpha", "size"]) particleGeometry.attributes[name].needsUpdate = true;
    particles.visible = alive > 0;
    return alive;
  }

  // Writes the trail fan for `name` at the given sweep and fade around the player's transform.
  function writeTrail(name, sweep, fade, stance) {
    const samples = trailSamples(name, sweep, SEGMENTS);
    const tint = name === "execution" ? EXECUTION_TINT : STANCE_TINT[stance] ?? STANCE_TINT.blade;
    samples.forEach((s, i) => {
      const sin = Math.sin(s.a), cos = Math.cos(s.a);
      trailPositions.set([sin * s.inner, s.y, cos * s.inner, sin * s.outer, s.y, cos * s.outer], i * 6);
      // The leading edge is brightest; the hub end of the fan fades out.
      const lead = fade * (0.18 + 0.82 * s.u ** 1.5);
      trailColors.set([...tint, 0, ...tint, lead], i * 8);
    });
    trailGeometry.attributes.position.needsUpdate = true;
    trailGeometry.attributes.color.needsUpdate = true;
    trail.position.copy(player.position);
    trail.rotation.set(0, player.rotation.y, 0);
    trail.updateMatrixWorld(true);
  }
  // Measures the drawn fan in world space: its outer edge, against the player's facing.
  function readTrail() {
    trail.updateMatrixWorld(true);
    const points = [];
    for (let i = 0; i <= SEGMENTS; i++) {
      tmp.fromArray(trailPositions, i * 6 + 3).applyMatrix4(trail.matrixWorld);
      points.push({ x: tmp.x, y: tmp.y, z: tmp.z });
    }
    return measureArc(points, player.position, player.rotation.y);
  }

  function findRig() {
    if (rig && rig.chest.parent && isUnder(rig.chest)) return rig;
    const chest = player.getObjectByName("WarriorChest"), arm = player.getObjectByName("RightArm");
    const forearm = player.getObjectByName("RightForearm");
    // Only the skinned Ronin resets its controls each frame; other rigs are left alone.
    rig = player.getObjectByName("RoninRig") && chest && arm && forearm ? { chest, arm, forearm } : null;
    return rig;
  }
  function isUnder(o) {
    for (let p = o; p; p = p.parent) if (p === player) return true;
    return false;
  }
  function wardenNode(id) {
    let found = null;
    scene.traverse((o) => {
      if (!found && o.name === `SpiritWarden_${id}`) found = o;
    });
    return found;
  }

  function placeLook(pivot, eye, pitch) {
    const lookAngle = orbitLookAngle(pivot, eye, player.position.y, pitch, T.MathUtils.degToRad(camera.fov));
    const yaw = Math.atan2(eye.x - pivot.x, eye.z - pivot.z);
    const forward = Math.cos(lookAngle);
    return lookDir.set(-Math.sin(yaw) * forward, Math.sin(lookAngle), -Math.cos(yaw) * forward).normalize();
  }

  function frame(c) {
    const realDt = Math.min(0.1, Math.max(0, c.clock.realDt || 0));
    const reduced = !!c.reducedMotion;
    const s = c.state;
    const valley = !c.storm?.active;
    const snap = valley ? c.combat?.state : null;
    let events = [];
    if (snap && Array.isArray(snap.events) && !seenEvents.has(snap.events)) {
      seenEvents.add(snap.events);
      events = snap.events;
    }
    const enemyById = (id) => snap?.enemies?.find((e) => e.id === id);

    // Presentation hit-stop: impact reactions and the finisher cut clock hold briefly; sparks still spread.
    for (const e of events) stopLeft = Math.max(stopLeft, hitStopFor(e, reduced));
    const holding = stopLeft > 0;
    const fxDt = holding ? 0 : realDt;
    stopLeft = Math.max(0, stopLeft - realDt);

    // Directional hit reactions (enemies) and the player's flinch.
    for (const e of events) {
      if (e.type === "enemyHit") {
        const enemy = enemyById(e.id);
        if (enemy) reactions.set(e.id, { r: hitReaction(enemy, player.position, e), age: holding ? REACTION_IMPACT_AGE : 0, node: reactions.get(e.id)?.node ?? null });
      }
      if (e.type === "playerHit") {
        const enemy = enemyById(e.id);
        if (enemy) flinch = { r: hitReaction({ ...player.position, facing: player.rotation.y }, enemy, { attack: "heavy" }), age: holding ? REACTION_IMPACT_AGE : 0 };
        if (cut) cut.left = 0; // taking a hit always returns control of the view
      }
    }
    for (const [id, rx] of reactions) {
      rx.age += fxDt;
      if (!rx.node || !rx.node.parent) rx.node = wardenNode(id);
      const amount = reactionEnvelope(rx.age, rx.r.duration);
      if (rx.node) {
        rx.node.rotation.order = "YXZ";
        rx.node.rotation.x = rx.r.pitch * amount;
        rx.node.rotation.z = rx.r.roll * amount;
      }
      if (amount === 0 && rx.age > 0) reactions.delete(id);
    }
    if (flinch) {
      flinch.age += fxDt;
      if (flinch.age >= flinch.r.duration) flinch = null;
    }

    // Parry sparks at the blade contact; arrow deflections spark in front of the player.
    for (const e of events) {
      if (!PARRY_EVENTS.includes(e.type)) continue;
      const enemy = enemyById(e.id);
      const count = e.type === "parry" ? 18 : e.type === "enemyParry" ? 14 : e.type === "deflect" ? 10 : 8;
      const f = player.rotation.y, p = player.position;
      if (enemy && !e.arrow && e.type !== "deflect")
        emit("spark", (p.x + enemy.x) / 2, p.y + 1.25, (p.z + enemy.z) / 2, count, e.type === "block" ? 0.6 : 1);
      else emit("spark", p.x + Math.sin(f) * 0.7, p.y + 1.25, p.z + Math.cos(f) * 0.7, count, 0.8);
    }

    // Landing dust: traversal landings by fall speed, the plunge impact, and a slide's wake.
    if (s) {
      const landing = (s.traversalEvents ?? []).find((e) => e === "land" || e === "roll" || e === "stagger");
      if (landing) {
        const strength = dustStrength(-airborneVy, landing);
        if (strength > 0.05) emit("dust", player.position.x, player.position.y, player.position.z, Math.round(4 + 10 * strength), strength);
      }
      if (events.some((e) => e.type === "plunge"))
        emit("dust", player.position.x, player.position.y, player.position.z, 16, 1);
      if (!s.grounded && Number.isFinite(s.vy)) airborneVy = s.vy;
      else if (s.grounded && !landing) airborneVy = 0;
      slideDust -= realDt;
      if (s.slide && s.grounded && slideDust <= 0) {
        slideDust = 0.07;
        emit("dust", player.position.x, player.position.y, player.position.z, 1, 0.25);
      }
    }
    const alive = stepParticles(realDt);

    // Blade trail over the core's hit sector, in step with its active window.
    const pose = snap?.player;
    const fxInfo = pose && attackFx(pose.action);
    const at = fxInfo && attackStage(pose);
    // Each core "attack" event starts a new swing; its arc is recorded once.
    if (events.some((e) => e.type === "attack")) attackInstance++;
    if (at && at.sweep > 0 && at.fade > 0) {
      writeTrail(pose.action, at.sweep, at.fade, pose.stance);
      trail.visible = true;
      // Record the visible arc once the sweep is complete (first frame at the end of active).
      if (at.sweep >= 1 && measuredInstance !== attackInstance) {
        measuredInstance = attackInstance;
        const m = readTrail();
        arcs[pose.action] = { ...m, stage: at.stage, count: (arcs[pose.action]?.count ?? 0) + 1, source: "live" };
      }
    } else trail.visible = false;
    trailState = { visible: trail.visible, attack: at ? pose.action : null, stage: at?.stage ?? null, sweep: at?.sweep ?? 0, fade: at?.fade ?? 0 };

    // Attack pose (and flinch) on the skinned Ronin's arm and chest controls.
    const attackPoseNow = at ? attackPose(pose) : null;
    lastPose = attackPoseNow ? { action: pose.action, stage: attackPoseNow.stage, phase: pose.phase } : null;
    const r = valley ? findRig() : null;
    if (r && (attackPoseNow || flinch)) {
      const p = attackPoseNow ?? { chestYaw: 0, chestPitch: 0, armPitch: 0, armRoll: 0, forearm: 0 };
      const f = flinch ? reactionEnvelope(flinch.age, flinch.r.duration) : 0;
      r.chest.rotateY(p.chestYaw);
      r.chest.rotateX(p.chestPitch + (flinch ? flinch.r.pitch * f : 0));
      if (flinch) r.chest.rotateZ(flinch.r.roll * f);
      r.arm.rotateX(p.armPitch);
      r.arm.rotateZ(p.armRoll);
      r.forearm.rotateX(p.forearm);
    }
    ctx.updateCloth?.();

    // Finisher cut: execution or a defeat cuts to a side shot (reduced motion: a still caption).
    if (valley && snap) {
      for (const e of events) {
        if (!CUT_EVENTS.includes(e.type)) continue;
        const victim = enemyById(e.id);
        if (!victim) continue;
        if (reduced) {
          captionLeft = FINISHER_CUT.seconds;
          continue;
        }
        // Take the side nearer the current view, so the cut never crosses the line of action.
        const shots = [1, -1].map((side) => finisherShot(player.position, victim, side));
        const near = (shot) => Math.abs(Math.atan2(Math.sin(shot.yaw - (s?.yaw ?? 0)), Math.cos(shot.yaw - (s?.yaw ?? 0))));
        cut = { shot: near(shots[0]) <= near(shots[1]) ? shots[0] : shots[1], left: FINISHER_CUT.seconds, reason: e.type, target: e.id };
      }
      if (snap.player.health <= 0 && cut) cut.left = 0;
    }
    if (caption) caption.hidden = !(captionLeft > 0);
    captionLeft = Math.max(0, captionLeft - realDt);
    if (cut && (cut.left <= 0 || !valley || reduced)) cut = null;

    if (cut) {
      const { pivot, yaw, pitch, distance } = cut.shot;
      const eye = placeOrbitCamera(pivot, yaw, pitch, distance, floor, obstacles());
      camera.position.set(eye.x, eye.y, eye.z);
      camera.up.set(0, 1, 0);
      camera.lookAt(pivot.x, pivot.y, pivot.z);
      cut.left -= fxDt;
      framingWeight = 0;
    } else if (valley && snap && s) {
      // Lock-on group framing, blended over the camera system's orbit.
      const g = snap.targetId ? groupFraming(player.position, snap.enemies, snap.targetId) : null;
      if (g) framing = g;
      const goal = g ? 1 : 0;
      framingWeight = reduced ? goal : framingWeight + (goal - framingWeight) * (1 - Math.exp(-4 * realDt));
      if (framingWeight < 1e-3 && !g) framing = null;
      if (framing && framingWeight >= 1e-3) {
        const w = framingWeight;
        const pivot = {
          x: player.position.x + (framing.focus.x - player.position.x) * w,
          y: player.position.y + 1.3,
          z: player.position.z + (framing.focus.z - player.position.z) * w,
        };
        const eye = placeOrbitCamera(pivot, s.yaw, s.pitch, BASE_DISTANCE + framing.extra * w, floor, obstacles());
        camera.getWorldDirection(baseDir);
        camera.position.set(eye.x, eye.y, eye.z);
        const dir = placeLook(pivot, eye, s.pitch);
        dir.lerp(baseDir, 1 - w).normalize();
        camera.up.set(0, 1, 0);
        camera.lookAt(eye.x + dir.x, eye.y + dir.y, eye.z + dir.z);
      }
    }

    // Point sprites scale with the drawing buffer and the field of view.
    if (c.renderer?.domElement) {
      particleMaterial.uniforms.scale.value =
        c.renderer.domElement.height / (2 * Math.tan(T.MathUtils.degToRad(camera.fov) / 2));
    }
    return alive;
  }

  const api = {
    /** Live presentation state for the browser suites (detached copies). */
    get state() {
      return {
        trail: { ...trailState },
        arcs: JSON.parse(JSON.stringify(arcs)),
        pose: lastPose && { ...lastPose },
        cut: cut ? { reason: cut.reason, target: cut.target, left: cut.left } : null,
        caption: captionLeft > 0,
        framing: { weight: framingWeight, members: framing?.members ?? [], extra: framing?.extra ?? 0 },
        reactions: [...reactions.entries()].map(([id, rx]) => ({ id, from: rx.r.from, age: rx.age })),
        particles: pool.filter((p) => p.life > 0).map((p) => p.kind),
        hitStop: stopLeft,
      };
    },
    /**
     * Draws the trail of `name` at the end of its active window (full sweep) around the player's
     * current transform and measures it in world space; the next frame redraws the live trail.
     * Used by the combat browser suite for attacks it cannot reach by input.
     */
    measureArc(name, stance = "blade") {
      if (!attackFx(name)) return null;
      writeTrail(name, 1, 1, stance);
      return { ...readTrail(), source: "probe" };
    },
  };

  function dispose() {
    for (const rx of reactions.values()) if (rx.node) rx.node.rotation.x = rx.node.rotation.z = 0;
    reactions.clear();
    trail.removeFromParent();
    particles.removeFromParent();
    trailGeometry.dispose();
    trailMaterial.dispose();
    particleGeometry.dispose();
    particleMaterial.dispose();
    caption?.remove();
  }

  return { frame, api, dispose };
}
