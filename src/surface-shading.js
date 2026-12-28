// GLSL for the V2 surfaces, injected into MeshStandardMaterial programs by shadeSurface
// (valley-atmosphere.js). Two programs:
//   terrain: four ground layers (grass, soil, rock, mud) blended by slope, height, path wear and
//            wetness near water; planar world-space mapping, triplanar only for the rock layer.
//   prop:    one kind (stone, timber, plaster or roof) mapped triplanar in world space, so a box
//            scaled to 10 m or a rock stretched 3x never stretches its texture.
// Every tap samples a tile twice (second copy rotated and scaled by the golden ratio) and blends
// the two with a low-frequency mask, keeping the maps' variance, so no tile repeats visibly
// inside 5 m. Maps are described in surface-maps.js.
import { SURFACE_METRES } from "./surface-maps.js";

const metres = Object.entries(SURFACE_METRES)
  .map(([kind, m]) => `const float SURF_${kind.toUpperCase()}_M = ${m.toFixed(3)};`).join("\n");

export const SURFACE_COMMON = `
  uniform float surfReady;
  uniform vec4 surfPond;   // pond centre x, z, waterline, scale
  uniform vec4 surfPath;   // path centre line x0, amp, k, z0
  uniform vec2 surfPathRange;
  uniform vec4 surfBrook;  // brook centre line x0, amp, k, z0
  uniform vec4 surfBrook2; // second harmonic amp2, k2, then zSource, zMouth
  uniform vec4 surfRock;   // slope start, slope end, altitude start (m), slope per metre of altitude
  uniform vec3 surfSoilColor, surfRockColor, surfMudColor;
  ${metres}
  const mat2 surfRot = mat2(0.8, 0.6, -0.6, 0.8);

  // Low-frequency mask in 0..1 (patches about 1-2 m) from the shared value-noise texture.
  float surfMask(vec2 p) {
    vec2 v = texture2D(valleyVariation, p * 0.09).rg;
    return clamp((v.r * 0.6 + v.g * 0.4 - 0.5) * 2.4 + 0.5, 0.0, 1.0);
  }
  float surfBlend(float mask) { return smoothstep(0.30, 0.70, mask); }
  float surfKeep(float w) { return inversesqrt(w * w + (1.0 - w) * (1.0 - w)); }
  vec2 surfUvB(vec2 p, float m) { return surfRot * p / (m * 0.618034) + vec2(0.37, 0.71); }

  // Albedo multiplier (mean 1) of two blended tile samples.
  vec3 surfAlbedoTap(sampler2D tex, vec2 p, float m, float w) {
    vec3 a = texture2D(tex, p / m).rgb;
    vec3 b = texture2D(tex, surfUvB(p, m)).rgb;
    return (mix(a, b, w) - 0.5) * surfKeep(w) * 2.0 + 1.0;
  }
  // Tangent-space normal xy (rise per run) and roughness of two blended tile samples.
  vec3 surfNormalTap(sampler2D tex, vec2 p, float m, float w) {
    vec3 a = texture2D(tex, p / m).rgb;
    vec3 b = texture2D(tex, surfUvB(p, m)).rgb;
    vec2 nb = (b.xy * 2.0 - 1.0) * surfRot; // the second copy is rotated: rotate its slopes back
    vec2 n = mix(a.xy * 2.0 - 1.0, nb, w) * surfKeep(w);
    return vec3(n, mix(a.z, b.z, w));
  }
  vec3 surfTangent(vec2 n, float strength) {
    float z = sqrt(max(1.0 - dot(n, n), 0.04));
    return normalize(vec3(n * strength, z));
  }

  // Triplanar sample with whiteout normal blending; planes under 3% weight are skipped.
  void surfTriplanar(sampler2D A, sampler2D N, vec3 P, vec3 n, float m, float mask, float strength,
      out vec3 albedo, out vec3 worldNormal, out float rough) {
    vec3 b = pow(abs(n), vec3(5.0));
    b /= b.x + b.y + b.z;
    float w = surfBlend(mask);
    albedo = vec3(0.0); rough = 0.0;
    vec3 acc = vec3(0.0);
    float used = 0.0;
    if (b.y > 0.03) {
      vec2 p = P.xz + vec2(0.17, 0.53);
      vec3 nr = surfNormalTap(N, p, m, w);
      vec3 t = surfTangent(nr.xy, strength);
      t = vec3(t.xy + n.xz, abs(t.z) * n.y);
      acc += t.xzy * b.y; albedo += surfAlbedoTap(A, p, m, w) * b.y; rough += nr.z * b.y; used += b.y;
    }
    if (b.x > 0.03) {
      vec2 p = P.zy + vec2(0.61, 0.29);
      vec3 nr = surfNormalTap(N, p, m, w);
      vec3 t = surfTangent(nr.xy, strength);
      t = vec3(t.xy + n.zy, abs(t.z) * n.x);
      acc += t.zyx * b.x; albedo += surfAlbedoTap(A, p, m, w) * b.x; rough += nr.z * b.x; used += b.x;
    }
    if (b.z > 0.03) {
      vec2 p = P.xy + vec2(0.83, 0.07);
      vec3 nr = surfNormalTap(N, p, m, w);
      vec3 t = surfTangent(nr.xy, strength);
      t = vec3(t.xy + n.xy, abs(t.z) * n.z);
      acc += t.xyz * b.z; albedo += surfAlbedoTap(A, p, m, w) * b.z; rough += nr.z * b.z; used += b.z;
    }
    used = max(used, 1e-3);
    albedo /= used; rough /= used;
    worldNormal = normalize(acc / used);
  }
`;

