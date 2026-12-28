import { SKY_FUNCTION, SKY_UNIFORMS } from "./sky-glsl.js";
import { createSurfaceMaps, SURFACE_METRES } from "./surface-maps.js";
import {
  PROP_COLOR, PROP_NORMAL, PROP_ROUGHNESS, SURFACE_COMMON, TERRAIN_COLOR, TERRAIN_NORMAL, TERRAIN_ROUGHNESS,
} from "./surface-shading.js";
import { BROOK, PATH } from "./terrain-features.js";
import { bindWaterToSky } from "./water.js";
// The mist integrates density along the view ray and uses the opaque surface as
// its endpoint, so it reads around trees and rocks without translucent fog planes.
const mistFragment = `
  #if defined(USE_FOG) && defined(FOG_EXP2)
    if (valleyMistActive > 0.5) {
      vec3 ray = valleyWorld - cameraPosition;
      float distanceToSurface = max(length(ray), 0.01);
      // A shallow inversion layer sits above the valley floor. The mean of
      // exp(-height) along the ray has a finite limit on level sight lines.
      float low = max(min(cameraPosition.y, valleyWorld.y) - 0.5, 0.0);
      float high = max(max(cameraPosition.y, valleyWorld.y) - 0.5, 0.0);
      float rise = (high - low) * 0.24;
      float meanDensity = exp(-low * 0.24) *
        (rise < 0.04 ? 1.0 - rise * 0.5 : (1.0 - exp(-rise)) / rise);
      vec2 basin = (cameraPosition.xz + ray.xz * 0.55) * vec2(0.011, 0.016);
      float drift = texture2D(valleyVariation, basin).r;
      float depth = distanceToSurface * fogDensity;
      float lowMist = meanDensity * mix(0.003, 0.012, drift) * distanceToSurface;
      float veil = 1.0 - exp(-depth * depth * 0.77 - lowMist);
      float sunward = max(dot(ray / distanceToSurface, valleySun), 0.0);
      float light = pow(sunward, 8.0);
      vec3 mist = mix(valleyAir, valleyWarmMist, 0.75 * light);
      mist = mix(mist, valleyFloorMist, meanDensity * (0.33 + 0.24 * drift));
      gl_FragColor.rgb = mix(gl_FragColor.rgb, mist, veil);
    }
  #endif
`;

const groundDetail = `
  vec2 soilPattern = texture2D(valleyVariation, valleyWorld.xz * 0.033).rg;
  float growth = smoothstep(0.22, 0.79, soilPattern.x * 0.72 + soilPattern.y * 0.28);
  diffuseColor.rgb *= mix(vec3(0.90, 0.79, 0.69), vec3(1.10, 1.20, 1.01), growth);
`;
const pathDetail = `
  vec2 stonePattern = texture2D(valleyVariation, valleyWorld.xz * 0.20).rg;
  float patina = smoothstep(0.34, 0.69, stonePattern.x * 0.62 + stonePattern.y * 0.38);
  diffuseColor.rgb *= mix(vec3(0.76, 0.75, 0.70), vec3(1.17, 1.15, 1.08), patina);
  float moss = smoothstep(0.59, 0.84, stonePattern.x * 0.85 + stonePattern.y * 0.15);
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.60, 0.77, 0.60), moss);
`;
const ridgeDetail = `
  vec2 ridgePattern = texture2D(valleyVariation, valleyWorld.xy * vec2(0.012, 0.038)).rg;
  float woodland = ridgePattern.x * 0.72 + ridgePattern.y * 0.28;
  diffuseColor.rgb *= mix(0.65, 1.20, woodland);
`;
const foliageLight = `
  // Light transmitted by thin crowns brings out leaf color on backlit boughs.
  vec3 toEye = normalize(cameraPosition - valleyWorld);
  float transmittance = max(dot(-toEye, valleySun), 0.0);
  float leafGlow = transmittance * transmittance;
  totalEmissiveRadiance += diffuseColor.rgb * vec3(0.62, 0.43, 0.25) *
    leafGlow * (0.39 + 0.17 * transmittance) * valleyMistActive;
`;

