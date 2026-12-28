// Mission journal and save resume in a real browser.
//   A  a save made mid-mission by the pre-change build (scripts/fixtures/mission-v1-stage4.json)
//      resumes at the same objective, keeps its old key byte-for-byte and writes the v2 key.
//   B  the journal opens from the keyboard and from a SIMULATED standard Xbox pad (View), is
//      navigated with the D-pad / stick, activated with A, closed with B, stops the game clock
//      and keeps presses away from the character and combat.
// Controller input here is synthetic (a standard-mapped fake Gamepad); it is not a physical-pad
// check. BASE_URL (default http://127.0.0.1:5193), EVIDENCE_DIR (outside the repository), BROWSER_GPU=1.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

const base = process.env.BASE_URL || "http://127.0.0.1:5193";
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `journal-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const repo = await realpath(fileURLToPath(new URL("..", import.meta.url)));
assert(path.relative(repo, await realpath(evidence)).startsWith(".."), "EVIDENCE_DIR must be outside the repository");
const fixture = JSON.parse(await readFile(new URL("./fixtures/mission-v1-stage4.json", import.meta.url), "utf8"));
const args = process.env.BROWSER_GPU === "1" ? ["--use-gl=angle", "--use-angle=gl"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
const report = { base, checks: [], errors: [] };
const check = (name, ok, detail = "") => {
  report.checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` · ${detail}` : ""}`);
};

