// Journey system: the seven signal lanterns, the interact dispatcher (Storm shrine, mission,
// watch marker, lantern), the on-screen prompt, and the journey save
// (position, lanterns, camera yaw and pitch) through the versioned envelope.
import { findVault, vaultSavePosition } from "../vault.js";
import { orbitPitch } from "../camera-orbit.js";
import { readJourney, writeJourney } from "../journey.js";
import { ORDER } from "./order.js";

export function createJourneySystem() {
  let litMaterial;
  let nearWatchMarker;

  return {
    name: "journey",
    order: ORDER.journey,
    init(ctx) {
      const { T, $, player, height } = ctx;
      const { lanterns, watchMarker } = ctx.world;
      const s = ctx.state;
      litMaterial = new T.MeshStandardMaterial({
        color: "#ffe1a1",
        emissive: "#ffc46a",
        emissiveIntensity: 2.5,
      });
      ctx.refreshLanterns = () => {
        lanterns.forEach((l, i) => {
          if (s.restored.includes(i)) {
            l.lamp.material = litMaterial;
            if (l.light) l.light.intensity = 2;
          }
        });
        $("#progress").textContent = `${s.restored.length} / 7 lanterns restored`;
      };
      nearWatchMarker = () =>
        Math.hypot(player.position.x - watchMarker.x, player.position.z - watchMarker.z) < 2.1 &&
        Math.abs(player.position.y - height(watchMarker.x, watchMarker.z)) < 1.5;
      ctx.interact = () => {
        const { storm, combat, mission, notice } = ctx;
        if (storm.active) {
          storm.interact();
          return;
        }
        if (!combat.alive || s.vault) return;
        if (mission.interact(player, s.grounded)) return;
        if (nearWatchMarker()) {
          const begun = mission.offer();
          notice("Watch marker · The tracks turn toward the cedar court. Someone followed them after the signals went dark." +
            (begun ? " The ridge beacon has gone dark — follow the light west." : ""));
          return;
        }
        // Fast-travel shrines (src/systems/regions.js): attune, then travel between regions.
        if (ctx.regions?.interact()) return;
        const i = lanterns.findIndex(
          (l) => Math.hypot(l.x - player.position.x, l.z - player.position.z) < 3,
        );
        if (i < 0) {
          notice("Approach a stone lantern to restore its light.");
          return;
        }
        if (s.restored.includes(i)) {
          notice("This signal is already burning.");
          return;
        }
        s.restored.push(i);
        ctx.refreshLanterns();
        ctx.save();
        notice(
          s.restored.length === 7
            ? "All seven signals burn. The watch can see the pass again."
            : "Signal lit. Something moves farther up the pass.",
        );
        ctx.sound.chime();
      };
    },
    // Runs before later systems init: combat reads the restored position when it starts.
    load(ctx) {
      const { player, height } = ctx;
      const { vaultBarriers } = ctx.world;
      const s = ctx.state;
      const initial = readJourney(ctx.storage, {
        position: ctx.world.spawn || [5, height(5, 16), 16],
        lit: [],
        yaw: 0,
      });
      const [savedX, savedY, savedZ] = initial.position;
      s.pendingJourneyPosition = [savedX, savedY, savedZ];
      player.position.fromArray(vaultSavePosition(
        { x: savedX, y: savedY, z: savedZ }, height, vaultBarriers, true, ctx.freeRun?.course,
      ));
      player.rotation.y = initial.yaw + Math.PI;
      s.restored = initial.lit;
      s.yaw = initial.yaw;
      s.pitch = orbitPitch(initial.pitch);
      ctx.refreshLanterns();
      ctx.$("#save").onclick = ctx.save;
      ctx.resolveJourneyPosition = ({ consume = true } = {}) => {
        if (!s.pendingJourneyPosition || !ctx.freeRun?.course) return;
        const [x, y, z] = s.pendingJourneyPosition;
        player.position.fromArray(vaultSavePosition(
          { x, y, z }, height, vaultBarriers, true, ctx.freeRun.course,
        ));
        if (consume) s.pendingJourneyPosition = null;
      };
    },
    save(ctx) {
      const { player, height, storage } = ctx;
      const { vaultBarriers } = ctx.world;
      const s = ctx.state;
      const existing = readJourney(storage, { lit: [] });
      s.restored = [...new Set([...existing.lit, ...s.restored])];
      // A save taken mid-vault resumes on the launch side, where there is ground.
      const checkpoint = s.vault ? { x: s.vault.x, y: s.vault.fromY, z: s.vault.fromZ } : player.position;
      const position = vaultSavePosition(
        checkpoint, height, vaultBarriers, s.grounded && !s.vault, ctx.freeRun?.course,
      );
      return writeJourney(storage, { position, lit: s.restored, yaw: s.yaw, pitch: s.pitch });
    },
    frame(ctx) {
      const { $, player, height, storm, mission } = ctx;
      const { lanterns, vaultBarriers } = ctx.world;
      const s = ctx.state;
      const { pad, mayVault, wind } = ctx.frame;
      const near = lanterns.findIndex(
        (l, i) =>
          !s.restored.includes(i) &&
          Math.hypot(l.x - player.position.x, l.z - player.position.z) < 3,
      );
      const vaultHint = mayVault && s.grounded && findVault(
        player.position, Math.sin(player.rotation.y), Math.cos(player.rotation.y), vaultBarriers, height,
      );
      const missionPrompt = storm.active ? null : mission.prompt(player, s.grounded);
      const shrinePrompt = storm.active ? null : ctx.regions?.prompt(pad);
      $("#prompt").textContent = storm.active
        ? ""
        : s.grounded && missionPrompt
          ? `${pad ? "X" : "E"} · ${missionPrompt}`
        : s.grounded && nearWatchMarker()
          ? `${pad ? "X" : "E"} · Read the watch marker${mission.active ? "" : " · begin The Ridge Signal"}`
          : shrinePrompt
            ? shrinePrompt
          : near >= 0
            ? `${pad ? "X" : "E"} · Restore this lantern`
            : vaultHint
              ? `${pad ? "A" : "Space"} · Vault while moving toward the wall`
              : wind
                ? "Hold jump · ride the mountain wind"
                : "";
      if (ctx.clock.elapsed > ctx.ui.noticeUntil) $("#notice").textContent = "";
    },
  };
}