// Per-kind prop detail: normal strength, albedo gain and the mean roughness of the kind's map
// (the authored roughness is scaled by map / mean, so a material keeps its character).
const PROP_DETAIL = Object.freeze({
  stone: { strength: 1.0, albedo: 0.9, roughnessMean: 0.838 },
  timber: { strength: 0.95, albedo: 0.8, roughnessMean: 0.721 },
  plaster: { strength: 0.9, albedo: 0.7, roughnessMean: 0.898 },
  roof: { strength: 1.1, albedo: 0.9, roughnessMean: 0.523 },
});

/**
 * Adds the valley's shading to a standard material. `kind` picks the ground, path, ridge or
 * foliage detail; `options.mist` (default true) adds the valley mist; `options.surface` adds the
 * V2 surface detail: "terrain" (four-layer splat) or a prop kind from PROP_DETAIL.
 */
function shadeSurface(material, kind, uniforms, { mist = true, surface = null, maps = null } = {}) {
  const originalCompile = material.onBeforeCompile;
  const detail = { terrain: groundDetail, path: pathDetail, ridge: ridgeDetail }[kind] || "";
  const terrain = surface === "terrain";
  const prop = surface && !terrain ? PROP_DETAIL[surface] : null;
  if (surface && !terrain && !prop) throw new RangeError(`Unknown surface kind "${surface}"`);
  if (surface) {
    material.defines = { ...material.defines, [terrain ? "SURF_TERRAIN" : "SURF_PROP"]: "" };
    if (prop) material.defines.SURF_M = SURFACE_METRES[surface].toFixed(3);
    material.userData.surfaceKind = surface;
    material.surfaceTextures = terrain
      ? ["grass", "soil", "rock", "mud"].flatMap((k) => [maps.kinds[k].albedo, maps.kinds[k].nr])
      : [maps.kinds[surface].albedo, maps.kinds[surface].nr];
  }
  material.onBeforeCompile = function (shader, renderer) {
    originalCompile.call(this, shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 valleyWorld;")
      .replace("#include <worldpos_vertex>", `
        #include <worldpos_vertex>
        vec4 valleyPosition = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          valleyPosition = instanceMatrix * valleyPosition;
        #endif
        valleyWorld = (modelMatrix * valleyPosition).xyz;
      `);
    let surfaceCommon = "", surfaceColor = "";
    if (surface) {
      Object.assign(shader.uniforms, maps.uniforms);
      if (terrain) {
        for (const k of ["grass", "soil", "rock", "mud"]) {
          const name = k[0].toUpperCase() + k.slice(1);
          shader.uniforms[`s${name}A`] = { value: maps.kinds[k].albedo };
          shader.uniforms[`s${name}N`] = { value: maps.kinds[k].nr };
        }
        surfaceCommon = `${[...["Grass", "Soil", "Rock", "Mud"].flatMap((n) => [`uniform sampler2D s${n}A;`, `uniform sampler2D s${n}N;`])].join("\n")}`;
        surfaceColor = TERRAIN_COLOR;
      } else {
        shader.uniforms.surfA = { value: maps.kinds[surface].albedo };
        shader.uniforms.surfN = { value: maps.kinds[surface].nr };
        shader.uniforms.surfNormalStrength = { value: prop.strength };
        shader.uniforms.surfAlbedoGain = { value: prop.albedo };
        shader.uniforms.surfRoughnessMean = { value: prop.roughnessMean };
        surfaceCommon = "uniform sampler2D surfA;\nuniform sampler2D surfN;\nuniform float surfNormalStrength, surfAlbedoGain, surfRoughnessMean;";
        surfaceColor = PROP_COLOR;
      }
    }
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `
        #include <common>
        varying vec3 valleyWorld;
        uniform sampler2D valleyVariation;
        uniform vec3 valleySun, valleyAir, valleyWarmMist, valleyFloorMist;
        uniform float valleyMistActive;
        ${surface ? `${surfaceCommon}\n${SURFACE_COMMON}` : ""}
      `)
      .replace("#include <color_fragment>", `#include <color_fragment>\n${detail}\n${surfaceColor}`);
    if (mist) {
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <tonemapping_fragment>", `${mistFragment}\n#include <tonemapping_fragment>`)
        .replace("#include <fog_fragment>", `
          if (valleyMistActive < 0.5) {
            #include <fog_fragment>
          }
        `);
    }
    if (kind === "path") {
      shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", `
        #include <roughnessmap_fragment>
        roughnessFactor *= mix(0.61, 1.0, patina);
      `);
    }
    if (surface) {
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${terrain ? TERRAIN_ROUGHNESS : PROP_ROUGHNESS}`)
        .replace("#include <normal_fragment_maps>", `#include <normal_fragment_maps>\n${terrain ? TERRAIN_NORMAL : PROP_NORMAL}`);
    }
    if (kind === "foliage") {
      shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>\n${foliageLight}`);
    }
  };
  material.customProgramCacheKey = () => `veiled-pass-${kind}-${surface ?? "plain"}-${mist ? "mist" : "fog"}`;
  material.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------------
// Lighting table and time of day
//
// One sun parameter set per preset drives the sun, sky, haze and ambient. Illuminance is in lux;
// a preset's EV100 converts it to renderer units with the Frostbite camera exposure
// 1 / (1.2 · 2^EV100), so presets keep physical sun/sky ratios while the "camera" adapts.
// No lighting reference was supplied: every value is inferred and its source says from what.
// ---------------------------------------------------------------------------------------------
export const TIME_OF_DAY = Object.freeze(["dawn", "noon", "golden-hour", "dusk"]);
export const DEFAULT_TIME_OF_DAY = "golden-hour";
export const TIME_OF_DAY_LABELS = Object.freeze({
  dawn: "dawn", noon: "noon", "golden-hour": "golden hour", dusk: "dusk",
});

const SRC = {
  solar: "inferred: luminous solar constant 133.8 klx (Darula, Kittler & Gueymard 2005)",
  dni: "inferred: clear-sky beam 0.7^(AM^0.678) (Meinel & Meinel 1976), air mass after Kasten & Young 1989",
  exposure: "inferred: Frostbite exposure 1/(1.2·2^EV100) (Lagarde & de Rousiers 2014)",
  albedo: "inferred: grass and soil albedo 0.15–0.25 (broadband surface albedo tables)",
  fill: "inferred: stand-in for multi-bounce light the renderer does not trace; same sky/fill ratio as the authored rig (0.55 / 1.5)",
  art: "inferred: art-directed to the sky hue at this sun elevation (no reference supplied)",
};
const v = (value, source) => Object.freeze({ value, source });

export const LIGHTING_TABLE = Object.freeze({
  global: Object.freeze({
    solarIlluminance: v(133800, SRC.solar),
    groundAlbedo: v(0.18, SRC.albedo),
    fillShare: v(0.35, SRC.fill),
    fillElevation: v(30, SRC.fill),
  }),
  presets: Object.freeze({
    dawn: Object.freeze({
      elevation: v(4, "inferred: sunrise light, sun a few degrees over the eastern ridge"),
      azimuth: v(80, "inferred: rising east of the valley axis (clockwise from the hero peak)"),
      clearness: v(0.6, "inferred: morning valley mist removes ~40% of the clear-sky beam"),
      sunTemperature: v(2900, "inferred: sunrise sunlight 2,000–3,500 K (photographic CCT tables)"),
      skyIlluminance: v(3000, "inferred: sunrise ambient ~400 lx at 0°, rising quickly; Lux table (Wikipedia)"),
      skyTemperature: v(10000, "inferred: blue-hour sky 9,000–12,000 K"),
      ev100: v(11, "inferred: EV 9–11 just after sunset / before sunrise (exposure value tables)"),
      fogDensity: v(0.0085, "inferred: dawn radiation fog is the densest of the day"),
      fogColor: v("#d0c8c6", SRC.art),
      zenith: v("#4d6a99", SRC.art),
      horizon: v("#f1c9ae", SRC.art),
      lowerSky: v("#bdb8bb", SRC.art),
      glow: v("#ff9e70", SRC.art),
      mistAir: v("#c3c8d2", SRC.art),
      mistWarm: v("#f6c0a0", SRC.art),
      mistFloor: v("#d5d2cd", SRC.art),
    }),
    noon: Object.freeze({
      elevation: v(62, "inferred: summer noon at about 35°N (90° − latitude + 23.4° declination ≈ 78°), lowered for a mid-season day"),
      azimuth: v(170, "inferred: due south of the valley axis"),
      clearness: v(0.85, "inferred: light haze in a mountain valley"),
      sunTemperature: v(5600, "inferred: noon sunlight 5,500–6,000 K (CCT tables)"),
      skyIlluminance: v(20000, "inferred: daylight, not direct sun, 10–25 klx (Lux table, Wikipedia)"),
      skyTemperature: v(12000, "inferred: clear blue sky 10,000–20,000 K"),
      ev100: v(15, "inferred: typical scene in full sunlight EV 15 (sunny 16 rule)"),
      fogDensity: v(0.0045, "inferred: noon thermals lift and thin the valley haze"),
      fogColor: v("#c2d3de", SRC.art),
      zenith: v("#2f6ec2", SRC.art),
      horizon: v("#d6e3ea", SRC.art),
      lowerSky: v("#bfccd2", SRC.art),
      glow: v("#fff1da", SRC.art),
      mistAir: v("#b9cddb", SRC.art),
      mistWarm: v("#f3e2c8", SRC.art),
      mistFloor: v("#cbd0c8", SRC.art),
    }),
    "golden-hour": Object.freeze({
      elevation: v(10, "inferred: golden hour, sun below ~10° (photographic convention)"),
      azimuth: v(-26.6, "inferred: keeps the authored back-lit view toward the hero peak (sun at -31, 33, -62)"),
      clearness: v(0.75, "inferred: late-afternoon haze over the valley"),
      sunTemperature: v(3400, "inferred: golden-hour sunlight 3,000–3,500 K"),
      skyIlluminance: v(8000, "inferred: diffuse daylight at 10° elevation, between 400 lx (sunset) and 10 klx"),
      skyTemperature: v(9000, "inferred: clear sky away from the sun 8,000–10,000 K"),
      ev100: v(12.5, "inferred: EV 12–14 just before sunset (exposure value tables)"),
      fogDensity: v(0.0062, "inferred: slightly thinner than the authored 0.0068 so long shadows read"),
      fogColor: v("#c4ccca", SRC.art),
      zenith: v("#3d76b8", "inferred: authored Veiled Pass zenith, kept"),
      horizon: v("#ebdcc6", SRC.art),
      lowerSky: v("#c4cccb", SRC.art),
      glow: v("#ffac70", SRC.art),
      mistAir: v("#b4cad6", "inferred: authored Veiled Pass mist, kept"),
      mistWarm: v("#f3c49c", SRC.art),
      mistFloor: v("#c6cbc1", "inferred: authored Veiled Pass mist, kept"),
    }),
    dusk: Object.freeze({
      elevation: v(2, "inferred: sun touching the western ridge"),
      azimuth: v(-48, "inferred: setting further around than golden hour"),
      clearness: v(0.7, "inferred: evening haze"),
      sunTemperature: v(2300, "inferred: sunset sunlight ~2,000–2,500 K"),
      skyIlluminance: v(1500, "inferred: sunset ambient ~400 lx at 0° (Lux table, Wikipedia), sun still 2° up"),
      skyTemperature: v(12000, "inferred: blue-hour sky above 10,000 K"),
      ev100: v(10, "inferred: EV 12 at sunset, 9–11 just after (exposure value tables)"),
      fogDensity: v(0.0072, "inferred: cooling air thickens the haze"),
      fogColor: v("#9a93a0", SRC.art),
      zenith: v("#2b3a63", SRC.art),
      horizon: v("#e8a07a", SRC.art),
      lowerSky: v("#827a86", SRC.art),
      glow: v("#ff7c48", SRC.art),
      mistAir: v("#a3a5b6", SRC.art),
      mistWarm: v("#f2a27a", SRC.art),
      mistFloor: v("#b0abaf", SRC.art),
    }),
  }),
  // The Celestial Storm keeps its authored rig: the Veiled Pass lights at the Storm's 0.32 scale.
  storm: Object.freeze({
    direction: v([-31, 33, -62], "inferred: authored Veiled Pass sun position (valley-world.js), kept for the Storm"),
    sunColor: v("#ffd8a6", "inferred: authored Veiled Pass sun colour"),
    sunIntensity: v(3.7 * 0.32, "inferred: authored sun 3.7 × the Storm's 0.32 light scale (storm-scene.js)"),
    skyIntensity: v(1.5 * 0.32, "inferred: authored hemisphere 1.5 × 0.32"),
    fillIntensity: v(0.55 * 0.32, "inferred: authored fill 0.55 × 0.32"),
  }),
});

const toRadians = Math.PI / 180;
/** Kasten & Young (1989) relative optical air mass for a sun elevation in degrees. */
export function airMass(elevation) {
  const h = Math.max(elevation, 0);
  return 1 / (Math.sin(h * toRadians) + 0.50572 * (h + 6.07995) ** -1.6364);
}
/** Direct normal illuminance (lux) of a clear-sky sun, scaled by the preset's clearness. */
export function directIlluminance(elevation, clearness = 1) {
  return LIGHTING_TABLE.global.solarIlluminance.value * 0.7 ** (airMass(elevation) ** 0.678) * clearness;
}
/** Frostbite exposure: scene luminance (cd/m²) to normalized display units. */
export function exposureScale(ev100) {
  return 1 / (1.2 * 2 ** ev100);
}
/**
 * Linear-sRGB colour of a black body (Kim et al. 2002 Planckian locus fit), normalized to unit
 * luminance so a light's intensity alone carries its illuminance.
 */
export function kelvinToLinear(kelvin) {
  const t = Math.min(Math.max(kelvin, 1667), 25000);
  const x = t <= 4000
    ? -0.2661239e9 / t ** 3 - 0.2343589e6 / t ** 2 + 0.8776956e3 / t + 0.17991
    : -3.0258469e9 / t ** 3 + 2.1070379e6 / t ** 2 + 0.2226347e3 / t + 0.24039;
  const y = t <= 2222
    ? -1.1063814 * x ** 3 - 1.3481102 * x ** 2 + 2.18555832 * x - 0.20219683
    : t <= 4000
      ? -0.9549476 * x ** 3 - 1.37418593 * x ** 2 + 2.09137015 * x - 0.16748867
      : 3.081758 * x ** 3 - 5.8733867 * x ** 2 + 3.75112997 * x - 0.37001483;
  const X = x / y, Z = (1 - x - y) / y;
  const rgb = [
    3.2406 * X - 1.5372 - 0.4986 * Z,
    -0.9689 * X + 1.8758 + 0.0415 * Z,
    0.0557 * X - 0.204 + 1.057 * Z,
  ].map((c) => Math.max(c, 0));
  const luminance = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  return rgb.map((c) => c / luminance);
}
/** Unit vector toward the sun. Azimuth is clockwise from the hero peak (−z) toward +x. */
export function sunDirection(elevation, azimuth) {
  const e = elevation * toRadians, a = azimuth * toRadians;
  return [Math.sin(a) * Math.cos(e), Math.sin(e), -Math.cos(a) * Math.cos(e)];
}

/** Resolves one preset into renderer-ready values (plain numbers and arrays, no three.js). */
export function sunParameters(name = DEFAULT_TIME_OF_DAY) {
  const preset = LIGHTING_TABLE.presets[name];
  if (!preset) throw new RangeError(`Unknown time of day "${name}"`);
  const p = Object.fromEntries(Object.entries(preset).map(([key, entry]) => [key, entry.value]));
  const g = Object.fromEntries(Object.entries(LIGHTING_TABLE.global).map(([key, entry]) => [key, entry.value]));
  const scale = exposureScale(p.ev100);
  const direction = sunDirection(p.elevation, p.azimuth);
  const sunLux = directIlluminance(p.elevation, p.clearness);
  const bounceLux = g.groundAlbedo * sunLux * Math.max(direction[1], 0);
  const sunColor = kelvinToLinear(p.sunTemperature), skyColor = kelvinToLinear(p.skyTemperature);
  return {
    name,
    ev100: p.ev100,
    exposure: scale,
    direction,
    illuminance: { sun: sunLux, sky: p.skyIlluminance, bounce: bounceLux, fill: p.skyIlluminance * g.fillShare },
    sun: { color: sunColor, intensity: sunLux * scale },
    // Hemisphere: sky irradiance from above, ground bounce (tinted by sun and grass) from below.
    sky: {
      color: skyColor,
      intensity: p.skyIlluminance * scale,
      groundColor: [0.62, 0.6, 0.42].map((tint, i) => tint * sunColor[i] * bounceLux / p.skyIlluminance),
    },
    fill: {
      color: skyColor,
      intensity: p.skyIlluminance * g.fillShare * scale,
      direction: sunDirection(g.fillElevation, p.azimuth + 180),
    },
    fog: { color: p.fogColor, density: p.fogDensity },
    dome: { zenith: p.zenith, horizon: p.horizon, lowerSky: p.lowerSky, glow: p.glow },
    mist: { air: p.mistAir, warm: p.mistWarm, floor: p.mistFloor },
  };
}

/** The Storm's fixed rig in the same shape as sunParameters' light fields. */
export function stormLight() {
  const s = LIGHTING_TABLE.storm;
  const length = Math.hypot(...s.direction.value);
  return {
    name: "storm",
    direction: s.direction.value.map((c) => c / length),
    sunHex: s.sunColor.value,
    sunIntensity: s.sunIntensity.value,
    skyIntensity: s.skyIntensity.value,
    fillIntensity: s.fillIntensity.value,
  };
}

export function enhanceAtmosphere(T, scene, world) {
  if (!world || typeof world.height !== "function") {
    throw new TypeError(
      "enhanceAtmosphere requires a constructed valley world",
    );
  }
  const cached = scene.userData.valleyAtmosphere;
  if (cached) return cached;

  const daylight = scene.getObjectByName("Veiled Pass sunlight") ??
    scene.children.find((object) => object.isDirectionalLight && object.intensity > 0);
  const sunlight = daylight ? daylight.position.clone().sub(daylight.target.position).normalize() :
    new T.Vector3(-31, 33, -62).normalize();
  const skyMaterial = new T.ShaderMaterial({
    side: T.BackSide,
    depthWrite: false,
    uniforms: {
      sunDirection: { value: sunlight },
      zenith: { value: new T.Color("#3d76b8") },
      horizon: { value: new T.Color("#e6e2d6") },
      lowerSky: { value: new T.Color("#c4d0d4") },
      dawn: { value: new T.Color("#ffb37c") },
      sunHalo: { value: new T.Color(1.0, 0.68, 0.43) },
      sunDisc: { value: new T.Color(2.8, 2.1, 1.46) },
    },
    vertexShader: `
      varying vec3 skyDirection;
      void main() {
        skyDirection = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        // Keep the sky behind all opaque scenery without a gigantic far plane.
        gl_Position.z = gl_Position.w * 0.99999;
      }
    `,
    fragmentShader: `
      ${SKY_UNIFORMS}
      varying vec3 skyDirection;
      ${SKY_FUNCTION}
      void main() {
        vec3 color = valleySky(normalize(skyDirection));
        gl_FragColor = vec4(color, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const sky = new T.Mesh(new T.SphereGeometry(1, 32, 16), skyMaterial);
  sky.name = "Valley atmosphere sky";
  // Water reflects this very sky: its uniforms are the dome's own objects (see water.js).
  scene.traverse((object) => {
    if (object.material?.userData?.valleyWater) bindWaterToSky(object.material, skyMaterial.uniforms);
  });
  sky.frustumCulled = false;
  sky.renderOrder = 1000;
  // A camera-centered unit sphere works with either engine camera far distance.
  sky.onBeforeRender = (_renderer, _scene, camera) => {
    sky.position.setFromMatrixPosition(camera.matrixWorld);
    sky.updateMatrixWorld(true);
  };
  scene.add(sky);

  // Tileable, deterministic value noise gives broad moss patches and fine grit.
  // DataTexture avoids browser canvas dependencies in isolated contract tests.
  const hash = (x, y) => {
    let n = Math.imul(x + 17, 374761393) ^ Math.imul(y + 31, 668265263);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  function noise(u, v, cells) {
    const x = u * cells,
      y = v * cells;
    const ix = Math.floor(x),
      iy = Math.floor(y);
    const tx = x - ix,
      ty = y - iy;
    const sx = tx * tx * (3 - 2 * tx),
      sy = ty * ty * (3 - 2 * ty);
    const sample = (a, b) => hash((a + cells) % cells, (b + cells) % cells);
    return T.MathUtils.lerp(
      T.MathUtils.lerp(sample(ix, iy), sample(ix + 1, iy), sx),
      T.MathUtils.lerp(sample(ix, iy + 1), sample(ix + 1, iy + 1), sx),
      sy,
    );
  }
  const size = 256,
    variation = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const u = x / size,
        v = y / size;
      const i = (y * size + x) * 4;
      variation[i] = Math.round(noise(u, v, 5) * 255);
      variation[i + 1] = Math.round(noise(u, v, 21) * 255);
      variation[i + 3] = 255;
    }
  function dataTexture(data, repeat, color = false) {
    const texture = new T.DataTexture(data, size, size, T.RGBAFormat);
    texture.wrapS = texture.wrapT = T.RepeatWrapping;
    texture.repeat.set(repeat, repeat);
    texture.magFilter = T.LinearFilter;
    texture.minFilter = T.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = 4;
    if (color) texture.colorSpace = T.SRGBColorSpace;
    texture.needsUpdate = true;
    return texture;
  }
  // V2 surface maps: terrain layers and prop detail (surface-maps.js). Images load in the
  // background; until they decode, `surfReady` is 0 and the shaders show the plain materials.
  const maps = createSurfaceMaps(T);
  const baseFog = scene.fog;
  const uniforms = {
    valleyVariation: { value: dataTexture(variation, 1) },
    valleyMistActive: { value: 1 },
    valleySun: { value: sunlight },
    valleyAir: { value: new T.Color("#b4cad6") },
    valleyWarmMist: { value: new T.Color("#f1c6a2") },
    valleyFloorMist: { value: new T.Color("#c6cbc1") },
  };
  const shaded = new Set();
  function applyShading(object, kind, surface = null, mist = true) {
    if (!shaded.has(object.material)) {
      shadeSurface(object.material, kind, uniforms, { mist, surface, maps: surface ? surfaces : null });
      shaded.add(object.material);
    }
    const onBeforeRender = object.onBeforeRender;
    object.onBeforeRender = function (renderer, currentScene, ...args) {
      onBeforeRender.call(this, renderer, currentScene, ...args);
      // The Storm swaps the fog object and uses its own atmosphere.
      uniforms.valleyMistActive.value = currentScene.fog === baseFog && baseFog?.isFogExp2 ? 1 : 0;
    };
  }
  // Shared by every surface program. The pond and brook come from the world's own placement.
  const pond = world.pond?.object;
  const surfaceUniforms = {
    surfReady: { value: 0 },
    surfPond: { value: new T.Vector4(pond?.position.x ?? 1e5, pond?.position.z ?? 1e5, pond?.position.y ?? 0, pond?.scale.x ?? 1) },
    surfPath: { value: new T.Vector4(PATH.x0, PATH.amp, PATH.k, PATH.z0) },
    surfPathRange: { value: new T.Vector2(PATH.zEnd, PATH.zStart) },
    surfBrook: { value: new T.Vector4(BROOK.x0, BROOK.amp, BROOK.k, BROOK.z0) },
    surfBrook2: { value: new T.Vector4(BROOK.amp2, BROOK.k2, BROOK.zSource, BROOK.zMouth) },
    // Slope = 1 - normal.y. Over the playable ground the 90th percentile is 0.0147 and the
    // steepest faces (pond rim, brook banks) reach 0.04: rock takes over between 0.018 and 0.030,
    // and the high ground (from 4.5 m up) leans toward it (see DEVELOPMENT.md "Surfaces").
    surfRock: { value: new T.Vector4(0.018, 0.030, 4.5, 0.0025) },
    surfSoilColor: { value: new T.Color("#85705a") },
    surfRockColor: { value: new T.Color("#5c6058") },
    surfMudColor: { value: new T.Color("#3f352b") },
  };
  const surfaces = { kinds: maps.kinds, uniforms: surfaceUniforms };
  maps.ready.then(() => { surfaceUniforms.surfReady.value = maps.loaded ? 1 : 0; });

  // Materials of props whose UV mapping stretches on scaled geometry: the canvas albedo is
  // replaced by world-space triplanar detail of the same kind, and the base colour takes the
  // canvas's average so the look holds. `texture.userData.surface` names the kind.
  const propMaterials = new Map();
  function propMaterial(material) {
    if (!propMaterials.has(material)) {
      const enhanced = material.clone();
      const kind = material.map.userData.surface;
      enhanced.map = null;
      const average = material.map.userData.average;
      if (average) enhanced.color.multiply(new T.Color(...average));
      enhanced.userData.surfaceKind = kind;
      propMaterials.set(material, enhanced);
    }
    return propMaterials.get(material);
  }
  scene.traverse((object) => {
    const material = object.material;
    if (
      !object.isMesh ||
      !material?.isMeshStandardMaterial ||
      material.isMeshPhysicalMaterial ||
      material.transparent
    )
      return;
    if (
      object.geometry.type === "PlaneGeometry" &&
      object.geometry.getAttribute("color") &&
      material.vertexColors
    ) {
      object.material = material.clone();
      object.material.roughness = 1;
      applyShading(object, "terrain", "terrain");
      return;
    }
    let surfaceKind = material.userData.surfaceKind;
    if (material.map?.userData?.surface && !object.isInstancedMesh && object.geometry.type !== "CircleGeometry") {
      object.material = propMaterial(material);
      surfaceKind = object.material.userData.surfaceKind;
    }
    const valleySurface = object.material.userData.valleySurface;
    if (surfaceKind && PROP_DETAIL[surfaceKind]) applyShading(object, valleySurface ?? "prop", surfaceKind, !!valleySurface);
    else if (valleySurface) applyShading(object, valleySurface);
  });
  /** Gives a kit (GLB) material its surface detail; null for materials without a kind. */
  const kitKinds = { Stone: "stone", Wood: "timber", Vermilion: "timber", BlackLacquer: "timber", Plaster: "plaster", Roof: "roof" };
  const kitMaterials = new Map();
  function kitMaterial(material) {
    const kind = kitKinds[material.name];
    if (!kind) return material;
    if (!kitMaterials.has(material)) {
      const enhanced = material.clone();
      shadeSurface(enhanced, "prop", uniforms, { mist: false, surface: kind, maps: surfaces });
      kitMaterials.set(material, enhanced);
    }
    return kitMaterials.get(material);
  }

  // Match low-altitude sky haze without replacing the world's fog model/range.
  if (baseFog?.color) baseFog.color.set("#bccfd8");
  // The time-of-day rig: the world's hemisphere and fill lights, found before any later system
  // (Storm, polish) adds its own lights to the scene.
  const fill = scene.children.find((object) =>
    object.isDirectionalLight && object !== daylight && !object.castShadow && object.intensity > 0);
  sky.userData.lighting = {
    sun: sunlight,
    sky: skyMaterial.uniforms,
    mist: uniforms,
    fog: baseFog,
    background: scene.background?.isColor ? scene.background : null,
    hemisphere: scene.children.find((object) => object.isHemisphereLight) ?? null,
    fill: fill ?? null,
    daylight: daylight ?? null,
  };
  sky.userData.surfaces = { ...surfaces, maps, kitMaterial };
  scene.userData.valleyAtmosphere = sky;
  return sky;
}

/**
 * Applies a preset's sky dome, haze and mist (sunParameters output) to the atmosphere. Objects
 * the Storm swaps out (fog, background) are edited in place, so the Storm restores the new look.
 */
export function applyTimeOfDay(T, sky, params) {
  const rig = sky.userData.lighting;
  rig.sun.set(...params.direction);
  const dome = rig.sky;
  dome.zenith.value.set(params.dome.zenith);
  dome.horizon.value.set(params.dome.horizon);
  dome.lowerSky.value.set(params.dome.lowerSky);
  dome.dawn.value.set(params.dome.glow);
  dome.sunHalo.value.set(params.dome.glow).multiplyScalar(0.9);
  dome.sunDisc.value.setRGB(...params.sun.color.map((c) => c * 2.2));
  rig.mist.valleyAir.value.set(params.mist.air);
  rig.mist.valleyWarmMist.value.set(params.mist.warm);
  rig.mist.valleyFloorMist.value.set(params.mist.floor);
  if (rig.fog?.isFogExp2) {
    rig.fog.color.set(params.fog.color);
    rig.fog.density = params.fog.density;
  }
  rig.background?.set(params.fog.color);
}

/**
 * Sets the hemisphere and fill lights from a preset (sunParameters) or the Storm rig (stormLight).
 * Called every frame: the Storm scales scene lights on entry and restores them on exit.
 */
export function applyAmbient(sky, params) {
  const { hemisphere, fill } = sky.userData.lighting;
  if (params.name === "storm") {
    if (hemisphere) {
      hemisphere.color.set("#d6e6f6");
      hemisphere.groundColor.set("#6f6a4c");
      hemisphere.intensity = params.skyIntensity;
    }
    if (fill) {
      fill.color.set("#c1d8eb");
      fill.intensity = params.fillIntensity;
      fill.position.set(24, 22, 48);
    }
    return;
  }
  if (hemisphere) {
    hemisphere.color.setRGB(...params.sky.color);
    hemisphere.groundColor.setRGB(...params.sky.groundColor);
    hemisphere.intensity = params.sky.intensity;
  }
  if (fill) {
    fill.color.setRGB(...params.fill.color);
    fill.intensity = params.fill.intensity;
    const d = params.fill.direction;
    fill.position.set(d[0] * 50, d[1] * 50, d[2] * 50);
  }
}
