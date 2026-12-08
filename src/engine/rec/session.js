/* ============================================================
   Section recorder session — the one module the Record panel
   talks to. Records a section with a lead-in, measures a take,
   keeps it in this browser and sends it out as WAV files.
   Every decision that can be pure is an exported function (unit
   tested under node); Session holds only the side effects.
   Events: "recSession" {section, state: "idle"|"recording"},
           "keptChanged" {songName}, "recListen" {take, fixed},
           "recAnalysis" {take} (a warmed take's timing is ready).
   ============================================================ */
import { S, emit, on } from "../state.js";
import { store, saveStore } from "../core/store.js";
import { play, stop, setSongLoop, setSongPart, setBpm } from "../core/scheduler.js";
import { Recorder, takes, tailEnd } from "../midi/recorder.js";
import { MIDI } from "../midi/midi.js";
import { Audio } from "../audio/engine.js";
import { wavBytes } from "../audio/input.js";
import { Backing } from "../audio/backing.js";
import { trigger } from "../audio/voices.js";
import { analyze } from "./timing.js";
import { fixTake } from "./fix.js";
import { sectionAudio, songAudio, sectionFileName, songFileName } from "./exporter.js";
import { barOfPart, beatsPerBar, sectionKey, rangeSection } from "./sections.js";
import { listKept, replaceKept, deleteKept, putKept } from "./db.js";
import { barsFromHits, canWrite, applyWritten, clearWritten, writtenIn } from "./written.js";

const HALF16 = 1 / 8;      // beats: how far a take's ends may miss a bar line
const MAX_LEAD = 2;        // bars of lead-in a kept take holds at most
const TAIL_FADE = 0.02;
const CANT_MOVE = "can't move cleanly";
const KIT_GONE = 0.01;     // peak below this while MIDI hits come in: the input was lost
const NO_AUDIO = { rate: 48000, chans: [] };

/* ---- pure ---- */

export const sectionBeats = (sec, song) => ({
  from: (sec.firstBar - 1) * beatsPerBar(song), to: sec.lastBar * beatsPerBar(song),
});

// The part the loop starts on: `leadBars` before the section, or the start of
// the part that bar falls inside (the scheduler loops whole parts).
export function leadStart(song, sec, leadBars) {
  const bar = Math.max(1, sec.firstBar - leadBars);
  let i = 0;
  while (i < sec.start && barOfPart(song, i + 1) <= bar) i++;
  return i;
}

export function covers(take, sec, song) {
  const { from, to } = sectionBeats(sec, song);
  return take.startBeat <= from + HALF16 && take.endBeat >= to - HALF16;
}

// A take of this section, whole or stopped part way: it began by the
// section's first bar line and played past it. A take that only reaches in
// with its lead-in belongs to the section after.
export function touches(take, sec, song) {
  const { from } = sectionBeats(sec, song);
  return take.startBeat <= from + HALF16 && take.endBeat > from + HALF16;
}

// Kept takes sharing at least one bar with `sec`.
export const overlapping = (keptList, sec) =>
  keptList.filter((k) => k.sec.firstBar <= sec.lastBar && sec.firstBar <= k.sec.lastBar);

const barsOf = (sec) => `bars ${sec.firstBar}-${sec.lastBar}`;
const named = (sec) => (sec.name === barsOf(sec) ? sec.name : `${sec.name} (${barsOf(sec)})`);

// Loudest kit sample over the section's bars, once per take and section.
const peaks = new WeakMap();   // take.audio -> Map(section key -> peak)
function sectionPeak(take, sec, song) {
  const { from, to } = sectionBeats(sec, song), { rate, chans } = take.audio, spb = 60 / take.bpm;
  const key = `${from}|${to}`, memo = peaks.get(take.audio) || new Map();
  peaks.set(take.audio, memo);
  if (!memo.has(key)) {
    const a = Math.max(0, Math.round((from - take.startBeat) * spb * rate));
    const b = Math.min(chans[0].length, Math.round((to - take.startBeat) * spb * rate));
    let peak = 0;
    for (const c of chans) for (let i = a; i < b; i++) { const v = c[i] < 0 ? -c[i] : c[i]; if (v > peak) peak = v; }
    memo.set(key, peak);
  }
  return memo.get(key);
}

