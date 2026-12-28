// Combat arts (C1) in the real engine with synthetic standard-mapped Xbox input and keyboard.
// Simulated controller input only: this does not replace a physical controller check.
// BASE_URL is required (never the player's 5191 preview); EVIDENCE_DIR outside the repo.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";

const baseURL = process.env.BASE_URL;
assert(baseURL && !/:5191\b/.test(baseURL), "set BASE_URL to a preview other than the player's 5191");
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `combat-arts-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const graphics = process.env.BROWSER_GPU === "1" ? ["--use-gl=angle", "--use-angle=gl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const browser = await chromium.launch({ headless: true, args: ["--no-sandbox", ...graphics] });
const results = [];

async function advance(page, ms) {
  assert(await page.evaluate((ms) => new Promise((resolve) => {
    let elapsed = 0, last;
    const timer = setTimeout(() => resolve(false), 90000);
    const tick = (now) => {
      if (last !== undefined) elapsed += Math.min(now - last, 50);
      last = now;
      if (elapsed >= ms) { clearTimeout(timer); resolve(true); } else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), ms), "animation stopped");
}
const state = (page) => page.evaluate(() => window.valley.state.combat);
async function pad(page, pressed = [], axes = [0, 0, 0, 0]) {
  await page.evaluate(({ pressed, axes }) => {
    window.__pad.connected = true;
    window.__pad.axes = axes;
    window.__pad.buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), touched: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 }));
  }, { pressed, axes });
}
// Leaves only `keep` alive (every other enemy restored as defeated) at full vitality.
async function isolate(page, keep) {
  assert(await page.evaluate((keep) => {
    const v = window.valley;
    return v.combat.restore({ version: 1, health: 100, stamina: 100, defeatedIds: v.state.combat.enemies.map((e) => e.id).filter((id) => !keep.includes(id)) });
  }, keep));
  await advance(page, 50);
}
async function place(page, x, z, { lift = 0, facing = 0 } = {}) {
  await page.evaluate(({ x, z, lift, facing }) => {
    const v = window.valley;
    v.player.position.set(x, v.world.height(x, z) + lift, z);
    v.player.rotation.y = facing;
  }, { x, z, lift, facing });
}
async function test(name, run) {
  const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
  await context.addInitScript(() => {
    window.__pad = { id: "Xbox Controller STANDARD GAMEPAD", index: 0, mapping: "standard", connected: false, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })), timestamp: 0 };
    Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => (window.__pad.connected ? [window.__pad] : []) });
  });
  const page = await context.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(60000);
  let failure;
  const started = Date.now();
  try {
    await page.goto(baseURL, { timeout: 90000 });
    await page.waitForFunction(() => window.valley?.state?.combat?.player, null, { timeout: 90000 });
    await advance(page, 150);
    await run(page);
    assert.deepEqual(errors, [], "uncaught browser errors");
  } catch (error) {
    failure = error.stack || String(error);
  }
  const screenshot = `${String(results.length + 1).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.png`;
  try { await page.screenshot({ path: path.join(evidence, screenshot), timeout: 90000 }); } catch {}
  results.push({ name, pass: !failure, durationMs: Date.now() - started, screenshot, ...(failure ? { failure } : {}) });
  console.log(`${failure ? "FAIL" : "PASS"} ${name}${failure ? `\n${failure}` : ""}`);
  await context.close();
}

try {
  await test("Xbox D-pad switches stance, HUD shows it and it survives reload", async (p) => {
    await pad(p, [14]);
    await p.waitForFunction(() => window.valley.state.combat.player.stance === "wind");
    await pad(p, []);
    await advance(p, 80);
    assert.match(await p.locator("#combat-stance").textContent(), /Wind stance/);
    await p.evaluate(() => window.valley.save());
    await p.reload();
    await p.waitForFunction(() => window.valley?.state?.combat?.player);
    await advance(p, 100);
    assert.equal((await state(p)).player.stance, "wind");
    await pad(p, [12]);
    await p.waitForFunction(() => window.valley.state.combat.player.stance === "blade");
    await pad(p, []);
  });

  await test("Xbox RB on the patrol brute lands an armoured hit", async (p) => {
    await isolate(p, ["patrol-brute"]);
    const brute = (await state(p)).enemies.find((e) => e.id === "patrol-brute");
    await place(p, brute.x, brute.z - 1.4);
    await advance(p, 30);
    await pad(p, [5]);
    await p.waitForFunction(() => window.valley.state.combat.enemies.find((e) => e.id === "patrol-brute").health < 160);
    await pad(p, []);
    const hit = (await state(p)).enemies.find((e) => e.id === "patrol-brute");
    assert.equal(hit.health, 160 - 8, "light blow reduced by armour");
    assert.notEqual(hit.phase, "hitstun", "light blow does not flinch the brute");
  });

  await test("Xbox RT sprint then RB is a sprint thrust", async (p) => {
    await isolate(p, []);
    await place(p, 26, -6);
    await advance(p, 60);
    await pad(p, [7], [0, -1, 0, 0]);
    await advance(p, 1600);
    await pad(p, [7, 5], [0, -1, 0, 0]);
    await p.waitForFunction(() => window.valley.state.combat.player.action === "sprintThrust", null, { timeout: 5000 });
    await pad(p, []);
  });

  await test("Xbox LB while falling from height plunges and hits on landing", async (p) => {
    await isolate(p, ["patrol-spearman"]);
    const spear = (await state(p)).enemies.find((e) => e.id === "patrol-spearman");
    await place(p, spear.x, spear.z - 1.5, { lift: 8 });
    await advance(p, 60);
    assert.equal(await p.evaluate(() => window.valley.state.grounded), false);
    await pad(p, [4]);
    await p.waitForFunction(() => window.valley.state.combat.player.action === "plunge", null, { timeout: 3000 });
    await pad(p, []);
    await p.waitForFunction(() => window.valley.state.combat.enemies.find((e) => e.id === "patrol-spearman").health < 90, null, { timeout: 5000 });
    assert.equal((await state(p)).enemies.find((e) => e.id === "patrol-spearman").health, 90 - 30);
    assert.equal(await p.evaluate(() => window.valley.state.grounded), true);
  });

  await test("keyboard J fills a warden's posture on the HUD", async (p) => {
    await isolate(p, ["warden-cedar"]);
    const w = (await state(p)).enemies.find((e) => e.id === "warden-cedar");
    await place(p, w.x, w.z - 1.4);
    await advance(p, 50);
    await p.keyboard.down("KeyJ");
    await advance(p, 35);
    await p.keyboard.up("KeyJ");
    await p.waitForFunction(() => window.valley.state.combat.enemies.find((e) => e.id === "warden-cedar").posture > 0);
    await advance(p, 50);
    assert.equal(await p.locator("#posture-row").isHidden(), false);
    assert.ok(Number(await p.locator("#posture").getAttribute("value") ?? (await p.evaluate(() => document.querySelector("#posture").value))) > 0);
  });

  await test("Ashen Patrol placeholders render for visual review", async (p) => {
    await place(p, 23.5, -14, { facing: Math.PI });
    await advance(p, 1500);
    const names = await p.evaluate(() => {
      const names = [];
      window.valley.renderer && window.valley.camera && window.valley.player.parent?.traverse((o) => {
        if (/^SpiritWarden_patrol-/.test(o.name)) names.push(o.name);
      });
      return names.sort();
    });
    assert.deepEqual(names, ["SpiritWarden_patrol-archer", "SpiritWarden_patrol-brute", "SpiritWarden_patrol-duelist", "SpiritWarden_patrol-spearman"]);
  });
} finally {
  await writeFile(path.join(evidence, "results.json"), JSON.stringify({ baseURL, generatedAt: new Date().toISOString(), passed: results.filter((r) => r.pass).length, failed: results.filter((r) => !r.pass).length, results }, null, 2));
  await browser.close();
}
console.log(`Evidence: ${evidence}`);
if (results.some((r) => !r.pass)) process.exitCode = 1;
