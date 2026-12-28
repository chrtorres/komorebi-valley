// Free-run system: the Veiled Pass parkour course and signal beacon.
import { createFreeRunCourse } from "../free-run-course.js";
import { ORDER } from "./order.js";

export function createFreeRunSystem() {
  return {
    name: "freeRun",
    order: ORDER.freeRun,
    init(ctx) {
      ctx.freeRun = createFreeRunCourse(ctx.T, ctx.scene, ctx.world);
      ctx.resolveJourneyPosition?.({ consume: false });
    },
    frame(ctx) {
      ctx.freeRun.update(ctx.clock.realDt, ctx.reducedMotion ? 0 : ctx.clock.elapsed);
    },
  };
}