// A section of this song as it is now: whole parts, bars counted from part 1.
export function sectionIn(song, sec) {
  if (!song || !sec) return false;
  const { start, end, firstBar, lastBar } = sec, n = song.parts.length;
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end < n &&
    firstBar === barOfPart(song, start) && lastBar === barOfPart(song, end + 1) - 1;
}

export function canKeep(take, sec, song) {
  const no = (reason) => ({ ok: false, reason });
  if (!song || take.name !== song.name) return no("This take belongs to another song");
  if (!sectionIn(song, sec)) return no("This section is not in this song");
  if (!covers(take, sec, song)) return no("Stopped before the section ended");
  if (take.bpm !== (take.songBpm ?? song.bpm)) return no("Recorded at a practice tempo");
  if (take.bpm !== song.bpm) return no("The song's tempo changed since this take");
  if (take.audio === "pending") return no("Still saving the audio");
  if (!take.audio) return no("No kit sound was recorded");
  const { from, to } = sectionBeats(sec, song);
  const played = take.hits.some((h) => h.beat >= from - HALF16 && h.beat < to - HALF16);
  if (played && sectionPeak(take, sec, song) < KIT_GONE) return no("The kit sound stopped during this take");
  return { ok: true };
}

// fixTake's guard decides what moves: a hit it holds is a retake, not a fix,
// and a fix the user leaves as played is `left`. Summary counts as it moves.
export function relabel(a, held, left = new Set()) {
  const h = new Set(held);
  const hits = a.hits.map((r) => (h.has(r.i) ? { ...r, status: "retake", why: CANT_MOVE }
    : r.status === "fix" && left.has(r.i) ? { ...r, left: true } : r));
  const summary = { total: hits.length, ok: 0, fix: 0, retake: 0, asplayed: 0, left: 0 };
  hits.forEach((r) => summary[r.left ? "left" : r.status]++);
  return { ...a, hits, summary };
}

// The leave set fixTake gets: the user's, or with Fix off every fix but the
// pin; widened to whole groups, and never the pin's group, so an exported
// file never starts inside an attack.
export function fixLeave(a, { fixed = true, leave = [] } = {}) {
  const want = new Set(fixed ? leave : a.hits.filter((h) => h.status === "fix" && !h.pin).map((h) => h.i));
  const pins = new Set(a.hits.filter((h) => h.pin).map((h) => h.group));
  const groups = new Set(a.hits.filter((h) => want.has(h.i) && !pins.has(h.group)).map((h) => h.group));
  return new Set(a.hits.filter((h) => groups.has(h.group)).map((h) => h.i));
}

// analyze() with the section's first bar line pinned, then fixTake() with the
// leave set; the labels are what that fix did. A take without kit sound is
// measured on its MIDI times alone (and nothing moves). A take without MIDI
// hits has nothing to measure: no slide, no fix and no bar-line pin either
// (the pin moves a hit), so its audio goes out exactly as played.
export function fixRun(take, sec, song, tolMs, opts) {
  const audio = take.audio && take.audio.chans ? take.audio : NO_AUDIO;
  const pinSec = sec ? ((sectionBeats(sec, song).from - take.startBeat) * 60) / (take.bpm || song.bpm) : null;
  const a = analyze({ ...take, audio }, song, { tolMs, pinSec });
  const left = fixLeave(a, opts), out = fixTake(audio, a, { leave: left });
  return { analysis: relabel(a, out.held, left), chans: out.chans };
}
export const analyzeTake = (take, sec, song, tolMs, opts) => fixRun(take, sec, song, tolMs, opts).analysis;

