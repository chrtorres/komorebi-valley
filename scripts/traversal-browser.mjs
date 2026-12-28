// Browser check of the traversal moveset in the running game: every authored route in
// src/traversal-routes.js, plus the traversal strikes, a hard-landing stagger and coyote
// time, each played once from the keyboard and once from a simulated standard-mapped Xbox
// pad. Input is injected per rendered frame at a fixed 60 Hz clock, so the run follows the
// same script as the headless feasibility check. The pad is synthetic: this is not a
// physical-controller check.
//
// BASE_URL (required; never the owner's preview on 5191), EVIDENCE_DIR (outside the
// repository), BROWSER_GPU=1 for hardware WebGL.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { COURSE } from "../src/free-run-course.js";
import { ROUTES } from "../src/traversal-routes.js";

const baseURL = process.env.BASE_URL;
assert(baseURL, "BASE_URL is required (start a preview on any port but 5191)");
assert(!/:5191(\/|$)/.test(baseURL), "port 5191 is the owner's preview; use another origin");
const repository = await realpath(fileURLToPath(new URL("..", import.meta.url)));
const evidence = process.env.EVIDENCE_DIR ? resolve(process.env.EVIDENCE_DIR) : await mkdtemp(join(tmpdir(), "valley-traversal-"));
const outside = (dir) => { const p = relative(repository, dir); return p === ".." || p.startsWith(`..${sep}`) || isAbsolute(p); };
assert(outside(evidence), "EVIDENCE_DIR must be outside the repository");
await mkdir(evidence, { recursive: true });

const route = (id) => ROUTES.find((r) => r.id === id);
const C = COURSE.yard.chimney, chimneyX = (C.x0 + C.x1) / 2;
// Extra scenarios in the route format: each passes when its goal holds and every `expect`
// entry was seen (a traversal move/event, or a combat action) during the run.
const SCENARIOS = [
  ...ROUTES.map((r) => ({ ...r, expect: [] })),
  {
    id: "slide-strike", name: "Light attack during a slide becomes the slide strike",
    start: route("slide-beam").start,
    script: [
      route("slide-beam").script[0],
      { move: [-1, 0], sprint: true, crouch: "press", until: { move: "slide" }, limit: .5 },
      { move: [-1, 0], light: true, until: { t: .4 } },
    ],
    goal: null, timeout: 5, expect: ["slideStrike", "combat:slideStrike"],
  },
  {
    id: "wall-kick-strike", name: "Light attack just after a wall-kick becomes the wall-kick strike",
    start: route("chimney-kicks").start,
    script: [
      route("chimney-kicks").script[0],
      { ...route("chimney-kicks").script[1], until: { t: .05 } },
      { move: [0, 1], light: true, until: { t: .4 } },
    ],
    goal: null, timeout: 4, expect: ["wallKick", "wallKickStrike", "combat:wallKickStrike"],
  },
  {
    id: "hard-landing-stagger", name: "Dropping 4.5 m without holding a direction staggers",
    start: route("drop-roll").start,
    script: [
      { move: [0, 1], until: { grounded: false } },
      { move: [0, 0], until: { grounded: true } },
      { move: [0, 0], until: { t: .2 } },
    ],
    goal: null, timeout: 4, expect: ["stagger"],
  },
  {
    id: "coyote-jump", name: "A jump pressed just after running off an edge still takes off",
    start: { x: chimneyX + 1, z: C.terraceZ1 - .9, on: "yard-kick-terrace" },
    script: [
      { move: [0, 1], until: { grounded: false } },
      { move: [0, 1], until: { t: 1 / 30 } },
      { move: [0, 1], jump: true, until: { vy: { gt: 1 } }, limit: .2 },
    ],
    goal: null, timeout: 3, expect: ["coyote"],
  },
  {
    id: "buffered-jump", name: "A jump pressed just before touchdown takes off on landing",
    start: route("drop-roll").start,
    script: [
      { move: [0, 1], until: { vy: { lt: -8.6 } } },
      { move: [0, 1], jump: true, until: { vy: { gt: 1 } }, limit: .5 },
    ],
    goal: null, timeout: 4, expect: ["jumpBuffer", "roll"],
  },
];

function installFixtures({ save, saveKey }) {
  const button = (pressed) => ({ pressed, touched: pressed, value: Number(pressed) });
  const pad = { id: "Xbox Controller (STANDARD GAMEPAD)", index: 0, mapping: "standard", connected: false,
    axes: [0, 0, 0, 0], timestamp: 0, buttons: Array.from({ length: 17 }, () => button(false)) };
  Object.defineProperty(navigator, "getGamepads", { value: () => pad.connected ? [pad] : [] });
  window.__traversalPad = pad;
  window.__button = button;
  // Fixed 60 Hz simulation clock regardless of the renderer's real frame rate.
  const requestFrame = window.requestAnimationFrame.bind(window);
  let previous, simulated;
  window.requestAnimationFrame = (callback) => requestFrame((now) => {
    if (now !== previous) { simulated = simulated === undefined ? now : simulated + 1000 / 60; previous = now; }
    callback(simulated ?? now);
  });
  if (!sessionStorage.getItem("traversal-seeded")) {
    localStorage.setItem(saveKey, JSON.stringify(save));
    sessionStorage.setItem("traversal-seeded", "1");
  }
}

