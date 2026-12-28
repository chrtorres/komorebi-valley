// Performance probe: per-frame CPU time, frame interval, draw calls and triangles summed over
// every render pass (shadow, scene and post-processing), plus an on-demand texture-memory
// estimate. Read in the browser through window.valley.perf (see DEVELOPMENT.md).
//
// renderer.info resets at the start of each renderer.render() call, so with post-processing it
// only describes the last pass. The probe wraps render() to add each call's totals instead; it
// never changes what is drawn or renderer.info itself.

const WINDOW = 120;

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

function summarize(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mean = values.reduce((sum, v) => sum + v, 0) / (values.length || 1);
  return { mean, p95: percentile(sorted, 0.95), max: sorted[sorted.length - 1] ?? 0, samples: values.length };
}

// Bytes per texel for the uncompressed formats three.js uploads in this game.
function texelBytes(T, texture) {
  const channels = texture.format === T.RedFormat ? 1 : texture.format === T.RGFormat ? 2 : 4;
  const size = texture.type === T.FloatType ? 4 : texture.type === T.HalfFloatType ? 2 : 1;
  return channels * size;
}

function imageSize(image) {
  if (!image) return null;
  const width = image.width ?? image.videoWidth ?? image.naturalWidth;
  const height = image.height ?? image.videoHeight ?? image.naturalHeight;
  return Number.isFinite(width) && Number.isFinite(height) ? { width, height, depth: image.depth ?? 1 } : null;
}

export function estimateTextureBytes(T, texture) {
  if (texture.isCompressedTexture && Array.isArray(texture.mipmaps) && texture.mipmaps.length)
    return texture.mipmaps.reduce((sum, level) => sum + (level.data?.byteLength ?? 0), 0);
  const faces = texture.isCubeTexture ? texture.image?.length || 6 : 1;
  const size = imageSize(texture.isCubeTexture ? texture.image?.[0] : texture.image);
  if (!size) return 0;
  const base = size.width * size.height * size.depth * texelBytes(T, texture) * faces;
  // A full mip chain adds a third.
  const mips = texture.generateMipmaps && texture.minFilter !== T.NearestFilter && texture.minFilter !== T.LinearFilter;
  return Math.round(mips ? base * 4 / 3 : base);
}

function collectTextures(root, into) {
  const visit = (value) => {
    if (!value) return;
    if (value.isTexture) into.add(value);
    else if (Array.isArray(value)) value.forEach(visit);
  };
  root.traverse((object) => {
    for (const material of [object.material].flat()) {
      if (!material) continue;
      for (const value of Object.values(material)) visit(value);
      if (material.uniforms) for (const uniform of Object.values(material.uniforms)) visit(uniform?.value);
    }
    if (object.isLight && object.shadow?.map) into.add(object.shadow.map.texture);
  });
  visit(root.background);
  visit(root.environment);
}

export function createPerfProbe(T, renderer, { window: defaultSize = WINDOW } = {}) {
  const info = renderer.info;
  const render = renderer.render;
  const cpu = [], interval = [];
  let size = defaultSize;
  let frame = { calls: 0, triangles: 0, points: 0, lines: 0, passes: 0 };
  let last = { calls: 0, triangles: 0, points: 0, lines: 0, passes: 0 };
  let started = 0, previous = null, frames = 0, lastCpuMs = 0, lastIntervalMs = 0;

  renderer.render = function probedRender(scene, camera) {
    render.call(this, scene, camera);
    frame.calls += info.render.calls;
    frame.triangles += info.render.triangles;
    frame.points += info.render.points;
    frame.lines += info.render.lines;
    frame.passes += 1;
  };
  const push = (list, value) => {
    list.push(value);
    if (list.length > size) list.shift();
  };

  return {
    beginFrame(now) {
      if (previous !== null) {
        lastIntervalMs = now - previous;
        push(interval, lastIntervalMs);
      }
      previous = now;
      started = performance.now();
      frame = { calls: 0, triangles: 0, points: 0, lines: 0, passes: 0 };
    },
    endFrame() {
      lastCpuMs = performance.now() - started;
      push(cpu, lastCpuMs);
      last = frame;
      frames += 1;
    },
    reset({ window: nextSize = defaultSize } = {}) {
      size = nextSize;
      cpu.length = interval.length = 0;
      previous = null;
      lastCpuMs = 0;
      lastIntervalMs = 0;
    },
    /** Snapshot for the browser suites. Texture traversal runs only when asked. */
    sample({ scene, renderTargets = [], textures = true } = {}) {
      const result = {
        frames,
        lastCpuMs,
        lastIntervalMs,
        cpuMs: summarize(cpu),
        frameIntervalMs: summarize(interval),
        drawCalls: last.calls,
        triangles: last.triangles,
        points: last.points,
        lines: last.lines,
        renderPasses: last.passes,
        memory: { geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs?.length ?? 0 },
        drawingBuffer: renderer.getDrawingBufferSize(new T.Vector2()).toArray(),
      };
      if (textures && scene) {
        const set = new Set();
        collectTextures(scene, set);
        let sceneBytes = 0;
        for (const texture of set) sceneBytes += estimateTextureBytes(T, texture);
        let targetBytes = 0;
        for (const target of new Set(renderTargets))
          for (const texture of [target.textures ?? [target.texture]].flat())
            targetBytes += (target.width * target.height * texelBytes(T, texture)) | 0;
        const [w, h] = result.drawingBuffer;
        // Default framebuffer: RGBA8 colour + 24/8 depth-stencil, plus 4x MSAA when antialiased.
        const canvasBytes = w * h * 8 * (renderer.getContextAttributes?.()?.antialias ? 4 : 1);
        result.textureMemory = {
          sceneTextures: set.size,
          sceneBytes,
          renderTargetBytes: targetBytes,
          canvasBytes,
          totalMB: (sceneBytes + targetBytes + canvasBytes) / 2 ** 20,
          note: "estimate: uncompressed texel size x mip chain; scene textures reachable from the scene graph",
        };
      }
      return result;
    },
  };
}
