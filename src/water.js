// Water for the Valley (package V2): one shader for the Kōhaku pond and the brook.
//
//  - Depth tint: the colour and opacity come from the water's depth over the bed, from clear
//    shallows (the wet bank shows through) to a dark deep. The pond computes depth from its own
//    floor function; the brook carries it per vertex from the real terrain height.
//  - Shore foam: a soft band at zero depth with lapping swash lines that creep up and back.
//  - Reflections: the reflected ray reads valleySky(), the very function that paints the sky
//    dome, through the dome's own uniform objects (bindWaterToSky), so the reflection follows
//    the lighting table and every time-of-day preset. Nothing here carries a private sky.
import { SKY_FUNCTION, SKY_UNIFORMS } from "./sky-glsl.js";
import { BROOK, brookCenterX } from "./terrain-features.js";

const WATER_FRAGMENT = `
  ${SKY_UNIFORMS}
  ${SKY_FUNCTION}
  uniform float pondTime;
  uniform float stormLight;
  uniform float waterScale;
  varying vec3 waterPoint;
  #ifdef WATER_POND
    uniform sampler2D waves;
    varying vec2 pondPoint;
  #else
    varying float waterDepth;
    varying float waterEdge;
  #endif
  #include <fog_pars_fragment>

  // Depth of the pond over its floor (m): the same floor function as koi/physics.js floorAt.
  float pondDepth(vec2 p) {
    float r = length(p / vec2(4.35, 3.43));
    float e = smoothstep(0.55, 1.04, r);
    float floorHeight = -1.23 + 1.55 * e + 0.035 * sin(p.x * 1.74 + 0.26) * cos(p.y * 2.01);
    return -floorHeight * waterScale;
  }

  void main() {
    #ifdef WATER_POND
      vec2 p = pondPoint;
      if (length(p / vec2(4.35, 3.43)) > 1.03) discard;
      float depth = pondDepth(p);
      if (depth < -0.02) discard;
      vec2 slope = (texture2D(waves, p / vec2(9.6, 7.6) + 0.5).rg - 128. / 255.) * 3.25;
      float a = p.x * 13.6 + p.y * 8.1 + pondTime * 1.12;
      float b = p.x * 7.3 - p.y * 16.1 + pondTime * 0.84;
      vec3 n = normalize(vec3(-slope.x - 0.026 * cos(a) - 0.016 * cos(b), 1., -slope.y - 0.019 * cos(a) + 0.025 * cos(b)));
      float edgeFade = 1.0;
      vec2 foamPoint = p;
    #else
      vec2 p = waterPoint.xz;
      float depth = waterDepth;
      if (depth < -0.01) discard;
      // Ripples stretched along the current, which runs toward +z.
      vec2 q = vec2(p.x * 6.5, p.y * 2.3 - pondTime * 1.7);
      vec2 grad = vec2(
        cos(q.x * 1.3 + sin(q.y * 0.9)) * 0.050 + cos(q.x * 2.9 - q.y * 0.7 + pondTime) * 0.022,
        cos(q.y + 0.4 * sin(q.x)) * 0.040 + cos(q.y * 2.3 - pondTime * 0.5 + q.x) * 0.022);
      vec3 n = normalize(vec3(-grad.x, 1., -grad.y));
      float edgeFade = 1.0 - smoothstep(0.72, 1.0, waterEdge);
      vec2 foamPoint = p;
    #endif
    vec3 v = normalize(cameraPosition - waterPoint);
    if (v.y < 0.) n = -n;
    float fresnel = 0.03 + 0.97 * pow(1. - clamp(dot(n, v), 0., 1.), 4.);
    vec3 ray = reflect(-v, n);
    ray.y = abs(ray.y);

    // Sky reflection: the dome's own sky, plus a darkened band where the tree line stands.
    float skyLevel = dot(horizon, vec3(0.2126, 0.7152, 0.0722));
    vec3 sky = valleySky(ray);
    vec2 silhouette = ray.xz / max(.13, .27 + ray.y);
    float canopy = sin(silhouette.x * 12. + cos(silhouette.y * 13.)) * sin(silhouette.y * 19. + ray.y * 14.);
    float trees = (1. - smoothstep(.14, .48, ray.y)) * smoothstep(-.12, .46, canopy);
    sky = mix(sky, vec3(.031, .062, .044) * (0.35 + 0.65 * skyLevel), trees * .86);
    // The Celestial Storm repaints the reflected sky with its own palette.
    vec3 stormSky = mix(vec3(.43, .22, .28), vec3(.10, .21, .31), smoothstep(.03, .69, ray.y));
    sky = mix(sky, stormSky, stormLight);

    // Depth tint: clear green-brown shallows to a dark teal deep, lit by how bright the sky is.
    // Absorption stays gentle so the Kōhaku pigment still reads through mid-depth water (koi suite).
    float absorb = 1. - exp(-max(depth, 0.) * 1.15);
    float lightScale = 0.22 + 0.78 * skyLevel;
    vec3 body = mix(vec3(.045, .125, .095), vec3(.014, .064, .054), absorb) * lightScale;
    float reflectance = clamp(0.14 + fresnel * 0.72, 0., 1.);
    vec3 rgb = mix(body, sky, reflectance);
    vec3 glintColor = mix(sunHalo * 1.4, vec3(.46, .27, .33), stormLight);
    float glint = pow(max(0., dot(ray, sunDirection)), 90.);
    rgb += glint * glintColor;
    rgb += min(length(n.xz) * 1.1, .2) * vec3(.50, .73, .63) * lightScale * 0.6;
    float opacity = clamp(mix(0.12, 0.52, absorb) + fresnel * 0.40 + glint * 0.15, 0., 0.78);

    // Shore foam: a soft band at the waterline and swash lines lapping up and back.
    float wobble = skyNoise(foamPoint * 3.3 + vec2(pondTime * 0.12, -pondTime * 0.09));
    float band = 1. - smoothstep(0., 0.03 + 0.06 * wobble, depth);
    float lap = 0.5 + 0.5 * sin(depth * 34. - pondTime * 1.3 + wobble * 5.);
    float swash = (1. - smoothstep(0.02, 0.13, depth)) * smoothstep(0.62, 0.92, lap) * (0.35 + 0.65 * wobble);
    float foam = clamp(band * (0.62 + 0.38 * wobble) + swash * 0.5, 0., 1.);
    vec3 foamColor = mix(vec3(.80, .85, .82), vec3(.36, .30, .36), stormLight) * (0.35 + 0.65 * skyLevel);
    rgb = mix(rgb, foamColor, foam * 0.85);
    opacity = max(opacity, foam * 0.88);
    gl_FragColor = vec4(rgb, opacity * edgeFade);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #include <fog_fragment>
  }
`;

