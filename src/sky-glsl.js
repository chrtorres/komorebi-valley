// The Valley's sky as one GLSL function, shared by the sky dome (valley-atmosphere.js) and the
// water (water.js), so reflections show exactly the sky the dome paints, at every time of day.
// The dome's uniform objects drive both: applyTimeOfDay edits them in place.
export const SKY_UNIFORMS = `
  uniform vec3 sunDirection;
  uniform vec3 zenith;
  uniform vec3 horizon;
  uniform vec3 lowerSky;
  uniform vec3 dawn;
  uniform vec3 sunHalo;
  uniform vec3 sunDisc;
`;

export const SKY_FUNCTION = `
  float skyHash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float skyNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), f.x),
               mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + 1.0), f.x), f.y);
  }
  /** Linear sky radiance toward a unit direction (before tone mapping). */
  vec3 valleySky(vec3 direction) {
    float elevation = max(direction.y, 0.0);
    vec3 color = mix(horizon, zenith, pow(elevation, 0.73));
    color = mix(color, lowerSky, 1.0 - smoothstep(-0.25, 0.0, direction.y));
    float alignment = max(dot(direction, sunDirection), 0.0);
    float horizonGlow = (1.0 - smoothstep(0.0, 0.58, elevation)) * pow(alignment, 5.0);
    color = mix(color, dawn, 0.70 * horizonGlow);
    // Project wisps onto a distant, shallow layer fading toward the horizon.
    vec2 cloudUV = direction.xz / max(0.24, direction.y + 0.18) * vec2(2.2, 5.1);
    vec2 vapor = vec2(skyNoise(cloudUV), skyNoise(cloudUV * 3.25));
    float cloud = smoothstep(0.49, 0.73, vapor.x * 0.68 + vapor.y * 0.32);
    cloud *= smoothstep(0.025, 0.24, direction.y) * (1.0 - smoothstep(0.65, 1.0, elevation));
    vec3 cloudTint = mix(vec3(0.63, 0.67, 0.72), vec3(0.93, 0.68, 0.49), horizonGlow);
    color = mix(color, cloudTint, cloud * 0.36);
    float halo = pow(alignment, 35.0) * 0.14 + pow(alignment, 240.0) * 0.28;
    float disc = smoothstep(0.99974, 0.99991, alignment);
    color += sunHalo * halo;
    return mix(color, sunDisc, disc);
  }
`;
