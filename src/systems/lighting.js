// Lighting system: time-of-day preset, cascaded sun shadows and the optional film look.
// See DEVELOPMENT.md "Light, shadows and time of day" for the lighting table and shadow rules.
import { LOOK_SAVE } from "../save-keys.js";
import {
  DEFAULT_TIME_OF_DAY, TIME_OF_DAY, TIME_OF_DAY_LABELS, applyAmbient, applyTimeOfDay, stormLight, sunParameters,
} from "../valley-atmosphere.js";
import { createSunCascades, foliageDepthMaterial } from "../valley-render.js";
import { ORDER } from "./order.js";

// Late-loading meshes (shrine kit, sakura, character GLBs) get their shadow flags within this time.
const SWEEP_SECONDS = 1;

export function createLightingSystem() {
  const look = { timeOfDay: DEFAULT_TIME_OF_DAY, film: false };
  // Reused every frame for presentation.setLook (no per-frame allocation).
  const presented = { film: false, sway: 0, time: 0 };
  let cascades, sky, params, storm, sunColor, nextSweep = 0, timeButton, filmButton;

  // Foliage cards cast with alpha-tested depth; every caster also receives (self-shadowing on
  // characters, eaves on walls). Cheap flag checks; geometry and materials are untouched.
  function sweep(scene) {
    scene.traverse((object) => {
      if (!object.isMesh) return;
      const material = object.material;
      if (material?.userData?.valleySurface === "foliage" && !object.castShadow) {
        object.castShadow = true;
        object.customDepthMaterial = foliageDepthMaterial(material, object.geometry);
      }
      if (object.castShadow && !object.receiveShadow) object.receiveShadow = true;
    });
  }

  function label() {
    timeButton.textContent = `Light: ${TIME_OF_DAY_LABELS[look.timeOfDay]}`;
    filmButton.textContent = `Film: ${look.film ? "on" : "off"}`;
  }

  function select(ctx, timeOfDay) {
    look.timeOfDay = timeOfDay;
    params = sunParameters(timeOfDay);
    sunColor.setRGB(...params.sun.color);
    applyTimeOfDay(ctx.T, sky, params);
    ctx.polish.setDaylight({ direction: params.direction, sunColor: params.sun.color, haze: params.mist.air });
    label();
  }

  return {
    name: "lighting",
    order: ORDER.lighting,
    init(ctx) {
      const { T, scene, camera, root } = ctx;
      sky = scene.getObjectByName("Valley atmosphere sky");
      // The cascades replace the world's single sun shadow; the old light stays as a named,
      // hidden marker so lookups by name keep working.
      const daylight = sky.userData.lighting.daylight;
      if (daylight) {
        daylight.castShadow = false;
        daylight.visible = false;
      }
      cascades = createSunCascades({ scene, camera, tier: ctx.quality });
      sunColor = new T.Color();
      storm = stormLight();
      storm.color = new T.Color(storm.sunHex);
      storm.vector = new T.Vector3(...storm.direction);
      params = sunParameters(look.timeOfDay);
      const footer = root.querySelector("footer");
      timeButton = document.createElement("button");
      timeButton.id = "time-of-day";
      timeButton.title = "Time of day: dawn, noon, golden hour, dusk";
      filmButton = document.createElement("button");
      filmButton.id = "film";
      filmButton.title = "Film grain and vignette (Cinematic and Ultra 4K) and handheld sway (off with reduced motion)";
      const anchor = footer.querySelector("#saved");
      footer.insertBefore(timeButton, anchor);
      footer.insertBefore(filmButton, anchor);
      timeButton.onclick = () => {
        select(ctx, TIME_OF_DAY[(TIME_OF_DAY.indexOf(look.timeOfDay) + 1) % TIME_OF_DAY.length]);
        ctx.save();
      };
      filmButton.onclick = () => {
        look.film = !look.film;
        label();
        ctx.save();
      };
      sweep(scene);
      ctx.lighting = {
        get state() {
          const { sway, grainActive } = ctx.presentation.look;
          return {
            ...look, sway, grain: grainActive, cascades: cascades.settings, ev100: params.ev100,
            illuminance: { ...params.illuminance },
          };
        },
        cascades,
        select: (name) => select(ctx, name),
      };
    },
    load(ctx) {
      const read = LOOK_SAVE.read(ctx.storage);
      if (read.data) look.film = read.data.film;
      select(ctx, read.data?.timeOfDay ?? look.timeOfDay);
    },
    save(ctx) {
      return LOOK_SAVE.write(ctx.storage, look);
    },
    frame(ctx) {
      const { scene, clock } = ctx;
      cascades.setTier(ctx.quality);
      // The Storm keeps its authored rig; the preset returns as soon as the player leaves it.
      if (ctx.storm.active) {
        cascades.setSun(storm.vector, storm.color, storm.sunIntensity);
        applyAmbient(sky, storm);
      } else {
        cascades.setSun(sky.userData.lighting.sun, sunColor, params.sun.intensity);
        applyAmbient(sky, params);
      }
      cascades.update();
      if (clock.elapsed >= nextSweep) {
        nextSweep = clock.elapsed + SWEEP_SECONDS;
        sweep(scene);
      }
      presented.film = look.film;
      presented.sway = look.film && !ctx.reducedMotion ? 1 : 0;
      presented.time = clock.elapsed;
      ctx.presentation.setLook(presented);
    },
    dispose() {
      cascades?.dispose();
    },
  };
}
