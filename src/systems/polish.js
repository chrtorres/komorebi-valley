// Polish system: weather, embers, sky lightning, impact flashes and hit-stop (timeScale).
import { createPolish } from "../aaa-polish.js";
import { ORDER } from "./order.js";

export function createPolishSystem() {
  return {
    name: "polish",
    order: ORDER.polish,
    init(ctx) {
      const { T, scene, camera, world, root } = ctx;
      ctx.polish = createPolish(T, { scene, camera, world, root });
    },
    frame(ctx) {
      const { player, storm, mission } = ctx;
      ctx.polish.update(ctx.clock.realDt, ctx.clock.elapsed, {
        player, stormActive: storm.active, events: ctx.frame.combatEvents, reduced: ctx.reducedMotion,
        cinematic: ctx.state.contemplating || mission.cinematic ? 1 : 0,
      });
    },
  };
}
