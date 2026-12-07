/* ============================================================
   Audio engine — context, master bus, convolver reverb, glue
   compressor. Also exposes a performance.now()→AudioContext
   time converter used by the MIDI timing engine.
   ============================================================ */
export const Audio = {
  ctx: null, master: null, bus: null, conv: null, revGain: null, comp: null,
  kitGain: null, clickGain: null, monitorGain: null, backingGain: null,
  listenGain: null, listenSongGain: null,
  clickPct: 90,

  init() {
    if (this.ctx) return;
    const C = window.AudioContext || window.webkitAudioContext;
    const ctx = this.ctx = new C();

    const master = this.master = ctx.createGain();
    master.gain.value = 0.9;

    // Gentle bus compression to "glue" the kit together.
    const comp = this.comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 3;
    comp.attack.value = 0.003; comp.release.value = 0.25;
    master.connect(comp); comp.connect(ctx.destination);

    const bus = this.bus = ctx.createGain();
    bus.connect(master);

    // Convolution room reverb.
    const conv = this.conv = ctx.createConvolver();
    conv.buffer = this.makeIR(1.6, 2.6);
    const revGain = this.revGain = ctx.createGain();
    revGain.gain.value = 0.13;
    bus.connect(conv); conv.connect(revGain); revGain.connect(master);

    // Independently-controllable sub-buses so the player can balance groove
    // playback, the metronome, their own (MIDI-in) hits and the song audio.
    //  • kit + monitor go through `bus` → they share the room reverb + glue.
    //  • the click is routed dry, after the compressor, so a loud song or
    //    busy kit can never duck it.
    //  • the backing track is dry (no room reverb) into master.
    //  • the Record panel's listen-back (take + song) is dry too, past the
    //    compressor, so the kit never ducks the song (it sounds like the fix
    //    pumping). Silent unless something plays into it.
    const listenGain = this.listenGain = ctx.createGain();
    listenGain.connect(ctx.destination);
    const listenSongGain = this.listenSongGain = ctx.createGain(); listenSongGain.gain.value = 0.8;
    listenSongGain.connect(listenGain);
    const kitGain = this.kitGain = ctx.createGain(); kitGain.gain.value = 0.85;
    const monitorGain = this.monitorGain = ctx.createGain(); monitorGain.gain.value = 0.8;
    kitGain.connect(bus); monitorGain.connect(bus);
    const clickGain = this.clickGain = ctx.createGain(); this.applyClick();
    clickGain.connect(ctx.destination);
    const backingGain = this.backingGain = ctx.createGain(); backingGain.gain.value = 0.8;
    backingGain.connect(master);
  },

  makeIR(dur, decay) {
    const ctx = this.ctx, len = ctx.sampleRate * dur;
    const b = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = b.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return b;
  },

  resume() { if (this.ctx) this.ctx.resume(); },
  now() { return this.ctx ? this.ctx.currentTime : 0; },
  setVolume(v) {
    if (this.master) this.master.gain.value = v / 100 * 1.05;
    this.applyClick();
  },
  // The click bypasses master, so master's gain is applied to it here. It gets
  // extra headroom (×1.6) because its synth peak is low. Listen-back bypasses
  // master too and follows it the same way.
  applyClick() {
    if (this.clickGain) this.clickGain.gain.value = this.clickPct / 100 * 1.6 * this.master.gain.value;
    if (this.listenGain) this.listenGain.gain.value = this.master.gain.value;
  },
  setReverb(v) { if (this.revGain) this.revGain.gain.value = v; },

  // Per-source volumes (0..100; the click up to 200).
  setKitVolume(v)     { if (this.kitGain)     this.kitGain.gain.value     = v / 100; },
  setClickVolume(v)   { this.clickPct = v; this.applyClick(); },
  setMonitorVolume(v) { if (this.monitorGain) this.monitorGain.gain.value = v / 100; },

  /* Convert a DOMHighResTimeStamp (performance.now ms) to AudioContext
     seconds — the link between Web MIDI event times and audio time. */
  perfToCtx(perfMs) {
    if (!this.ctx) return 0;
    const ts = this.ctx.getOutputTimestamp ? this.ctx.getOutputTimestamp() : null;
    if (ts && ts.performanceTime != null && ts.contextTime != null) {
      return ts.contextTime + (perfMs - ts.performanceTime) / 1000;
    }
    return this.ctx.currentTime + (perfMs - performance.now()) / 1000;
  },
};
