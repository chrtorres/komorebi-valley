// The skin bone axes come from Blender. The game solves IK and sockets in +Y-up,
// +Z-forward frames. The packaged warrior.glb already parents each skin bone (and
// its inverse bind) under such a control: the gameplay socket (LeftLeg > LeftShin >
// LeftFoot, ...) or a "Control_<bone>" node for the spine, neck, shoulders and toes.
// Each moved bone keeps its Blender-frame rest transform in extras.rest; the mixer
// samples a twin of that anatomical chain and a fixed change of basis maps each
// sample into its control's frame.
import { AnimationMixer, Group, LoopOnce, Matrix4, Quaternion, Vector3 } from "three";

import { RONIN_CLIPS } from "./ronin-clips.js";

function bindControls(scene) {
  const armature = scene.getObjectByName("RoninRig");
  const sampleRoot = new Group();
  const controls = [];
  const byControl = new Map();
  // Traversal visits a parent control (and so its bone) before any child control.
  armature.traverse(bone => {
    const rest = bone.userData.rest;
    if (!rest) return;
    const control = bone.parent;
    const parent = byControl.get(control.parent);
    const sample = new Group();
    sample.name = bone.name;
    sample.position.fromArray(rest.translation);
    sample.quaternion.fromArray(rest.rotation);
    sample.scale.fromArray(rest.scale);
    (parent?.sample ?? sampleRoot).add(sample);
    bone.updateMatrix();
    const binding = {
      control, sample, toBone: bone.matrix.clone(), fromBone: bone.matrix.clone().invert(),
      parentToBone: parent?.toBone ?? new Matrix4(),
      position: control.position.clone(), rotation: control.quaternion.clone(),
      displayed: control.quaternion.clone(),
      lower: /^(WarriorPelvis|(?:Left|Right)(Leg|Shin|Foot))$/.test(control.name) ||
        /^(root|toe)/.test(bone.name),
    };
    byControl.set(control, binding);
    controls.push(binding);
  });
  return { sampleRoot, controls };
}

// Crossfade time between clip states (s).
export const CROSSFADE = .16;
// Idle/walk switch around 0.12 m/s with hysteresis: a speed hovering at the threshold keeps
// the current state instead of restarting the walk clip every few frames.
export const IDLE_WALK = Object.freeze({ enter: .16, exit: .08 });
// Vertical speed (m/s, falling) below which the legs leave the flight clip for the stride solver.
export const LAND_READY = -1;
// Natural frequency (1/s) of that hand-back: over 99 % done 0.25 s after it starts.
export const LEG_HANDBACK = 28;

