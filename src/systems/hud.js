// HUD system: title card, scene transitions and interface overlays.
import { createInterface } from "../aaa-interface.js";
import { ORDER } from "./order.js";

export function createHudSystem() {
  return {
    name: "hud",
    order: ORDER.hud,
    init(ctx) {
      ctx.hud = createInterface({ root: ctx.root });
    },
    frame(ctx) {
      const { player, storm, combat } = ctx;
      ctx.hud.update(ctx.clock.realDt, {
        stormActive: storm.active,
        engaged: !storm.active && combat.state.enemies?.some((e) => e.health > 0 &&
          Math.hypot(e.x - player.position.x, e.z - player.position.z) < 9),
        contemplating: ctx.state.contemplating,
      });
    },
  };
}