/** Color-stage code: sets surfWorldNormal and surfRoughness for the later chunks. */
export const PROP_COLOR = `
  vec3 surfGeo = inverseTransformDirection(normalize(vNormal), viewMatrix);
  vec3 surfAlbedo; vec3 surfWorldNormal; float surfRoughness;
  {
    float surfFade = 1.0 - smoothstep(25.0, 75.0, length(vViewPosition));
    float surfMaskValue = surfMask(vec2(valleyWorld.x + valleyWorld.z, valleyWorld.y) * 0.9);
    surfTriplanar(surfA, surfN, valleyWorld, surfGeo, SURF_M, surfMaskValue,
      surfNormalStrength * surfFade * surfReady, surfAlbedo, surfWorldNormal, surfRoughness);
  }
  diffuseColor.rgb *= mix(vec3(1.0), surfAlbedo, surfAlbedoGain * surfReady);
`;
export const PROP_ROUGHNESS = `
  roughnessFactor = clamp(mix(roughnessFactor, roughnessFactor * surfRoughness / surfRoughnessMean, surfReady), 0.18, 1.0);
`;
export const PROP_NORMAL = `
  normal = normalize(transformDirection(surfWorldNormal, viewMatrix)) * faceDirection;
`;

export const TERRAIN_COLOR = `
  vec3 surfGeo = inverseTransformDirection(normalize(vNormal), viewMatrix);
  vec3 surfWorldNormal = surfGeo;
  float surfRoughness = 1.0;
  {
    vec2 P = valleyWorld.xz;
    float m1 = surfMask(P), m2 = surfMask(P * 1.7 + 11.3);
    float w1 = surfBlend(m1), w2 = surfBlend(m2);
    float dist = length(vViewPosition);
    float strength = (1.0 - smoothstep(30.0, 100.0, dist)) * surfReady;
    float slope = 1.0 - clamp(surfGeo.y, 0.0, 1.0);
    float alt = valleyWorld.y;

    // Slope and height: bare rock on the steep faces and the high ground.
    float rockW = smoothstep(surfRock.x, surfRock.y, slope + max(alt - surfRock.z, 0.0) * surfRock.w + (m1 - 0.5) * 0.004);

    // Path wear: packed earth under and between the flagstones, scuffed verge beyond them.
    float pathX = surfPath.x + sin((P.y - surfPath.w) * surfPath.z) * surfPath.y;
    float pd = abs(P.x - pathX);
    float along = smoothstep(surfPathRange.x, surfPathRange.x + 7.0, P.y) * (1.0 - smoothstep(surfPathRange.y - 4.0, surfPathRange.y, P.y));
    float wear = (1.0 - smoothstep(0.55, 1.9, pd + (m1 - 0.5) * 0.9)) * along;
    float scuff = (1.0 - smoothstep(1.4, 3.6, pd + (m2 - 0.5) * 2.0)) * along * smoothstep(0.35, 0.8, m1);
    float soilW = clamp(wear + scuff * 0.55, 0.0, 1.0);

    // Wetness: a ring of silt round the pond (all of it below the waterline) and a band along the brook.
    float pr = length((P - surfPond.xy) / (vec2(4.35, 3.43) * surfPond.w));
    float pondWet = (1.0 - smoothstep(0.92, 1.38 + (m1 - 0.5) * 0.2, pr)) * (1.0 - smoothstep(0.0, 0.9, alt - surfPond.z));
    float brookX = surfBrook.x + surfBrook.y * sin((P.y - surfBrook.w) * surfBrook.z) + surfBrook2.x * sin(P.y * surfBrook2.y);
    float brookEnv = smoothstep(surfBrook2.z - 2.0, surfBrook2.z + 4.0, P.y) * (1.0 - smoothstep(surfBrook2.w - 1.0, surfBrook2.w + 4.0, P.y));
    float brookWet = (1.0 - smoothstep(0.7, 2.3 + (m1 - 0.5) * 0.8, abs(P.x - brookX))) * brookEnv;
    float wet = max(pondWet, brookWet);
    float mudW = smoothstep(0.30, 0.80, wet + (m2 - 0.5) * 0.25);

    float wRock = rockW * (1.0 - 0.85 * soilW) * (1.0 - mudW);
    float wSoil = soilW * (1.0 - wRock) * (1.0 - mudW);
    float wMud = mudW * (1.0 - wRock);
    float wGrass = max(1.0 - wRock - wSoil - wMud, 0.0);

    vec3 base = diffuseColor.rgb;
    vec3 colour = vec3(0.0);
    vec3 tn = vec3(0.0);            // planar tangent normal sum (grass, soil, mud)
    float planarWeight = wGrass + wSoil + wMud;
    float rough = 0.0;
    if (wGrass > 0.01) {
      vec3 n = surfNormalTap(sGrassN, P, SURF_GRASS_M, w1);
      colour += base * surfAlbedoTap(sGrassA, P, SURF_GRASS_M, w1) * mix(1.0, 0.68, wet) * wGrass;
      tn += vec3(surfTangent(n.xy, strength * 1.0).xy, 1.0) * wGrass;
      rough += n.z * (1.0 - 0.45 * wet) * wGrass;
    }
    if (wSoil > 0.01) {
      vec3 n = surfNormalTap(sSoilN, P, SURF_SOIL_M, w2);
      colour += mix(surfSoilColor, base * 1.6, 0.18) * surfAlbedoTap(sSoilA, P, SURF_SOIL_M, w2) * wSoil;
      tn += vec3(surfTangent(n.xy, strength * 1.15).xy, 1.0) * wSoil;
      rough += n.z * wSoil;
    }
    if (wMud > 0.01) {
      vec3 n = surfNormalTap(sMudN, P, SURF_MUD_M, w1);
      colour += surfMudColor * surfAlbedoTap(sMudA, P, SURF_MUD_M, w1) * wMud;
      tn += vec3(surfTangent(n.xy, strength * 0.8).xy, 1.0) * wMud;
      rough += n.z * wMud;
    }
    vec3 planar = surfGeo, planarColour = base;
    float planarRough = 1.0;
    if (planarWeight > 0.01) {
      vec2 txy = tn.xy / planarWeight;
      float tz = sqrt(max(1.0 - dot(txy, txy), 0.04));
      vec3 t = vec3(txy + surfGeo.xz, abs(tz) * surfGeo.y);
      planar = normalize(t.xzy);
      planarColour = colour / planarWeight;
      planarRough = rough / planarWeight;
    }
    vec3 finalColour = planarColour, finalNormal = planar;
    float finalRough = planarRough;
    if (wRock > 0.01) {
      vec3 rockAlbedo; vec3 rockNormal; float rockRough;
      surfTriplanar(sRockA, sRockN, valleyWorld, surfGeo, SURF_ROCK_M, m1, strength * 0.75, rockAlbedo, rockNormal, rockRough);
      vec3 rockColour = surfRockColor * rockAlbedo * (0.88 + 0.24 * m2) * mix(1.0, 0.72, wet);
      finalColour = mix(planarColour, rockColour, wRock);
      finalNormal = normalize(mix(planar, rockNormal, wRock));
      finalRough = mix(planarRough, rockRough, wRock);
    }
    diffuseColor.rgb = mix(base, finalColour, surfReady);
    surfRoughness = finalRough;
    surfWorldNormal = normalize(mix(surfGeo, finalNormal, surfReady));
  }
`;
export const TERRAIN_ROUGHNESS = `
  roughnessFactor = mix(roughnessFactor, clamp(surfRoughness, 0.2, 1.0), surfReady);
`;
export const TERRAIN_NORMAL = `
  normal = normalize(transformDirection(surfWorldNormal, viewMatrix));
`;
