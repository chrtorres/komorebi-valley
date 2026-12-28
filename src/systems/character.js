// Character system: the visible ronin (GLB rig, pilgrim fallback or procedural traveler),
// its procedural animation, wall-run and bank lean, and the simulated outfit cloth.
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { connectWarrior } from "../warrior-motion.js";
import { createRoninClips } from "../ronin-clips.js";
import { createRoninCloth } from "../ronin-cloth.js";
import { connectedGamepad } from "../journey.js";
import {
  HEAD_COVERING_LABELS, applyHeadCovering, createHeadCoveringInput, mountHeadCoverings, nextHeadCovering,
  readHeadCovering, writeHeadCovering,
} from "../head-covering.js";
import { ORDER } from "./order.js";

const SLIDE_LEAN = -1.05;

export function createCharacterSystem() {
  let cloth, animateWarrior;
  let clothDt = 0, clothSpeed = 0;
  const limbs = [];
  let wallLean = 0, bankLean = 0, slideLean = 0, lastTravelHeading = null;
  // Head covering: chosen option, the mounted character it applies to, and its input edges.
  let headCovering = "none", character = null, headCoveringChanges = 0;
  const headCoveringInput = createHeadCoveringInput();

  return {
    name: "character",
    order: ORDER.character,
    init(ctx) {
      const { T, scene, player } = ctx;
      ctx.updateCloth = () => cloth?.update(clothDt, clothSpeed);
      headCovering = readHeadCovering(ctx.storage);
      const coveringButton = ctx.$("#head-covering");
      const menuOpen = () => !!ctx.menu?.open || !!ctx.storm?.menuOpen ||
        !!globalThis.document?.body.classList.contains("title-open");
      const showCovering = () => {
        if (character) applyHeadCovering(character, headCovering);
        if (coveringButton) coveringButton.textContent = `Head: ${HEAD_COVERING_LABELS[headCovering]}`;
      };
      // Changing the covering never touches movement, combat or the camera: it only flips node
      // visibility and writes its own save key.
      function setHeadCovering(option) {
        headCovering = option;
        headCoveringChanges++;
        showCovering();
        if (!writeHeadCovering(ctx.storage, option)) ctx.notice?.("Storage unavailable · head covering not saved");
      }
      ctx.headCovering = {
        get option() { return headCovering; },
        get changes() { return headCoveringChanges; },
        set: setHeadCovering,
        cycle: () => setHeadCovering(nextHeadCovering(headCovering)),
      };
      if (coveringButton) {
        coveringButton.hidden = false;
        coveringButton.onclick = () => {
          ctx.headCovering.cycle();
          coveringButton.blur();
        };
      }
      globalThis.addEventListener?.("keydown", (event) => {
        if (headCoveringInput.key(event, menuOpen())) ctx.headCovering.cycle();
      });
      ctx.pollHeadCovering = () => {
        if (headCoveringInput.poll({ pad: connectedGamepad(globalThis.navigator ?? {}), menuOpen: menuOpen() })) ctx.headCovering.cycle();
      };
      showCovering();
      function part(geometry, color, x, y, z, parent = player) {
        const m = new T.Mesh(
          geometry,
          new T.MeshStandardMaterial({ color, roughness: 0.88 }),
        );
        m.position.set(x, y, z);
        m.castShadow = true;
        m.receiveShadow = true;
        parent.add(m);
        return m;
      }
      part(new T.CylinderGeometry(0.24, 0.39, 0.88, 16), "#466265", 0, 0.99, 0);
      part(new T.SphereGeometry(0.22, 16, 12), "#c99c72", 0, 1.62, 0);
      part(new T.ConeGeometry(0.53, 0.19, 32), "#ad8c52", 0, 1.89, 0);
      part(
        new T.TorusGeometry(0.41, 0.025, 6, 32),
        "#755b36",
        0,
        1.83,
        0,
      ).rotation.x = Math.PI / 2;
      part(new T.BoxGeometry(0.42, 0.1, 0.38), "#af663f", 0, 1.43, 0);
      part(new T.BoxGeometry(0.4, 0.48, 0.23), "#79644c", 0, 1.12, -0.31);
      for (const side of [-1, 1]) {
        const leg = new T.Group();
        leg.position.set(side * 0.15, 0.67, 0);
        player.add(leg);
        part(
          new T.CylinderGeometry(0.09, 0.07, 0.55, 10),
          "#303f40",
          0,
          -0.27,
          0,
          leg,
        );
        part(new T.BoxGeometry(0.16, 0.1, 0.3), "#8a7356", 0, -0.55, 0.07, leg);
        limbs.push(leg);
        const arm = new T.Group();
        arm.name = side > 0 ? "RightArm" : "LeftArm";
        arm.position.set(side * 0.32, 1.29, 0);
        player.add(arm);
        part(
          new T.CylinderGeometry(0.12, 0.08, 0.57, 10),
          "#466265",
          side * 0.04,
          -0.24,
          0,
          arm,
        );
        limbs.push(arm);
      }
      const loader = new GLTFLoader();
      function mountCharacter(gltf, animate) {
        player.clear();
        player.add(gltf.scene);
        animateWarrior = animate;
        limbs.length = 0;
        if (!animate) {
          for (const name of ["LeftLeg", "LeftArm", "RightLeg", "RightArm"]) {
            const limb = gltf.scene.getObjectByName(name);
            if (limb) limbs.push(limb);
          }
        }
        gltf.scene.traverse((object) => {
          if (!object.isMesh) return;
          object.castShadow = true;
          object.receiveShadow = true;
        });
      }
      async function loadCharacter() {
        try {
          // The head coverings are optional: without them the ronin still loads (bare head).
          const [warrior, coverings] = await Promise.all([
            loader.loadAsync(new URL("../assets/warrior.glb", import.meta.url).href),
            loader.loadAsync(new URL("../assets/head-coverings.glb", import.meta.url).href).catch((error) => {
              console.warn("Head coverings could not be loaded.", error);
              return null;
            }),
          ]);
          mountCharacter(warrior, connectWarrior(warrior.scene, createRoninClips(warrior.scene)));
          warrior.scene.getObjectByName("WarriorMask").visible = true;
          warrior.scene.getObjectByName("WarriorMaskDown").visible = false;
          if (coverings) mountHeadCoverings(warrior.scene, coverings.scene);
          character = warrior.scene;
          applyHeadCovering(character, headCovering);
          cloth = createRoninCloth(T, scene, player);
        } catch (error) {
          console.warn("Ronin could not be mounted.", error);
          try {
            const pilgrim = await loader.loadAsync(new URL("../assets/pilgrim.glb", import.meta.url).href);
            mountCharacter(pilgrim);
          } catch {
            console.warn("Character assets unavailable; using procedural traveler.");
          }
        }
      }
      void loadCharacter();
    },
    frame(ctx) {
      const { T, player } = ctx;
      const s = ctx.state, { dt, elapsed } = ctx.clock;
      const { mx, mz, speed, motion } = ctx.frame;
      ctx.pollHeadCovering?.();
      limbs.forEach(
        (l, i) =>
          (l.rotation.x = T.MathUtils.lerp(
            l.rotation.x,
            mx || mz
              ? Math.sin(
                  elapsed * speed * 2.6 + (i === 0 || i === 3 ? 0 : Math.PI),
                ) * 0.45
              : 0,
            0.2,
          )),
      );
      animateWarrior?.(motion);
      const heading = motion.heading;
      const bodyVelocity = s.bodyVelocity;
      // Lean into a wall-run: roll the visible body toward the face.
      const visual = player.children[0];
      if (visual) {
        let lean = 0;
        if (s.wallRun) {
          const rightX = Math.cos(heading), rightZ = -Math.sin(heading);
          lean = -Math.sign(rightX * -s.wallRun.nx + rightZ * -s.wallRun.nz) * .3;
        }
        wallLean += (lean - wallLean) * Math.min(1, dt * 10);
        // Bank into curved runs: lean = atan(v·ω / g), as a runner tilts against grip.
        const travelHeading = Math.atan2(bodyVelocity.x, bodyVelocity.z);
        const runSpeed = Math.hypot(bodyVelocity.x, bodyVelocity.z);
        const yawRate = s.grounded && runSpeed > 1 && dt > 0 && lastTravelHeading !== null
          ? Math.atan2(Math.sin(travelHeading - lastTravelHeading), Math.cos(travelHeading - lastTravelHeading)) / dt : 0;
        lastTravelHeading = runSpeed > 1 ? travelHeading : null;
        const bank = T.MathUtils.clamp(-Math.atan(runSpeed * yawRate / 9.81), -.26, .26);
        bankLean += (bank - bankLean) * Math.min(1, dt * 8);
        visual.rotation.z = ctx.reducedMotion ? 0 : wallLean + bankLean;
        // Slide: no clip yet, so the visible body leans back about the feet (≈ 60°) to the
        // slide's 0.85 m height; the root and its collision stay with the player system.
        slideLean += ((s.slide ? SLIDE_LEAN : 0) - slideLean) * Math.min(1, dt * 14);
        visual.rotation.x = slideLean;
      }
      clothDt = dt;
      clothSpeed = dt > 0 ? motion.distance / dt : 0;
      if (!ctx.combatFx) cloth?.update(clothDt, clothSpeed);
    },
  };
}
