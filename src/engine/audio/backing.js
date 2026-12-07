/* ============================================================
   Backing track — the real song, loaded from the owner's disk,
   played in sync with song mode. Sample 0 of the file is bar 1
   beat 1; a per-song offset covers files that are not.
   Follows the scheduler's "gridStep" events (~120 ms ahead of
   the audio) and restarts on play, loop wraps and jumps.
   ============================================================ */
import { Audio } from "./engine.js";
import { S, on, emit } from "../state.js";
import { putBacking, getBacking, deleteBacking } from "../rec/db.js";

export const backingOffsetSec = (beat, bpm, offsetMs) => beat * 60 / bpm + offsetMs / 1000;
// Beats are sums of 1/sub fractions, so allow for float drift (triplets).
export const isJump = (prev, g) => Math.abs(g.beat - (prev.beat + prev.stepBeats)) > 1e-6;
// Start on the straight grid: a swung step's `time` is late, its beat is not.
export const startPoint = (g, bpm, offsetMs) => ({ when: g.gridTime, offset: backingOffsetSec(g.beat, bpm, offsetMs) });
// Listen-back from `beat` at ctx time `when`: a file that starts after bar 1
// (negative offset) waits for its own sample 0.
export function listenPoint(when, beat, bpm, offsetMs) {
  const offset = backingOffsetSec(beat, bpm, offsetMs);
  return offset < 0 ? { when: when - offset, offset: 0 } : { when, offset };
}

const OFF_TEMPO = "Song audio only plays at the song's own tempo";

let song = null, fileName = null, offsetMs = 0;
let data = null;           // { rate, chans } as stored, until the first play builds `buf`
let buf = null, src = null, last = null, muteReason = null, loadSeq = 0;
let srcAt = null;          // { bpm, offsetMs } the running source was started with

const loaded = () => !!(buf || data);
const state = () => ({ loaded: loaded(), fileName, muteReason });

function buffer() {
  if (!buf && data) {
    buf = Audio.ctx.createBuffer(data.chans.length, data.chans[0].length, data.rate);
    data.chans.forEach((c, i) => buf.copyToChannel(c, i));
    data = null;
  }
  return buf;
}

// The file only fits the song it belongs to, at that song's tempo.
const reason = () => (loaded() && (S.mode !== "song" || !S.song || S.bpm !== S.song.bpm) ? OFF_TEMPO : null);
function refresh() {
  const r = reason();
  if (r !== muteReason) { muteReason = r; emit("backing", state()); }
  return r;
}
const playable = () => !refresh() && loaded() && S.song && S.song.name === song;

function stopSrc(when) {
  if (!src) return;
  try { src.stop(when); } catch (e) {}
  src = null;
}

function start(g) {
  const b = buffer();
  const { when, offset } = startPoint(g, S.song.bpm, offsetMs);
  stopSrc(when);                         // the old source keeps sounding up to the new one
  if (offset < 0 || offset >= b.duration) return;
  src = Audio.ctx.createBufferSource();
  src.buffer = b;
  src.connect(Audio.backingGain);
  src.start(when, offset);
  srcAt = { bpm: S.song.bpm, offsetMs };
}

// A tempo or offset change restarts on the next step, so the steps already
// scheduled at the old values keep their audio.
const stale = () => srcAt.bpm !== S.song.bpm || srcAt.offsetMs !== offsetMs;

on("gridStep", (g) => {
  const prev = last; last = g;
  if (!playable()) { stopSrc(); return; }
  if (!src || !prev || isJump(prev, g) || stale()) start(g);
});
on("transport", () => { stopSrc(); last = null; refresh(); });
on("bpm", () => { if (refresh()) stopSrc(); });

// Drop what is playing so the next step starts the new file/offset in sync.
function reset(next) {
  stopSrc();
  ({ song, fileName, offsetMs, data, buf } = next);
  muteReason = reason();
  emit("backing", state());
}
const EMPTY = { fileName: null, offsetMs: 0, data: null, buf: null };

export const Backing = {
  get loaded() { return loaded(); },
  get fileName() { return fileName; },
  get muteReason() { return muteReason; },
  get offsetMs() { return offsetMs; },

  async load(songName) {
    if (songName === song) return;
    const seq = ++loadSeq;
    reset({ ...EMPTY, song: songName });
    let rec;
    try { rec = await getBacking(songName); }
    catch (e) { if (seq === loadSeq) song = null; throw e; }   // so the same song can be retried
    if (seq !== loadSeq || !rec) return;   // another song was opened meanwhile
    reset({ song: songName, fileName: rec.fileName, offsetMs: rec.offsetMs || 0,
            data: { rate: rec.rate, chans: rec.chans }, buf: null });
  },

  async setFile(songName, file) {
    Audio.init();
    let decoded;
    try { decoded = await Audio.ctx.decodeAudioData(await file.arrayBuffer()); }
    catch (e) { throw new Error("Couldn't read that audio file."); }
    const chans = Array.from({ length: decoded.numberOfChannels }, (_, c) => decoded.getChannelData(c));
    const off = songName === song ? offsetMs : 0;
    await putBacking(songName, { fileName: file.name, rate: decoded.sampleRate, chans, offsetMs: off });
    ++loadSeq;
    reset({ song: songName, fileName: file.name, offsetMs: off, data: null, buf: decoded });
  },

  async remove(songName) {
    await deleteBacking(songName);
    if (songName === song) { ++loadSeq; reset({ ...EMPTY, song }); }
  },

  // Rewrites the whole stored record (the audio included): call on commit, not per keystroke.
  async setOffset(ms) {
    if (!loaded() || ms === offsetMs) return;
    const rec = buf
      ? { rate: buf.sampleRate, chans: Array.from({ length: buf.numberOfChannels }, (_, c) => buf.getChannelData(c)) }
      : data;
    const seq = loadSeq;
    await putBacking(song, { fileName, ...rec, offsetMs: ms });   // throws with plain words; nothing changed
    if (seq === loadSeq) offsetMs = ms;  // the next step restarts at the new offset
    emit("backing", state());
  },

  // The song from `beat`, on its own source started at ctx time `when` into
  // `out`, with the transport stopped. Returns its stop function: a no-op when
  // there is nothing to play (no file, another song, or a tempo the file can't follow).
  playFrom(when, beat, bpm, out = Audio.backingGain) {
    if (!loaded() || !S.song || S.song.name !== song || bpm !== S.song.bpm) return () => {};
    const b = buffer(), p = listenPoint(when, beat, bpm, offsetMs);
    if (p.offset >= b.duration) return () => {};
    const s = Audio.ctx.createBufferSource();
    s.buffer = b; s.connect(out); s.start(p.when, p.offset);
    return () => { try { s.stop(); } catch (e) {} };
  },

  setVolume(v) {
    if (Audio.backingGain) Audio.backingGain.gain.value = v / 100;
    if (Audio.listenSongGain) Audio.listenSongGain.gain.value = v / 100;
  },
};
