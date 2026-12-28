// System registry: features plug into the game loop through six optional hooks instead of
// editing the hub (src/valley-next.js).
//
//   init(ctx)          once, in registration order; may publish services on ctx
//   load(ctx)          right after the same system's init, so later systems see restored state
//   fixedStep(ctx, dt) 0..n times per frame at the system's order slot, dt = FIXED_DT
//   frame(ctx)         once per rendered frame at the system's order slot (ctx.clock holds dt)
//   save(ctx)          in registration order; must return true when the write succeeded
//                      (returning anything else or throwing fails the save)
//   dispose(ctx)       in reverse registration order
//
// Invariants: names are unique; every system with frame or fixedStep has a numeric order and
// no two systems share one, so the update sequence never depends on registration order.

export const FIXED_HZ = 120;
export const FIXED_DT = 1 / FIXED_HZ;
// Matches frameDelta's 50 ms cap: at most six 120 Hz ticks per frame.
export const MAX_FIXED_STEPS = 6;
const HOOKS = ["init", "load", "fixedStep", "frame", "save", "dispose"];

export function createSystemRegistry({ fixedDt = FIXED_DT, maxFixedSteps = MAX_FIXED_STEPS } = {}) {
  const systems = [];
  let sorted = [];
  let started = null;
  let accumulator = 0;
  const live = new Set();

  function validate(system) {
    if (!system || typeof system.name !== "string" || !system.name)
      throw new Error("System needs a name");
    if (systems.some((s) => s.name === system.name))
      throw new Error(`System "${system.name}" is already registered`);
    for (const hook of HOOKS)
      if (system[hook] !== undefined && typeof system[hook] !== "function")
        throw new Error(`System "${system.name}" hook ${hook} must be a function`);
    const updates = system.frame || system.fixedStep;
    if (updates && !Number.isFinite(system.order))
      throw new Error(`System "${system.name}" updates each frame and needs a numeric order`);
    if (updates) {
      const clash = systems.find((s) => (s.frame || s.fixedStep) && s.order === system.order);
      if (clash)
        throw new Error(`Systems "${clash.name}" and "${system.name}" share order ${system.order}`);
    }
  }

  function begin(system, ctx) {
    system.init?.(ctx);
    live.add(system);
    system.load?.(ctx);
  }

  return {
    register(system) {
      validate(system);
      systems.push(system);
      sorted = systems.filter((s) => s.frame || s.fixedStep).sort((a, b) => a.order - b.order);
      // Late registration (for example a streamed region) starts immediately.
      if (started) begin(system, started);
      return system;
    },
    start(ctx) {
      if (started) throw new Error("Systems already started");
      started = ctx;
      for (const system of [...systems]) if (!live.has(system)) begin(system, ctx);
    },
    // Re-reads every started system's save (registration order).
    load(ctx) {
      for (const system of systems) if (live.has(system)) system.load?.(ctx);
    },
    // Runs one rendered frame. ctx.clock.dt is simulation time (after hit-stop scaling).
    frame(ctx) {
      accumulator += ctx.clock.dt;
      let steps = Math.floor(accumulator / fixedDt);
      if (steps > maxFixedSteps) {
        steps = maxFixedSteps;
        accumulator = 0;
      } else accumulator -= steps * fixedDt;
      for (const system of sorted) {
        if (!live.has(system)) continue;
        if (system.fixedStep) for (let i = 0; i < steps; i++) system.fixedStep(ctx, fixedDt);
        system.frame?.(ctx);
      }
    },
    // Every started system saves even after an earlier failure; any failure fails the save.
    // A hook that throws is a failure too, so dispatch (and the hub's notice) never aborts.
    save(ctx) {
      let ok = true;
      for (const system of systems) {
        if (!live.has(system) || !system.save) continue;
        try {
          if (system.save(ctx) !== true) ok = false;
        } catch {
          ok = false;
        }
      }
      return ok;
    },
    dispose(ctx) {
      for (const system of [...systems].reverse()) {
        if (!live.has(system)) continue;
        live.delete(system);
        system.dispose?.(ctx);
      }
    },
    // Frame sequence as data, for tests and the browser probe.
    describe() {
      return sorted.map((s) => ({
        name: s.name,
        order: s.order,
        hooks: HOOKS.filter((h) => typeof s[h] === "function"),
      }));
    },
    get names() {
      return systems.map((s) => s.name);
    },
  };
}