// What Keep stores: the raw take from its lead-in (at most 2 bars) to the end
// of its ring-out (at most a bar), and everything needed to redo the fix. A
// take that played on past the section loses that playing: its tail stops
// 5 ms before the next hit. Audio cut short fades out over 20 ms.
// `leave` holds take.hits indexes; kept.leave holds kept.hits ones.
export function toKept(take, sec, song, { fixed = true, leave = [], tolMs = 25 } = {}) {
  const bpb = beatsPerBar(song), spb = 60 / take.bpm, { rate } = take.audio;
  const { from, to } = sectionBeats(sec, song);
  const start = Math.max(take.startBeat, from - MAX_LEAD * bpb);
  const secOf = (beat) => (beat - take.startBeat) * spb;
  const keep = (h) => h.beat < to - HALF16 && (start === take.startBeat || h.beat >= start - HALF16);
  const after = take.hits.filter((h) => h.beat >= to - HALF16).map((h) => secOf(h.beat));
  const next = after.length ? Math.min(...after) : null;
  const s0 = Math.round(secOf(start) * rate), len = take.audio.chans[0].length;
  const end = Math.min(len, Math.round(tailEnd(secOf(to), bpb * spb, next) * rate));
  const chans = take.audio.chans.map((c) => c.slice(s0, end));
  if (end < len) {
    const fade = Math.min(end - Math.round(secOf(to) * rate), Math.round(TAIL_FADE * rate));
    for (const c of chans) for (let i = 0; i < fade; i++) c[c.length - 1 - i] *= i / fade;
  }
  const hits = [], idx = new Map();
  take.hits.forEach((h, i) => { if (keep(h)) { idx.set(i, hits.length); hits.push(h); } });
  return {
    key: sectionKey(song.name, sec), songName: song.name, sec,
    bpm: take.bpm, beats: bpb, rate, chans, startBeat: start, leadBeats: from - start,
    hits, leave: [...leave].filter((i) => idx.has(i)).map((i) => idx.get(i)), fixed, tolMs,
  };
}

// The section made of these whole bars, or null when they do not start and
// end on the song's parts.
export function barsSection(song, firstBar, lastBar) {
  const start = song.parts.findIndex((_, i) => barOfPart(song, i) === firstBar);
  const end = song.parts.findIndex((_, i) => barOfPart(song, i + 1) - 1 === lastBar);
  return Number.isInteger(firstBar) && start >= 0 && end >= start ? rangeSection(song, start, end) : null;
}

// What is left of a kept take when a shorter take replaces only the bars of
// `sec`: the bars before and the bars after, each a kept take of its own with
// its own lead-in and ring-out. Null when the bars cannot be cut out.
export function splitAround(kept, sec, song) {
  const take = { startBeat: kept.startBeat, bpm: kept.bpm, hits: kept.hits, audio: { rate: kept.rate, chans: kept.chans } };
  const out = [];
  for (const [a, b] of [[kept.sec.firstBar, sec.firstBar - 1], [sec.lastBar + 1, kept.sec.lastBar]]) {
    if (a > b) continue;
    const piece = barsSection(song, a, b);
    if (!piece) return null;
    out.push({ ...toKept(take, piece, song, { fixed: kept.fixed, leave: kept.leave, tolMs: kept.tolMs }), savedAt: kept.savedAt });
  }
  return out;
}

// The same kept take placed at another bar (the beat repeats there): same
// sound, same hits, moved by whole bars. A lead-in that would reach back
// before bar 1 is cut off. Throws when the bars do not exist in the song.
export function copyKeptTo(kept, song, firstBar) {
  const count = kept.sec.lastBar - kept.sec.firstBar + 1, lastBar = firstBar + count - 1;
  const sec = barsSection(song, firstBar, lastBar), spb = 60 / kept.bpm;
  if (!sec) throw new Error(`Bars ${firstBar}-${lastBar} are not in this song`);
  const by = (firstBar - kept.sec.firstBar) * kept.beats;
  const cut = Math.max(0, -(kept.startBeat + by)), n = Math.round(cut * spb * kept.rate);
  const hits = [], idx = new Map();
  kept.hits.forEach((h, i) => {
    if (h.beat + by >= -HALF16) { idx.set(i, hits.length); hits.push({ ...h, beat: h.beat + by }); }
  });
  return {
    ...kept, key: sectionKey(song.name, sec), sec,
    startBeat: kept.startBeat + by + cut, leadBeats: kept.leadBeats - cut,
    chans: n ? kept.chans.map((c) => c.slice(n)) : kept.chans,
    hits, leave: kept.leave.filter((i) => idx.has(i)).map((i) => idx.get(i)),
  };
}

