import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { mkdir, writeFile, realpath, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { MOVES } from '../src/combat-core.js';

// Real engine input tests; core methods are used only to reset progression.
const baseURL = process.env.BASE_URL || 'http://localhost:5191';
// Visible attack arc vs the core's hit arc (case 12): the drawn blade trail's half-angle and its
// centre must sit within `angle` radians, and its reach within `reach` metres, of the core's
// arc and range for that attack. Before package C2 this suite had no numeric arc tolerance (case 3
// checks the facing arc qualitatively: in front hits, behind misses); C2 sets this one, and
// scripts/combat-fx.test.mjs reads it from here for the core hit-edge probes.
const ARC_TOLERANCE = Object.freeze({ angle: 0.05, reach: 0.1 });
const repository = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const evidence = path.resolve(process.env.EVIDENCE_DIR || path.join(os.tmpdir(), `combat-browser-${Date.now()}`));
await mkdir(evidence, { recursive: true });
const relative = path.relative(repository, await realpath(evidence));
assert(relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative), 'EVIDENCE_DIR must be outside repository');
const TOTAL_CASES = 13;
const caseStart = Number(process.env.CASE_START || 1), caseEnd = Number(process.env.CASE_END || TOTAL_CASES);
assert(Number.isInteger(caseStart) && Number.isInteger(caseEnd) && caseStart >= 1 && caseEnd <= TOTAL_CASES && caseStart <= caseEnd, `CASE_START/CASE_END must select 1..${TOTAL_CASES}`);
const sourceHashes = {};
for (const file of ['src/valley-next.js', 'src/combat-runtime.js', 'src/valley-world.js', 'src/valley-atmosphere.js', 'src/combat-core.js', 'src/combat-input.js', 'src/combat-view.js', 'src/combat-fx.js', 'src/systems/combat-fx.js', 'scripts/combat-browser.mjs']) {
  try { sourceHashes[file] = createHash('sha256').update(await readFile(path.join(repository, file))).digest('hex'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; sourceHashes[file] = null; }
}
const graphics = process.env.BROWSER_GPU === '1' ? ['--use-gl=angle', '--use-angle=gl'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', ...graphics] });
const results = []; let index = 0;
let sourceValidation = { checked: false };
async function report(status) {
  await writeFile(path.join(evidence, 'results.json'), JSON.stringify({ baseURL, evidence, caseStart, caseEnd, totalCases: TOTAL_CASES, sourceHashes, sourceValidation, status, generatedAt: new Date().toISOString(), passed: results.filter(r => r.pass).length, failed: results.filter(r => !r.pass).length, results }, null, 2));
}
async function advance(page, milliseconds) {
  assert(await page.evaluate(milliseconds => new Promise(resolve => {
    let elapsed = 0, last;
    const timer = setTimeout(() => resolve(false), 90000);
    const tick = now => {
      if (last !== undefined) elapsed += Math.min(now - last, 50);
      last = now;
      if (elapsed >= milliseconds) { clearTimeout(timer); resolve(true); }
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), milliseconds), 'animation stopped for 90 seconds');
}
async function boot(page) {
  page.setDefaultTimeout(90000); page.setDefaultNavigationTimeout(90000);
  await page.goto(baseURL, { timeout: 90000 });
  await page.waitForFunction(() => window.valley?.combat && window.valley.state?.combat?.player && Array.isArray(window.valley.state.combat.enemies));
  await advance(page, 100);
}
const snapshot = page => page.evaluate(() => window.valley.state.combat);
async function reset(page) {
  assert(await page.evaluate(() => {
    const v = window.valley, enemies = v.state.combat.enemies;
    // Progression fixture isolates the first duel; enemy transforms stay core-owned.
    return v.combat.restore({ version: 1, health: 100, stamina: 100, defeatedIds: enemies.slice(1).map(e => e.id) });
  }));
  await advance(page, 50);
}
async function engage(page, { resetState = true, behind = false, id, settle = true } = {}) {
  if (resetState) await reset(page);
  const target = await page.evaluate(({ behind, id }) => {
    const v = window.valley, e = v.state.combat.enemies.find(e => id ? e.id === id : e.health > 0);
    if (!e) throw Error('No enemy to engage');
    const z = e.z + (behind ? 1.4 : -1.4);
    v.player.position.set(e.x, v.world.height(e.x, z), z); v.player.rotation.y = 0;
    return e.id;
  }, { behind, id });
  if (settle) await advance(page, 50);
  return target;
}
async function press(page, key) {
  await page.keyboard.down(key);
  try { await advance(page, 35); } finally { await page.keyboard.up(key); }
  await advance(page, 20);
}
async function bufferWindow(page, action) {
  await page.waitForFunction(action => {
    const p = window.valley.state.combat.player;
    return p.action === action && p.phase === 'recovery' && p.timer >= .27 && p.timer <= .40;
  }, action);
}
async function buttons(page, pressed) {
  await page.evaluate(pressed => {
    window.__combatPadConnected = true;
    window.__combatPad.buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: pressed.includes(i), touched: pressed.includes(i), value: pressed.includes(i) ? 1 : 0 }));
  }, pressed);
}
async function stick(page, axes) {
  await page.evaluate(axes => { window.__combatPadConnected = true; window.__combatPad.axes = axes; }, axes);
}
// C2 presentation helpers: a short simulated-pad tap, waits on the core's attack timing.
async function tap(page, pressed, milliseconds = 40) {
  await buttons(page, pressed); await advance(page, milliseconds); await buttons(page, []); await advance(page, 20);
}
async function lateInAttack(page, name) {
  const s = MOVES[name];
  await page.waitForFunction(({ name, end }) => {
    const p = window.valley.state.combat.player;
    return p.action === name && p.timer >= end - 0.2;
  }, { name, end: s.startup + s.active + s.recovery });
}
async function untilIdle(page) {
  await page.waitForFunction(() => window.valley.state.combat.player.action === 'idle' && window.valley.state.grounded);
  await advance(page, 60);
}
// [button, attack] pairs; each later press lands in the previous attack's buffer window.
async function padString(page, presses) {
  for (let i = 0; i < presses.length; i++) {
    const [button, name] = presses[i];
    if (i) await lateInAttack(page, presses[i - 1][1]);
    await tap(page, [button]);
    await page.waitForFunction(n => window.valley.state.combat.player.action === n, name);
  }
  await untilIdle(page);
}
async function test(name, run) {
  const caseIndex = ++index;
  if (caseIndex < caseStart || caseIndex > caseEnd) return;
  const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
  const page = await context.newPage(), errors = [], started = Date.now(); let failure;
  page.on('pageerror', e => errors.push(e.message));
  await context.addInitScript(() => {
    window.__combatPadConnected = false;
    window.__combatPad = { id: 'Xbox Controller STANDARD GAMEPAD', index: 0, mapping: 'standard', connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })), timestamp: 0 };
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => window.__combatPadConnected ? [window.__combatPad] : [] });
  });
  try { await boot(page); await run(page); assert.deepEqual(errors, [], 'uncaught browser errors'); }
  catch (error) { failure = error.stack || String(error); }
  const screenshot = `${String(caseIndex).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`;
  try { await page.screenshot({ path: path.join(evidence, screenshot), timeout: 90000 }); }
  catch (error) { failure ||= `Screenshot failed: ${error.message}`; }
  results.push({ index: caseIndex, name, pass: !failure, durationMs: Date.now() - started, screenshot, errors, ...(failure ? { failure } : {}) });
  await report('running'); console.log(`${failure ? 'FAIL' : 'PASS'} ${caseIndex} ${name}${failure ? `\n${failure}` : ''}`);
  await context.close();
}

