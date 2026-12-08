/* ============================================================
   MIDI-in timing + dynamics engine for electronic kits.

   Web MIDI delivers note-on events from the e-drum module with a
   high-resolution timeStamp. We convert that to AudioContext time
   (via engine.perfToCtx), match each hit to the nearest scheduled
   note of the same voice, and grade:
     • timing   — offset in ms (− = rushing, + = dragging)
     • dynamics — did the played velocity match the notated accent /
                  normal / ghost dynamic?
   ============================================================ */
import { Audio } from "../audio/engine.js";
import { trigger } from "../audio/voices.js";
import { GM_DRUM_MAP } from "../data/index.js";
import { store, saveStore } from "../core/store.js";
import { S, emit, on } from "../state.js";
import { Recorder } from "./recorder.js";

const WINDOW = 0.18;          // max match distance, seconds
const PERFECT = 18, GOOD = 45; // ms thresholds

let access = null, inputs = [];
let expected = [];            // {id, time, step, v, used}
const recent = [];           // last N signed ms offsets
const run = [];              // every signed ms offset since the transport started

// The latency setting that centres a run of signed misses (ms) on zero: the
// middle miss, so a few wild hits do not pull it. Too few hits, or a middle
// already within 3 ms, leaves the setting alone.
export function zeroFrom(deltas, offset) {
  if (deltas.length < 16) return offset;
  const mid = [...deltas].sort((a, b) => a - b)[Math.floor(deltas.length / 2)];
  return Math.abs(mid) < 3 ? offset : Math.max(-40, Math.min(120, Math.round(offset + mid)));
}
let totalMatched = 0, totalInGood = 0, totalDynOk = 0;

// Collect scheduled notes to grade against.
on("expectHit", e => expected.push({ id: e.id, time: e.time, step: e.step, v: e.v, used: false }));
on("transport", d => { if (d.playing) MIDI.reset(); });

function prune(nowC) {
  for (let i = expected.length - 1; i >= 0; i--) {
    if (nowC - expected[i].time > WINDOW) expected.splice(i, 1);
  }
}

// Is the played MIDI velocity (0..127) consistent with the notated dynamic?
//   v===2 accent → loud   v===3 ghost → soft   else normal → mid
function dynamicsOk(v, midiVel) {
  if (v === 2) return midiVel >= 80;
  if (v === 3) return midiVel <= 55;
  return midiVel > 30;
}

export const MIDI = {
  get supported() { return !!navigator.requestMIDIAccess; },
  inputNames() { return inputs.map(i => i.name); },

  async enable() {
    if (!this.supported) throw new Error("Web MIDI is not supported in this browser (try Chrome/Edge).");
    Audio.init();
    access = await navigator.requestMIDIAccess({ sysex: false });
    access.onstatechange = () => this._bind();
    this._bind();
    S.midiOn = true;
    emit("midiState", { on: true, inputs: this.inputNames() });
    return this.inputNames();
  },

  disable() {
    inputs.forEach(i => (i.onmidimessage = null));
    S.midiOn = false;
    emit("midiState", { on: false, inputs: [] });
  },

  _bind() {
    if (!access) return;
    inputs.forEach(i => (i.onmidimessage = null));
    inputs = Array.from(access.inputs.values());
    inputs.forEach(inp => (inp.onmidimessage = m => this._msg(m)));
    emit("midiState", { on: S.midiOn, inputs: this.inputNames() });
  },

  _msg(msg) {
    const [status, note, vel] = msg.data;
    if ((status & 0xf0) !== 0x90 || vel === 0) return;   // note-on only
    const id = GM_DRUM_MAP[note];
    const tC = Audio.perfToCtx(msg.timeStamp || performance.now());
    if (S.midiMonitor && id) trigger(id, Audio.now() + 0.001, Math.min(1.4, vel / 100), "monitor");
    emit("midiRaw", { note, vel, tC });
    Recorder.hit(note, vel, tC);
    this._grade(id, tC, vel);
  },

  _grade(id, tC, midiVel) {
    prune(tC);
    let best = null, bestDist = WINDOW;
    for (const ex of expected) {
      if (ex.used || (id && ex.id !== id)) continue;
      const d = Math.abs(tC - ex.time);
      if (d < bestDist) { bestDist = d; best = ex; }
    }
    if (!best) { emit("midiHit", { id, deltaMs: null, rating: "extra", matched: false }); return; }

    best.used = true;
    // Subtract the calibrated latency offset so a physically on-time hit grades
    // at ~0ms instead of dragging by the fixed input/output delay.
    const deltaMs = (tC - best.time) * 1000 - store.midiOffset, aMs = Math.abs(deltaMs);
    const rating = aMs <= PERFECT ? "perfect" : aMs <= GOOD ? "good" : "off";
    const dynOk = dynamicsOk(best.v, midiVel);
    totalMatched++; if (rating !== "off") totalInGood++; if (dynOk) totalDynOk++;
    recent.push(deltaMs); if (recent.length > 24) recent.shift();
    run.push(deltaMs);
    emit("midiHit", { id, step: best.step, deltaMs, rating, dynOk, expectV: best.v, matched: true });
    this._emitStats();
  },

  _emitStats() {
    const n = recent.length;
    const mean = n ? recent.reduce((a, b) => a + b, 0) / n : 0;
    const variance = n ? recent.reduce((a, b) => a + (b - mean) ** 2, 0) / n : 0;
    const acc = totalMatched ? Math.round(totalInGood / totalMatched * 100) : 0;
    const dynAcc = totalMatched ? Math.round(totalDynOk / totalMatched * 100) : 0;
    emit("timingStats", { mean, spread: Math.sqrt(variance), acc, dynAcc, samples: totalMatched });
  },

  reset() {
    expected = []; recent.length = 0; run.length = 0; totalMatched = 0; totalInGood = 0; totalDynOk = 0;
    emit("timingStats", { mean: 0, spread: 0, acc: 0, dynAcc: 0, samples: 0 });
  },

  // Fold the current average offset into the calibration so your steady
  // playing re-centres on 0. Needs a few samples to be meaningful.
  calibrate() {
    const n = recent.length;
    if (!n) return store.midiOffset;
    const mean = recent.reduce((a, b) => a + b, 0) / n;
    store.midiOffset = Math.round(store.midiOffset + mean);
    saveStore();
    this.reset();
    emit("midiCal", { offset: store.midiOffset });
    return store.midiOffset;
  },

  // Centre the grader on the run just played, so the fixed delay of the kit
  // and computer never reads as late hits. Called when a recording ends.
  autoZero() {
    const next = zeroFrom(run, store.midiOffset);
    run.length = 0;
    if (next !== store.midiOffset) this.setOffset(next);
    return next;
  },

  // Inject a hit without hardware (used by tests / dev tools).
  simulate(note, vel = 100) { this._msg({ data: [0x99, note, vel], timeStamp: performance.now() }); },

  setOffset(ms) {
    store.midiOffset = Math.round(ms);
    saveStore();
    emit("midiCal", { offset: store.midiOffset });
  },
};
