// Combat system: the Veiled Pass duel runtime (fixed-step core, input latch, view, save).
// The player system steps it each frame with the movement request; this system renders it.
import { createCombatRuntime } from "../combat-runtime.js";
import { endTraversalMoves } from "../traversal.js";
import { ORDER } from "./order.js";

export function createCombatSystem() {
  return {
    name: "combat",
    order: ORDER.combat,
    init(ctx) {
      const { T, scene, player, height, storage } = ctx;
      const s = ctx.state;
      ctx.combat = createCombatRuntime(
        T,
        scene,
        player,
        height,
        storage,
        ctx.notice,
        () => {
          s.resetWarriorMotion = true;
          s.vy = 0;
          s.vault = null;
          // Respawn ends any hang, climb, slide, wall-run, plunge or roll left at the fall.
          endTraversalMoves(s);
          s.leapDirection = null;
          s.leapRecovery = 0;
          s.grounded = true;
          s.contemplating = false;
          s.keys.clear();
        },
      );
    },
    save(ctx) {
      return ctx.combat.save();
    },
    frame(ctx) {
      const { storm, combat } = ctx;
      combat.render(ctx.clock.dt, storm.active);
      ctx.frame.combatEvents = storm.active ? storm.state.combat?.events ?? [] : combat.state.events ?? [];
    },
    dispose(ctx) {
      ctx.combat.dispose();
    },
  };
}
