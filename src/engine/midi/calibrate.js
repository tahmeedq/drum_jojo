/* ============================================================
   Timing check: a click loop the player hits along with. The
   first hits set the latency setting, the next ones show how
   close the hits now land. Any pad counts; one hit per click.
   ============================================================ */
import { Audio } from "../audio/engine.js";
import { trigger } from "../audio/voices.js";
import { S, emit, on } from "../state.js";
import { store } from "../core/store.js";
import { MIDI } from "./midi.js";

export const NEED = 8;            // hits to measure, then as many again to check
const BEAT = 60 / 80, FAR = 150;  // click spacing (s); a hit further than this (ms) is not counted

// Which click a hit at ctx time t belongs to, and how far off it is (ms, + = late).
export function missOf(t, t0, beat = BEAT) {
  const k = Math.round((t - t0) / beat);
  return { k, ms: (t - (t0 + k * beat)) * 1000 };
}
export const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
// The setting that puts the middle of these raw misses on the click.
export const settingFor = (raw) => Math.max(-40, Math.min(120, Math.round(middle(raw))));

let timer = null, t0 = 0, next = 0, seen = null;
let raw = [], phase = "idle", result = null;   // raw: misses with no latency setting applied

const tell = () => emit("calib", Calibrate.state());
function tick() {
  while (t0 + next * BEAT < Audio.now() + 0.2) trigger("click", t0 + next * BEAT, next++ % 4 === 0 ? 1 : 0);
}
function end(to) {
  clearInterval(timer); timer = null; phase = to;
  tell();
}

on("midiRaw", ({ tC }) => {
  if (!timer) return;
  const { k, ms } = missOf(tC, t0);
  if (k < 4 || Math.abs(ms) > FAR || seen.has(k)) return;   // the first four clicks are the count
  seen.add(k);
  raw.push(ms);
  if (raw.length === NEED) { MIDI.setOffset(settingFor(raw)); phase = "check"; }
  if (raw.length === NEED * 2) {
    const after = raw.slice(NEED).map((d) => d - store.midiOffset);
    const avg = after.reduce((a, b) => a + b, 0) / NEED;
    result = { avg: Math.round(avg), within: Math.round(Math.max(...after.map((d) => Math.abs(d)))) };
    return end("done");
  }
  tell();
});
// The pads coming on, from any Connect button, goes straight into the check.
let padsOn = false;
on("midiState", (d) => {
  if (d.on && !padsOn) Calibrate.start();
  padsOn = !!d.on;
});
on("transport", (d) => { if (d.playing && timer) end("idle"); });

export const Calibrate = {
  get running() { return !!timer; },
  state() {
    const off = phase === "measure" ? 0 : store.midiOffset;
    return { phase, need: NEED, offset: store.midiOffset, result,
             hits: (phase === "measure" ? raw : raw.slice(NEED)).map((d) => Math.round(d - off)) };
  },
  start() {
    if (S.playing || !Audio.ctx) return;
    this.stop();
    if (Audio.ctx.state === "suspended") Audio.ctx.resume();
    raw = []; seen = new Set(); result = null; phase = "measure";
    t0 = Audio.now() + 0.3; next = 0;
    tick(); timer = setInterval(tick, 50);
    tell();
  },
  stop() { if (timer) end("idle"); },
};
