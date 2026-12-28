// The Ronin's upper-body and flight motion, written by hand as poses in code. No footage,
// capture or imported animation is involved.
//
// Poses use the gameplay controls' own frame (+Y up, +Z forward), in radians:
//   thigh x < 0 swings forward, shin x > 0 bends the knee, arm x < 0 swings forward,
//   forearm x < 0 bends the elbow, torso x > 0 leans forward, `out` lifts an arm sideways.
// The gait solver owns the planted legs and the run, so ground clips only pose the upper body.
import { AnimationClip, Euler, Matrix4, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from "three";

const RATE = 60;
const TURN = Math.PI * 2;
export const RONIN_CLIPS = Object.freeze({
  idle: "Idle", walk: "Walk", standingJump: "Standing jump", runningJump: "Running jump", landing: "Landing",
});

const wave = (t, cycles = 1, offset = 0) => Math.sin(TURN * (t * cycles + offset));

// A relaxed stand: slow breathing, a slower weight shift, and a head that settles against both.
// `t` runs 0..1 over the loop; whole cycle counts make the ends meet.
function idlePose(t) {
  const breath = wave(t, 2), drift = wave(t, 1, .1), look = wave(t, 1, .35);
  const arm = side => ({ x: -.05 + .012 * breath + .012 * side * drift, out: .045 + .010 * breath });
  return {
    Control_spine: [.018 + .006 * breath, .014 * drift, .012 * drift],
    WarriorChest: [.022 - .020 * breath, .018 * drift, -.008 * drift],
    Control_neck: [.010 + .008 * breath, .030 * look, -.004 * drift],
    WarriorHead: [.020 + .010 * breath, .045 * look, -.006 * drift],
    Control_shoulderR: [0, 0, -.018 * breath], Control_shoulderL: [0, 0, .018 * breath],
    LeftArm: arm(-1), RightArm: arm(1),
    LeftForearm: [-.24 - .020 * breath, 0, 0], RightForearm: [-.27 - .015 * breath, 0, 0],
    LeftGrip: [-.03, 0, 0], RightGrip: [-.03, 0, 0],
  };
}

// One full stride. `t` is the gait solver's phase: the left foot strikes at 0, the right at .5.
// Each arm swings against its own leg, and the elbow and wrist trail the shoulder.
function walkPose(t) {
  const lead = Math.cos(TURN * t), bob = Math.cos(TURN * 2 * (t - .06)), sway = Math.sin(TURN * t);
  const trail = Math.cos(TURN * (t - .07)), lag = Math.cos(TURN * (t - .12));
  // The sword arm (right) carries weight and swings less.
  const arm = (side, reach) => ({ x: -.04 - side * reach * lead, out: .055 + .012 * bob });
  const elbow = (side, bend) => [-.27 - bend * (.5 + .5 * side * trail), 0, 0];
  return {
    Control_spine: [.030 + .008 * bob, .035 * lead, -.018 * sway],
    WarriorChest: [.034 + .010 * bob, -.085 * lead, .022 * sway],
    Control_neck: [-.012 - .006 * bob, .022 * lead, -.003 * sway],
    WarriorHead: [-.018 - .008 * bob, .030 * lead, -.003 * sway],
    Control_shoulderR: [0, -.030 * lead, 0], Control_shoulderL: [0, -.030 * lead, 0],
    LeftArm: arm(-1, .34), RightArm: arm(1, .25),
    LeftForearm: elbow(-1, .26), RightForearm: elbow(1, .18),
    LeftGrip: [-.04 + .05 * lag, 0, 0], RightGrip: [-.04 - .03 * lag, 0, 0],
  };
}

const arm = (x, out) => ({ x, out });
// Straight up: push off long, gather the knees at the top, then reach down for the ground.
const standingJump = [
  [0, {
    Control_spine: [-.02, 0, 0], WarriorChest: [-.04, 0, 0], Control_neck: [-.02, 0, 0], WarriorHead: [-.06, 0, 0],
    LeftArm: arm(-.45, .14), RightArm: arm(-.38, .12), LeftForearm: [-.50, 0, 0], RightForearm: [-.50, 0, 0],
    LeftLeg: [.06, 0, 0], RightLeg: [.02, 0, 0], LeftShin: [.10, 0, 0], RightShin: [.12, 0, 0],
    LeftFoot: [.50, 0, 0], RightFoot: [.46, 0, 0], Control_toeL: [-.15, 0, 0], Control_toeR: [-.15, 0, 0],
  }],
  [.24, {
    Control_spine: [.06, 0, 0], WarriorChest: [.10, .03, 0], Control_neck: [-.02, 0, 0], WarriorHead: [-.06, -.02, 0],
    LeftArm: arm(-.72, .26), RightArm: arm(-.60, .22), LeftForearm: [-.72, 0, 0], RightForearm: [-.70, 0, 0],
    LeftLeg: [-.58, 0, 0], RightLeg: [-.72, 0, 0], LeftShin: [1.02, 0, 0], RightShin: [1.16, 0, 0],
    LeftFoot: [.22, 0, 0], RightFoot: [.20, 0, 0],
  }],
  [.46, {
    Control_spine: [.05, 0, 0], WarriorChest: [.10, .02, 0], Control_neck: [.04, 0, 0], WarriorHead: [.08, 0, 0],
    LeftArm: arm(-.42, .34), RightArm: arm(-.36, .30), LeftForearm: [-.55, 0, 0], RightForearm: [-.55, 0, 0],
    LeftLeg: [-.34, 0, 0], RightLeg: [-.40, 0, 0], LeftShin: [.56, 0, 0], RightShin: [.62, 0, 0],
    LeftFoot: [.06, 0, 0], RightFoot: [.06, 0, 0],
  }],
  [.66, {
    Control_spine: [.04, 0, 0], WarriorChest: [.09, 0, 0], Control_neck: [.05, 0, 0], WarriorHead: [.10, 0, 0],
    LeftArm: arm(-.26, .32), RightArm: arm(-.24, .28), LeftForearm: [-.48, 0, 0], RightForearm: [-.48, 0, 0],
    LeftLeg: [-.22, 0, 0], RightLeg: [-.26, 0, 0], LeftShin: [.36, 0, 0], RightShin: [.40, 0, 0],
    LeftFoot: [.02, 0, 0], RightFoot: [.02, 0, 0],
  }],
];

// Off the left foot: the right knee drives, the left leg trails, and the arms oppose the legs.
const runningJump = [
  [0, {
    Control_spine: [.05, -.05, 0], WarriorChest: [.16, .14, 0], Control_neck: [-.03, -.04, 0], WarriorHead: [-.10, -.06, 0],
    LeftArm: arm(-.50, .09), RightArm: arm(.42, .08), LeftForearm: [-1.05, 0, 0], RightForearm: [-.70, 0, 0],
    LeftLeg: [.42, 0, 0], RightLeg: [-.92, 0, 0], LeftShin: [.24, 0, 0], RightShin: [1.24, 0, 0],
    LeftFoot: [.52, 0, 0], RightFoot: [.10, 0, 0], Control_toeR: [-.18, 0, 0],
  }],
  [.22, {
    Control_spine: [.05, -.06, 0], WarriorChest: [.10, .16, 0], Control_neck: [-.02, -.05, 0], WarriorHead: [-.05, -.06, 0],
    LeftArm: arm(-.92, .20), RightArm: arm(.44, .22), LeftForearm: [-.86, 0, 0], RightForearm: [-.66, 0, 0],
    LeftLeg: [.52, 0, 0], RightLeg: [-1.10, 0, 0], LeftShin: [.78, 0, 0], RightShin: [.92, 0, 0],
    LeftFoot: [.44, 0, 0], RightFoot: [.06, 0, 0],
  }],
  [.48, {
    Control_spine: [.06, -.02, 0], WarriorChest: [.13, .07, 0], Control_neck: [.02, -.02, 0], WarriorHead: [.03, -.03, 0],
    LeftArm: arm(-.58, .28), RightArm: arm(.16, .30), LeftForearm: [-.70, 0, 0], RightForearm: [-.60, 0, 0],
    LeftLeg: [.20, 0, 0], RightLeg: [-.78, 0, 0], LeftShin: [.92, 0, 0], RightShin: [.46, 0, 0],
    LeftFoot: [.24, 0, 0], RightFoot: [-.04, 0, 0],
  }],
  [.72, {
    Control_spine: [.06, 0, 0], WarriorChest: [.13, .02, 0], Control_neck: [.03, 0, 0], WarriorHead: [.05, 0, 0],
    LeftArm: arm(-.32, .28), RightArm: arm(-.04, .28), LeftForearm: [-.62, 0, 0], RightForearm: [-.56, 0, 0],
    LeftLeg: [-.04, 0, 0], RightLeg: [-.54, 0, 0], LeftShin: [.80, 0, 0], RightShin: [.28, 0, 0],
    LeftFoot: [.12, 0, 0], RightFoot: [-.10, 0, 0],
  }],
];

// The torso folds over the bent legs, then stands back up into the idle pose.
const landing = [
  [0, standingJump.at(-1)[1]],
  [.12, {
    Control_spine: [.13, 0, 0], WarriorChest: [.24, 0, 0], Control_neck: [-.06, 0, 0], WarriorHead: [-.14, 0, 0],
    LeftArm: arm(-.30, .24), RightArm: arm(-.26, .22), LeftForearm: [-.66, 0, 0], RightForearm: [-.62, 0, 0],
  }],
  [.32, {
    Control_spine: [.07, 0, 0], WarriorChest: [.12, 0, 0], Control_neck: [-.02, 0, 0], WarriorHead: [-.05, 0, 0],
    LeftArm: arm(-.12, .12), RightArm: arm(-.12, .11), LeftForearm: [-.40, 0, 0], RightForearm: [-.40, 0, 0],
  }],
  [.6, idlePose(0)],
];

const angles = (name, pose = [0, 0, 0]) => Array.isArray(pose) ? pose :
  [pose.x, 0, (name.startsWith("Left") ? -1 : 1) * pose.out];

// Monotone cubic (Fritsch-Carlson) through the keys: eased, and never past a written pose.
function between(keys, name, axis, time) {
  const v = keys.map(([, pose]) => angles(name, pose[name])[axis]);
  let k = keys.length - 2;
  while (k > 0 && time < keys[k][0]) k--;
  const slope = i => (v[i + 1] - v[i]) / (keys[i + 1][0] - keys[i][0]);
  const tangent = i => {
    if (i === 0 || i === keys.length - 1) return 0;
    const a = slope(i - 1), b = slope(i);
    return a * b <= 0 ? 0 : 2 * a * b / (a + b);
  };
  const span = keys[k + 1][0] - keys[k][0], s = Math.min(1, Math.max(0, (time - keys[k][0]) / span));
  return v[k] * (1 + 2 * s) * (1 - s) ** 2 + v[k + 1] * s * s * (3 - 2 * s) +
    span * (tangent(k) * s * (1 - s) ** 2 + tangent(k + 1) * s * s * (s - 1));
}
const keyed = keys => (time, name) => [0, 1, 2].map(axis => between(keys, name, axis, time));
const looped = (pose, duration) => (time, name) => angles(name, pose((time / duration) % 1)[name]);

const IDLE_SECONDS = 8;
const CLIPS = [
  { name: RONIN_CLIPS.idle, duration: IDLE_SECONDS, loop: true, at: looped(idlePose, IDLE_SECONDS) },
  { name: RONIN_CLIPS.walk, duration: 1, loop: true, gait: true, at: looped(walkPose, 1) },
  { name: RONIN_CLIPS.standingJump, duration: .66, at: keyed(standingJump) },
  { name: RONIN_CLIPS.runningJump, duration: .72, at: keyed(runningJump) },
  { name: RONIN_CLIPS.landing, duration: .6, at: keyed(landing) },
];

/**
 * Build the clips for a mounted Ronin rig, before anything has posed it. Each written pose turns
 * a gameplay control from its rest; the tracks store the matching pose of the skin bone under it.
 */
export function createRoninClips(scene) {
  const controls = [];
  scene.getObjectByName("RoninRig").traverse(bone => {
    if (!bone.userData.rest) return;
    bone.updateMatrix();
    const control = bone.parent, parent = controls.find(c => c.control === control.parent);
    controls.push({ bone, control, toBone: bone.matrix.clone(), fromParent: (parent?.toBone ?? new Matrix4()).clone().invert() });
  });
  const pose = new Matrix4(), turn = new Quaternion(), euler = new Euler();
  const position = new Vector3(), rotation = new Quaternion(), scale = new Vector3();
  return CLIPS.map(({ name, duration, loop = false, gait = false, at }) => {
    const frames = Math.round(duration * RATE);
    const times = Array.from({ length: frames + 1 }, (_, i) => i * duration / frames);
    const tracks = controls.flatMap(({ bone, control, toBone, fromParent }) => {
      const positions = [], rotations = [], last = new Quaternion(0, 0, 0, 0);
      for (const time of times) {
        turn.setFromEuler(euler.set(...at(time, control.name))).premultiply(control.quaternion);
        pose.compose(control.position, turn, control.scale).premultiply(fromParent).multiply(toBone)
          .decompose(position, rotation, scale);
        if (rotation.dot(last) < 0) rotation.set(-rotation.x, -rotation.y, -rotation.z, -rotation.w);
        last.copy(rotation);
        positions.push(...position.toArray());
        rotations.push(...rotation.toArray());
      }
      return [new VectorKeyframeTrack(`${bone.name}.position`, times, positions),
        new QuaternionKeyframeTrack(`${bone.name}.quaternion`, times, rotations)];
    });
    const clip = new AnimationClip(name, duration, tracks);
    clip.userData = { loop, gait };
    return clip;
  });
}