const VERTEX = `
  varying vec3 waterPoint;
  #ifdef WATER_POND
    varying vec2 pondPoint;
  #else
    attribute float waterDepthIn;
    attribute float waterEdgeIn;
    varying float waterDepth;
    varying float waterEdge;
  #endif
  #include <fog_pars_vertex>
  void main() {
    #ifdef WATER_POND
      pondPoint = position.xz;
    #else
      waterDepth = waterDepthIn;
      waterEdge = waterEdgeIn;
    #endif
    waterPoint = (modelMatrix * vec4(position, 1.)).xyz;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

/** Sky uniform names shared with the dome (SKY_UNIFORMS). */
export const SKY_UNIFORM_NAMES = Object.freeze(["sunDirection", "zenith", "horizon", "lowerSky", "dawn", "sunHalo", "sunDisc"]);

/**
 * @param {"pond"|"brook"} kind
 * @param {object} extra  further uniforms (the pond's `waves` texture)
 */
export function createWaterMaterial(T, kind, extra = {}) {
  const material = new T.ShaderMaterial({
    fog: true,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    defines: kind === "pond" ? { WATER_POND: "" } : { WATER_BROOK: "" },
    uniforms: {
      ...T.UniformsUtils.clone(T.UniformsLib.fog),
      pondTime: { value: 0 },
      stormLight: { value: 0 },
      waterScale: { value: 1 },
      // Stand-ins until bindWaterToSky swaps in the dome's own uniform objects.
      sunDirection: { value: new T.Vector3(-0.4, 0.5, -0.77).normalize() },
      zenith: { value: new T.Color("#3d76b8") },
      horizon: { value: new T.Color("#e6e2d6") },
      lowerSky: { value: new T.Color("#c4d0d4") },
      dawn: { value: new T.Color("#ffb37c") },
      sunHalo: { value: new T.Color(1.0, 0.68, 0.43) },
      sunDisc: { value: new T.Color(2.8, 2.1, 1.46) },
      ...extra,
    },
    vertexShader: VERTEX,
    fragmentShader: WATER_FRAGMENT,
  });
  material.userData.valleyWater = kind;
  return material;
}

/**
 * Points a water material at the sky dome's uniform objects, so every later change to the sky
 * (time of day, presets) reaches the reflection. Call before the material first renders.
 */
export function bindWaterToSky(material, skyUniforms) {
  for (const name of SKY_UNIFORM_NAMES) material.uniforms[name] = skyUniforms[name];
  material.userData.skyBound = true;
}

/**
 * The brook's water ribbon. Each vertex carries the water's depth over the real ground there
 * (`groundHeight` is the terrain function), so the depth tint and the foam line follow the
 * carved channel; the ribbon fades out toward its edges and where the channel runs out.
 * @param {(z:number)=>number} surfaceY  the water level along the centre line
 * @param {(x:number,z:number)=>number} groundHeight
 */
export function createBrookWater(T, { surfaceY, groundHeight, spacing = 0.5, columns = 16 }) {
  const rows = Math.ceil((BROOK.zMouth - BROOK.zSource) / spacing);
  const count = (rows + 1) * (columns + 1);
  const position = new Float32Array(count * 3), depth = new Float32Array(count), edge = new Float32Array(count);
  let k = 0;
  for (let i = 0; i <= rows; i++) {
    const z = Math.min(BROOK.zSource + i * spacing, BROOK.zMouth);
    const centre = brookCenterX(z), y = surfaceY(z);
    for (let j = 0; j <= columns; j++, k++) {
      const u = -1 + 2 * j / columns, x = centre + u * BROOK.ribbon;
      position.set([x, y, z], k * 3);
      depth[k] = y - groundHeight(x, z);
      edge[k] = Math.abs(u);
    }
  }
  const index = [];
  for (let i = 0; i < rows; i++) for (let j = 0; j < columns; j++) {
    const a = i * (columns + 1) + j, b = a + 1, c = a + columns + 1, d = c + 1;
    index.push(a, c, b, b, c, d);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute("position", new T.BufferAttribute(position, 3));
  geometry.setAttribute("waterDepthIn", new T.BufferAttribute(depth, 1));
  geometry.setAttribute("waterEdgeIn", new T.BufferAttribute(edge, 1));
  geometry.setIndex(index);
  geometry.computeBoundingSphere();
  const mesh = new T.Mesh(geometry, createWaterMaterial(T, "brook"));
  mesh.name = "Brook water";
  mesh.renderOrder = 2;
  return mesh;
}
