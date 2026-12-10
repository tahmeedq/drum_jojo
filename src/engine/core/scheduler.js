/* ============================================================
   Transport scheduler — look-ahead Web Audio clock.
   Emits events instead of touching the DOM:
     "tick"        {step}            playhead position
     "count"       {n}               count-in display (0 = go)
     "transport"   {playing,countIn} play/stop
     "partChanged" {idx,live}        song-mode section change
     "banner"                        trade-mode call/response
     "bpm"         {bpm}             tempo changed
     "rep"         {rep,bars}        a full loop completed
     "trainerTarget"                 speed trainer reached target bpm
     "expectHit"   {id,time,step,v}  a scheduled note (for MIDI timing)
     "gridStep"    {time,gridTime,beat,…,rep} ctx time ↔ song beat (take recorder, backing track)
   ============================================================ */
import { Audio } from "../audio/engine.js";
import { trigger, loadSamples, isSamplesReady } from "../audio/voices.js";
import { S, emit } from "../state.js";
import { activeRows, prep, fromSaved } from "./patterns.js";
import { findPattern } from "../data/index.js";
import { store } from "./store.js";

const lookahead = 25, scheduleAhead = 0.12;
let timer = null, nextNoteTime = 0, countLeft = 0;
let sessionStart = 0;
// Steps played since the last true bar boundary. Used only by loop-section
// mode (where stepIdx is constrained to a sub-bar range and can no longer
// signal a bar) to gate per-bar logic — rep counter, trainer ramp, trade.
let stepsSinceBar = 0;

const stepDur = () => (60 / S.bpm) / S.current.sub;
const hum = () => 0.92 + Math.random() * 0.14;
const velFor = (v) => (v === 2 ? 1.05 : v === 3 ? 0.3 : 0.8) * hum();

// Swing delays every other subdivision (long-short feel). Only meaningful
// for even subdivisions (8ths / 16ths); compound meters are left straight.
function swingOffset(step) {
  if (!S.swing || S.current.sub % 2 !== 0) return 0;
  return (step % 2 === 1) ? stepDur() * S.swing : 0;
}

function muteKitNow() {
  if (S.guideMute) return true;
  if (S.trade && (S.barCount % 2 === 1)) return true;   // odd bars = "your turn"
  return false;
}

function playSnareOrn(step, time, vel) {
  const o = S.current._orn ? S.current._orn[step] : ".";
  if (!o || o === ".") return;
  if (o === "f") trigger("snare", time - 0.022, vel * 0.4);
  else if (o === "d") { trigger("snare", time - 0.05, vel * 0.34); trigger("snare", time - 0.026, vel * 0.34); }
  else if (o === "z") { for (let k = 1; k <= 3; k++) trigger("snare", time - 0.012 * k, vel * 0.4); }
}

function afterAudio(time, fn) {
  setTimeout(() => { if (S.playing) fn(); }, Math.max(0, (time - Audio.now()) * 1000));
}

// Absolute song beat of the current bar's first step (bar 1 = beat 0).
// A bar is one pattern cycle, _steps / sub beats (3.5 for 7/8 Rock).
function barBeat() {
  const beats = S.current._steps / S.current.sub;
  if (S.mode === "song" && S.song) {
    let bars = 0;
    for (let i = 0; i < S.songIdx; i++) bars += S.song.parts[i].bars || 1;
    return (bars + S.barsPlayed) * beats;
  }
  return S.barCount * beats;
}

function scheduleStep(step, time) {
  const p = S.current;
  const sw = swingOffset(step);
  const at = time + sw;
  // Grid reference for the take recorder: ctx time ↔ song beat. `time` is
  // swung like the notes; `gridTime` is the straight step time (backing track).
  const stepBeats = 1 / p.sub;                       // sub = steps per beat
  emit("gridStep", { time: at, gridTime: time, beat: barBeat() + step * stepBeats, stepBeats, stepSec: stepDur(), rep: S.repCount });
  const clickEvery = S.clickRes === "all" ? 1 : p.sub;
  if (S.click && step % clickEvery === 0) trigger("click", time, step === 0);

  const silent = muteKitNow();
  activeRows().forEach(row => {
    const v = p._t[row.id][step] || 0;
    if (v <= 0) return;
    // Expected note for the MIDI timing engine — independent of audio
    // muting, so "play it yourself" voices are still graded. We pass the
    // notated dynamic (v) so the engine can grade accent/ghost velocity.
    if (S.midiOn) emit("expectHit", { id: row.id, time: at, step, v });
    if (silent || S.muted[row.id]) return;
    const vel = velFor(v);
    if (row.id === "snare") playSnareOrn(step, at, vel);
    trigger(row.id, at, vel);
  });
  afterAudio(at, () => emit("tick", { step }));
}

