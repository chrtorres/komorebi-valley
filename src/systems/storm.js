// Celestial Storm system: campaign runtime, shrine menus, aerial combat and storm effects.
// Saves only while the Storm is active, as before the registry.
import { createStormRuntime } from "../storm-runtime.js";
import { endTraversalMoves } from "../traversal.js";
import { ORDER } from "./order.js";

export function createStormSystem() {
  let airTime = 0;
  return {
    name: "storm",
    order: ORDER.storm,
    init(ctx) {
      const { T, scene, player, height, storage } = ctx;
      const s = ctx.state;
      ctx.storm = createStormRuntime(
        T,
        scene,
        player,
        height,
        storage,
        ctx.notice,
        (position) => {
          s.resetWarriorMotion = true;
          player.position.set(position.x, height(position.x, position.z), position.z);
          player.rotation.y = Math.PI;
          s.bodyVelocity.x = s.bodyVelocity.z = s.bodyVelocity.ax = s.bodyVelocity.az = 0;
          s.vault = null;
          // A Storm entry, exit or respawn ends any hang, climb, slide, wall-run, plunge or roll.
          endTraversalMoves(s);
          s.leapDirection = null;
          s.leapRecovery = 0;
          s.vy = 0;
          s.grounded = true;
          s.yaw = 0;
          s.contemplating = false;
          ctx.save();
        },
        () => ctx.sound.enabled,
      );
    },
    save(ctx) {
      return ctx.storm.active ? ctx.storm.save() : true;
    },
    frame(ctx) {
      const s = ctx.state, { dt, elapsed } = ctx.clock, reducedMotion = ctx.reducedMotion;
      // Aerial Storm visuals wait for deliberate flight (rising, or a fall longer than a stumble)
      // so dropping off a curb mid-sprint does not flash the lightning helices.
      airTime = s.grounded ? 0 : airTime + dt;
      ctx.storm.render(dt, reducedMotion ? 0 : elapsed, !s.grounded && (s.vy > 0 || airTime > .15), reducedMotion);
    },
  };
}
