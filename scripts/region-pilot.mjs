// In-page autopilot shared by the region suite and the region save fixture. It drives the real
// input paths: synthetic window KeyboardEvents (the game's keydown/keyup listeners) or a synthetic
// standard-mapped Gamepad (`window.testPad`, installed by installTestPad). Nothing here touches
// player state directly. Call `await page.evaluate(installPilot)` after the game has booted.

/** Init script: a standard-mapped pad that navigator.getGamepads() reports while connected. */
export function installTestPad() {
  const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
  window.testPad = { id: "Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e Product: 0b13)", connected: false, mapping: "standard", index: 0, timestamp: 0, buttons, axes: [0, 0, 0, 0] };
  Object.defineProperty(navigator, "getGamepads", { configurable: true, value: () => (window.testPad.connected ? [window.testPad] : []) });
}

/** Page function: installs window.pilot. */
export function installPilot() {
  const S = () => window.valley.state;
  const held = new Set();
  const key = (code, down) => {
    if (down === held.has(code)) return;
    if (down) held.add(code); else held.delete(code);
    window.dispatchEvent(new KeyboardEvent(down ? "keydown" : "keyup", { code, key: code, bubbles: true }));
  };
  const pad = () => window.testPad;
  const setButton = (i, on) => { pad().buttons[i] = { pressed: on, touched: on, value: on ? 1 : 0 }; pad().timestamp = performance.now(); };
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));
  async function frames(n) { const f0 = S().frames; while (S().frames < f0 + n) await nextFrame(); }
  // Invert the game's camera-relative mapping: world (dx, dz) = R(yaw) · (mx, mz).
  const local = (wx, wz) => {
    const len = Math.hypot(wx, wz) || 1, c = Math.cos(S().yaw), s = Math.sin(S().yaw);
    return [(c * wx - s * wz) / len, (s * wx + c * wz) / len];
  };
  function steer(mode, wx, wz, run) {
    const [mx, mz] = local(wx, wz);
    if (mode === "pad") {
      pad().axes[0] = mx; pad().axes[1] = mz; setButton(7, !!run);
      return;
    }
    // Keyboard: the eight key combinations; hold the one closest to the wanted direction.
    key("KeyD", mx > .38); key("KeyA", mx < -.38); key("KeyS", mz > .38); key("KeyW", mz < -.38);
    key("ShiftLeft", !!run);
  }
  function release() {
    for (const code of [...held]) key(code, false);
    if (pad()) { pad().axes[0] = pad().axes[1] = 0; setButton(7, false); }
  }
  window.pilot = {
    key, setButton, frames, release,
    /** Press (keyboard code or pad button index) for at least two rendered frames and 90 ms. */
    async tap(input) {
      const t0 = performance.now(), f0 = S().frames;
      if (typeof input === "number") setButton(input, true); else key(input, true);
      while (S().frames < f0 + 2 || performance.now() - t0 < 90) await nextFrame();
      if (typeof input === "number") setButton(input, false); else key(input, false);
      await frames(2);
    },
    /**
     * Walk toward (x, z) with `mode` "keys" or "pad" until within `stop` metres. `onFrame(state)`
     * runs after every rendered frame (the suite samples the probe there).
     */
    async go(target, { mode = "keys", run = false, stop = .6, timeout = 30000, onFrame = null } = {}) {
      const t0 = performance.now();
      for (;;) {
        await nextFrame();
        const st = S(), [x, , z] = st.position;
        onFrame?.(st);
        const d = Math.hypot(target.x - x, target.z - z);
        if (d < stop) { release(); return { ms: performance.now() - t0, position: st.position }; }
        if (performance.now() - t0 > timeout) { release(); throw new Error(`pilot timeout toward ${target.x},${target.z} at ${st.position.map((v) => v.toFixed(2))}`); }
        steer(mode, target.x - x, target.z - z, run && d > 2.5);
      }
    },
  };
}
