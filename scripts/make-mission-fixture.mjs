// Makes the mid-mission save fixture: drives the Ridge Signal through the real controller path
// (synthetic standard gamepad) to the shrine roof, then records the storage the build wrote.
// Run it against the build whose save you want to capture. BASE_URL, EVIDENCE_DIR, FIXTURE_OUT,
// FIXTURE_BUILD (label recorded in the fixture), BROWSER_GPU=1.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile, realpath } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const base = process.env.BASE_URL || "http://127.0.0.1:5193";
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `mission-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const repo = await realpath(fileURLToPath(new URL("..", import.meta.url)));
assert(path.relative(repo, await realpath(evidence)).startsWith(".."), "EVIDENCE_DIR must be outside the repository");
const args = process.env.BROWSER_GPU === "1" ? ["--use-gl=angle", "--use-angle=gl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const report = { base, checks: [], errors: [], timeline: [] };
const check = (name, ok, detail = "") => {
  report.checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` · ${detail}` : ""}`);
};

const browser = await chromium.launch({ args: ["--no-sandbox", ...args] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on("pageerror", (e) => report.errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") report.errors.push(m.text()); });
await page.addInitScript(() => {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  window.testPad = { connected: false, mapping: "standard", index: 0, buttons, axes: [0, 0, 0, 0] };
  Object.defineProperty(navigator, "getGamepads", { value: () => window.testPad.connected ? [window.testPad] : [] });
});
await page.goto(`${base}/?title=0`);
await page.waitForFunction(() => window.valley?.state.frames > 30 && window.valley.player.getObjectByName("ValleyWarrior"), null, { timeout: 90000 });

// ---------------------------------------------------------------- in-page autopilot
await page.evaluate(() => {
  const pad = window.testPad;
  const set = (i, on) => { pad.buttons[i] = { pressed: on, value: on ? 1 : 0 }; };
  const S = () => window.valley.state;
  // Hold for at least 90 ms and two rendered frames, so slow software rendering sees it.
  const tap = (i) => {
    set(i, true);
    const f0 = S().frames, t0 = performance.now();
    const up = () => S().frames >= f0 + 2 && performance.now() - t0 >= 90 ? set(i, false) : requestAnimationFrame(up);
    requestAnimationFrame(up);
  };
  function steer(wx, wz, sprint) {
    // Invert the game's camera-relative mapping so the stick pushes toward (wx, wz).
    const len = Math.hypot(wx, wz) || 1, c = Math.cos(S().yaw), s = Math.sin(S().yaw);
    const dx = wx / len, dz = wz / len;
    pad.axes[0] = c * dx - s * dz;
    pad.axes[1] = s * dx + c * dz;
    set(7, !!sprint);
  }
  function release() { pad.axes[0] = pad.axes[1] = 0; set(7, false); }
  window.pilot = {
    tap, release,
    /** Move toward `target` until `done(state)`; optional jump(state, distance) fires one jump. */
    go(target, { sprint = false, jump = null, jump2 = null, done, timeout = 15000, aim = null } = {}) {
      return new Promise((resolve, reject) => {
        const t0 = performance.now();
        let jumped = false, jumped2 = false, jumpedAt = 0, px = null, pz = 0, pt = 0, speed = 0;
        const tick = () => {
          const st = S(), [x, , z] = st.position, now = performance.now();
          if (px !== null && now > pt) speed = Math.hypot(x - px, z - pz) / ((now - pt) / 1000);
          px = x; pz = z; pt = now;
          // Rolling per-frame trace for failure diagnosis.
          const log = window.pilotLog ??= [];
          log.push([+(performance.now() - t0).toFixed(0), ...st.position.map((v) => +v.toFixed(2)), st.grounded ? 1 : 0, st.parkour.wallRun ? 1 : 0, st.parkour.mantle ? 1 : 0, pad.axes[0].toFixed(2), pad.axes[1].toFixed(2), pad.buttons[0].pressed ? 1 : 0, jumped ? 1 : 0, jumped2 ? 1 : 0]);
          if (log.length > 900) log.shift();
          const d = Math.hypot(target.x - x, target.z - z);
          if (done(st, d, speed)) { release(); return resolve({ ms: performance.now() - t0, position: st.position }); }
          if (performance.now() - t0 > timeout) { release(); return reject(new Error(`autopilot timeout toward ${JSON.stringify(target)} at ${JSON.stringify(st.position)} stage ${st.mission.stage}`)); }
          const a = aim ? aim(st) : target;
          // Real bodies cannot stop dead: release early enough to brake (4.5 m/s²) onto the spot.
          if (st.grounded && !jump && d < speed * speed / 9 + .25) release();
          else steer(a.x - x, a.z - z, sprint && !(st.grounded && d < 1.2 && st.position[1] > window.valley.world.height(x, z) + .8));
          // A missed jump is retried once back on the ground, as a player would.
          if (jumped && st.grounded && now - jumpedAt > 450) jumped = jumped2 = false;
          if (jump && !jumped && st.grounded && jump(st, d)) { jumped = true; jumpedAt = now; tap(0); }
          else if (jump2 && jumped && !jumped2 && !st.grounded && jump2(st, d)) { jumped2 = true; tap(0); }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    },
  };
});
const go = (target, opts) => page.evaluate(([t, o]) => {
  const fn = (src) => src && new Function("st", "d", "speed", src);
  return window.pilot.go(t, { ...o, jump: fn(o.jump), jump2: fn(o.jump2), done: fn(o.done), aim: o.aim && new Function("st", o.aim) });
}, [target, opts]);
const state = () => page.evaluate(() => window.valley.state);
// Screenshots are evidence, not checks: a stalled software renderer is recorded, not fatal.
const shot = (name) => page.screenshot({ path: path.join(evidence, `${name}.png`), timeout: 60000 })
  .catch((e) => report.timeline.push({ label: `screenshot ${name} skipped`, error: e.message.split("\n")[0] }));
const mark = async (label) => report.timeline.push({ label, t: Date.now(), state: await state() });

try {
  // Course geometry is read from the game, not duplicated here.
  const course = await page.evaluate(() => {
    const posts = [...window.valley.player.parent.getObjectByName("Free-run course").children]; // presence check
    return { posts: posts.length };
  });
  check("free-run course is in the scene", course.posts >= 6, `${course.posts} meshes`);
  await page.evaluate(() => { window.testPad.connected = true; });

  // Opening placement: stand at the watch marker (the only direct move in this run).
  await page.evaluate(() => {
    const { player, world } = window.valley, m = world.watchMarker;
    player.position.set(m.x, world.height(m.x, m.z + 1.2), m.z + 1.2);
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => window.pilot.tap(2));
  await page.waitForFunction(() => window.valley.state.mission.stage === 1);
  const notice = await page.locator("#notice").textContent();
  check("X at the watch marker begins the mission and keeps the marker lore", /cedar court/.test(notice) && /ridge beacon/.test(notice));
  await page.waitForTimeout(1200);
  await shot("01-mission-card");
  await mark("start");

  // 1 · Reach the cloister: run the lantern path to just east of the first post.
  const posts = await page.evaluate(() => window.valley.freeRun.course.solids
    .filter((s) => /^post-/.test(s.name)).map((s) => [s.cx, s.cz]));
  const approach = { x: posts[0][0] + 2.9, z: posts[0][1] };
  await go(approach, { sprint: true, done: "return st.mission.stage >= 2", timeout: 30000 });
  check("objective 1 reached on foot", (await state()).mission.stage === 2);
  await go(approach, { done: "return d < .35 && speed < .3", timeout: 9000 });
  await shot("02-cloister");

  // 2 · Free-run the posts: real-world jumps with pull-ups (geometry read from the game).
  for (const [i, [x, z]] of posts.entries()) {
    const startD = i === 0 ? null : Math.hypot(x - posts[i - 1][0], z - posts[i - 1][1]);
    await go({ x, z }, {
      // A running jump and pull-up onto the first post; then jump from each rim.
      sprint: i > 0,
      jump: i === 0 ? "return d < 2.1" : `return d < ${(startD - .65).toFixed(2)}`,
      // On top: grounded well above the terrain within the post's footprint.
      done: "return st.grounded && Math.hypot(st.position[0] - " + x + ", st.position[2] - " + z + ") < .8 && st.position[1] > " + `window.valley.world.height(${x}, ${z}) + .8`,
      timeout: 6000,
    });
    await page.evaluate(() => window.pilot.release());
    await page.waitForTimeout(250);
  }
  const onLast = await state();
  check("leapt and mantled all three stone posts", onLast.mission.stage === 3, `stage ${onLast.mission.stage}`);
  await shot("03-last-post");

  // 3 · Drop into the corridor north of the cloister wall, sprint, run the wall and kick
  // off north onto the eave.
  const wall = await page.evaluate(() => window.valley.freeRun.wall);
  const entrance = wall.cx + wall.hx;
  const lane = wall.cz + wall.hz + .5;
  // Step fully clear of the last post before braking. Turning back toward its rim
  // during the drop asks the character to mantle the post again.
  await go({ x: entrance - .65, z: lane }, {
    done: "return st.grounded && d < .35 && speed < .3 && st.position[1] < window.valley.world.height(st.position[0], st.position[2]) + .2",
    timeout: 9000,
  });
  const runsBeforeSprint = (await state()).mission.stats.wallRuns;
  const takeoff = entrance - 2.3, kick = takeoff - 1.4;
  const finish = { x: wall.cx - wall.hx - 2, z: lane };
  await go(finish, {
    sprint: true,
    jump: `return st.position[0] < ${takeoff}`,
    jump2: `return st.parkour.wallRun && st.position[0] < ${kick}`,
    aim: `return !st.grounded && !st.parkour.wallRun && st.position[0] < ${kick}
      ? { x: st.position[0], z: ${lane + 2} } : ${JSON.stringify(finish)}`,
    done: "return st.mission.stage >= 4",
    timeout: 9000,
  });
  const roof = await state();
  check("wall-run engaged along the cloister wall", roof.mission.stats.wallRuns > runsBeforeSprint);
  check("reached the shrine roof (objective 3)", roof.mission.stage === 4);
  await page.waitForTimeout(300);
  await page.waitForTimeout(500);
  await page.evaluate(() => window.valley.save());
  const saved = await page.evaluate(() => ({
    mission: localStorage.getItem("komorebi-mission-v1"),
    journey: localStorage.getItem("komorebi.journey.v1"),
  }));
  const fixture = { build: process.env.FIXTURE_BUILD || "unknown", madeAt: new Date().toISOString(), stage: (await state()).mission.stage, storage: saved };
  await writeFile(path.resolve(process.env.FIXTURE_OUT), JSON.stringify(fixture, null, 2) + "\n");
  console.log("fixture", JSON.stringify(fixture));
} catch (error) {
  console.error(error);
  report.failed = 1;
} finally {
  await browser.close();
  process.exit(report.failed ? 1 : 0);
}
