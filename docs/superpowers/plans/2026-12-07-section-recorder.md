# Section Recorder Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In Drum Dojo's song mode, play the real song behind the click, record a section in takes, show each hit's timing, fix mistimed hits in the real kit audio without changing its sound, keep one take per section, export WAVs for the DAW, and show per-section notes while playing.

**Architecture:** All new logic lives in pure, DOM-free modules under `src/engine/rec/` (sections, timing analysis, fix, export, notes parsing) with unit tests, plus a small IndexedDB store. Three thin integration points touch existing code: the audio engine (backing source + click routing), the scheduler (emit where the song is so the backing track can follow), and the take recorder (lead-in, tails, tempo). React components sit on top and call the engine modules.

**Tech Stack:** Vite + React 18, Web Audio, Web MIDI, IndexedDB. Dev only: vitest, fake-indexeddb.

**Spec:** `docs/superpowers/specs/2026-12-07-section-recorder-design.md` (read it first; the plan argues from it).

## Global Constraints

- No new runtime dependencies. Dev dependencies allowed: `vitest`, `fake-indexeddb`.
- Chrome on macOS is the target.
- Band audio, recordings and notes never enter the repo, the build or a network request. No `fetch`/XHR in any new module. No audio or note text in test fixtures beyond synthetic noise and made-up strings.
- MIDI never produces or replaces recorded sound.
- With no backing track loaded and the Record panel unused, song mode, the coach panel and its take recorder behave exactly as before (existing exports, grading, listen-back).
- Bar numbers: part 1 of a song is bar 1 (Mukti's Intro is bar 3).
- Constants from the spec, verbatim: tolerance default 25 ms (setting 15 to 40); onset search ±20 ms; pre-attack cut 5 ms; protected head 70 ms; shorten fade 3 ms; flam/double window 50 ms; rigid-run spacing 3/4 step; deliberate off-grid 30% of a step; retake when move > 60 ms, or lands within 20 ms of a neighbour, or decay to lengthen < 35 ms; bar-line hit placed 2 ms after the line; export end fade 20 ms; lead-in 1 bar (setting 1 or 2); ring-out tail up to 1 bar, ending 5 ms before the next pass's first hit with a 20 ms fade; click slider to 200%, default 120% when a song has backing audio.
- Work on branch `section-recorder`. Run `git fetch` first and branch from `origin/main`. Commit per task. Never push.
- Every task ends green on `npm test` and `npm run build`.
- UI labels use plain spoken words ("Fix timing", "Keep", "Retake", "Send to GarageBand", "Song audio", "Notes").

## Review Focus

1. Audio interface runs at 48 kHz while a stored take or backing file is 44.1 kHz (or the reverse): playback and export must stay in time; nothing may assume one rate.
2. A take with zero MIDI hits, or MIDI hits but silent audio: timing view shows a clear empty state, Fix is disabled, Keep/Send still work on raw audio; nothing throws.
3. Stopping mid-section: the take is shorter than the section; Keep and Send are refused with a reason instead of exporting a short or misplaced file.
4. Browser storage full or IndexedDB unavailable (private window): Keep and Song audio report the failure in words; the session's in-memory takes are not lost.
5. Two hits on the same grid step (kick + crash together) and a hit exactly on the section's last 16th: they move together; nothing is pushed past the section end or dropped from the export.

---

## File map

Create:
- `src/engine/rec/sections.js`: song parts -> sections and bar maths.
- `src/engine/rec/timing.js`: `analyze()`: onsets, targets, status per hit.
- `src/engine/rec/fix.js`: `fixTake()` and `stretchDecay()`.
- `src/engine/rec/exporter.js`: section and whole-song audio assembly.
- `src/engine/rec/notes.js`: paste parsing and heading-to-section matching.
- `src/engine/rec/db.js`: IndexedDB wrapper (backing files, kept takes, notes).
- `src/engine/rec/session.js`: glue with side effects: start/stop a section recording, keep, send, preview.
- `src/engine/audio/backing.js`: backing track playback following the scheduler.
- `src/components/RecordPanel.jsx`, `src/components/TimingView.jsx`, `src/components/NotesStrip.jsx`, `src/components/SongAudio.jsx`, `src/styles/record.css`.
- `tests/rec/*.test.js`, `tests/helpers/synth.js`, `vitest.config.js`.

Modify:
- `package.json` (scripts `test`, dev deps), `src/engine/audio/engine.js` (click routing, `backingGain`), `src/engine/core/scheduler.js` (nothing but an exported `barBeat` if needed; backing listens to `gridStep`), `src/engine/midi/recorder.js` (tails, lead-in metadata), `src/engine/core/store.js` (settings), `src/components/SongTimeline.jsx` (kept marks), `src/App.jsx` (mount), `src/components/Transport.jsx` (click slider max).

---

### Task 1: Test harness and synthetic-audio helper

**Files:** Create `vitest.config.js`, `tests/helpers/synth.js`, `tests/helpers/synth.test.js`. Modify `package.json`.

**Interfaces — Produces:**
- `npm test` runs `vitest run`.
- `burst(rate, lenSec, seed) -> Float32Array`: seeded noise with a 1 ms attack and exponential decay (time constant 60 ms), peak 0.8.
- `makeTake({ rate = 48000, bpm = 75, bars = 2, hits: [{ beat, missMs = 0, seed }], chans = 1 }) -> { audio: { rate, chans: Float32Array[] }, hits: [{ note: 38, vel: 100, beat, t }] }`: places a burst for each hit at `(beat * 60 / bpm) + missMs / 1000` seconds; `hit.beat` in the returned MIDI list is the *played* beat (including the miss).
- `attackAt(chan, rate, sec, ms = 20) -> Float32Array` (a copy of that slice).

- [ ] Step 1: add dev deps `vitest`, `fake-indexeddb`; `"test": "vitest run"`; `vitest.config.js` with `environment: "node"`, `include: ["tests/**/*.test.js"]`.
- [ ] Step 2: write `synth.test.js`: `makeTake` with one hit at beat 1, missMs 30 at 48 kHz has its first non-zero sample at index `round((0.8 + 0.030) * 48000)`; same seed gives identical bursts; peak is 0.8 ± 0.001.
- [ ] Step 3: run `npm test`, expect FAIL (module missing). Implement. Run, expect PASS.
- [ ] Step 4: `npm run build` passes. Commit `test: vitest harness and synthetic takes`.

### Task 2: Sections and bar maths

**Files:** Create `src/engine/rec/sections.js`, `tests/rec/sections.test.js`.

**Interfaces — Produces:**
- `sectionName(label) -> string` (text before `" · "`, else the label).
- `barOfPart(song, idx) -> number` (1-based first bar of part idx; sums `bars || 1` of earlier parts).
- `sectionsOf(song) -> [{ name, start, end, firstBar, lastBar, bars }]`: contiguous runs of parts sharing a section name; `start`/`end` are part indices, inclusive.
- `rangeSection(song, start, end) -> { name: "bars a-b", start, end, firstBar, lastBar, bars }`.
- `sectionKey(songName, sec) -> string` = `` `${songName}|${sec.firstBar}|${sec.lastBar}` ``.
- `beatsPerBar(song) -> number` from the first part's pattern (`beats`, default 4).
- `stepsOfBar(song, bar) -> { sub, steps: [{ step, beat, voices: string[] }] }`: the written notes of that bar (voices with a non-rest character at each step), `beat` absolute from bar 1 = 0.

- [ ] Step 1: tests using the real `MUKTI` export from `src/engine/data/mukti.js`: `sectionsOf(MUKTI)` contains `{ name: "Intro", firstBar: 3, lastBar: 10, bars: 8 }` and `{ name: "Verse 1", firstBar: 11, lastBar: 18 }`; "Count-in 1" and "Count-in 2" are single-bar sections at bars 1 and 2; sections tile the song with no gap or overlap and the last `lastBar` is 91; `stepsOfBar(MUKTI, 11)` has `sub 4`, 16 steps, step 0 voices include `crash` and `kick`; a bar whose pattern has `sub: 8` returns 32 steps; a song with labels "Bar 1".."Bar 4" yields four one-bar sections; `rangeSection(song, 1, 2).name === "bars 2-3"`; `sectionKey("Mukti", intro) === "Mukti|3|10"`.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. Commit `feat(rec): sections and bar maths`.

### Task 3: Timing analysis

**Files:** Create `src/engine/rec/timing.js`, `tests/rec/timing.test.js`.

**Interfaces — Consumes:** `stepsOfBar`, `beatsPerBar` (Task 2); MIDI note -> voice id via `GM_DRUM_MAP` from `src/engine/data/index.js`.

**Produces:**
```js
// take: { audio: { rate, chans }, hits: [{ note, vel, beat }], startBeat, bpm }
// audio sample 0 is song beat take.startBeat. All *Sec values are seconds from audio sample 0.
analyze(take, song, { tolMs = 25 } = {}) -> {
  offsetSec,                 // constant slide applied before judging (mean signed miss of gridded hits)
  hits: [{
    i,                       // index into take.hits
    voice,                   // voice id or null
    onsetSec,                // steepest envelope rise within ±20 ms of the MIDI time, else the MIDI time
    targetSec,               // grid position it belongs on, or null when "asplayed"
    missMs,                  // (onsetSec + offsetSec... see below) signed, + = late, after the slide
    group,                   // integer; hits sharing a group move as one rigid block
    lead,                    // true for the group's anchor (its loudest hit)
    status,                  // "ok" | "fix" | "retake" | "asplayed"
    why,                     // for "retake": "too far" | "crowded" | "short decay"
  }],
  summary: { total, ok, fix, retake, asplayed },
}
```
Rules, in order:
1. `onsetSec`: 1 ms peak envelope of the mono sum; rise = env[f] - env[f-3]; pick the max rise within ±20 ms of `(hit.beat - startBeat) * 60 / bpm`; if the max rise is < 0.01 use the MIDI time.
2. Grouping: sort by onset. A hit joins the previous hit's group when it starts within 50 ms of it, or when the two are closer than 3/4 of a step *and* both would round to the same grid step. Anchor = highest `vel` (ties: earliest).
3. Target of an anchor: nearest step of that bar's grid (`sub` from `stepsOfBar`). If the anchor is more than 30% of a step from every step it is `asplayed`, unless the written part has a note for its voice within half a step, then that note's time is the target.
4. `offsetSec` = minus the mean signed miss of anchors that have a target. Misses are measured after applying it.
5. A target exactly on the first bar line of the take's first full section bar... simpler rule used here: any target on a bar line gets `+0.002` s.
6. Status of an anchor with a target: `ok` if |miss| <= tol; else `retake` ("too far") if |miss| > 60 ms; else `retake` ("crowded") if the moved group would start within 20 ms of the previous group's last onset or end within 20 ms of the next group's first onset; else `retake` ("short decay") if the move is later and the gap between the previous group's last onset and this group's onset is < 35 ms + 5 ms; else `fix`. Group members inherit the anchor's status and move by the same amount.

- [ ] Step 1: tests with `makeTake` (bpm 75, 48 kHz) against a tiny song fixture `{ name, bpm: 75, parts: [two bars of snare on every 16th, sub 4] }`:
  - 16 hits with missMs alternating +5/-5 -> all `ok`, `|offsetSec| < 0.001`, each `onsetSec` within 1 ms of the true burst start.
  - all hits +40 ms -> `offsetSec` within 1 ms of -0.040, all `ok` (a constant lag is a slide, not a fix).
  - one hit +45 ms among on-time hits -> that hit `fix`, `missMs` within 2 of 45 minus the small shared offset; others `ok`.
  - one hit +90 ms -> `retake`, why `too far`.
  - a flam: grace 30 ms before a main hit, main +40 ms late -> same group, anchor is the main (higher vel), both `fix` with identical move.
  - a hit halfway between two 16ths with no written note there -> `asplayed`, `targetSec === null`.
  - a hit on beat 0 of bar 2, on time -> `targetSec` equals the bar line + 0.002.
  - zero hits -> `{ hits: [], summary.total 0 }`, no throw; hits with silent audio -> onsets equal MIDI times.
  - tolMs 15 turns a 20 ms miss from `ok` into `fix`.
  - kick + crash on the same step (two notes, same beat) -> one group.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. Commit `feat(rec): timing analysis`.

### Task 4: Fix timing

**Files:** Create `src/engine/rec/fix.js`, `tests/rec/fix.test.js`.

**Interfaces — Consumes:** `analyze()` result (Task 3).

**Produces:**
```js
stretchDecay(x: Float32Array, m: number, rate: number) -> Float32Array   // lengthen x to m samples by overlap-add of its own frames (30 ms Hann frames, half-frame hop, best match within ±10 ms); returns x.slice(0, m) when m <= x.length; zero-pads when x is shorter than one frame
fixTake(audio: { rate, chans }, analysis, { leave = new Set() } = {}) -> {
  chans: Float32Array[],     // same length and channel count as the input
  moved: number,             // groups moved
  exact: Uint8Array,         // per-sample 1 where output is an untouched copy of input samples (slid or not)
}
```
Algorithm (decides what tests cannot): work in output order over groups. Cut point of a group = `round((firstOnsetSec - 0.005) * rate)`, clamped so cuts stay strictly increasing by at least 20 ms (a group that would violate this merges with the previous one). Each segment (cut k to cut k+1) is placed at `cut + round((offsetSec + move_k) * rate)` where `move_k` is `targetSec - (anchorOnset + offsetSec)` for groups with status `fix` and not in `leave`, else 0. Destination length L vs source length N: equal -> copy; L < N -> copy first L, linear fade over the last 3 ms; L > N -> copy the first `min(70 ms, N - 35 ms)` samples, then `stretchDecay` the rest to fill. Audio before the first cut and after the last is slid by `offsetSec` only. The same cut and placement indices are used for every channel. Samples that fall outside 0..length are dropped; uncovered samples are zero.

- [ ] Step 1: tests (48 kHz and again at 44.1 kHz, mono and stereo):
  - all hits `ok` -> output equals the input shifted by `round(offsetSec * rate)` samples exactly (`toEqual` on the overlapping range); `moved === 0`.
  - one hit +45 ms: after the fix `analyze()` on the output (same MIDI beats shifted to the target) finds every hit within 3 ms of its target; the 20 ms attack of the moved hit in the output is bit-identical to the input's attack (compare with `attackAt`); attacks of unmoved hits bit-identical at their slid positions.
  - one hit -45 ms (early): same assertions; the previous hit's decay is longer, and its first 70 ms are bit-identical.
  - peak of output within 0.1 dB of input; output length equals input length; no NaN.
  - `leave` containing the moved hit's index -> output equals the slide-only output.
  - a `retake` hit is not moved.
  - stereo: the right channel receives identical cut/placement (build right = left * 0.5 and assert output right === output left * 0.5 within 1e-6).
  - last hit of the take moved later by 40 ms: nothing written past the end, no throw.
  - flam group moved: spacing between grace and main onsets unchanged to the sample.
  - `stretchDecay` of a 200 ms decaying burst tail to 260 ms: first 15 ms identical to input, RMS of the last 60 ms is below RMS of the first 60 ms (still decaying), no sample exceeds input peak * 1.05.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. Commit `feat(rec): fix timing on real audio`.

### Task 5: Export assembly

**Files:** Create `src/engine/rec/exporter.js`, `tests/rec/exporter.test.js`.

**Interfaces — Consumes:** `wavBytes(chans, rate)` from `src/engine/audio/input.js`; section objects (Task 2).

**Produces:**
```js
// kept: { sec, bpm, beats, rate, chans, leadBeats }  — chans start at the lead-in start; leadBeats = lead-in length in beats; audio may run past the section end (tail)
sectionAudio(kept) -> { rate, chans }          // starts on the section's first bar line, exactly sec.bars * beats * 60 / bpm seconds (rounded to samples), last 20 ms faded
songAudio(keptList, { totalBars, beats, bpm }) -> { rate, chans } | null   // from bar 1; each kept section placed at round(((firstBar - 1) * beats * 60 / bpm) * rate); tails added (summed) over what follows up to one bar; null when keptList is empty
sectionFileName(songName, sec) -> string       // `${song}_${name}_drop-at-bar-${firstBar}.wav`, characters outside [A-Za-z0-9 _-] replaced by "-"
songFileName(songName) -> string               // `${song}_drums_drop-at-bar-1.wav`
resample(chans, from, to) -> Float32Array[]    // linear interpolation; identity when from === to
```
`songAudio` uses the rate of the first kept take and resamples the others to it; channel count is the max, mono spread to both.

- [ ] Step 1: tests: a kept take with lead 4 beats, section bars 2 at 75 bpm, 48 kHz, with a burst exactly on the section bar line -> `sectionAudio` length `round(6.4 * 48000)`, burst starts at sample 0 (± 1); last sample is 0; an input shorter than the section throws `Error("take is shorter than the section")`; `songAudio` with sections at bars 3-4 and 11-12 of a 12-bar song has length 12 bars, bursts at the right sample offsets, silence between; a tail burst 0.5 s after section A's end appears in `songAudio` but not in `sectionAudio`; mixed 44.1k + 48k kept takes land in time (burst positions within 1 ms); `sectionFileName("Mukti", { name: "Verse 1", firstBar: 11 }) === "Mukti_Verse 1_drop-at-bar-11.wav"`; a name with "/" is sanitised; `wavBytes` of the result has a 44-byte header with the right rate and data size.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. Commit `feat(rec): section and whole-song export`.

### Task 6: Notes parsing

**Files:** Create `src/engine/rec/notes.js`, `tests/rec/notes.test.js`.

**Produces:**
```js
parseNotes(text) -> [{ heading, body }]        // headings are lines of the form [ANYTHING]; body is everything up to the next heading, trimmed, otherwise word for word
matchSections(heading, sectionNames: string[]) -> string[]   // case-insensitive; "CHORUS" -> every name containing "chorus"; a heading with "/" matches names containing any of its parts ("INSTRUMENTAL / SOLO" -> names containing "instrumental" or "solo"); [] when nothing matches
```
- [ ] Step 1: tests: a block with `[CHORUS]`, `[INSTRUMENTAL / SOLO]`, `[BRIDGE]`, `[OUTRO]` (made-up bodies, one containing blank lines and an apostrophe) -> four entries, bodies preserved exactly; text before the first heading is returned as `{ heading: "", body }`; `matchSections("INSTRUMENTAL / SOLO", ["Violin solo", "Verse 1"])` -> `["Violin solo"]`; `matchSections("CHORUS", ["Pre-chorus", "Final chorus", "Lift"])` -> `["Final chorus"]` (a name whose only match is inside "pre-chorus" is excluded when the heading itself has no "pre"); `matchSections("VERSE", ["Verse 1", "Verse 2"])` -> both; empty text -> `[]`.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. Commit `feat(rec): notes parsing`.

### Task 7: Local store

**Files:** Create `src/engine/rec/db.js`, `tests/rec/db.test.js`.

**Produces** (all async, all reject with an `Error` whose message is plain words when IndexedDB is missing or the write fails):
```js
putBacking(songName, { fileName, rate, chans, offsetMs }) ; getBacking(songName) -> same | null ; deleteBacking(songName)
putKept(key, kept) ; getKept(key) -> kept | null ; listKept(songName) -> kept[] ; deleteKept(key)
putNotes(songName, { [sectionName]: text }) ; getNotes(songName) -> object ({} when none)
```
Database `drumdojo-rec`, version 1, stores `backing`, `kept`, `notes`. `kept` carries `{ key, songName, sec, bpm, beats, rate, chans, leadBeats, hits, startBeat, leave: number[], fixed: boolean, tolMs, savedAt }`. Float32Arrays are stored as-is (structured clone).

- [ ] Step 1: tests with `fake-indexeddb/auto`: round-trip each kind (Float32Array contents equal); `listKept("A")` excludes song "B"; replacing a key keeps one row; `getNotes` of an unknown song is `{}`; with `globalThis.indexedDB` deleted, `putKept` rejects with message `"This browser can't save recordings here."`.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. Commit `feat(rec): local store`.

### Task 8: Backing track and click routing

**Files:** Create `src/engine/audio/backing.js`, `tests/rec/backing.test.js`. Modify `src/engine/audio/engine.js`, `src/engine/core/store.js`, `src/components/Transport.jsx`.

**Produces:**
```js
backingOffsetSec(beat, bpm, offsetMs) -> number            // pure: beat * 60 / bpm + offsetMs / 1000
Backing = { loaded, fileName, async load(songName), async setFile(songName, File), async remove(songName), setOffset(ms), setVolume(0..100), muteReason }  // emits "backing" { loaded, fileName, muteReason }
```
Behaviour: `engine.js` gains `backingGain` (dry, to `master`), and the click gain is reconnected to `ctx.destination` after the compressor (not to `master`), with master volume still applied to it by multiplying the click gain by `store.vol / 100` in `setVolume`/`setClickVolume`. `backing.js` listens to `gridStep`: on the first step after `transport {playing:true}`, and on any step whose beat is not `last.beat + last.stepBeats` (a jump), it stops the current source and starts a new `AudioBufferSourceNode` at `g.time` with offset `backingOffsetSec(g.beat, songBpm, offsetMs)` (skipped when the offset is negative or past the end). It stops on `transport {playing:false}`. When `S.bpm !== S.song.bpm` or `S.mode !== "song"` it does not play and sets `muteReason` ("Song audio only plays at the song's own tempo"). `setFile` decodes with `ctx.decodeAudioData`, stores via `putBacking`, and keeps the `AudioBuffer`. `store` gains `volBacking: 80`, `recLeadBars: 1`, `recTolMs: 25`, `recMuteWritten: true`. Click slider max becomes 200; `Audio.setClickVolume(v)` keeps `v / 100 * 1.6`.

- [ ] Step 1: tests (pure parts only): `backingOffsetSec(8, 75, 0) === 6.4`; with offsetMs -50 -> 6.35; a small exported helper `isJump(prev, g)` true for a wrap and false for consecutive steps including 32nd-note bars (stepBeats 0.125).
- [ ] Step 2: run, FAIL. Implement the module and the engine/store/Transport edits. Run, PASS.
- [ ] Step 3: `npm run build`. Commit `feat: backing track follows the song; click routed past the compressor`.

### Task 9: Recorder: lead-in, tails, tempo

**Files:** Modify `src/engine/midi/recorder.js`. Create `tests/rec/tail.test.js`.

**Produces:**
- exported pure helper `tailEnd(endTime, barSec, nextHitTime | null) -> number`: `min(endTime + barSec, nextHitTime - 0.005)` when a next hit exists (never below `endTime`), else `endTime + barSec`.
- every kept take now has `audioEnd = tailEnd(...)` (the next pass's first MIDI hit time, or none after a stop), with a 20 ms fade applied to the last 20 ms of the tail only when it was cut by a next hit; `take.audio.tailFrom` = sample index where the section's own time ends.
- takes carry `songBpm` (`S.song && S.song.bpm`) so callers can tell practice-tempo takes.
- existing behaviour kept: `downloadWav`, `preview`, `grade`, `.mid` export unchanged for takes made from the coach panel (their WAV still ends at `tailFrom` after a loop pass, and keeps the 1 s ring-out after a stop).

- [ ] Step 1: tests for `tailEnd`: `(10, 3.2, null) -> 13.2`; `(10, 3.2, 11) -> 10.995`; `(10, 3.2, 10.001) -> 10`; `(10, 3.2, 20) -> 13.2`.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. `npm run build`. Commit `feat(recorder): ring-out tails and tempo tag on takes`.

### Task 10: Session glue

**Files:** Create `src/engine/rec/session.js`, `tests/rec/session.test.js`.

**Consumes:** Tasks 2-9; `setSongLoop`, `play`, `stop` from the scheduler; `Recorder`, `takes` from the recorder.

**Produces:**
```js
Session = {
  section,                         // current section object or null
  start(sec),                      // sets the song loop to [lead part .. sec.end] (lead = recLeadBars bars before sec.firstBar, clamped at bar 1), S.guideMute = store.recMuteWritten, arms the recorder, play()
  stop(),                          // stop(), disarm, restore S.guideMute and the previous song loop
  takesFor(sec) -> take[],         // session takes whose bars cover the section
  analysis(take) -> analyze(...)   // cached per take + tolMs
  canKeep(take, sec) -> { ok, reason }   // reasons: "Stopped before the section ended", "Recorded at a practice tempo", "Still saving the audio"
  async keep(take, sec, { fixed, leave }),
  async send(sec),                 // download sectionAudio of the kept take (fixed when kept.fixed)
  async sendSong(),
  listen(take, sec, { fixed, leave, fromBar }), stopListen(),
}
toKept(take, sec, song, opts) -> kept    // pure: trims the take's audio to lead-in start .. end of tail, sets leadBeats
```
Events: `"recSession" { section, state: "idle" | "recording" }`, `"keptChanged" { songName }`.

- [ ] Step 1: tests for the pure parts: `toKept` on a synthetic take whose `startBeat` is the lead-in start gives `leadBeats === 4` and `sectionAudio(toKept(...))` begins on the section bar line; `canKeep` refuses a take with `endBeat` short of the section end, and a take with `bpm !== songBpm`; a take recorded with a 2-bar lead gives `leadBeats === 8`.
- [ ] Step 2: run, FAIL. Implement. Run, PASS. `npm run build`. Commit `feat(rec): section recording session`.

### Task 11: UI

**Files:** Create `src/components/RecordPanel.jsx`, `TimingView.jsx`, `NotesStrip.jsx`, `SongAudio.jsx`, `src/styles/record.css`. Modify `src/App.jsx`, `src/components/SongTimeline.jsx`.

**Consumes:** `Session`, `Backing`, `db` notes API, `sectionsOf`, `parseNotes`, `matchSections`.

Requirements (layout and styling within the existing look are the builder's):
- In song mode (not while editing the song) the centre column shows, above the timeline: `SongAudio` (choose file / file name / remove / volume / offset ms / mute reason) and `NotesStrip`; below the grid: `RecordPanel`.
- `NotesStrip`: the note of the section at the playhead (from `partChanged`), font size at least 1.5rem, switches at section changes; during a lead-in it shows the upcoming section's note; click to edit, blur saves; "Paste notes" opens a box, shows each parsed chunk with its matched sections as checkboxes, "Save" writes them. Empty state: "No note for this section".
- `RecordPanel`: section picker (sections of the song, plus "the looped range" when a shift-click loop is set), Record / Stop, list of this section's takes with grade and summary line ("42 of 58 on time, 11 fixable, 5 need a retake"), selected take's `TimingView`, buttons Listen raw / Listen fixed / Fix timing (toggle) / Keep / Retake, and "Send to GarageBand" (section) and "Send whole song so far". Disabled buttons show the reason as text next to them, not only as a tooltip.
- `TimingView`: one row per bar, grid ticks per step (`sub` of that bar), a dot per hit at its real position, classes `ok` / `early` / `late` / `retake` / `asplayed`, `title` with voice and signed ms; clicking a `fix` dot toggles "leave as played"; keyboard reachable (buttons).
- `SongTimeline`: chips of sections with a kept take get a `kept` class and a visible mark.
- Errors from `db` or decode are shown in the panel in words.
- No change to what the coach panel shows.

- [ ] Step 1: build the components; `npm run build` passes.
- [ ] Step 2: add `tests/rec/ui-smoke.test.js` is NOT required; instead Task 12 drives the real page.
- [ ] Step 3: Commit `feat: record panel, timing view, notes strip, song audio`.

### Task 12: End-to-end check in the browser

**Files:** Create `tests/e2e/README.md` (how the check is run) and, if needed, a dev-only hook `window.__dojoTest` exposed only when `import.meta.env.DEV`.

- [ ] Step 1: run `npm run dev`; in Chrome open song mode, Mukti. With the dev hook, inject a synthetic take (from the same generator as `tests/helpers/synth.js`) for "Verse 1" with known misses, as if recorded, and a synthetic backing buffer (click every beat).
- [ ] Step 2: verify by reading the page and console: notes strip switches text between two sections during playback; backing track starts at the right offset when looping "Verse 1" (log the offset passed to `start`: 10 bars * 3.2 s - lead-in); timing view shows the injected counts; Fix then Keep then reload the page: the chip still shows kept; "Send to GarageBand" produces a file whose name is `Mukti_Verse 1_drop-at-bar-11.wav` and whose length is 8 bars at the capture rate.
- [ ] Step 3: with no backing file and the panel untouched, record a take from the coach panel using injected MIDI: its `.mid` export bytes are identical to the same flow on `main` (regression).
- [ ] Step 4: no console errors; no network requests other than the app's own static files and samples.
- [ ] Step 5: Commit `test: end-to-end notes`.

## Self-review record

Spec coverage: backing (T8), click (T8), record/lead-in/tails/tempo (T9, T10), timing view (T3, T11), fix (T4), keep (T7, T10), export (T5, T10), notes (T6, T11), privacy (global constraints, T12 step 4), ranges for "Bar N" songs (T2 `rangeSection`, T11 picker). Review Focus owners: 1 -> T4, T5 tests at both rates; 2 -> T3 zero-hit and silent-audio tests, T11 disabled states; 3 -> T5 throw + T10 `canKeep`; 4 -> T7 rejection test + T11 error text; 5 -> T3 same-step group test, T4 last-hit test.