try {
  await report('running');
  await test('combat API and detached snapshot available', async p => {
    assert(await p.evaluate(() => ['update', 'serialize', 'restore', 'respawn'].every(k => typeof window.valley.combat[k] === 'function')));
    const s = await snapshot(p); assert(s.enemies.length > 0); assert(Number.isFinite(s.player.stamina));
    assert(await p.evaluate(() => {
      const s = window.valley.state.combat, before = s.player.health; s.player.health = -123;
      return window.valley.combat.serialize().health === before;
    }), 'snapshot mutation reached live core');
    await advance(p, 50);
  });
  await test('keyboard J damages enemy in front once', async p => {
    const id = await engage(p), before = (await snapshot(p)).enemies.find(e => e.id === id).health;
    await press(p, 'KeyJ'); await advance(p, 300);
    const s = await snapshot(p); assert.equal(s.enemies.find(e => e.id === id).health, before - 13);
    assert(s.player.stamina < 100);
  });
  await test('keyboard J rejects enemy behind facing arc', async p => {
    const id = await engage(p, { behind: true }), before = (await snapshot(p)).enemies.find(e => e.id === id).health;
    await press(p, 'KeyJ'); await advance(p, 350);
    assert.equal((await snapshot(p)).enemies.find(e => e.id === id).health, before);
  });
  await test('Xbox RB held is one attack and release rearms', async p => {
    const id = await engage(p), before = (await snapshot(p)).enemies.find(e => e.id === id).health;
    await buttons(p, [5]); await advance(p, 650);
    assert.equal((await snapshot(p)).enemies.find(e => e.id === id).health, before - 13);
    await buttons(p, []); await advance(p, 50); await engage(p, { resetState: false, id });
    await buttons(p, [5]); await advance(p, 250); await buttons(p, []);
    assert.equal((await snapshot(p)).enemies.find(e => e.id === id).health, before - 26);
  });
  await test('keyboard LLH combo launches target and gravity lands it', async p => {
    const id = await engage(p);
    await press(p, 'KeyJ'); await bufferWindow(p, 'light1');
    await engage(p, { resetState: false, id, settle: false }); await press(p, 'KeyJ');
    await p.waitForFunction(() => window.valley.state.combat.player.action === 'light2');
    await bufferWindow(p, 'light2'); await engage(p, { resetState: false, id, settle: false }); await press(p, 'KeyK');
    await p.waitForFunction(() => window.valley.state.combat.player.action === 'launcher');
    await advance(p, 230);
    const e = (await snapshot(p)).enemies.find(e => e.id === id), floor = await p.evaluate(e => window.valley.world.height(e.x, e.z), e);
    assert(e.y > floor + .1 && e.vy > 0, 'launcher failed to lift target');
    await advance(p, 1600);
    const landed = (await snapshot(p)).enemies.find(e => e.id === id), ground = await p.evaluate(e => window.valley.world.height(e.x, e.z), landed);
    assert(Math.abs(landed.y - ground) < .1);
  });
  await test('Xbox B dodges with displacement and temporary iFrames', async p => {
    await reset(p); const before = await p.evaluate(() => window.valley.player.position.toArray());
    await buttons(p, [1]); await advance(p, 80);
    const s = await snapshot(p), after = await p.evaluate(() => window.valley.player.position.toArray());
    assert.equal(s.player.action, 'dodge'); assert.equal(s.player.invulnerable, true); assert(s.player.stamina <= 78.1);
    assert(Math.hypot(after[0] - before[0], after[2] - before[2]) > .2);
    await buttons(p, []); await advance(p, 400); assert.equal((await snapshot(p)).player.invulnerable, false);
  });
  await test('Xbox LT held guard reduces incoming damage', async p => {
    await engage(p); await buttons(p, [6]); await advance(p, 750); await buttons(p, []);
    const s = await snapshot(p); assert.equal(s.player.health, 96); assert(s.player.stamina < 100);
  });
  await test('F and Xbox right stick click lock toggle once per press', async p => {
    await engage(p); await press(p, 'KeyF'); await advance(p, 100);
    assert((await snapshot(p)).targetId); await press(p, 'KeyF'); await advance(p, 50); assert.equal((await snapshot(p)).targetId, null);
    await buttons(p, [11]); await advance(p, 250); assert((await snapshot(p)).targetId);
    await buttons(p, []); await advance(p, 50); await buttons(p, [11]); await advance(p, 50); assert.equal((await snapshot(p)).targetId, null);
    await buttons(p, []);
  });
  await test('combat health progression persists save and reload', async p => {
    await p.evaluate(() => { const v = window.valley; v.player.position.set(60, v.world.height(60, 60), 60); });
    assert(await p.evaluate(() => window.valley.combat.restore({ version: 1, health: 73, stamina: 41, defeatedIds: [] })));
    await advance(p, 50); await p.evaluate(() => window.valley.save());
    await p.reload(); await p.waitForFunction(() => window.valley?.state?.combat); await advance(p, 100);
    const s = await snapshot(p); assert.equal(s.player.health, 73); assert(s.player.stamina >= 41 && s.player.stamina < 65);
  });
  await test('real attacks defeat enemy and defeat persists reload', async p => {
    const id = await engage(p);
    for (let i = 0; i < 9; i++) {
      if ((await snapshot(p)).defeatedIds.includes(id)) break;
      await engage(p, { resetState: false, id }); await press(p, 'KeyJ'); await advance(p, 600);
    }
    assert((await snapshot(p)).defeatedIds.includes(id), 'enemy was not defeated by real keyboard attacks');
    await p.evaluate(() => window.valley.save()); await p.reload(); await p.waitForFunction(() => window.valley?.state?.combat); await advance(p, 100);
    const s = await snapshot(p); assert(s.defeatedIds.includes(id)); assert.equal(s.enemies.find(e => e.id === id).health, 0);
  });
  await test('death and Space respawn preserve restored lanterns', async p => {
    await p.evaluate(() => { const v = window.valley, l = v.lanterns[0]; v.player.position.set(l.x, v.world.height(l.x, l.z), l.z); });
    await p.keyboard.press('KeyE'); await advance(p, 50); assert((await p.evaluate(() => window.valley.state.lit)).includes(0));
    const ids = await p.evaluate(() => window.valley.state.combat.enemies.slice(1).map(e => e.id));
    assert(await p.evaluate(ids => window.valley.combat.restore({ version: 1, health: 1, stamina: 100, defeatedIds: ids }), ids));
    await advance(p, 50); await engage(p, { resetState: false });
    await p.waitForFunction(() => window.valley.state.combat.player.health === 0);
    assert(await p.locator('#respawn').isVisible()); await press(p, 'Space');
    await p.waitForFunction(() => window.valley.state.combat.player.health === 100);
    const s = await snapshot(p); assert(ids.every(id => s.defeatedIds.includes(id)));
    assert((await p.evaluate(() => window.valley.state.lit)).includes(0));
    assert(await p.evaluate(() => { const v = window.valley, spawn = v.world.spawn; return Math.hypot(v.player.position.x - spawn[0], v.player.position.z - spawn[2]) < .2; }));
  });
  await test('visible attack arc matches the hit arc on every attack (simulated Xbox)', async p => {
    // Every foe restored as defeated, so the swings play out uninterrupted in the open; stamina
    // is refilled before each string.
    const refill = () => p.evaluate(() => { const v = window.valley; return v.combat.restore({ version: 1, health: 100, stamina: 100, defeatedIds: v.state.combat.enemies.map(e => e.id) }); });
    const open = (lift = 0) => p.evaluate(lift => { const v = window.valley; v.player.position.set(26, v.world.height(26, -6) + lift, -6); v.player.rotation.y = 0; }, lift);
    const fresh = async () => { assert(await refill()); await open(); await advance(p, 80); };
    const arcCount = name => p.evaluate(name => window.valley.combatFx.state.arcs[name]?.count ?? 0, name);
    await fresh();
    const idleCost = await p.evaluate(() => window.valley.perf.sample({ textures: false }));
    // Per-frame recorder: on every attack frame the pose stage must be the core's phase, and the
    // trail may show only in the active window and the recovery fade.
    await p.evaluate(() => {
      const log = window.__fxLog = { frames: 0, mismatches: [], trailOutside: 0, trailFrames: 0, peakDraws: 0 };
      const tick = () => {
        const pl = window.valley.state.combat.player, fx = window.valley.combatFx.state;
        if (fx.pose) { log.frames++; if (fx.pose.stage !== pl.phase) log.mismatches.push([pl.action, pl.phase, fx.pose.stage]); }
        if (fx.trail.visible) { log.trailFrames++; if (!['active', 'recovery'].includes(pl.phase)) log.trailOutside++; log.peakDraws = Math.max(log.peakDraws, window.valley.perf.sample({ textures: false }).drawCalls); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const strings = [
      [12, [[5, 'light1'], [5, 'light2'], [5, 'light3']]], [12, [[4, 'heavy'], [4, 'crusher']]],
      [12, [[5, 'light1'], [4, 'finisher']]], [12, [[5, 'light1'], [5, 'light2'], [4, 'launcher']]],
      [14, [[5, 'wind1'], [5, 'wind2'], [5, 'wind3'], [5, 'windFlurry']]], [14, [[4, 'windPierce']]], [14, [[5, 'wind1'], [4, 'windRise']]],
      [15, [[5, 'stone1'], [5, 'stone2']]], [15, [[4, 'cleave'], [4, 'quake']]], [15, [[5, 'stone1'], [4, 'breaker']]],
    ];
    const stanceOf = { 12: 'blade', 14: 'wind', 15: 'mountain' };
    const live = [];
    for (const [dpad, presses] of strings) {
      await fresh();
      if ((await snapshot(p)).player.stance !== stanceOf[dpad]) {
        await tap(p, [dpad]); await p.waitForFunction(n => window.valley.state.combat.player.stance === n, stanceOf[dpad]);
      }
      const before = await Promise.all(presses.map(([, n]) => arcCount(n)));
      await padString(p, presses);
      for (const [i, [, n]] of presses.entries()) { assert((await arcCount(n)) > before[i], `${n}: trail arc recorded`); live.push(n); }
    }
    await tap(p, [12]); await p.waitForFunction(() => window.valley.state.combat.player.stance === 'blade');
    // Charged heavy: LB held past the charge threshold, then released.
    await fresh(); let count = await arcCount('charged');
    await buttons(p, [4]); await advance(p, 800); await buttons(p, []);
    await p.waitForFunction(() => window.valley.state.combat.player.action === 'charged'); await untilIdle(p);
    assert((await arcCount('charged')) > count); live.push('charged');
    // Aerial light: A to jump, RB in the air.
    await fresh(); count = await arcCount('airLight');
    await tap(p, [0], 60); await advance(p, 120); await tap(p, [5]);
    await p.waitForFunction(() => window.valley.state.combat.player.action === 'airLight'); await untilIdle(p);
    assert((await arcCount('airLight')) > count); live.push('airLight');
    // Sprint thrust: RT with the stick forward, then RB.
    await fresh(); count = await arcCount('sprintThrust');
    await stick(p, [0, -1, 0, 0]); await buttons(p, [7]); await advance(p, 1600);
    await buttons(p, [7, 5]); await p.waitForFunction(() => window.valley.state.combat.player.action === 'sprintThrust', null, { timeout: 5000 });
    await buttons(p, []); await stick(p, [0, 0, 0, 0]); await untilIdle(p);
    assert((await arcCount('sprintThrust')) > count); live.push('sprintThrust');
    // Plunge: LB while falling from height.
    await fresh(); count = await arcCount('plunge');
    await open(8); await advance(p, 60); await tap(p, [4]);
    await p.waitForFunction(() => window.valley.state.combat.player.action === 'plunge', null, { timeout: 3000 }); await untilIdle(p);
    assert((await arcCount('plunge')) > count); live.push('plunge');
    // Slide strike: run, LS click to slide, RB during the slide.
    await fresh(); count = await arcCount('slideStrike');
    await stick(p, [0, -1, 0, 0]); await buttons(p, [7]); await advance(p, 1400);
    await buttons(p, [7, 10]); await advance(p, 50); await buttons(p, [7]); await advance(p, 60);
    await buttons(p, [7, 5]); await advance(p, 50); await buttons(p, []); await stick(p, [0, 0, 0, 0]);
    await p.waitForFunction(() => window.valley.state.combat.player.action === 'slideStrike' || window.valley.state.combat.player.action === 'idle');
    await untilIdle(p);
    if ((await arcCount('slideStrike')) > count) live.push('slideStrike');
    // Execution: two Mountain stone1 → breaker strings break the ridge warden's posture, then RB
    // finishes it; the finisher cuts to the side shot.
    assert(await p.evaluate(() => { const v = window.valley; return v.combat.restore({ version: 1, health: 100, stamina: 100, defeatedIds: v.state.combat.enemies.map(e => e.id).filter(id => id !== 'warden-ridge') }); }));
    await advance(p, 50); count = await arcCount('execution');
    await tap(p, [15]); await p.waitForFunction(() => window.valley.state.combat.player.stance === 'mountain');
    for (let i = 0; i < 3 && (await snapshot(p)).enemies.find(e => e.id === 'warden-ridge').phase !== 'staggered'; i++) {
      await engage(p, { resetState: false, id: 'warden-ridge' });
      await padString(p, [[5, 'stone1'], [4, 'breaker']]);
    }
    assert.equal((await snapshot(p)).enemies.find(e => e.id === 'warden-ridge').phase, 'staggered', 'posture broken by simulated pad strings');
    await engage(p, { resetState: false, id: 'warden-ridge' }); await tap(p, [5]);
    await p.waitForFunction(() => window.valley.state.combat.player.action === 'execution');
    await p.waitForFunction(() => window.valley.combatFx.state.cut !== null, null, { timeout: 3000 });
    await untilIdle(p);
    assert((await arcCount('execution')) > count); live.push('execution');
    await tap(p, [12]); await p.waitForFunction(() => window.valley.state.combat.player.stance === 'blade');
    const log = await p.evaluate(() => window.__fxLog);
    assert(log.frames > 100, 'pose frames recorded'); assert.deepEqual(log.mismatches, [], 'pose stage follows the core phase');
    assert.equal(log.trailOutside, 0, 'trail shows only in the active window and its fade');
    // Every attack in the core: the measured arc of the drawn trail (live swings; the rest are
    // drawn through the same mesh at the end of their active window) against the core's numbers.
    await open(); await advance(p, 50);
    const table = [];
    for (const [name, spec] of Object.entries(MOVES)) {
      const measured = live.includes(name)
        ? { ...(await p.evaluate(n => window.valley.combatFx.state.arcs[n], name)), source: 'simulated Xbox input' }
        : { ...(await p.evaluate(n => window.valley.combatFx.measureArc(n), name)), source: 'drawn by probe (no input route in this case)' };
      const row = { name, coreArc: spec.arc, coreRange: spec.range, half: measured.half, centre: measured.centre, reach: measured.reach, source: measured.source,
        angleError: Math.abs(measured.half - Math.min(Math.PI, spec.arc)), centreError: Math.abs(measured.centre), reachError: Math.abs(measured.reach - spec.range) };
      row.pass = row.angleError <= ARC_TOLERANCE.angle && row.centreError <= ARC_TOLERANCE.angle && row.reachError <= ARC_TOLERANCE.reach;
      table.push(row);
    }
    await writeFile(path.join(evidence, 'attack-arcs.json'), JSON.stringify({ tolerance: ARC_TOLERANCE, idleDrawCalls: idleCost.drawCalls, peakDrawCallsWithTrail: log.peakDraws, trailFrames: log.trailFrames, poseFrames: log.frames, rows: table }, null, 2));
    assert.equal(table.length, Object.keys(MOVES).length);
    const failed = table.filter(r => !r.pass);
    assert.deepEqual(failed, [], 'visible arc outside ARC_TOLERANCE');
    assert(live.length >= 22, `only ${live.length} attacks reached by simulated input`);
  });
  await test('Xbox lock-on frames the warden pair; defeats cut to the finisher shot (reduced motion: caption)', async p => {
    const pair = ['warden-cedar', 'warden-stream'];
    assert(await p.evaluate(pair => { const v = window.valley; return v.combat.restore({ version: 1, health: 100, stamina: 100, defeatedIds: v.state.combat.enemies.map(e => e.id).filter(id => !pair.includes(id)) }); }, pair));
    await advance(p, 50);
    await engage(p, { resetState: false, id: 'warden-cedar' });
    await tap(p, [11], 60);
    await p.waitForFunction(() => window.valley.state.combat.targetId && window.valley.combatFx.state.framing.weight > 0.9, null, { timeout: 10000 });
    const framing = await p.evaluate(() => window.valley.combatFx.state.framing);
    assert.deepEqual([...framing.members].sort(), pair, 'both wardens framed');
    assert(framing.extra > 0, 'the orbit pulls back for the group');
    await p.evaluate(() => {
      const log = window.__cutLog = { cutFrames: 0, captionFrames: 0, side: [] };
      const tick = () => {
        const v = window.valley, fx = v.combatFx.state;
        if (fx.cut) {
          log.cutFrames++;
          const e = v.state.combat.enemies.find(e => e.id === fx.cut.target), pp = v.player.position, c = v.camera.position;
          const line = [e.x - pp.x, e.z - pp.z], view = [c.x - (e.x + pp.x) / 2, c.z - (e.z + pp.z) / 2];
          log.side.push(Math.abs(line[0] * view[0] + line[1] * view[1]) / (Math.hypot(...line) * Math.hypot(...view) || 1));
        }
        if (fx.caption) log.captionFrames++;
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    async function defeat(id) {
      for (let i = 0; i < 8 && !(await snapshot(p)).defeatedIds.includes(id); i++) {
        await engage(p, { resetState: false, id }); await tap(p, [4]); await advance(p, 900);
      }
      assert((await snapshot(p)).defeatedIds.includes(id), `${id} defeated by simulated LB heavies`);
      await advance(p, 1200);
    }
    await defeat('warden-cedar');
    let log = await p.evaluate(() => window.__cutLog);
    assert(log.cutFrames > 10, 'the defeat cut to the finisher shot');
    assert(Math.max(...log.side) < 0.45, 'the finisher camera sits to the side of the line of action');
    assert.equal(await p.evaluate(() => window.valley.combatFx.state.cut), null, 'the cut returns control');
    await p.emulateMedia({ reducedMotion: 'reduce' }); await advance(p, 50);
    await p.evaluate(() => { window.__cutLog.cutFrames = 0; window.__cutLog.captionFrames = 0; });
    await defeat('warden-stream');
    log = await p.evaluate(() => window.__cutLog);
    assert.equal(log.cutFrames, 0, 'no camera cut under reduced motion');
    assert(log.captionFrames > 10, 'reduced motion shows the still finisher caption');
  });
} finally {
  const changed = [];
  for (const [file, before] of Object.entries(sourceHashes)) {
    let after = null;
    try { after = createHash('sha256').update(await readFile(path.join(repository, file))).digest('hex'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (after !== before) changed.push(file);
  }
  sourceValidation = { checked: true, unchanged: changed.length === 0, changed };
  await report('complete'); await browser.close();
}
console.log(`Evidence: ${evidence}`);
if (results.some(r => !r.pass) || sourceValidation.unchanged === false) process.exitCode = 1;