/** Runs in the page: plays one scenario with keyboard events or the synthetic pad. */
function play({ scenario, input }) {
  const v = window.valley, pad = window.__traversalPad, button = window.__button;
  const solids = new Map(v.freeRun.course.solids.map((s) => [s.name, s]));
  const face = (s, x, z) => {
    if (s.kind === "cyl") return Math.hypot(x - s.cx, z - s.cz) - s.r;
    const dx = Math.max(Math.abs(x - s.cx) - s.hx, 0), dz = Math.max(Math.abs(z - s.cz) - s.hz, 0);
    return Math.hypot(dx, dz) || -Math.min(s.hx - Math.abs(x - s.cx), s.hz - Math.abs(z - s.cz));
  };
  const range = (value, { lt = Infinity, gt = -Infinity }) => value < lt && value > gt;
  const met = (cond, st, segT) => cond && Object.entries(cond).every(([key, want]) => {
    const [x, y, z] = st.position;
    if (key === "any") return want.some((c) => met(c, st, segT));
    if (key === "t") return segT >= want - 1e-9;
    if (key === "grounded") return st.grounded === want;
    if (key === "move") return st.traversal.move === want;
    if (key === "x" || key === "y" || key === "z") return range({ x, y, z }[key], want);
    if (key === "vy") return range(st.vertical, want);
    if (key === "near") return face(solids.get(want.solid), x, z) <= want.within;
    if (key === "dist") return Math.hypot(x - want.to[0], z - want.to[1]) < want.lt;
    if (key === "onTop") { const s = solids.get(want); return st.grounded && Math.abs(y - s.top) < .06 && face(s, x, z) < .05; }
    if (key === "onRoof") return st.grounded && v.freeRun.onRoof(x, y, z) === want;
    throw new Error(`unknown condition ${key}`);
  });
  const held = new Set();
  const key = (code, down) => {
    if (down === held.has(code)) return;
    if (down) held.add(code); else held.delete(code);
    window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code, bubbles: true }));
  };
  let taps = [];
  function apply(seg, edge, st) {
    let [dx, dz] = seg.move ?? (seg.toward ? [seg.toward[0] - st.position[0], seg.toward[1] - st.position[2]] : [0, 0]);
    const len = Math.hypot(dx, dz);
    if (len > 1) { dx /= len; dz /= len; }
    // Invert the game's camera-relative mapping (dx = mx cos + mz sin, dz = -mx sin + mz cos).
    const c = Math.cos(st.yaw), s = Math.sin(st.yaw);
    const mx = dx * c - dz * s, mz = dx * s + dz * c;
    if (edge) {
      taps = taps.filter((t) => t.frames > 0);
      // A button still down from the last tap is released for a frame before it is pressed again.
      const queue = (what) => {
        const busy = taps.find((t) => t.what === what);
        taps.push({ what, frames: 2, delay: busy ? busy.frames + 1 : 0 });
      };
      if (seg.jump) queue("jump");
      if (seg.light) queue("light");
      if (seg.crouch === "press") queue("crouch");
    }
    const tapped = new Set(taps.filter((t) => t.delay <= 0 && t.frames > 0).map((t) => t.what));
    const crouch = tapped.has("crouch") || seg.crouch === "hold";
    if (input === "keyboard") {
      key("KeyD", mx > .38); key("KeyA", mx < -.38); key("KeyS", mz > .38); key("KeyW", mz < -.38);
      key("ShiftLeft", !!seg.sprint); key("KeyX", crouch); key("Space", tapped.has("jump")); key("KeyJ", tapped.has("light"));
    } else {
      pad.connected = true;
      pad.axes = [mx, mz, 0, 0];
      const on = new Set([...(seg.sprint ? [7] : []), ...(crouch ? [10] : []), ...(tapped.has("jump") ? [0] : []), ...(tapped.has("light") ? [5] : [])]);
      pad.buttons = pad.buttons.map((_, i) => button(on.has(i)));
    }
    for (const t of taps) if (t.delay > 0) t.delay -= 1; else t.frames -= 1;
  }
  function release() {
    for (const code of [...held]) key(code, false);
    pad.axes = [0, 0, 0, 0];
    pad.buttons = pad.buttons.map(() => button(false));
  }
  return new Promise((done) => {
    let seg = 0, segT = 0, t = 0, edge = true, lastFrame = v.state.frames, minStamina = 100;
    const seen = new Set(), trace = [];
    const finish = (pass, reason) => { release(); done({ pass, reason, time: +t.toFixed(3), seen: [...seen].sort(), minStamina, trace: trace.slice(-240) }); };
    const tick = () => {
      const st = v.state;
      if (st.frames === lastFrame) { requestAnimationFrame(tick); return; }
      lastFrame = st.frames;
      if (t > 0) {
        segT += 1 / 60;
        for (const e of st.traversal.events) seen.add(e);
        if (st.traversal.move) seen.add(st.traversal.move);
        if (st.traversal.lastJump?.coyote) seen.add("coyote");
        if (st.traversal.lastJump?.buffered) seen.add("jumpBuffer");
        if (st.combat.player.action !== "idle") seen.add(`combat:${st.combat.player.action}`);
        minStamina = Math.min(minStamina, st.combat.player.stamina);
        trace.push([+t.toFixed(3), seg, ...st.position.map((n) => +n.toFixed(2)), st.traversal.move, st.grounded ? 1 : 0]);
        const segment = scenario.script[seg];
        if (segment && met(segment.until, st, segT)) { seg += 1; segT = 0; edge = true; }
        else if (segment?.limit && segT > segment.limit) return finish(false, `segment ${seg} did not finish in ${segment.limit} s`);
        // A route ends at its goal; a scenario without one ends when its script does.
        if (scenario.goal ? met(scenario.goal, st, segT) : seg >= scenario.script.length) {
          const missing = scenario.expect.filter((e) => !seen.has(e));
          return finish(missing.length === 0, missing.length ? `ended but never saw: ${missing.join(", ")}` : "goal reached");
        }
        if (t > scenario.timeout) return finish(false, "timeout");
      }
      apply(scenario.script[seg] ?? {}, edge, st);
      edge = false;
      t += 1 / 60;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

const gpu = process.env.BROWSER_GPU === "1";
const browser = await chromium.launch({
  args: gpu ? ["--no-sandbox", "--use-gl=angle", "--use-angle=gl"] : ["--no-sandbox", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const results = [];
try {
  for (const scenario of SCENARIOS) {
    for (const input of ["keyboard", "pad"]) {
      const first = scenario.script[0].move ?? [scenario.script[0].toward[0] - scenario.start.x, scenario.script[0].toward[1] - scenario.start.z];
      // Seed the camera so W / stick-up points along the first move: W = (-sin yaw, -cos yaw).
      const yaw = Math.atan2(-first[0], -first[1]);
      const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
      const page = await context.newPage();
      page.setDefaultTimeout(60_000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await context.addInitScript(installFixtures, { saveKey: "komorebi.journey.v1", save: { version: 1, position: [scenario.start.x, 0, scenario.start.z], lit: [], yaw } });
      const started = Date.now();
      let outcome;
      try {
        await page.goto(baseURL);
        await page.waitForFunction(() => window.valley?.state.frames > 5 && window.valley.player.getObjectByName("ValleyWarrior"));
        if (input === "pad") {
          await page.evaluate(() => { window.__traversalPad.connected = true; });
          await page.waitForFunction(() => document.querySelector("#controller")?.textContent.includes("Xbox connected"));
        }
        // Place the body at the start and let it settle (grounded, at rest).
        await page.evaluate(({ start }) => {
          const v = window.valley, s = start.on && v.freeRun.course.solids.find((o) => o.name === start.on);
          v.player.position.set(start.x, s ? s.top : v.world.height(start.x, start.z), start.z);
        }, { start: scenario.start });
        await page.waitForFunction(() => { const st = window.valley.state; return st.grounded && st.traversal.speed < .01; });
        await page.waitForTimeout(150);
        outcome = await page.evaluate(play, { scenario, input });
      } catch (error) {
        outcome = { pass: false, reason: error.message.split("\n")[0] };
      }
      if (errors.length) outcome = { ...outcome, pass: false, reason: `${outcome.reason}; page errors: ${errors.join(" | ")}` };
      const shot = `${scenario.id}-${input}.png`;
      await page.screenshot({ path: join(evidence, shot), timeout: 30_000 }).catch(() => {});
      results.push({ id: scenario.id, name: scenario.name, input, ...outcome, durationMs: Date.now() - started, screenshot: shot });
      console.log(`${outcome.pass ? "PASS" : "FAIL"} ${input} ${scenario.id}: ${outcome.reason} (${outcome.time ?? "-"} s; seen ${outcome.seen?.join(",") ?? "-"})`);
      await context.close();
    }
  }
} finally {
  await browser.close();
  const pass = results.length === SCENARIOS.length * 2 && results.every((r) => r.pass);
  await writeFile(join(evidence, "traversal-results.json"), JSON.stringify({
    baseURL, pass, input: "simulated (keyboard events and a synthetic standard-mapped pad); not physical hardware", results,
  }, null, 2));
  if (!pass) process.exitCode = 1;
}