const browser = await chromium.launch({ args: ["--no-sandbox", ...args] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
page.on("pageerror", (e) => report.errors.push(e.message));
page.on("console", (m) => { if (m.type() === "error") report.errors.push(m.text()); });
// Each run starts from the pre-change build's save; the marker keeps reloads from re-seeding it.
await page.addInitScript((storage) => {
  if (!sessionStorage.getItem("seeded")) {
    sessionStorage.setItem("seeded", "1");
    localStorage.clear();
    for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, v);
  }
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
  window.testPad = { connected: false, mapping: "standard", index: 0, buttons, axes: [0, 0, 0, 0] };
  Object.defineProperty(navigator, "getGamepads", { value: () => window.testPad.connected ? [window.testPad] : [] });
}, { "komorebi-mission-v1": fixture.storage.mission, "komorebi.journey.v1": fixture.storage.journey });

const boot = async () => {
  await page.waitForFunction(() => window.valley?.state.frames > 30 && window.valley.player.getObjectByName("ValleyWarrior"), null, { timeout: 90000 });
};
const state = () => page.evaluate(() => window.valley.state);
const shot = (name) => page.screenshot({ path: path.join(evidence, `${name}.png`), timeout: 60000 }).catch(() => {});
// Hold a pad button for two rendered frames and 90 ms so slow software rendering sees it.
const tap = (i) => page.evaluate((b) => new Promise((resolve) => {
  const pad = window.testPad, S = () => window.valley.state;
  pad.buttons[b] = { pressed: true, value: 1 };
  const f0 = S().frames, t0 = performance.now();
  const up = () => S().frames >= f0 + 2 && performance.now() - t0 >= 90 ? (pad.buttons[b] = { pressed: false, value: 0 }, resolve()) : requestAnimationFrame(up);
  requestAnimationFrame(up);
}), i);
const focused = () => page.evaluate(() => { const el = document.activeElement; return el?.dataset?.action ?? (el?.dataset?.mission ? `mission:${el.dataset.mission}` : el?.tagName); });
const frames = () => page.evaluate(() => window.valley.state.frames);
const settle = async (n = 3) => { const f = await frames(); await page.waitForFunction((x) => window.valley.state.frames >= x, f + n); };

try {
  await page.goto(`${base}/?title=0`);
  await boot();

  // ---------------------------------------------------------------- A · resume
  const resumed = await state();
  const v1 = JSON.parse(fixture.storage.mission);
  check("fixture was written by the pre-change build", fixture.build === "ff88c8d" && v1.version === 1 && v1.stage === 4);
  check("the saved stage resumes at the same stage", resumed.mission.stage === v1.stage && resumed.mission.status === "active" && resumed.mission.objective === "light-beacon",
    JSON.stringify({ stage: resumed.mission.stage, objective: resumed.mission.objective }));
  check("the saved timer and run count carry over", resumed.mission.time >= v1.time && resumed.mission.runs === v1.runs, `time ${resumed.mission.time.toFixed(2)} / ${v1.time.toFixed(2)}`);
  const tracker = await page.evaluate(() => ({ on: document.querySelector("#mission-tracker").classList.contains("active"), title: document.querySelector("#mission-tracker h3").textContent, step: document.querySelector("#mission-tracker .mission-step").textContent }));
  check("the objective tracker shows the resumed objective", tracker.on && /Light the signal beacon/.test(tracker.title) && /Objective 4 of 5/.test(tracker.step), JSON.stringify(tracker));
  const waypoint = await page.evaluate(() => ({ beam: window.valley.player.parent.getObjectByName("Mission waypoint")?.visible, marker: document.querySelector("#mission-marker").classList.contains("on") }));
  check("the world waypoint and screen marker are shown", waypoint.beam && waypoint.marker, JSON.stringify(waypoint));
  await page.evaluate(() => window.valley.save());
  const stored = await page.evaluate(() => ({ v1: localStorage.getItem("komorebi-mission-v1"), v2: localStorage.getItem("komorebi.missions.v2") }));
  check("the pre-change save is left byte-for-byte unchanged", stored.v1 === fixture.storage.mission);
  const v2 = JSON.parse(stored.v2 ?? "null");
  check("the new versioned key holds the migrated mission", v2?.version === 2 && v2.missions["ridge-signal"].objective === "light-beacon" && v2.missions["ridge-signal"].status === "active");
  const saves = await page.evaluate(() => window.valley.saves.find((s) => s.key === "komorebi.missions.v2"));
  check("window.valley.saves reports the new key as readable", saves?.status === "ok" && saves.version === 2, JSON.stringify(saves));
  await page.reload();
  await boot();
  check("the mission resumes at the same stage after another reload", (await state()).mission.stage === 4);

  // ---------------------------------------------------------------- B · journal
  await page.evaluate(() => { window.testPad.connected = true; });
  await settle();
  const before = await state();
  await page.keyboard.press("KeyL");
  await page.waitForFunction(() => window.valley.journal.isOpen);
  check("L opens the journal and lists the mission", await page.evaluate(() => !document.querySelector("#journal").hidden && /Ridge Signal/.test(document.querySelector(".journal-list").textContent)));
  await settle(4);
  await shot("journal-open");
  const detail = await page.evaluate(() => ({ steps: [...document.querySelectorAll(".journal-steps li")].map((li) => li.className), hint: document.querySelector(".journal-hint")?.textContent }));
  check("the journal checks off finished objectives and marks the current one", detail.steps.join() === "done,done,done,current,todo", detail.steps.join());
  const frozen = await state();
  await page.waitForTimeout(700);
  const later = await state();
  check("the game clock stops while the journal is open", later.mission.time === frozen.mission.time && later.frames > frozen.frames, `time ${frozen.mission.time.toFixed(3)} → ${later.mission.time.toFixed(3)}, frames +${later.frames - frozen.frames}`);
  // Keys go to the menu, not the character.
  await page.keyboard.down("KeyW");
  await page.keyboard.press("Space");
  await page.keyboard.press("KeyJ");
  await page.keyboard.up("KeyW");
  await page.keyboard.press("ArrowRight");
  check("arrow keys move focus to the actions", (await focused()) === "abandon", await focused());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !window.valley.journal.isOpen);
  await settle(8);
  const afterKeys = await state();
  check("keys pressed in the journal did not move, jump or attack",
    Math.abs(afterKeys.position[0] - before.position[0]) < .02 && Math.abs(afterKeys.position[2] - before.position[2]) < .02 &&
    Math.abs(afterKeys.position[1] - before.position[1]) < .02 && afterKeys.combat.player.action === before.combat.player.action,
    `${before.position.map((v) => v.toFixed(2))} → ${afterKeys.position.map((v) => v.toFixed(2))}; ${afterKeys.combat.player.action}`);

  // Controller (simulated): View opens, D-pad / stick move, A chooses, B closes.
  await tap(8);
  await page.waitForFunction(() => window.valley.journal.isOpen);
  check("Xbox View opens the journal (simulated pad)", true);
  check("controller capture is on while open", await page.evaluate(() => window.valley.journal.capturing));
  const gameplayPad = await page.evaluate(() => {
    window.testPad.buttons[0] = { pressed: true, value: 1 }; window.testPad.axes[1] = .9;
    const p = window.valley.gameplayPad();
    const seen = { buttons: p.buttons.some((b) => b.pressed), axes: p.axes.some((a) => a !== 0) };
    window.testPad.buttons[0] = { pressed: false, value: 0 }; window.testPad.axes[1] = 0;
    return seen;
  });
  check("gameplay code reads an idle pad while the journal owns the controller", !gameplayPad.buttons && !gameplayPad.axes, JSON.stringify(gameplayPad));
  await settle(2);
  const f0 = await focused();
  await tap(15); // D-pad right → actions
  const f1 = await focused();
  check("D-pad right moves focus from the list to the actions", f0.startsWith("mission:") && f1 === "abandon", `${f0} → ${f1}`);
  await tap(14); // D-pad left → list
  check("D-pad left returns to the mission list", (await focused()).startsWith("mission:"));
  await page.evaluate(() => { window.testPad.axes[0] = .9; });
  await page.waitForFunction(() => document.activeElement?.dataset?.action === "abandon");
  await page.evaluate(() => { window.testPad.axes[0] = 0; });
  check("the left stick moves focus too", true);
  await shot("journal-controller");
  // B closes; hold it past the close: the character must not dodge.
  await page.evaluate(() => { window.testPad.buttons[1] = { pressed: true, value: 1 }; });
  await page.waitForFunction(() => !window.valley.journal.isOpen);
  await settle(6);
  const held = await page.evaluate(() => ({ capturing: window.valley.journal.capturing, action: window.valley.state.combat.player.action }));
  check("a button still held after closing stays hidden from the character", held.capturing && held.action !== "dodge", JSON.stringify(held));
  await page.evaluate(() => { window.testPad.buttons[1] = { pressed: false, value: 0 }; });
  await page.waitForFunction(() => !window.valley.journal.capturing);
  // `capturing` is the journal's own view; the real flag is what gameplay code reads through the pad.
  const given = await page.evaluate(() => {
    window.testPad.buttons[0] = { pressed: true, value: 1 }; window.testPad.axes[1] = .9;
    const p = window.valley.gameplayPad();
    const seen = { buttons: p.buttons.some((b) => b.pressed), axes: p.axes.some((a) => a !== 0) };
    window.testPad.buttons[0] = { pressed: false, value: 0 }; window.testPad.axes[1] = 0;
    return seen;
  });
  check("the controller returns to the game once released: gameplay reads the real pad", given.buttons && given.axes, JSON.stringify(given));
  const clock0 = await state();
  await page.waitForTimeout(700);
  const clock1 = await state();
  check("mission time moves again after the journal closes", clock1.mission.time > clock0.mission.time + .2 && clock1.frames > clock0.frames,
    `time ${clock0.mission.time.toFixed(3)} → ${clock1.mission.time.toFixed(3)}`);

  // Menu actions through the controller: abandon the mission with A, then the save follows.
  await tap(8);
  await page.waitForFunction(() => window.valley.journal.isOpen);
  await tap(15);
  check("focus is on Abandon", (await focused()) === "abandon");
  await tap(0); // A
  await page.waitForFunction(() => window.valley.state.mission.status === "inactive");
  const abandoned = await state();
  check("A on Abandon ends the mission and hides the tracker", abandoned.mission.stage === 0 &&
    !(await page.evaluate(() => document.querySelector("#mission-tracker").classList.contains("active"))));
  const afterSave = JSON.parse(await page.evaluate(() => localStorage.getItem("komorebi.missions.v2")));
  check("the abandon is saved to the v2 key", afterSave.missions["ridge-signal"].status === "inactive");
  await tap(1); // B
  await page.waitForFunction(() => !window.valley.journal.isOpen);
  await page.waitForFunction(() => !window.valley.journal.capturing);
  const ctrl = await state();
  check("the character was not moved or made to jump by menu presses", ctrl.grounded && Math.abs(ctrl.vertical) < .5);
  await page.reload();
  await boot();
  check("the abandoned state survives a reload", (await state()).mission.stage === 0);
  check("the old key is still unchanged after everything", (await page.evaluate(() => localStorage.getItem("komorebi-mission-v1"))) === fixture.storage.mission);

  // A failed mission keeps its tracker (and the retry line) after a reload. A second context holds the
  // saved failure, so the first page's own save on unload cannot overwrite it.
  const failedSave = JSON.stringify({ version: 2, tracked: "ridge-signal", missions: { "ridge-signal": {
    status: "failed", objective: "free-run-posts", path: ["reach-cloister", "free-run-posts"], time: 20, runs: 1, failures: 1,
    failure: { objective: "free-run-posts", reason: "fell", retry: "objective" }, choices: { road: "high" }, flags: { gate: true } } } });
  const failedContext = await browser.newContext({ viewport: { width: 1280, height: 720 },
    storageState: { cookies: [], origins: [{ origin: new URL(base).origin, localStorage: [{ name: "komorebi.missions.v2", value: failedSave }] }] } });
  const failedPage = await failedContext.newPage();
  failedPage.on("pageerror", (e) => report.errors.push(`failed-mission page: ${e.message}`));
  await failedPage.goto(`${base}/?title=0`);
  await failedPage.waitForFunction(() => window.valley?.state.frames > 30, null, { timeout: 90000 });
  const failedTracker = await failedPage.evaluate(() => ({ on: document.querySelector("#mission-tracker").classList.contains("active"),
    failed: document.querySelector("#mission-tracker").classList.contains("failed"), line: document.querySelector("#mission-tracker p").textContent,
    step: document.querySelector("#mission-tracker .mission-step").textContent, status: window.valley.state.mission.status }));
  check("a failed mission keeps its tracker and retry line after a reload", failedTracker.on && failedTracker.failed && failedTracker.status === "failed" &&
    /Failed: fell\. Open the journal to retry\./.test(failedTracker.line) && /Mission failed/.test(failedTracker.step), JSON.stringify(failedTracker));
  await failedPage.keyboard.press("KeyL");
  await failedPage.waitForFunction(() => window.valley.journal.isOpen);
  check("the journal offers Retry for the reloaded failure", await failedPage.evaluate(() => !!document.querySelector('#journal [data-action="retry"]')));
  await failedContext.close();
} catch (error) {
  console.error(error);
  check("journal check", false, error.message);
} finally {
  check("no page errors", report.errors.length === 0, report.errors.slice(0, 3).join(" | "));
  report.passed = report.checks.filter((c) => c.ok).length;
  report.failed = report.checks.filter((c) => !c.ok).length;
  await writeFile(path.join(evidence, "journal-results.json"), JSON.stringify(report, null, 2));
  await browser.close();
  console.log(`${report.passed} passed, ${report.failed} failed · ${evidence}`);
  process.exit(report.failed ? 1 : 0);
}