export function connectSkinnedRonin(scene, clips, proceduralSolver) {
  // Without clips (the running rubric, bare hierarchies) the procedural solver
  // drives the controls directly; the file already holds the control chain.
  const solve = proceduralSolver(scene);
  if (!clips.length) return solve;
  const { sampleRoot, controls } = bindControls(scene);
  const mixer = new AnimationMixer(sampleRoot);
  const actions = Object.fromEntries(clips.map(clip => {
    const action = mixer.clipAction(clip);
    if (!clip.userData.loop) {
      action.setLoop(LoopOnce, 1);
      action.clampWhenFinished = true;
    }
    return [clip.name, action];
  }));
  const sample = new Matrix4(), position = new Vector3(), rotation = new Quaternion(), scale = new Vector3();
  let state, airClip, active, landTime = 0, upperMix = 0, legMix = 0, legRate = 0;
  const animate = motion => {
    const { dt, landed, grounded, vertical, distance, reset } = motion;
    const speed = dt > 0 ? distance / dt : 0;
    if (reset) {
      mixer.stopAllAction();
      active = state = undefined;
      landTime = upperMix = legMix = legRate = 0;
    }
    if (landed && grounded && !reset) landTime = .32;
    else landTime = grounded ? Math.max(0, landTime - dt) : 0;
    if (!grounded && state !== "jump" && state !== "air") {
      airClip = motion.leap || speed > 2.4 ? RONIN_CLIPS.runningJump : RONIN_CLIPS.standingJump;
    }
    const next = !grounded ? (vertical > .2 ? "jump" : "air") : landTime > 0 ? "land" :
      speed > (state === "run" ? 2.2 : 2.6) ? "run" :
      speed > (state === "walk" || state === "run" ? IDLE_WALK.exit : IDLE_WALK.enter) ? "walk" : "idle";
    const clip = { idle: RONIN_CLIPS.idle, walk: RONIN_CLIPS.walk, jump: airClip, air: airClip, land: RONIN_CLIPS.landing }[next];
    const action = actions[clip];
    if (action !== active) {
      if (action) {
        action.reset().play();
        if (active) action.fadeIn(CROSSFADE);
      }
      active?.fadeOut(CROSSFADE);
      active = action;
    }
    state = next;
    if (active?.getClip().userData.gait) {
      // The arms read the stride solver's own phase, so they always oppose the legs.
      active.timeScale = 0;
      active.time = solve.gaitPhase() * active.getClip().duration;
    }
    if (active && !grounded) {
      // Long glides can outlast the clip. Hold the last flight pose until
      // the player system reports a ground impact, even when vertical speed is zero.
      active.time = Math.min(active.time, active.getClip().duration - dt);
    }
    mixer.update(dt);

    for (const b of controls) {
      b.control.position.copy(b.position);
      b.control.quaternion.copy(b.rotation);
    }
    solve(motion);
    // Planted legs and the pelvis follow the world-space stride solver on the
    // ground. Committed swings, vaults and the athletic run own the full pose.
    const authored = !!action && !motion.committedFacing && motion.vault == null;
    const blend = 1 - Math.exp(-dt * 18);
    upperMix += (Number(authored) - upperMix) * blend;
    // Falling toward a landing, the legs hand back to the planted-stride solver before
    // touchdown, so the soles plant where they land instead of riding the flight clip
    // while the root travels on.
    const legTarget = Number(authored && !grounded && vertical > LAND_READY);
    if (!grounded && legTarget === 0 && !reset) {
      // In the air the hand-back is a critically damped ease (no step in blend speed), so the
      // pelvis, and the sword with it, glides off the clip and is on the solver by touchdown.
      const e = Math.exp(-LEG_HANDBACK * dt), k = legRate + LEG_HANDBACK * legMix;
      legMix = (legMix + k * dt) * e;
      legRate = (legRate - LEG_HANDBACK * k * dt) * e;
    } else {
      legMix += (legTarget - legMix) * blend;
      legRate = 0;
    }
    for (const b of controls) {
      const { control } = b;
      b.position.copy(control.position);
      b.rotation.copy(control.quaternion);
      const weight = b.lower ? legMix : upperMix;
      if (weight >= .0001) {
        b.sample.updateMatrix();
        sample.multiplyMatrices(b.parentToBone, b.sample.matrix).multiply(b.fromBone).decompose(position, rotation, scale);
        // Preserve some head counterbalance under the clip's neck motion.
        const mix = control.name === "WarriorHead" ? weight * .75 : weight;
        control.quaternion.slerp(rotation, mix);
        // Root travel and vertical flight are integrated by the player.
        if (control.name !== "WarriorPelvis") control.position.lerp(position, mix);
      }
      // The wrists and shoulders can turn sharply around takeoff. Limit the
      // displayed joint's angular travel across the cut while the IK solver
      // continues to advance from its own unfiltered pose.
      if (reset || weight < .0001) b.displayed.copy(control.quaternion);
      else b.displayed.rotateTowards(control.quaternion, (b.lower ? 14 : 5.5) * dt);
      control.quaternion.copy(b.displayed);
    }
    return state;
  };
  // Inspection for tests: each clip's effective blend weight after the last update.
  animate.clipWeights = () => Object.fromEntries(Object.entries(actions).map(([name, a]) =>
    [name, { weight: a.getEffectiveWeight(), scheduled: a.isScheduled() }]));
  return animate;
}
