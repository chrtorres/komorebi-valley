// Authored traversal routes: plain data the headless feasibility check
// (scripts/traversal-feasibility.mjs) and the browser suite (scripts/traversal-browser.mjs)
// play through the game's own movement code with scripted input.
//
// A route has a start, a script of input segments and a goal. Each segment holds its input
// until its `until` condition is met (or `limit` seconds pass, which fails the route):
//   move: [x, z] world direction | toward: [x, z] point     sprint: hold Shift / RT
//   jump: press at segment start    crouch: "press" (slide key tap) | "hold" (pressed and held)
//   light: press at segment start
// Conditions (all keys must hold; `any` takes a list):
//   t (s in segment), grounded, move (traversal move name), x/y/z/vy {lt, gt},
//   near {solid, within} (m from the body centre to the solid's face), dist {to: [x, z], lt},
//   onTop (solid name), onRoof (the shrine roof).
// `requires` lists moves the route cannot be completed without: the check disables each in
// turn and expects a failure.
import { COURSE } from "./free-run-course.js";

const Y = COURSE.yard;
const C = Y.chimney, chimneyX = (C.x0 + C.x1) / 2, alleyZ = (C.wallZ + C.terraceZ0) / 2;
const W = COURSE.wall, entrance = Math.max(W.x0, W.x1), corridor = W.z + W.thickness / 2 + .5;
const [post1, post2, post3] = COURSE.posts;

