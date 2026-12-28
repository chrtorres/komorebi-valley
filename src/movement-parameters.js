// The movement parameter table: every value in the body, locomotion, step-down, parkour and
// traversal tables with its unit, its kind and its source. Kinds:
//   measured           a published or recorded human measurement
//   derived            computed from other rows (formula given)
//   estimate           a real-world estimate without a single citation (stated as such)
//   gameplay exception a deliberate departure from physics, with the reason
// DEVELOPMENT.md ("Movement parameter table") is generated from this file and a unit test
// keeps the two identical; scripts/movement-parameters.mjs writes the machine-readable copy.
import { BODY, LOCOMOTION, STEP_DOWN } from "./locomotion-physics.js";
import { PARKOUR } from "./parkour.js";
import { TRAVERSAL } from "./traversal.js";

const M = "measured", D = "derived", E = "estimate", X = "gameplay exception";

export const SOURCES = Object.freeze({
  BODY: {
    g: ["m/s²", M, "Standard gravity 9.80665 m/s², rounded."],
    height: ["m", M, "The ronin's authored stature, an adult male height."],
    reach: ["m", M, "Standing overhead fingertip reach ≈ 1.33 × stature (Drillis & Contini 1966 segment proportions)."],
    walk: ["m/s", M, "Preferred walking speed ≈ 1.4 m/s (Bohannon 1997; Browning et al. 2006)."],
    run: ["m/s", E, "Easy recreational running pace ≈ 3.5 m/s (≈ 4:45 per km)."],
    sprint: ["m/s", E, "Top speed of a fit recreational sprinter ≈ 7.5 m/s (elite 11–12 m/s)."],
    a0: ["m/s²", M, "Sprint force-velocity profile, F0 ≈ 8 N/kg for recreational sprinters (Samozino et al. 2016)."],
    v0: ["m/s", M, "Sprint force-velocity profile, v0 ≈ 8.5 m/s; τ = v0/a0 ≈ 1.06 s (Samozino et al. 2016)."],
    mu: ["", M, "Rubber sole on dry stone, μ ≈ 0.5–0.7 (slip-resistance testing)."],
    stop: ["m/s²", E, "Comfortable deceleration when a runner stops, ≈ 4–5 m/s²."],
    dragK: ["1/m", D, "½ρCdA/m: ρ 1.225 kg/m³, CdA 0.55 m², m 75 kg; gives a 47 m/s terminal speed (skydivers 50–55 m/s)."],
    jump: ["m/s", M, "Countermovement jump of a fit adult, 0.37 m: v = √(2gh) = 2.7 m/s."],
    leap: ["m/s", M, "Reference tricking footage: 0.667 s flight (20 frames at 29.97 fps) → 3.27 m/s takeoff."],
    push: ["m/s", M, "Standing broad jump ≈ 2.1–2.2 m (fitness norms) → 2.6 m/s horizontal at takeoff."],
  },
  LOCOMOTION: {
    minAccel: ["m/s²", X, "Floor on the force-velocity drive so speed still reaches its target near v0, where real propulsion tends to zero."],
    brake: ["m/s²", D, "= BODY.stop."],
    skid: ["m/s²", D, "= μg: a planted reversal is friction-limited."],
    airAccel: ["m/s²", M, "0: the centre of mass is ballistic in flight (no air control)."],
    uphillResist: ["", X, "Speed loss per unit grade climbing; tuned to the shape of the rise in cost of transport with grade (Minetti et al. 2002), not measured."],
    downhillAssist: ["", X, "Speed gain per unit grade descending; tuned, not measured (see uphillResist)."],
    maxAssist: ["", X, "Cap on the downhill gain so steep descents stay controllable."],
    hardLanding: ["m/s", D, "√(2g · 2 m): drops above 2 m stop being absorbable by an untrained landing."],
    lateralGrip: ["m/s²", D, "= μg: cornering force limited by sole friction."],
    maxTurnRate: ["rad/s", X, "Ceiling on the turn rate at walking pace, where μg/v would allow an instant pivot."],
    reverseAngle: ["rad", X, "Turns sharper than ≈ 130° plant and skid instead of curving."],
    cutFloor: ["", E, "A 70°+ cut slows a runner to about 30 % of top speed (cutting-manoeuvre studies, approximate)."],
    forceRise: ["s", M, "Leg force development: ≈ 80–100 ms to peak ground force (rate-of-force-development studies)."],
    pivotRate: ["rad/s", E, "Fastest planted body turn: 180° in ≈ 0.3 s."],
  },
  STEP_DOWN: {
    base: ["m", M, "Stair riser height ≈ 0.18–0.2 m (building codes)."],
    grade: ["m/m", D, "A 45° grade drops 1 m per metre travelled (geometry)."],
    max: ["m", X, "Cap on ground following per step; anything larger is treated as a real drop."],
  },
  PARKOUR: {
    radius: ["m", E, "Shoulder half-breadth ≈ 0.23 m plus the robe."],
    step: ["m", M, "Knee height ≈ 0.28 × stature ≈ 0.5 m: stepped onto without hands."],
    mantleMax: ["m", D, "= BODY.reach: the hands catch any top within overhead reach."],
    kickMax: ["m", E, "BODY.reach + 0.6 m: one step up a wall raises the hands about 0.6 m."],
    kickSpeed: ["m/s", D, "√(2g · 0.6 m) ≈ 3.4, rounded to 3.5: one wall step."],
    runMin: ["m/s", X, "Speed needed for the feet to hold a wall; set at easy running pace."],
    runTime: ["s", E, "Two or three steps along a wall (parkour footage)."],
    runGravity: ["m/s²", X, "0.7 g: wall friction carries part of the weight while stepping along the face."],
    runLift: ["m/s", E, "The first wall step lifts about 0.2 m."],
    jumpAway: ["m/s", E, "Single-leg push away from a wall, of the order of a broad-jump push-off (2.6 m/s)."],
    jumpUp: ["m/s", D, "= kickSpeed: one step on the wall."],
    rollFall: ["m/s", D, "= LOCOMOTION.hardLanding: a hard landing with a direction held becomes a roll."],
    stand: ["m", M, "Body height that scenery blocks: stature minus the crown of the head."],
  },
  TRAVERSAL: {
    sprintDrive: ["", D, "Nagahara et al. 2014 divide accelerated sprinting into initial acceleration, transition and maximal velocity; here the first section ends at 60 % of top speed, t = τ ln(v0 / (v0 − 0.6 vmax)) ≈ 0.8 s on the F-v curve."],
    sprintTop: ["", D, "Maximal-velocity section from 95 % of top speed, t = τ ln(v0 / (v0 − 0.95 vmax)) ≈ 1.9 s on the F-v curve."],
    sprintCost: ["1/s", X, "Stamina is a game resource: 100 points ≈ 16 s of sprinting, the order of the 10–20 s phosphocreatine supports near-maximal running."],
    sprintResume: ["", X, "Hysteresis: an empty pool must refill to 25 before sprinting again, so sprint does not flicker on and off."],
    leapRunUp: ["m/s", E, "Approach speed by which an approach jump reaches its full gain over a standing jump (volleyball approach jumps use 3–4 m/s)."],
    highGain: ["", D, "High-jump plant (Dapena): 7.5–8 m/s approach → 4.5–4.7 m/s vertical with a 3.4 m/s standing jump: k = (4.6² − 3.4²) / 8² ≈ 0.15."],
    highKeep: ["", M, "High-jump plant (Dapena): horizontal speed falls from ≈ 7.5 to ≈ 3.5–4 m/s."],
    coyote: ["s", X, "Coyote time: a jump pressed up to 0.1 s after running off an edge still takes off; the feet have already left the ground."],
    jumpBuffer: ["s", X, "Jump buffering: a press up to 0.12 s before touchdown jumps on landing; a real body cannot pre-load a jump in flight."],
    hangMin: ["m", M, "Shoulder height ≈ 0.82 × stature (Drillis & Contini 1966): a lip above it is caught and hung from."],
    hangReach: ["m", D, "BODY.reach − 0.1 m of finger grip: the feet hang this far below the lip."],
    catch: ["s", E, "Bent arms absorb a ledge catch in about 0.2 s."],
    shimmy: ["m/s", E, "Hand-over-hand traverse along a ledge, 0.3–0.6 m/s (climbing traverse speeds)."],
    regrab: ["s", X, "After letting go the hands cannot catch again for 0.35 s, so a drop is not undone by the same ledge."],
    kickStrikeWindow: ["s", X, "Combat timing: a light attack up to 0.35 s after a wall-kick becomes the wall-kick strike."],
    slideMin: ["m/s", E, "A feet-first slide needs a running entry, ≈ 3 m/s."],
    slideFriction: ["", M, "Kinetic friction of cotton or hemp cloth on stone or packed earth, μk ≈ 0.3–0.4."],
    slideHeight: ["m", E, "Leaning back on one hip, the body is ≈ 0.45–0.5 × stature tall."],
    slideMax: ["s", X, "Caps a slide at 1 s; friction alone would carry a sprinter for ≈ 1.8 s."],
    slideEnd: ["m/s", D, "= BODY.walk: slower than a walk the slide is over."],
    crawl: ["m/s", E, "Scooting on through a low gap, 0.5–1 m/s."],
    rollCost: ["", X, "A roll costs 10 stamina from the combat pool."],
    roll: ["s", E, "A parkour roll takes about 0.5–0.6 s (footage)."],
    rollKeep: ["", E, "A roll turns the impact into forward rotation and keeps most horizontal speed."],
    rollMax: ["m/s", E, "√(2g · 5 m): practised rolls absorb drops up to about 5 m."],
    staggerFall: ["m/s", E, "√(2g · 3.5 m): unrolled landings from 3–4 m exceed what flexed legs absorb."],
    stagger: ["s", X, "Recovery time after an unrolled hard landing."],
  },
});

const TABLES = { BODY, LOCOMOTION, STEP_DOWN, PARKOUR, TRAVERSAL };

/** One row per value: { table, key, value, unit, kind, source }. */
export function parameterRows() {
  const rows = [];
  for (const [table, values] of Object.entries(TABLES)) {
    for (const [key, value] of Object.entries(values)) {
      const [unit, kind, source] = SOURCES[table]?.[key] ?? [];
      rows.push({ table, key, value, unit: unit ?? null, kind: kind ?? null, source: source ?? null });
    }
  }
  return rows;
}

const show = (v) => Number.isInteger(v) ? String(v) : String(+v.toFixed(4));

/** The table as Markdown, exactly as DEVELOPMENT.md carries it. */
export function parameterMarkdown() {
  const lines = ["| Parameter | Value | Unit | Kind | Source or reason |", "| --- | --- | --- | --- | --- |"];
  for (const r of parameterRows()) lines.push(`| ${r.table}.${r.key} | ${show(r.value)} | ${r.unit || "—"} | ${r.kind} | ${r.source} |`);
  return lines.join("\n");
}