function scheduleCount(beat, time) {
  trigger("click", time, beat === 0);
  afterAudio(time, () => emit("count", { n: 4 - beat }));
}

export function setSongPart(i) {
  const part = S.song.parts[i];
  let p = null;
  if (part.pattern) {                     // inline pattern (e.g. full transcriptions)
    p = part.pattern;
  } else if (part.src) {                  // custom song: "groove:Name" / "fill:Name" / "custom:id"
    const c = part.src.indexOf(":");
    const kind = part.src.slice(0, c), key = part.src.slice(c + 1);
    if (kind === "custom") { const s = store.custom.find(x => x._id === key); p = s ? fromSaved(s) : null; }
    else p = findPattern(kind, key);
  } else if (part.ref) {                   // built-in song
    p = findPattern(part.ref[0], part.ref[1]);
  }
  S.current = prep(p || findPattern("groove", "Basic Rock Beat"));
  S.muted = {};
}

/* ---- Song loop (repeat a range of parts) ---- */
// Clamped {start,end} or null. Stale ranges (song swapped) are dropped.
export function songLoopRange() {
  const sl = S.songLoop;
  if (!sl || !S.song) return null;
  const n = S.song.parts.length;
  const start = Math.max(0, Math.min(sl.start, n - 1));
  const end = Math.max(start, Math.min(sl.end, n - 1));
  return { start, end };
}
// The bar picked on the timeline while stopped: play starts there (0 = the top).
// Tied to the song it was picked in, so another song starts at its own top.
export function setSongStart(i) { S.songFrom = { song: S.song, idx: i }; }
export function songStart() {
  const f = S.songFrom;
  return f && S.song && f.song === S.song ? Math.max(0, Math.min(f.idx, S.song.parts.length - 1)) : 0;
}
// Loop `bars` bars of the song starting at the picked bar (whole parts, at least one).
export function loopSongBars(bars) {
  if (!S.song) return;
  const parts = S.song.parts; let end = songStart(), n = parts[end].bars || 1;
  while (n < bars && end < parts.length - 1) { end++; n += parts[end].bars || 1; }
  setSongLoop({ start: songStart(), end });
  S.songLoopAuto = bars;                 // follows the picked bar until the loop is set another way
}
const songLoopBars = () => {
  const r = songLoopRange();
  const parts = S.song ? S.song.parts : [];
  return (r ? parts.slice(r.start, r.end + 1) : parts).reduce((a, p) => a + (p.bars || 1), 0);
};
// Set or clear the loop. If playback is outside the new range, jump to its start at once.
export function setSongLoop(range) {
  S.songLoopAuto = 0;
  S.songLoop = range ? { start: Math.min(range.start, range.end), end: Math.max(range.start, range.end) } : null;
  S.repCount = 0;
  const r = songLoopRange();
  if (r && S.mode === "song" && (S.songIdx < r.start || S.songIdx > r.end)) {
    S.songIdx = r.start; S.barsPlayed = 0; setSongPart(r.start);
    emit("partChanged", { idx: r.start, live: S.playing });
  }
  emit("songLoop", { range: r });
}

// Called at every bar boundary in pattern/lesson mode.
function onBarComplete(tAt) {
  S.barCount++;
  const bars = S.loop ? S.loopBars : (S.trainer ? S.loopBars : 1);
  if (S.barCount % bars === 0) {
    S.repCount++;
    const rep = S.repCount;
    afterAudio(tAt, () => emit("rep", { rep, bars }));
    if (S.trainer) {
      if (!S.trainerTarget || S.bpm < S.trainerTarget) {
        const next = Math.min(S.trainerTarget || 280, 280, S.bpm + S.trainerInc);
        setBpm(next);
        if (S.trainerTarget && next >= S.trainerTarget) afterAudio(tAt, () => emit("trainerTarget"));
      }
    }
    if (S.loop && S.repTarget && S.repCount >= S.repTarget) {
      afterAudio(tAt, () => stop());
    }
  }
  if (S.trade) afterAudio(tAt, () => emit("banner"));
}

