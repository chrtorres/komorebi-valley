// World system: per-frame animation of the valley (water, foliage, sakura) and the koi pond.
// The world itself is built by the hub before any system starts.
import { ORDER } from "./order.js";

export function createWorldSystem() {
  return {
    name: "world",
    order: ORDER.world,
    frame(ctx) {
      const { world, player, camera, storm } = ctx;
      const { dt, elapsed } = ctx.clock, reducedMotion = ctx.reducedMotion;
      world.update?.(dt, reducedMotion ? 0 : elapsed, player.position, storm.active);
      world.pond.update(dt, player.position, camera.position, reducedMotion, storm.active);
    },
  };
}
