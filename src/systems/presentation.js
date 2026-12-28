// Presentation system: graphics tier and render size, and the final render of each frame.
import { GRAPHICS_TIERS } from "../valley-render.js";
import { ORDER } from "./order.js";

export function createPresentationSystem() {
  return {
    name: "presentation",
    order: ORDER.presentation,
    init(ctx) {
      const { $, camera, presentation } = ctx;
      function resizePresentation() {
        presentation.resize(innerWidth, innerHeight, devicePixelRatio, ctx.quality);
        const { width, height } = presentation.resolution;
        const button = $("#quality");
        button.textContent = `Graphics: ${ctx.quality === "ultra-4k" ? "Ultra 4K" : ctx.quality}`;
        button.title = `Rendering at ${width} × ${height}`;
      }
      $("#quality").onclick = () => {
        ctx.quality = GRAPHICS_TIERS[(GRAPHICS_TIERS.indexOf(ctx.quality) + 1) % GRAPHICS_TIERS.length];
        resizePresentation();
      };
      resizePresentation();
      addEventListener("resize", () => {
        camera.aspect = innerWidth / innerHeight;
        camera.updateProjectionMatrix();
        resizePresentation();
      });
    },
    frame(ctx) {
      ctx.presentation.render(ctx.storm.active, ctx.clock.realDt);
    },
  };
}
