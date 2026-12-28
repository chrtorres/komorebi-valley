// Sound system: the opt-in ambient bed and lantern chime. Opt-in because browser audio needs
// an explicit user gesture.
export function createSoundSystem() {
  let audio,
    sound = false;
  return {
    name: "sound",
    init(ctx) {
      const { $ } = ctx;
      function chime() {
        if (!sound || !audio) return;
        const o = audio.createOscillator(),
          g = audio.createGain();
        o.frequency.value = 440 + ctx.state.restored.length * 55;
        g.gain.setValueAtTime(0.06, audio.currentTime);
        g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 2.5);
        o.connect(g).connect(audio.destination);
        o.start();
        o.stop(audio.currentTime + 2.5);
      }
      ctx.sound = {
        chime,
        get enabled() {
          return sound;
        },
      };
      $("#sound").onclick = () => {
        sound = !sound;
        if (sound && !audio) {
          audio = new AudioContext();
          const buffer = audio.createBuffer(
              1,
              audio.sampleRate * 4,
              audio.sampleRate,
            ),
            data = buffer.getChannelData(0);
          let n = 0;
          for (let i = 0; i < data.length; i++) {
            n = (n + Math.random() * 0.04 - 0.02) * 0.99;
            data[i] = n;
          }
          const ambient = audio.createBufferSource();
          ambient.buffer = buffer;
          ambient.loop = true;
          const g = audio.createGain();
          g.gain.value = 0.2;
          ambient.connect(g).connect(audio.destination);
          ambient.start();
        }
        if (audio) {
          if (sound) audio.resume();
          else audio.suspend();
        }
        $("#sound").textContent = `Sound: ${sound ? "on" : "off"}`;
      };
    },
  };
}