// The kept take's audio as it goes out: fixed, or with only the pin when Fix is off.
export function keptAudio(kept, song) {
  const take = { startBeat: kept.startBeat, bpm: kept.bpm, hits: kept.hits, audio: { rate: kept.rate, chans: kept.chans } };
  return { rate: kept.rate, chans: fixRun(take, kept.sec, song, kept.tolMs, kept).chans };
}

// Where listen-back starts: the song beat of `fromBar` (inside the take), and
// that point's time into the take's audio.
export function listenFrom(take, song, fromBar) {
  const beat = Math.min(take.endBeat, Math.max(take.startBeat, fromBar ? (fromBar - 1) * beatsPerBar(song) : take.startBeat));
  return { beat, takeOffset: ((beat - take.startBeat) * 60) / take.bpm };
}

export const exportSection = (kept, song) => sectionAudio({ ...kept, chans: keptAudio(kept, song).chans });

export function exportSong(keptList, song) {
  const off = keptList.find((k) => k.bpm !== song.bpm);
  if (off) throw new Error(`A kept section was recorded at a different tempo: ${off.sec.name}`);
  keptList.forEach((a, i) => {
    const b = overlapping(keptList.slice(i + 1), a.sec)[0];
    if (b) throw new Error(`Two kept takes cover the same bars: ${named(a.sec)} and ${named(b.sec)}`);
  });
  return songAudio(
    keptList.map((k) => ({ ...k, chans: keptAudio(k, song).chans })),
    { totalBars: barOfPart(song, song.parts.length) - 1, beats: beatsPerBar(song), bpm: song.bpm },
  );
}

/* ---- side effects ---- */

let rec = null;           // what recording changed: { loop, mute, armed } to put back
let owner = null;         // the song Session.section belongs to
let lv = null;            // listen-back: { q, i, end, src, stopSong, timer }
const cache = new WeakMap();  // take -> { key, run }: the fixRun its labels, Listen and Keep share
const keptTakes = new WeakSet();
let redoing = null;       // a bar being redone in place: { sec, bar, take }
let undo = null;          // the last redo, to put back: { songName, olds, sec }
const keptRuns = new WeakMap();   // kept take -> { rev, run }: its fix and labels
let writtenRev = 0;       // bumps when the written part changes: measured takes are stale
let queue = [], ticking = false;  // takes waiting to be measured, one per idle slice