export const ROUTES = Object.freeze([
  {
    id: "slide-beam",
    name: "Slide under the low beam",
    start: { x: Y.beam.x + 5, z: Y.beam.z },
    script: [
      { move: [-1, 0], sprint: true, until: { x: { lt: Y.beam.x + 1.6 } } },
      { move: [-1, 0], sprint: true, crouch: "press", until: { x: { lt: Y.beam.x - 2.4 }, grounded: true } },
    ],
    goal: { x: { lt: Y.beam.x - 2.4 }, z: { gt: Y.beam.z - .5, lt: Y.beam.z + .5 }, grounded: true },
    timeout: 6,
    requires: ["slide"],
  },
  {
    id: "high-hurdle",
    name: "High-jump the bamboo hurdle",
    start: { x: Y.fence.x + 9, z: Y.fence.z },
    script: [
      { move: [-1, 0], sprint: true, until: { x: { lt: Y.fence.x + 1.75 } } },
      { move: [-1, 0], sprint: true, crouch: "hold", jump: true, until: { x: { lt: Y.fence.x - 2.5 }, grounded: true } },
    ],
    goal: { x: { lt: Y.fence.x - 2.5 }, z: { gt: Y.fence.z - .5, lt: Y.fence.z + .5 }, grounded: true },
    timeout: 6,
    requires: ["sprint", "highJump"],
  },
  {
    id: "hedge-leap",
    name: "Long-jump the sasa hedge",
    start: { x: Y.hedge.x + Y.hedge.length / 2 + 9, z: Y.hedge.z },
    script: [
      { move: [-1, 0], sprint: true, until: { x: { lt: Y.hedge.x + Y.hedge.length / 2 + .9 } } },
      // Sprint released at the press: the run-up carried, not the held button, sets the
      // takeoff (without the long jump the base rule gives a released sprint the standing jump).
      { move: [-1, 0], jump: true, until: { x: { lt: Y.hedge.x - Y.hedge.length / 2 - 1.2 }, grounded: true } },
    ],
    // In the lane: a body that drops into the hedge is pushed out sideways, not across.
    goal: { x: { lt: Y.hedge.x - Y.hedge.length / 2 - 1.2 }, z: { gt: Y.hedge.z - .5, lt: Y.hedge.z + .5 }, grounded: true },
    timeout: 6,
    requires: ["sprint", "longJump"],
  },
  {
    id: "terrace-shimmy",
    name: "Catch the terrace lip, shimmy past the parapet and climb",
    start: { x: Y.terrace.x0 + 4, z: -49.8 },
    script: [
      { move: [-1, 0], until: { x: { lt: Y.terrace.x0 + 1.5 } } },
      { move: [-1, 0], jump: true, until: { move: "hang" }, limit: 2 },
      { move: [0, 0], until: { t: .3 } },
      { move: [0, 1], until: { z: { gt: Y.terrace.parapet.z1 + .45 } }, limit: 8 },
      { move: [-1, 0], until: { onTop: "yard-terrace" }, limit: 3 },
    ],
    goal: { onTop: "yard-terrace" },
    timeout: 10,
    requires: ["ledgeGrab", "shimmy", "climb"],
  },
  {
    id: "chimney-kicks",
    name: "Wall-kick up the chimney onto the terrace",
    start: { x: chimneyX, z: alleyZ },
    script: [
      { move: [0, -1], jump: true, until: { near: { solid: "yard-kick-wall", within: .5 }, t: .1 }, limit: 1 },
      { move: [0, 1], jump: true, until: { any: [{ near: { solid: "yard-kick-terrace", within: .5 } }, { move: "hang" }] }, limit: 1 },
      { move: [0, -1], jump: true, until: { any: [{ near: { solid: "yard-kick-wall", within: .5 } }, { move: "hang" }] }, limit: 1 },
      { move: [0, 1], jump: true, until: { any: [{ near: { solid: "yard-kick-terrace", within: .5 } }, { move: "hang" }] }, limit: 1 },
      { move: [0, -1], jump: true, until: { any: [{ near: { solid: "yard-kick-wall", within: .5 } }, { move: "hang" }] }, limit: 1 },
      { move: [0, 1], jump: true, until: { any: [{ move: "hang" }, { move: "climb" }] }, limit: 1.5 },
      { move: [0, 1], until: { onTop: "yard-kick-terrace" }, limit: 3 },
    ],
    goal: { onTop: "yard-kick-terrace" },
    timeout: 10,
    requires: ["wallKick", "climb"],
  },
  {
    id: "drop-roll",
    name: "Run off the chimney terrace (a 4.5 m drop) and roll out at speed",
    start: { x: chimneyX - 1, z: C.terraceZ0 + .8, on: "yard-kick-terrace" },
    script: [
      { move: [0, 1], until: { z: { gt: -44.8 }, grounded: true } },
    ],
    goal: { z: { gt: -44.8 }, grounded: true },
    timeout: 3,
    requires: ["roll"],
  },
  {
    id: "cloister-wall-run",
    name: "Sprint the corridor, run the cloister wall and wall-jump onto the roof",
    start: { x: entrance - .65, z: corridor },
    script: [
      { move: [-1, 0], sprint: true, until: { x: { lt: entrance - 2.3 } } },
      { move: [-1, 0], sprint: true, jump: true, until: { move: "wallRun", x: { lt: entrance - 3.7 } }, limit: 2 },
      { move: [0, 1], sprint: true, jump: true, until: { onRoof: true }, limit: 4 },
    ],
    goal: { onRoof: true },
    timeout: 9,
    requires: ["sprint", "wallRun", "ledgeGrab", "climb"],
  },
  {
    id: "post-hop",
    name: "Leap from the path onto the first post, then standing hops with catch-and-pull-ups",
    start: { x: post1[0] + 2.9, z: post1[1] },
    script: [
      { toward: [post1[0], post1[1]], until: { dist: { to: [post1[0], post1[1]], lt: 2.1 } } },
      { toward: [post1[0], post1[1]], jump: true, until: { onTop: "post-1" }, limit: 3 },
      // Walk to the rim, stand still, then jump from rest: the rims are beyond a standing jump.
      { toward: [post2[0], post2[1]], until: { dist: { to: [post2[0], post2[1]], lt: 3 } }, limit: 3 },
      { move: [0, 0], until: { t: .6 } },
      { toward: [post2[0], post2[1]], jump: true, until: { onTop: "post-2" }, limit: 3 },
      { toward: [post3[0], post3[1]], until: { dist: { to: [post3[0], post3[1]], lt: 3 } }, limit: 3 },
      { move: [0, 0], until: { t: .6 } },
      { toward: [post3[0], post3[1]], jump: true, until: { onTop: "post-3" }, limit: 3 },
    ],
    goal: { onTop: "post-3" },
    timeout: 14,
    requires: ["mantle"],
  },
]);
