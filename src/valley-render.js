import {
  ACESFilmicToneMapping, Color, DoubleSide, HalfFloatType, MeshDepthMaterial, PCFShadowMap, PerspectiveCamera,
  Quaternion, ShaderChunk, ShaderLib, UnsignedByteType, Vector2, Vector3, WebGLRenderTarget,
} from "three";
import { CSM } from "three/addons/csm/CSM.js";
import { CSMShader } from "three/addons/csm/CSMShader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { FXAAShader } from "three/addons/shaders/FXAAShader.js";

export const GRAPHICS_TIERS = ["balanced", "cinematic", "ultra-4k"];

export function graphicsScale(width, height, screenRatio, tier, hardwareLimit) {
  const ultra = tier === "ultra-4k";
  const high = ultra || tier === "cinematic";
  const cap = high ? [3840, 2160] : [2560, 1440];
  const maximum = Math.min(cap[0] / width, cap[1] / height, hardwareLimit / Math.max(width, height));
  return Math.min(maximum, ultra ? maximum : Math.min(screenRatio, high ? 2 : 1.5));
}

const gradeShader = {
  name: "ValleyGrade",
  uniforms: {
    tDiffuse: { value: null },
    lift: { value: new Color() },
    highlights: { value: new Color() },
    // Optional film look (settings toggle). 0.12 is the original always-on vignette.
    vignette: { value: 0.12 },
    grain: { value: 0 },
    grainSeed: { value: 0 },
  },
  vertexShader: `
    varying vec2 uvScreen;
    void main() {
      uvScreen = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform vec3 lift;
    uniform vec3 highlights;
    uniform float vignette;
    uniform float grain;
    uniform float grainSeed;
    varying vec2 uvScreen;
    float grainHash(vec2 p) {
      vec3 q = fract(vec3(p.xyx) * 0.1031);
      q += dot(q, q.yzx + 33.33);
      return fract((q.x + q.y) * q.z);
    }
    void main() {
      vec3 color = texture2D(tDiffuse, uvScreen).rgb;
      float value = dot(color, vec3(0.2126, 0.7152, 0.0722));
      vec3 grade = color * mix(lift, highlights, smoothstep(0.04, 0.82, value));
      vec2 frame = (uvScreen - 0.5) * vec2(1.05, 0.82);
      float falloff = 1.0 - vignette * smoothstep(0.25, 0.59, length(frame));
      // Luminance-weighted grain: strongest in the mid-tones, as on film stock.
      float speck = grainHash(gl_FragCoord.xy + grainSeed * 113.0) - 0.5;
      grade *= 1.0 + grain * speck * (1.0 - smoothstep(0.2, 1.6, value));
      gl_FragColor = vec4(grade * falloff, 1.0);
    }
  `,
};

// Handheld sway: a few incommensurate sines (Hz) per axis read as a breathing operator,
// never as a loop. Amplitudes in radians (about 0.25° yaw/pitch, 0.12° roll).
const SWAY = [
  [0.0044, [0.23, 0.61], [0.7, 0.3]],
  [0.0040, [0.31, 0.83], [0.65, 0.35]],
  [0.0021, [0.19, 0.47], [0.6, 0.4]],
];
function swayAngle([amplitude, rates, weights], time) {
  return amplitude * (weights[0] * Math.sin(time * rates[0] * Math.PI * 2 + 1.3) +
    weights[1] * Math.sin(time * rates[1] * Math.PI * 2 + 0.4));
}