function loop() {
  while (nextNoteTime < Audio.now() + scheduleAhead) {
    if (countLeft > 0) {
      scheduleCount(4 - countLeft, nextNoteTime);
      nextNoteTime += 60 / S.bpm; countLeft--;
      if (countLeft === 0) {
        // When a loop section is active, begin at the loop start point.
        const ls = S.loopSel;
        S.stepIdx = (ls && S.mode === "pattern" && ls.start < S.current._steps)
          ? Math.min(ls.start, S.current._steps - 1) : 0;
        S.barCount = 0; stepsSinceBar = 0;
        afterAudio(nextNoteTime, () => { emit("count", { n: 0 }); emit("banner"); });
      }
    } else {
      scheduleStep(S.stepIdx, nextNoteTime);
      nextNoteTime += stepDur(); S.stepIdx++;

      // Loop-section mode: when S.loopSel is set in pattern mode, wrap the
      // playhead at the loop end back to the loop start instead of bar end.
      // In song mode or when loopSel is null, fall through to the normal path.
      const ls = S.loopSel;
      if (ls && S.mode === "pattern") {
        const maxStep = S.current._steps - 1;
        // Clamp against stale selections (e.g. after a pattern resize).
        const loopStart = Math.max(0, Math.min(ls.start, maxStep));
        const loopEnd   = Math.max(loopStart, Math.min(ls.end, maxStep));
        // A sub-bar loop wraps several times per musical bar, so bar-level
        // logic must fire on a TRUE bar boundary — every _steps played —
        // not on each wrap. (A full-bar loop hits this exactly once per pass,
        // matching the normal non-loop behavior.)
        stepsSinceBar++;
        if (stepsSinceBar >= S.current._steps) {
          stepsSinceBar = 0;
          onBarComplete(nextNoteTime);   // keeps rep/trainer/trade counting intact
        }
        if (S.stepIdx > loopEnd) S.stepIdx = loopStart;
      } else if (S.stepIdx >= S.current._steps) {
        S.stepIdx = 0;
        const tAt = nextNoteTime;
        if (S.mode === "song") {
          S.barCount++;
          S.barsPlayed++;
          if (S.barsPlayed >= S.song.parts[S.songIdx].bars) {
            S.barsPlayed = 0;
            // Song loop: repeat a range of parts (set from the timeline) instead of the whole song.
            const range = songLoopRange();
            let idx = S.songIdx + 1, wrapped = false;
            if (range) { if (idx > range.end || idx < range.start) { idx = range.start; wrapped = true; } }
            else if (idx >= S.song.parts.length) { idx = 0; wrapped = true; }
            S.songIdx = idx; setSongPart(idx);
            afterAudio(tAt, () => emit("partChanged", { idx, live: true }));
            if (wrapped) {
              S.repCount++;
              const rep = S.repCount, bars = songLoopBars();
              afterAudio(tAt, () => emit("rep", { rep, bars }));
              if (S.trainer) setBpm(Math.min(280, S.bpm + S.trainerInc));
              if (range && S.repTarget && S.repCount >= S.repTarget) afterAudio(tAt, () => stop());
            }
          }
          if (S.trade) afterAudio(tAt, () => emit("banner"));
        } else {
          onBarComplete(tAt);
        }
      }
    }
  }
}

export function play() {
  Audio.init(); Audio.resume();
  if (!isSamplesReady()) loadSamples();
  S.playing = true; S.repCount = 0;
  sessionStart = performance.now();
  if (S.mode === "song") {
    const range = songLoopRange();
    const idx = range ? range.start : songStart();
    S.songIdx = idx; S.barsPlayed = 0; setSongPart(idx); emit("partChanged", { idx, live: true });
  }
  // When a loop section is selected, start playback at the loop start.
  const ls = S.loopSel;
  S.stepIdx = (ls && S.mode === "pattern" && S.current && ls.start < S.current._steps)
    ? Math.min(ls.start, S.current._steps - 1) : 0;
  S.barCount = 0; stepsSinceBar = 0; countLeft = S.countIn ? 4 : 0;
  emit("transport", { playing: true, countIn: S.countIn });
  emit("banner");
  nextNoteTime = Audio.now() + 0.12;
  timer = setInterval(loop, lookahead);
}

export function stop() {
  if (!S.playing) return;
  S.playing = false;
  if (timer) clearInterval(timer); timer = null;
  const secs = sessionStart ? (performance.now() - sessionStart) / 1000 : 0;
  sessionStart = 0;
  emit("transport", { playing: false, sessionSecs: secs });
}

export const toggle = () => (S.playing ? stop() : play());
export function setBpm(v) { S.bpm = Math.max(30, Math.min(280, Math.round(v))); emit("bpm", { bpm: S.bpm }); }

let taps = [];
export function tap() {
  const n = performance.now();
  taps = taps.filter(t => n - t < 2000); taps.push(n);
  if (taps.length >= 2) {
    let s = 0; for (let i = 1; i < taps.length; i++) s += taps[i] - taps[i - 1];
    setBpm(60000 / (s / (taps.length - 1)));
  }
}