function download(chans, rate, name) {
  const url = URL.createObjectURL(new Blob([wavBytes(chans, rate)], { type: "audio/wav" }));
  const a = document.createElement("a"); a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// Put back what start() changed, however the transport was stopped.
let lastRec = 0;          // when a recording last ended (ms)
function finish() {
  if (!rec) return;
  const r = rec; rec = null;
  lastRec = Date.now();
  MIDI.autoZero();
  S.countIn = r.countIn;
  Recorder.arm(r.armed);
  S.guideMute = r.mute;
  setSongLoop(r.loop);
  emit("recSession", { section: Session.section, state: "idle" });
}
on("transport", (d) => {
  if (d.playing) return Session.stopListen();
  finish();
  // Stopped by hand before the bar was through: nothing is replaced.
  if (redoing && !redoing.take) { const { bar } = redoing; redoing = null; emit("recRedo", { state: "cancelled", bar }); }
});
// A redo is one pass: when it is through, stop, wait for its sound, swap the bar in.
on("recTake", (d) => {
  if (!redoing) return;
  if (redoing.take) { if (redoing.take.audio !== "pending") finishRedo(); return; }
  if (!d.last || !covers(d.last, redoing.sec, S.song)) return;
  // Stop once the recorder is done announcing this pass: stopping inside its
  // own announcement would make it close the same pass twice.
  const r = redoing;
  r.take = d.last;
  queueMicrotask(() => {
    if (redoing !== r) return;
    Session.stop();
    if (redoing === r && r.take.audio !== "pending") finishRedo();
  });
});
async function finishRedo() {
  const { take, sec, bar } = redoing;
  redoing = null;
  try {
    if (!takes.includes(take)) throw new Error("Nothing was played");
    const song = S.song, olds = overlapping(await listKept(song.name), sec);
    // A whole take is kept by itself, over what was kept there (Undo puts
    // that back); a take that cannot be kept waits on screen instead.
    if (bar === null && !canKeep(take, sec, song).ok) return emit("recRedo", { state: "recorded", bar });
    await Session.keep(take, sec, { fixed: true, leave: [], replacing: olds.map((k) => k.key) });
    undo = { songName: song.name, olds, sec };
    emit("recRedo", { state: "done", bar, replaced: olds.length > 0 });
  } catch (e) {
    emit("recRedo", { state: "failed", bar, reason: e.message });
  }
}
const takeOf = (kept) => ({ startBeat: kept.startBeat, bpm: kept.bpm, hits: kept.hits, audio: { rate: kept.rate, chans: kept.chans } });
on("recPreview", (d) => { if (d.n > 0) Session.stopListen(); });

// A section or listen-back only holds for the song it was made in. Run on
// "view" (every song change) and again on use, so no change slips past.
function sync() {
  const same = S.mode === "song" && S.song === owner;
  if (lv && !same) Session.stopListen();
  if (Session.section && !(same && sectionIn(S.song, Session.section))) {
    Session.section = null;
    emit("recSession", { section: null, state: "idle" });
  }
}
on("view", sync);

const keyOf = (sec, { fixed = true, leave = [] } = {}) =>
  `${writtenRev}|${store.recTolMs}|${sec ? sectionKey(S.song.name, sec) : ""}|${fixed}|${[...leave].sort((x, y) => x - y)}`;
const cached = (take, sec, opts) => { const c = cache.get(take); return c && c.key === keyOf(sec, opts) ? c.run : null; };

// Measuring a take is heavy (~200 ms for a long stereo one), and the
// scheduler only looks 120 ms ahead: never while the transport runs.
const idle = (f) => (typeof requestIdleCallback === "function" ? requestIdleCallback(f, { timeout: 100 }) : setTimeout(f, 0));
function tick() {
  ticking = false;
  if (rec || S.playing) { queue = []; return; }
  const job = queue.shift();
  if (!job) return;
  if (job.song === S.song && job.take.audio !== "pending" && !cached(job.take, job.sec, job.opts)) {
    Session.run(job.take, job.sec, job.opts);
    emit("recAnalysis", { take: job.take });
  }
  if (queue.length) { ticking = true; idle(tick); }
}

function playBack(take, chans, rate, fromBar, what) {
  Recorder.stopPreview();
  Audio.init(); Audio.resume();
  const bpb = beatsPerBar(S.song), spb = 60 / take.bpm;
  const { beat: from, takeOffset } = listenFrom(take, S.song, fromBar), t0 = Audio.now() + 0.15;
  const buf = Audio.ctx.createBuffer(chans.length, chans[0].length, rate);
  chans.forEach((c, k) => buf.copyToChannel(c, k));
  const src = Audio.ctx.createBufferSource();
  src.buffer = buf; src.connect(Audio.listenGain); src.start(t0, takeOffset);
  const stopSong = Backing.playFrom(t0, from, take.bpm, Audio.listenSongGain);
  const q = [];
  if (S.click) for (let b = Math.ceil(from - 1e-9); b < take.endBeat; b++) q.push({ time: t0 + (b - from) * spb, accent: b % bpb === 0 });
  owner = S.song;
  lv = { q, i: 0, src, stopSong, end: t0 + buf.duration - takeOffset, timer: setInterval(pump, 25) };
  pump();
  emit("recListen", what);
}

function pump() {
  const horizon = Audio.now() + 0.12;
  while (lv.i < lv.q.length && lv.q[lv.i].time < horizon) { const c = lv.q[lv.i++]; trigger("click", c.time, c.accent); }
  if (Audio.now() > lv.end) Session.stopListen();
}

export const Session = {
  section: null,
  get recording() { return !!rec; },
  // True while recording and just after: the practice summary stays away.
  get justRecorded() { return !!rec || Date.now() - lastRec < 1500; },

  start(sec) {
    if (S.mode !== "song" || !S.song) return { ok: false, reason: "Open a song first" };
    if (!sectionIn(S.song, sec)) return { ok: false, reason: "This section is not in this song" };
    if (S.playing) stop();
    finish();
    rec = { loop: S.songLoop, mute: S.guideMute, armed: Recorder.armed, countIn: S.countIn };
    // The lead-in bar is the count, at the song's own tempo: a take at any other tempo cannot be kept.
    S.countIn = false;
    if (S.bpm !== S.song.bpm) setBpm(S.song.bpm);
    Session.section = sec; owner = S.song;
    setSongLoop({ start: leadStart(S.song, sec, store.recLeadBars), end: sec.end });
    S.guideMute = store.recMuteWritten;
    Recorder.arm(true);
    play();
    emit("recSession", { section: sec, state: "recording" });
    return { ok: true };
  },

  // One bar again, in place: a count-in bar, one pass of the bar, then it
  // replaces that bar of whatever is kept there. "recRedo" tells how it went.
  // One pass of the section, then it stops by itself and is kept in place
  // ("recRedo" done); a take that cannot be kept waits on screen ("recorded").
  record(sec) {
    const r = Session.start(sec);
    if (r.ok) redoing = { sec, bar: null, take: null };
    return r;
  },
  redo(bar) {
    const one = S.mode === "song" && S.song ? barsSection(S.song, bar, bar) : null;
    if (!one) return { ok: false, reason: "That bar cannot be recorded on its own in this song" };
    const r = Session.start(one);
    if (!r.ok) return r;
    redoing = { sec: one, bar, take: null };
    emit("recRedo", { state: "recording", bar });
    return { ok: true };
  },
  redoingBar() { return redoing ? redoing.bar : null; },
  fileName() { return songFileName(S.song.name); },
  canUndo() { return !!undo && S.mode === "song" && S.song && undo.songName === S.song.name; },
  // Puts back what the last redo replaced.
  async undoRedo() {
    if (!Session.canUndo()) return;
    const u = undo; undo = null;
    const first = Math.min(u.sec.firstBar, ...u.olds.map((k) => k.sec.firstBar));
    const last = Math.max(u.sec.lastBar, ...u.olds.map((k) => k.sec.lastBar));
    const gone = (await listKept(u.songName)).filter((k) => k.sec.firstBar >= first && k.sec.lastBar <= last).map((k) => k.key);
    if (u.olds.length) await replaceKept(u.olds[0].key, u.olds[0], gone.filter((key) => key !== u.olds[0].key), u.olds.slice(1));
    else for (const key of gone) await deleteKept(key);
    emit("keptChanged", { songName: u.songName });
  },
  // A kept take's hits and labels. Measured only when asked and never while
  // the transport runs (it is heavy); otherwise the last result or null.
  keptAnalysis(kept, measure = false) {
    const c = keptRuns.get(kept);
    if (c && c.rev === writtenRev) return c.run.analysis;
    if (!measure || S.playing || !S.song || kept.songName !== S.song.name) return null;
    const run = fixRun(takeOf(kept), kept.sec, S.song, kept.tolMs, kept);
    keptRuns.set(kept, { rev: writtenRev, run });
    return run.analysis;
  },

  // Only ends what start() began; another player's transport is left alone.
  stop() {
    if (!rec) return;
    if (S.playing) stop();
    finish();
  },

  // Takes of this section, whole or stopped part way (canKeep says which).
  takesFor(sec) {
    sync();
    return S.song ? takes.filter((t) => t.name === S.song.name && touches(t, sec, S.song)) : [];
  },

  // Takes of the open song that were never kept: what the coach panel's
  // "clear" would throw away.
  unkeptCount() {
    if (S.mode !== "song" || !S.song) return 0;
    return takes.filter((t) => t.name === S.song.name && !keptTakes.has(t)).length;
  },

  // The fix and its labels for this leave set, measured now if not yet.
  // Labels, Listen and Keep all read this one result.
  run(take, sec, opts) {
    sync();
    const hit = cached(take, sec, opts);
    if (hit) return hit;
    const r = fixRun(take, sec, S.song, store.recTolMs, opts);
    cache.set(take, { key: keyOf(sec, opts), run: r });
    return r;
  },

  // null while the take's audio is still coming in. The labels are what an
  // export with this leave set does; with `fixed` false every fix but the
  // bar-line pin is `left`. Synchronous: the panel uses analysisReady + warm.
  analysis(take, sec = Session.section, opts = {}) {
    if (take.audio === "pending") return null;
    return Session.run(take, sec, opts).analysis;
  },

  // The analysis if it is already measured, else null: never measures.
  analysisReady(take, sec, opts = {}) {
    sync();
    if (take.audio === "pending") return null;
    const r = cached(take, sec, opts);
    return r ? r.analysis : null;
  },

  // Measure these jobs [{take, sec, opts}] in order, one per idle slice, each
  // announced with "recAnalysis". Replaces any earlier list. Nothing runs
  // while the transport does; ask again after a stop.
  warm(jobs) {
    queue = jobs.map((j) => ({ ...j, song: S.song }));
    if (!ticking && queue.length) { ticking = true; idle(tick); }
  },

  canKeep(take, sec) { sync(); return canKeep(take, sec, S.song); },

  keptList() { return listKept(S.song.name); },

  // Replaces the kept takes sharing bars with the section, which the panel
  // named in its confirm (`replacing`, their keys); one kept since then
  // would go unasked, so the keep is refused instead.
  async keep(take, sec, { fixed = true, leave = [], replacing = [] } = {}) {
    sync();
    const song = S.song, ok = canKeep(take, sec, song);
    if (!ok.ok) throw new Error(ok.reason);
    const kept = { ...toKept(take, sec, song, { fixed, leave, tolMs: store.recTolMs }), savedAt: Date.now() };
    const olds = overlapping(await listKept(song.name), sec), old = olds.map((k) => k.key);
    if (old.some((key) => !replacing.includes(key))) throw new Error("Another take was kept for these bars meanwhile. Press Keep again.");
    // A longer kept take keeps its other bars: only the bars of `sec` go.
    const rest = olds.flatMap((k) => splitAround(k, sec, song) || []);
    await replaceKept(kept.key, kept, old.filter((key) => key !== kept.key), rest);
    keptTakes.add(take);
    emit("keptChanged", { songName: song.name });
    return kept;
  },

  // Places a copy of a kept take at `firstBar`. Bars that already hold a
  // kept take are refused: remove that one first.
  async copyKept(kept, firstBar) {
    sync();
    const song = S.song;
    if (!song || kept.songName !== song.name) throw new Error("This take belongs to another song");
    const copy = { ...copyKeptTo(kept, song, firstBar), savedAt: Date.now() };
    if (copy.sec.firstBar === kept.sec.firstBar) throw new Error("That is where this take already is");
    const taken = overlapping(await listKept(song.name), copy.sec)[0];
    if (taken) throw new Error(`Bars ${taken.sec.firstBar}-${taken.sec.lastBar} already have a kept take. Remove it first.`);
    await replaceKept(copy.key, copy, []);
    emit("keptChanged", { songName: song.name });
    return copy;
  },

  async removeKept(kept) {
    await deleteKept(kept.key);
    emit("keptChanged", { songName: kept.songName });
  },

  // The kept take's pad hits become the written part of its bars (the
  // sound is not read for which drum, only for when). Undone by unwrite.
  canWrite(sec) {
    if (rec) return { ok: false, reason: "Stop recording first" };
    if (S.playing) return { ok: false, reason: "Stop the song first" };
    return canWrite(S.mode === "song" ? S.song : null, sec);
  },
  writtenBars(sec) { return S.mode === "song" && S.song ? writtenIn(S.song, store.written, sec) : []; },
  writePart(kept) {
    sync();
    const song = S.song, ok = Session.canWrite(kept.sec);
    if (!song || kept.songName !== song.name) throw new Error("This take belongs to another song");
    if (!ok.ok) throw new Error(ok.reason);
    const take = { startBeat: kept.startBeat, bpm: kept.bpm, hits: kept.hits, audio: { rate: kept.rate, chans: kept.chans } };
    const a = analyze(take, song, { tolMs: kept.tolMs });
    const bars = barsFromHits(a.hits, kept.hits.map((h) => h.vel), { ...take, beats: kept.beats, offsetSec: a.offsetSec }, kept.sec);
    const mine = (store.written[song.name] ||= {});
    bars.forEach((bar, k) => { mine[kept.sec.start + k] = bar; });
    applyWritten(song, store.written);
    Session.rewritten();
  },
  unwrite(sec) {
    const ok = Session.canWrite(sec);
    if (!ok.ok) throw new Error(ok.reason);
    clearWritten(S.song, store.written, Session.writtenBars(sec));
    Session.rewritten();
  },
  rewritten() {
    saveStore(); writtenRev++;
    setSongPart(S.songIdx);
    emit("view", { sec: S.sec, key: S.itemKey });
  },

  async send(kept) {
    sync();
    const song = S.song;
    if (!song || kept.songName !== song.name) throw new Error("This take belongs to another song");
    const out = exportSection(kept, song);
    download(out.chans, out.rate, sectionFileName(song.name, kept.sec));
  },

  async sendSong() {
    sync();
    const song = S.song, list = await listKept(song.name);
    if (!list.length) throw new Error("Nothing kept for this song yet");
    const out = exportSong(list, song);
    download(out.chans, out.rate, songFileName(song.name));
  },

  // The take's own sound from `fromBar`, raw or as it goes out (this fix
  // setting and leave set: the same run as the labels), with the song audio
  // and the click if they are on, all started together on the audio clock.
  // The transport stays stopped.
  listen(take, sec = Session.section, { raw = false, fixed = true, leave = [], fromBar = null } = {}) {
    sync();
    Session.stopListen();
    if (S.playing || S.mode !== "song" || !take.audio || !take.audio.chans) return;
    const chans = raw ? take.audio.chans : Session.run(take, sec, { fixed, leave }).chans;
    playBack(take, chans, take.audio.rate, fromBar, { take, fixed: !raw });
  },

  // A kept take as Send writes it, with the song and the click.
  listenKept(kept) {
    sync();
    Session.stopListen();
    if (S.playing || S.mode !== "song" || kept.songName !== S.song.name) return;
    const span = { startBeat: kept.startBeat, endBeat: kept.sec.lastBar * kept.beats, bpm: kept.bpm };
    playBack(span, keptAudio(kept, S.song).chans, kept.rate, null, { take: kept, fixed: kept.fixed });
  },

  // Everything kept in these pieces, played in place as one stretch: fixed
  // (as it goes out) or raw (as played). Bars with nothing kept are silent.
  // Change how kept takes go out (Fix timing on or off, hits left as played)
  // without recording again: the sound as played is what is stored.
  async changeKept(changes) {
    for (const [k, patch] of changes) await putKept(k.key, { ...k, ...patch });
    if (changes.length) emit("keptChanged", { songName: changes[0][0].songName });
  },

  listenKeptAll(list, raw = false, fromBar = null) {
    sync();
    Session.stopListen();
    if (!list.length || S.playing || S.mode !== "song" || list.some((k) => k.songName !== S.song.name)) return;
    const song = S.song, beats = beatsPerBar(song);
    const first = Math.min(...list.map((k) => k.sec.firstBar)), last = Math.max(...list.map((k) => k.sec.lastBar));
    const mix = songAudio(
      list.map((k) => ({ ...k, chans: raw ? k.chans : keptAudio(k, song).chans, sec: { ...k.sec, firstBar: k.sec.firstBar - first + 1 } })),
      { totalBars: last - first + 1, beats, bpm: list[0].bpm },
    );
    playBack({ startBeat: (first - 1) * beats, endBeat: last * beats, bpm: list[0].bpm }, mix.chans, mix.rate, fromBar, { take: "kept", fixed: !raw });
  },

  stopListen() {
    if (!lv) return;
    clearInterval(lv.timer);
    try { lv.src.stop(); } catch (e) {}
    lv.stopSong();
    lv = null;
    emit("recListen", { take: null, fixed: false });
  },
};
