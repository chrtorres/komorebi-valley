// Regions system: streams footprint regions in and out by distance, adds each loaded region's
// camera volumes and parkour solids to the live lists the camera and player read, attunes the
// fast-travel shrines and travels between them, and saves the region state
// (komorebi.regions.v1). Heights need no streaming: ctx.height already spans every region.
import { REGIONS, REGION_SAVE, SHRINES, VALLEY_REGION, regionAt, regionById } from "../regions/index.js";
import { createRegionStreamer } from "../regions/streamer.js";
import { travelShrineCollision } from "../regions/shrine.js";
import { ORDER } from "./order.js";

const TRAVEL_REACH = 2.6, ATTUNE_REACH = 4;
const removeAll = (list, items) => {
  for (const item of items) {
    const i = list.indexOf(item);
    if (i >= 0) list.splice(i, 1);
  }
};

export function createRegionsSystem({ regions = REGIONS } = {}) {
  let streamer, valleyShrine = null, boundCtx = null;
  let current = VALLEY_REGION, attuned = [], saveStatus = "empty", warmed = false;
  const counts = { loads: 0, releases: 0 };
  const nearShrine = (p, reach) => SHRINES.find((s) => Math.hypot(p.x - s.x, p.z - s.z) < reach) ?? null;

  function travel(ctx, shrine) {
    if (!shrine || ctx.storm?.active) return false;
    if (ctx.combat?.state?.player?.action && ctx.combat.state.player.action !== "idle") return false;
    const { player, height } = ctx, s = ctx.state;
    const [x, z] = shrine.landing;
    // Load the destination before arriving, release what is now far away.
    streamer.update(x, z);
    player.position.set(x, height(x, z), z);
    s.vy = 0;
    s.grounded = true;
    s.bodyVelocity.x = s.bodyVelocity.z = s.bodyVelocity.ax = s.bodyVelocity.az = 0;
    s.vault = s.wallRun = s.mantle = s.leapDirection = null;
    s.resetWarriorMotion = true;
    s.contemplating = false;
    s.leapRecovery = 0;
    s.traveledThisFrame = true;
    s.yaw = Math.atan2(-(shrine.x - x), -(shrine.z - z));
    player.rotation.y = s.yaw + Math.PI;
    s.lastLook = ctx.clock.elapsed;
    current = regionById(shrine.region);
    ctx.notice(`${shrine.label} · ${current.label}`);
    ctx.sound?.chime?.();
    ctx.save();
    return true;
  }

  return {
    name: "regions",
    order: ORDER.regions,
    init(ctx) {
      boundCtx = ctx;
      const { T, scene, world, camera, renderer } = ctx;
      const solids = ctx.freeRun.course.solids;
      // Region one is resident: its shrine collision joins the live lists once.
      valleyShrine = travelShrineCollision(VALLEY_REGION.shrine, world.height);
      world.cameraObstacles.push(...valleyShrine.boxes);
      solids.push(...valleyShrine.solids);
      streamer = createRegionStreamer(regions, {
        load(region) {
          const assets = region.createAssets(T, { height: world.height });
          world.cameraObstacles.push(...assets.boxes);
          solids.push(...assets.solids);
          counts.loads++;
          // Wait for ready (kit meshes) before compiling off-frame, then show unless released/storm.
          const show = () => {
            if (!assets.released && !ctx.storm?.active) scene.add(assets.group);
          };
          assets.compiling = false;
          const compile = Promise.all([assets.ready]).then(() => {
            if (assets.released || ctx.storm?.active || !renderer.compileAsync) return;
            assets.compiling = true;
            return Promise.resolve(renderer.compileAsync(assets.group, camera, scene))
              .finally(() => { assets.compiling = false; });
          }).catch(() => {});
          assets.compilePromise = compile;
          assets.shown = compile.then(show);
          return assets;
        },
        release(region, assets) {
          assets.released = true;
          assets.group.removeFromParent();
          removeAll(world.cameraObstacles, assets.boxes);
          removeAll(solids, assets.solids);
          counts.releases++;
          if (assets.compiling) assets.compilePromise.finally(() => assets.dispose());
          else assets.dispose();
        },
      });
      ctx.regions = {
        interact() {
          const { player, state: s } = ctx;
          const here = s.grounded && nearShrine(player.position, TRAVEL_REACH);
          if (!here) return false;
          if (ctx.combat?.state?.player?.action && ctx.combat.state.player.action !== "idle") return false;
          if (!attuned.includes(here.id)) attuned.push(here.id);
          const order = SHRINES.map((sh) => sh.id), from = order.indexOf(here.id);
          const to = order.map((_, i) => SHRINES[(from + 1 + i) % SHRINES.length])
            .find((sh) => sh.id !== here.id && attuned.includes(sh.id));
          if (!to) {
            ctx.notice(`${here.label} attuned · attune another region's shrine to travel between them.`);
            ctx.save();
            return true;
          }
          return travel(ctx, to);
        },
        prompt(pad) {
          const { player, state: s } = ctx;
          const here = s.grounded && nearShrine(player.position, TRAVEL_REACH);
          if (!here) return null;
          const to = SHRINES.find((sh) => sh.id !== here.id && attuned.includes(sh.id));
          return `${pad ? "X" : "E"} · ${to ? `Travel to ${to.label}` : `Pray at the ${here.label}`}`;
        },
        height: (x, z) => world.height(x, z),
        regionAt: (x, z) => regionAt(x, z).id,
        travel: (shrineId) => travel(ctx, SHRINES.find((sh) => sh.id === shrineId)),
        get state() {
          return {
            region: current.id, attuned: [...attuned], loaded: streamer.loaded, saveStatus,
            loads: counts.loads, releases: counts.releases,
            cameraObstacles: world.cameraObstacles.length, solids: solids.length,
          };
        },
        shown: (id) => streamer.handle(id)?.shown ?? Promise.resolve(),
      };
    },
    // Runs after the journey restored the position: the save's region loads before frame one.
    load(ctx) {
      const read = REGION_SAVE.read(ctx.storage);
      saveStatus = read.status;
      if (read.data) attuned = [...read.data.attuned];
      const p = ctx.player.position;
      if (ctx.storm?.active) streamer.releaseAll();
      else streamer.update(p.x, p.z);
      ctx.resolveJourneyPosition?.({ consume: true });
      // The journey position is the authority; the saved region id is a cross-check only.
      current = regionAt(p.x, p.z);
      if (read.data && read.data.region !== current.id) saveStatus = "region-mismatch";
    },
    frame(ctx) {
      if (!warmed) {
        // Compile every region's shader programs once, against the finished light rig (the
        // lighting system initialises after this one), so no load compiles mid-walk.
        warmed = true;
        for (const region of regions) {
          const warm = region.warmAssets?.(ctx.T);
          if (warm) Promise.resolve(ctx.renderer.compileAsync?.(warm.group, ctx.camera, ctx.scene)).catch(() => {}).finally(() => warm.dispose());
        }
      }
      if (ctx.storm.active) {
        streamer.releaseAll();
        return;
      }
      const p = ctx.player.position;
      streamer.update(p.x, p.z);
      current = regionAt(p.x, p.z);
      const near = ctx.state.grounded && nearShrine(p, ATTUNE_REACH);
      if (near && !attuned.includes(near.id)) {
        attuned.push(near.id);
        ctx.notice(`${near.label} attuned · fast travel between attuned shrines with ${ctx.frame.pad ? "X" : "E"}.`);
        ctx.save();
      }
      const time = ctx.reducedMotion ? 0 : ctx.clock.elapsed;
      for (const id of streamer.loaded) streamer.handle(id).update?.(time);
    },
    save(ctx) {
      const p = ctx.player.position;
      if (!ctx.storm.active) current = regionAt(p.x, p.z);
      const prior = REGION_SAVE.read(ctx.storage).data?.attuned ?? [];
      attuned = [...new Set([...prior, ...attuned])];
      return REGION_SAVE.write(ctx.storage, { region: current.id, attuned: [...attuned] });
    },
    dispose(ctx = boundCtx) {
      streamer?.releaseAll();
      if (valleyShrine && ctx) {
        removeAll(ctx.world.cameraObstacles, valleyShrine.boxes);
        removeAll(ctx.freeRun.course.solids, valleyShrine.solids);
      }
      valleyShrine = null;
      streamer = null;
      boundCtx = null;
      current = VALLEY_REGION;
      attuned = [];
      saveStatus = "empty";
      warmed = false;
      counts.loads = 0;
      counts.releases = 0;
      if (ctx) ctx.regions = null;
    },
  };
}
