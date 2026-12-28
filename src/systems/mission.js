// Mission system: the data-driven missions (Veiled Pass only; Ridge Signal today). The engine
// saves its record through the envelope whenever an objective changes; `save` also writes it
// on the periodic and pagehide saves so the timer persists and a failed write reaches the player.
import { createMission } from "../mission.js";
import { ORDER } from "./order.js";

export function createMissionSystem() {
  return {
    name: "mission",
    order: ORDER.mission,
    init(ctx) {
      const { T, root, camera, storage, scene } = ctx;
      ctx.mission = createMission({ T, root, camera, storage, course: ctx.freeRun, combat: ctx.combat, notice: ctx.notice });
      ctx.mission.attachScene(scene);
    },
    save(ctx) {
      return ctx.mission.save();
    },
    frame(ctx) {
      const { player, storm, combat } = ctx;
      if (!storm.active) ctx.mission.update(ctx.clock.dt, ctx.clock.elapsed, {
        player, grounded: ctx.state.grounded, events: ctx.frame.combatEvents, combatState: combat.state,
      });
    },
  };
}
