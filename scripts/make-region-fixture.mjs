// Makes the pre-region journey fixture: walks from the spawn to the first lantern on the keyboard,
// restores it, walks south toward the later region boundary (still on valley ground), saves, and
// records every storage key the build wrote. Run it against the build whose save you want.
//   BASE_URL, EVIDENCE_DIR (outside the repository), FIXTURE_OUT, FIXTURE_BUILD (label), BROWSER_GPU=1
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile, realpath } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { installPilot, installTestPad } from "./region-pilot.mjs";

const base = process.env.BASE_URL || "http://127.0.0.1:5291";
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `region-fixture-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const repo = await realpath(fileURLToPath(new URL("..", import.meta.url)));
assert(path.relative(repo, await realpath(evidence)).startsWith(".."), "EVIDENCE_DIR must be outside the repository");
const args = process.env.BROWSER_GPU === "1" ? ["--use-gl=angle", "--use-angle=gl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const browser = await chromium.launch({ args: ["--no-sandbox", ...args] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.addInitScript(installTestPad);
let failed = false;
try {
  await page.goto(`${base}/?title=0`);
  await page.waitForFunction(() => window.valley?.state.frames > 30 && window.valley.player.getObjectByName("ValleyWarrior"), null, { timeout: 90000 });
  await page.evaluate(installPilot);
  const lantern = await page.evaluate(() => ({ x: window.valley.lanterns[0].x, z: window.valley.lanterns[0].z }));
  await page.evaluate((t) => window.pilot.go(t, { stop: 1.6 }), lantern);
  await page.evaluate(() => window.pilot.frames(20));
  await page.evaluate(() => window.pilot.tap("KeyE"));
  await page.evaluate(() => window.pilot.go({ x: 9, z: 40 }, { run: true, stop: .8 }));
  await page.evaluate(() => window.pilot.frames(40));
  await page.evaluate(() => window.valley.save());
  const state = await page.evaluate(() => window.valley.state);
  assert.deepEqual(state.lit, [0], "lantern 0 restored");
  assert(state.grounded, "saved standing on the ground");
  const storage = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)])));
  const fixture = { build: process.env.FIXTURE_BUILD || "unknown", madeAt: new Date().toISOString(), position: state.position, lit: state.lit, storage };
  await writeFile(path.resolve(process.env.FIXTURE_OUT || path.join(evidence, "journey-v1-valley.json")), JSON.stringify(fixture, null, 2) + "\n");
  await page.screenshot({ path: path.join(evidence, "fixture-saved.png") });
  console.log("fixture", JSON.stringify(fixture));
  assert.equal(errors.length, 0, errors.join(" | "));
} catch (error) {
  console.error(error);
  failed = true;
} finally {
  await browser.close();
  process.exit(failed ? 1 : 0);
}
