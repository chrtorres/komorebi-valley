// Third-person camera system: contemplation and ascent framing, landing dip, speed FOV,
// lazy follow, orbit placement with obstruction handling, and the zenith-safe look-at.
import { orbitLookAngle, placeOrbitCamera } from "../camera-orbit.js";
import { topAt } from "../parkour.js";
import { ORDER } from "./order.js";

export function createCameraSystem() {
  let ascentCamera = 0, orbitDistance = 6.6, target, stormCameraObstacles, cameraFloor;

  return {
    name: "camera",
    order: ORDER.camera,
    // Registered after the Storm so its camera obstacles exist.
    init(ctx) {
      const { T, world, height } = ctx;
      target = new T.Vector3();
      stormCameraObstacles = [...world.cameraObstacles, ...ctx.storm.cameraObstacles];
      // The orbit camera treats roofs and course tops as ground, so it never slips beneath a roof.
      cameraFloor = (x, z) => Math.max(height(x, z), topAt(ctx.freeRun.course, x, z));
    },
    frame(ctx) {
      const { T, camera, player, height, storm, world } = ctx;
      const s = ctx.state, { dt, realDt, elapsed } = ctx.clock, reducedMotion = ctx.reducedMotion;
      const { mx, mz } = ctx.frame;
      const bodyVelocity = s.bodyVelocity;
      // Ease composition while orbit input and the obstruction solve remain immediate.
      const hoverPose = storm.active && storm.state.hover && !reducedMotion ? 1 : 0;
      ascentCamera = T.MathUtils.lerp(ascentCamera, hoverPose, reducedMotion ? 1 : 1 - Math.exp(-7 * dt));
      const distance = (s.contemplating ? 10 : 6.6) + ascentCamera * 0.65;
      const followRate = distance > orbitDistance ? 9 : 24;
      orbitDistance = T.MathUtils.lerp(orbitDistance, distance, reducedMotion ? 1 : 1 - Math.exp(-followRate * dt));
      s.landingDip = Math.max(0, s.landingDip - realDt * 1.6);
      target.copy(player.position).y += 1.3 - ascentCamera * 0.25 - Math.sin(Math.min(1, s.landingDip / .45) * Math.PI) * s.landingDip * .5;
      // Field of view opens with ground speed to sell momentum.
      const groundSpeed = Math.hypot(bodyVelocity.x, bodyVelocity.z);
      const fov = 54 + (reducedMotion ? 0 : Math.max(0, groundSpeed - 3.6) * 1.1);
      if (Math.abs(camera.fov - fov) > .01) {
        camera.fov += (fov - camera.fov) * Math.min(1, realDt * 5);
        camera.updateProjectionMatrix();
      }
      // Lazy follow: with no look input, ease the camera behind the direction of travel.
      const travelSpeed = Math.hypot(bodyVelocity.x, bodyVelocity.z);
      // Only a straight-ahead stick recentres; following a diagonal would rotate the
      // camera-relative input with it and curve the run into a spiral.
      const straightAhead = mz < -.3 && Math.abs(mx) < .2 * Math.abs(mz);
      if (straightAhead && elapsed - s.lastLook > 1.1 && travelSpeed > 1.5 && !ctx.combat.state.targetId && !s.contemplating && !s.vault) {
        const behind = Math.atan2(-bodyVelocity.x, -bodyVelocity.z);
        const turn = Math.atan2(Math.sin(behind - s.yaw), Math.cos(behind - s.yaw));
        if (Math.abs(turn) < 1.31) s.yaw += turn * Math.min(1, realDt * 1.4 * Math.min(1, travelSpeed / 5));
      }
      const yaw = s.yaw, pitch = s.pitch;
      const clearCamera = placeOrbitCamera(
        target, yaw, pitch, orbitDistance, storm.active ? height : cameraFloor,
        storm.active ? stormCameraObstacles : world.cameraObstacles,
        ascentCamera * 2.55,
      );
      camera.position.set(clearCamera.x, clearCamera.y, clearCamera.z);
      const lookAngle = orbitLookAngle(
        target, camera.position, player.position.y, pitch, T.MathUtils.degToRad(camera.fov),
      );
      const forward = Math.cos(lookAngle);
      // At the zenith, use the orbit heading as screen-up to avoid a yaw flip.
      if (forward < .00001) camera.up.set(Math.sin(yaw), 0, Math.cos(yaw));
      else camera.up.set(0, 1, 0);
      camera.lookAt(
        camera.position.x - Math.sin(yaw) * forward,
        camera.position.y + Math.sin(lookAngle),
        camera.position.z - Math.cos(yaw) * forward,
      );
    },
  };
}