export function createValleyRender(renderer, scene, camera) {
  // Tone mapping and shadow filtering are owned here; see DEVELOPMENT.md "Light, shadows and time of day".
  renderer.toneMapping = ACESFilmicToneMapping;
  renderer.toneMappingExposure = DISPLAY_EXPOSURE;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFShadowMap;
  const gl = renderer.getContext();
  const limit = Math.min(renderer.capabilities.maxTextureSize, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE),
    ...gl.getParameter(gl.MAX_VIEWPORT_DIMS));
  const hdr = renderer.extensions.has("EXT_color_buffer_float");
  const buffers = new WebGLRenderTarget(1, 1, { type: hdr ? HalfFloatType : UnsignedByteType, samples: 0 });
  const composer = new EffectComposer(renderer, buffers);
  const bloom = new UnrealBloomPass(new Vector2(1, 1), .22, .65, 1.05);
  bloom.enabled = hdr;
  const grade = new ShaderPass(gradeShader);
  const antialias = new ShaderPass(FXAAShader);
  composer.addPass(new RenderPass(scene, camera));
  composer.addPass(bloom);
  composer.addPass(grade);
  composer.addPass(new OutputPass());
  // FXAA reads perceptual contrast. Run it after the linear-to-display conversion.
  composer.addPass(antialias);

  const drawing = new Vector2();
  let pipelineWidth = 0, pipelineHeight = 0, currentScene;
  let usePostProcessing = false;
  const look = { film: false, sway: 0, time: 0 };
  const held = new Quaternion(), swayTurn = new Quaternion(), swayAxis = new Vector3();
  const unitX = new Vector3(1, 0, 0), unitY = new Vector3(0, 1, 0), unitZ = new Vector3(0, 0, 1);
  function draw(storm, dt) {
    if (!usePostProcessing) {
      renderer.render(scene, camera);
      return;
    }
    if (storm !== currentScene) {
      currentScene = storm;
      grade.uniforms.lift.value.setRGB(...(storm ? [.93, .99, 1.08] : [.97, 1.01, 1.045]));
      grade.uniforms.highlights.value.setRGB(...(storm ? [.99, 1.025, 1.045] : [1.035, 1.012, .97]));
      bloom.strength = storm ? .23 : .18;
      bloom.threshold = storm ? 1.12 : 1.02;
    }
    composer.render(dt);
  }
  return {
    resize(width, height, screenRatio, tier) {
      // An 8-bit intermediate would clip the scene before the ACES transform.
      usePostProcessing = hdr && tier !== "balanced";
      const scale = graphicsScale(width, height, screenRatio, tier, limit);
      renderer.setDrawingBufferSize(width, height, scale);
      renderer.getDrawingBufferSize(drawing);
      if (!usePostProcessing && pipelineWidth) {
        // A player switching back to Balanced can reclaim the UHD post targets immediately.
        composer.setSize(1, 1);
        pipelineWidth = pipelineHeight = 0;
      } else if (usePostProcessing && (drawing.x !== pipelineWidth || drawing.y !== pipelineHeight)) {
        // The composer uses physical pixels so the antialias kernel stays one texel wide at UHD.
        pipelineWidth = drawing.x;
        pipelineHeight = drawing.y;
        composer.setSize(pipelineWidth, pipelineHeight);
        antialias.uniforms.resolution.value.set(1 / pipelineWidth, 1 / pipelineHeight);
      }
    },
    /**
     * Film look from the settings toggle. `sway` is 0..1 (the caller passes 0 under reduced
     * motion); grain and vignette need the post-processing tiers.
     */
    setLook({ film = false, sway = 0, time = 0 } = {}) {
      look.film = film;
      look.sway = sway;
      look.time = time;
    },
    get look() {
      return { ...look, grainActive: look.film && usePostProcessing };
    },
    render(storm, dt) {
      // The sway rotates the view for this render only and restores it afterwards, so input,
      // camera collision and aiming never see it.
      const swaying = look.sway > 0;
      if (swaying) {
        held.copy(camera.quaternion);
        swayAxis.set(swayAngle(SWAY[1], look.time), swayAngle(SWAY[0], look.time), swayAngle(SWAY[2], look.time));
        swayTurn.setFromAxisAngle(unitY, swayAxis.y * look.sway);
        camera.quaternion.multiply(swayTurn);
        swayTurn.setFromAxisAngle(unitX, swayAxis.x * look.sway);
        camera.quaternion.multiply(swayTurn);
        swayTurn.setFromAxisAngle(unitZ, swayAxis.z * look.sway);
        camera.quaternion.multiply(swayTurn);
        camera.updateMatrixWorld(true);
      }
      grade.uniforms.vignette.value = look.film ? 0.3 : 0.12;
      grade.uniforms.grain.value = look.film ? 0.085 : 0;
      grade.uniforms.grainSeed.value = look.film ? Math.floor(look.time * 24) % 97 : 0;
      try {
        draw(storm, dt);
      } finally {
        if (swaying) {
          camera.quaternion.copy(held);
          camera.updateMatrixWorld(true);
        }
      }
    },

    // Post-processing buffers, for the performance probe's memory estimate.
    get renderTargets() {
      return [composer.renderTarget1, composer.renderTarget2, bloom.renderTargetBright,
        ...bloom.renderTargetsHorizontal, ...bloom.renderTargetsVertical];
    },
    get resolution() {
      return {
        width: drawing.x, height: drawing.y, antiAlias: usePostProcessing ? "fxaa" : "native",
        postWidth: pipelineWidth,
        postHeight: pipelineHeight,
      };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Cascaded sun shadows
//
// Three cascades split the view frustum (three.js CSM "practical" split) and each gets its own
// shadow-casting DirectionalLight that follows the camera. Instead of patching every material
// (CSM.setupMaterial), the cascade selection is installed once into the built-in lit shader
// chunks, so materials that stream in later (shrine kit, sakura, character GLBs) are covered
// without a per-material step and can never receive the sun once per cascade.
//
// Invariants for later packages (foliage, surfaces):
// - The cascade lights are the ONLY shadow-casting directional lights. Another one would be taken
//   for a cascade by the shader. Add other sun-like lights with castShadow = false.
// - Built-in lit materials (standard, physical, lambert, phong, toon) and their onBeforeCompile
//   variants get cascades automatically. A ShaderMaterial with `lights: true` receives the sun
//   once, from the farthest cascade, without shadows.
// - To cast, set mesh.castShadow. Alpha-tested cards need a customDepthMaterial with the same
//   alphaTest/map (see `foliageDepthMaterial`).
// - Refresh schedule: cascade 0 renders every frame, cascade 1 every second frame and cascade 2
//   every fourth (never in the same frame as cascade 1). A stale map keeps the light matrix it
//   was rendered with, so it stays aligned; only casters moving in the far cascades lag by up to
//   3 frames. A sun, tier or fit change refreshes all three at once.
// - Fit: the cascades are sized for a field-of-view bucket (shadowFitFov), not the camera's eased
//   FOV, so the ortho extents and texel snapping stay fixed while the run FOV opens and closes.
// ---------------------------------------------------------------------------------------------
export const SHADOW_CASCADES = 3;
// Display calibration multiplied after the lighting table's exposure (renderer.toneMappingExposure).
export const DISPLAY_EXPOSURE = 1.05;
// Per tier: shadow map texels per cascade, cascade far distances (m; the last is the farthest
// shadowed distance, maxFar) and PCF radius (texels). Cascade 0 ends a few metres past the 6.6 m
// (10.65 m contemplating) follow camera, so the character always sits in the finest map.
export const SHADOW_TIERS = Object.freeze({
  balanced: Object.freeze({ mapSize: 1536, splits: Object.freeze([12, 42, 140]), maxFar: 140, radius: 2.4 }),
  cinematic: Object.freeze({ mapSize: 2048, splits: Object.freeze([14, 52, 180]), maxFar: 180, radius: 3 }),
  "ultra-4k": Object.freeze({ mapSize: 3072, splits: Object.freeze([16, 62, 220]), maxFar: 220, radius: 3.6 }),
});
// FOV buckets (degrees) the cascades are fitted to: base, base + step, ... A wider camera FOV
// moves up a bucket at once; it moves down only once it is `release` inside the lower bucket.
// camera.js runs 54° at rest and 54 + (speed − 3.6) × 1.1° on the ground, so walking fits 56°,
// a 7.5 m/s sprint fits 61°, and a jog on a slope between 4.05 and 5.4 m/s never flips buckets.
export const SHADOW_FIT_FOV = Object.freeze({ base: 56, step: 5, release: 1.5 });
// Receiver offsets per cascade, in texels of that cascade (converted to metres in refresh()):
// `depth` is the constant offset along the light (shadow.bias × light depth range), `normal`
// moves the lookup along the surface normal (shadow.normalBias). Half a texel of depth plus 0.8
// of normal offset showed no acne on noon, golden-hour or dusk captures and keeps contact shadows
// at the feet within about 1–2 cm (see DEVELOPMENT.md "Cascaded sun shadows").
export const SHADOW_OFFSET_TEXELS = Object.freeze({ depth: 0.5, normal: 0.8 });

function fovBucket(fov) {
  const { base, step } = SHADOW_FIT_FOV;
  return fov <= base ? base : base + Math.ceil((fov - base) / step) * step;
}
/** Bucketed field of view (degrees) the cascades are fitted to; `current` is the bucket in use. */
export function shadowFitFov(fov, current = 0) {
  if (fov > current) return fovBucket(fov);
  const lower = fovBucket(fov + SHADOW_FIT_FOV.release);
  return lower < current ? lower : current;
}

const ORIGINAL_LIGHTS_PARS = ShaderChunk.lights_pars_begin;
// [near0, far0, near1, far1, near2, far2, cameraNear, shadowFar]: shared by reference with every
// lit program (a typed array is not cloned by UniformsUtils), so one write updates them all.
const cascadeBreaks = new Float32Array((SHADOW_CASCADES + 1) * 2);
const CASCADE_PARS = `
#define USE_CSM 1
#define CSM_FADE
#define CSM_CASCADES ${SHADOW_CASCADES}
uniform vec2 CSM_cascades[${SHADOW_CASCADES + 1}];
${ORIGINAL_LIGHTS_PARS}`;
const CASCADE_LIGHTS = CSMShader.lights_fragment_begin.replace(
  "float linearDepth = (vViewPosition.z) / (shadowFar - cameraNear);",
  `float linearDepth = (vViewPosition.z) / (CSM_cascades[${SHADOW_CASCADES}].y - CSM_cascades[${SHADOW_CASCADES}].x);`,
);

function installCascadeShading() {
  if (CASCADE_LIGHTS === CSMShader.lights_fragment_begin)
    throw new Error("three.js CSM shader changed; update the cascade injection in valley-render.js");
  ShaderChunk.lights_pars_begin = CASCADE_PARS;
  ShaderChunk.lights_fragment_begin = CASCADE_LIGHTS;
  for (const shader of Object.values(ShaderLib))
    if (shader.fragmentShader.includes("#include <lights_fragment_begin>"))
      shader.uniforms.CSM_cascades = { value: cascadeBreaks };
}

const leafDepth = new WeakMap();
/** Shadow depth material for alpha-tested leaf cards that pick their atlas row per instance. */
export function foliageDepthMaterial(material, geometry) {
  if (!leafDepth.has(material)) {
    const depth = new MeshDepthMaterial({ map: material.map, alphaTest: material.alphaTest, side: DoubleSide });
    if (geometry.getAttribute("leafRow")) {
      // Mirrors createLeafCards' atlas row selection so shadows match the visible leaf shapes.
      depth.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace("#include <common>", "#include <common>\nattribute float leafRow;")
          .replace("#include <uv_vertex>", "#include <uv_vertex>\nvMapUv.y = (vMapUv.y + leafRow) / 3.0;");
      };
      depth.customProgramCacheKey = () => "valley-leaf-depth";
    }
    leafDepth.set(material, depth);
  }
  return leafDepth.get(material);
}

/**
 * @param {object} options
 * @param {import("three").Scene} options.scene
 * @param {import("three").PerspectiveCamera} options.camera
 * @param {string} options.tier  graphics tier name (GRAPHICS_TIERS)
 */
export function createSunCascades({ scene, camera, tier = "balanced" }) {
  let settings = SHADOW_TIERS[tier] ?? SHADOW_TIERS.balanced;
  // The cascades are fitted to this stand-in: the render camera's pose with a bucketed FOV.
  const fitCamera = new PerspectiveCamera(shadowFitFov(camera.fov), camera.aspect, camera.near, camera.far);
  const csm = new CSM({
    camera: fitCamera, parent: scene, cascades: SHADOW_CASCADES, mode: "custom",
    customSplitsCallback: (amount, near, far, target) => {
      for (let i = 0; i < amount; i++) target.push(i === amount - 1 ? 1 : Math.min(1, settings.splits[i] / far));
    },
    maxFar: settings.maxFar, shadowMapSize: settings.mapSize,
    lightDirection: new Vector3(31, -33, 62).normalize(), lightIntensity: 0,
    lightNear: 1, lightFar: 520, lightMargin: 160,
  });
  csm.fade = true;
  // CSM's constructor installs its per-material chunks; replace them with the global variant.
  installCascadeShading();
  csm.lights.forEach((light, i) => {
    light.name = `Sun cascade ${i}`;
    light.target.name = `Sun cascade ${i} target`;
  });
  let stale = false, frame = 0, refreshAll = true;
  const sunKey = new Vector3();
  // Per cascade, in metres: texel size, constant depth offset and normal offset.
  const texels = [0, 0, 0], depthOffsets = [0, 0, 0], normalOffsets = [0, 0, 0];
  const stats = { frames: 0, fullRefreshes: 0, refits: 0 };
  for (const light of csm.lights) light.shadow.autoUpdate = false;
  function refresh() {
    refreshAll = true;
    stats.refits++;
    csm.maxFar = settings.maxFar;
    csm.shadowMapSize = settings.mapSize;
    csm.updateFrustums();
    for (let i = 0; i < SHADOW_CASCADES; i++) {
      const light = csm.lights[i], shadow = light.shadow;
      if (shadow.mapSize.x !== settings.mapSize) {
        shadow.mapSize.set(settings.mapSize, settings.mapSize);
        shadow.map?.dispose();
        shadow.map = null;
      }
      const texel = (shadow.camera.right - shadow.camera.left) / settings.mapSize;
      // An orthographic shadow map stores depth linearly over [near, far], so a bias b offsets
      // the receiver by b × (far − near) metres along the light.
      const depthRange = shadow.camera.far - shadow.camera.near;
      texels[i] = texel;
      depthOffsets[i] = texel * SHADOW_OFFSET_TEXELS.depth;
      normalOffsets[i] = texel * SHADOW_OFFSET_TEXELS.normal;
      shadow.bias = -depthOffsets[i] / depthRange;
      shadow.normalBias = normalOffsets[i];
      shadow.radius = settings.radius * (1 - 0.18 * i);
      cascadeBreaks[i * 2] = csm.breaks[i - 1] ?? 0;
      cascadeBreaks[i * 2 + 1] = csm.breaks[i];
    }
    cascadeBreaks[SHADOW_CASCADES * 2] = camera.near;
    cascadeBreaks[SHADOW_CASCADES * 2 + 1] = Math.min(camera.far, settings.maxFar);
  }
  refresh();
  const color = new Color();
  return {
    lights: csm.lights,
    get settings() {
      return {
        tier, ...settings, cascades: SHADOW_CASCADES, breaks: Array.from(csm.breaks), fitFov: fitCamera.fov,
        texel: [...texels], depthOffset: [...depthOffsets], normalOffset: [...normalOffsets], refreshes: { ...stats },
      };
    },
    setTier(next) {
      if (next === tier) return;
      tier = next;
      settings = SHADOW_TIERS[tier] ?? SHADOW_TIERS.balanced;
      stale = true;
    },
    /** direction points from the scene toward the sun; color is linear RGB. */
    setSun(direction, linearColor, intensity) {
      if (sunKey.distanceToSquared(direction) > 1e-10) {
        sunKey.copy(direction);
        refreshAll = true;
      }
      csm.lightDirection.copy(direction).multiplyScalar(-1);
      color.copy(linearColor);
      for (const light of csm.lights) {
        light.color.copy(color);
        light.intensity = intensity;
      }
    },
    /** Call once per frame after the camera is final and before rendering. */
    update() {
      // Refit only on a tier change, a resize/clip change or a new FOV bucket (never per frame of
      // FOV easing), so cascade extents and texel snapping hold while running.
      const fitFov = shadowFitFov(camera.fov, fitCamera.fov);
      if (stale || fitFov !== fitCamera.fov || camera.aspect !== fitCamera.aspect ||
        camera.near !== fitCamera.near || camera.far !== fitCamera.far) {
        stale = false;
        fitCamera.fov = fitFov;
        fitCamera.aspect = camera.aspect;
        fitCamera.near = camera.near;
        fitCamera.far = camera.far;
        refresh();
      }
      camera.updateMatrixWorld();
      fitCamera.matrixWorld.copy(camera.matrixWorld);
      csm.update();
      const near = csm.lights[0], middle = csm.lights[1], far = csm.lights[2];
      near.shadow.needsUpdate = true;
      middle.shadow.needsUpdate = refreshAll || frame % 2 === 0;
      far.shadow.needsUpdate = refreshAll || frame % 4 === 1;
      if (refreshAll) stats.fullRefreshes++;
      stats.frames++;
      refreshAll = false;
      frame++;
    },
    dispose() {
      for (const light of csm.lights) light.shadow.map?.dispose();
      csm.remove();
    },
  };
}
