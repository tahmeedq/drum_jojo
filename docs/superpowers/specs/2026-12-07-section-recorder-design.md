# Section recorder: record a song in pieces, on time, with the real kit sound

Date: 2026-12-07. Status: design, not built.

## Why

The owner records real drum parts for his band's songs on an e-kit (module audio into a USB
audio interface, module MIDI into the Mac). In a DAW he could rarely hear the metronome, had
nothing showing whether a hit was on time, nothing showing which hits to play, and no easy way
to pull a late hit back. Recording a whole song in one pass was too hard; recording in pieces
in the DAW was fiddly. He wants one place to: lay out a written part for a section, hear it
against the song, play it live while seeing the hits coming, see each hit as early / late / on
time, fix mistimed hits on the spot, and send finished sections to the DAW as audio.

Drum Dojo already has: the highway and grid views, the part editor, song mode with section
loop, a click on its own volume, MIDI hit timing, and a take recorder that captures the kit's
audio next to the MIDI and grades each take. This feature adds the missing pieces to song mode.

## Goals

1. Play the real song (a backing audio file without drums) in sync with song mode.
2. Record a section as takes: real kit audio plus MIDI hits (already exists), with a lead-in.
3. After each take, show every hit against the grid: early, late or on time, in ms.
4. "Fix timing": move late/early hits onto the grid in the recorded audio, without changing
   how the drums sound.
5. Keep one take per section; kept takes survive a reload.
6. Export: one WAV per section named with the bar to drop it at, and one WAV of the whole
   song so far. Sections can be exported one at a time; the song need not be finished.

## Non-goals

- No MIDI-to-sound replacement, ever. MIDI is only a marker of which pad was hit and when.
- No pitch/tempo change of the song, no multi-track mixing, no effects.
- No comping inside a section (splicing two takes of the same section). Retake instead.
- No server, no accounts, no upload. Works on the public static site and in `npm run dev`.

## Anti-goals (these make it a failure even if it works)

- The fixed audio sounds processed: smeared attacks, "mushed" double strokes, pumping or
  "suppressed" passages. Earlier offline attempts (cutting at every hit and patching gaps;
  whole-take time-stretching) were rejected by the owner for exactly this. Sound outranks
  tightness: when a hit cannot be moved cleanly it is left as played and flagged for a retake.
- Any band audio (backing track or recordings) ending up in the repo, the build or a network
  request. The site is public.
- A hard-to-hear click.

## Constraints

- Chrome on macOS (Web MIDI, AudioWorklet, IndexedDB). No new runtime dependencies.
- Existing behaviour of song mode, the coach and the take recorder stays as it is when the
  new feature is not in use.
- The owner hears his kit through the interface's direct monitoring; the app's output (song,
  click, written part) goes to the system output, which he sets to the interface. The app
  never routes the kit input to the output.
- A cloud agent also commits to this repo; fetch and compare before editing. Nothing is
  pushed (push deploys publicly) until the owner says so.

## Approaches considered

1. **Add it to Drum Dojo's song mode (chosen).** Reuses the recorder, grader, views, editor
   and section loop. Everything runs in the browser, so band audio stays on the Mac.
2. **Drum Dojo plus a local helper process** that reuses the existing offline Python fixer and
   writes files into a folder. Rejected: a second thing to start and keep running, and the fix
   is simpler in the browser because MIDI already says where every hit is.
3. **A new standalone app.** Rejected: rebuilds what Drum Dojo has.

The owner agreed to approach 1 on 2026-12-07 ("ok"). Everything below it is the designer's
call unless marked "owner".

## Design

### 1. Backing track

- In song mode, a "Song audio" control: choose an audio file (wav/mp3/m4a), remove it, and a
  volume slider (new gain node, dry, straight to master; not through the kit reverb bus).
- The decoded file is stored in IndexedDB keyed by song name, with the original file name.
  It is loaded on demand when that song is opened. Nothing is fetched from the network.
- The file's sample 0 is bar 1 beat 1 of the song (owner's files are made that way). A per-song
  "offset ms" number field covers files that are not.
- Sync: when the scheduler schedules the first step after play (or after a song-loop wrap or
  a manual jump), start an AudioBufferSourceNode at that step's context time, at buffer offset
  `beat * 60 / bpm + offset`. Stop it on stop, restart it on every jump. Tempo changes away from
  the song's own bpm mute the backing track (it cannot follow) and show why.
- Bar numbers everywhere (offset, file names, exports) count the song's parts from the first
  one: part 1 is bar 1. In Mukti the two "Count-in" parts are bars 1 and 2 of the song and of
  the owner's DAW session and backing files, and the Intro is bar 3. The transport's own 4-click
  count-in (before bar 1 or before a loop start) plays no backing audio.

### 2. Click

- Click volume range raised (slider to 200%), default for a song with backing audio 120%.
- The click stays dry and outside the compressor's ducking as far as the existing graph allows:
  route the click gain to the destination after the compressor so the song cannot push it down.

### 3. Record a section

A "Record" panel in song mode (new component; the existing coach panel keeps its recorder UI).

- A "section" is a run of parts: by default the run sharing a section name (label before
  " · "); for songs whose parts are just "Bar N", or for any custom range, the owner shift-clicks
  two chips as today and that range is the section. Sections are keyed by song + first bar +
  last bar, and named by section name or "bars a-b".
- Pick the section, then Record. The panel sets the
  song loop to that section plus a lead-in of 1 bar before it (2 if the owner changes a setting),
  arms the recorder and plays. The existing 4-click count-in runs first.
- The written part plays during the lead-in and during the section unless "Mute written part"
  is on (default on while recording, off while auditioning). Highway/grid show the hits as
  today.
- Each pass over the section is a take, as now. The take keeps: MIDI hits, kit audio from the
  start of the lead-in to the end of the section plus a ring-out of one bar (today: 1 s after a
  stop only; change so every take has its tail, taken from the capture buffer even when the
  loop has wrapped). When the loop carries on, the tail ends 5 ms before the first MIDI hit of
  the next pass, with a 20 ms fade, so a tail never holds the next pass's drums.
- Takes played at a tempo other than the song's are practice: they are graded and shown, but
  Keep and Send are disabled with the reason shown.
- Passes loop until the owner stops. A pass with no hits is dropped (exists).
- Requires an open audio input and at least one MIDI hit per take for the fix; without MIDI the
  take can still be kept and exported unfixed.

### 4. Timing view

For the selected take: one row per bar, a tick per 16th (per 32nd in bars whose part uses
sub 8), and a dot per hit placed at its real position, coloured on time (within tolerance) /
early / late, with the ms figure on hover and a per-bar worst figure. Voices get the lane
colours the highway uses. A header line: "42 of 58 on time, 11 fixable, 5 need a retake".

Tolerance: 25 ms default, a setting (15 to 40).

What each hit is measured against:
- its audio onset: the steepest rise of the take's audio envelope within ±20 ms of the MIDI
  time (after the take's measured input delay); if none is found the MIDI time is used;
- its target: the nearest step of the written part's grid for that bar. Flam graces and
  doubles (another hit within 50 ms after) are not targets of their own: they ride with the
  main stroke. A hit more than 30% of a step from any grid step is "as played" (deliberate
  off-grid) unless the written part has a note for that voice within half a step, in which case
  that note is its target.

### 5. Fix timing

Pure function `fixTake(audio, hits, grid, opts) -> { chans, report }`, no DOM, unit tested.

- First remove the take's constant offset (mean signed miss of the on-grid hits) by sliding
  the whole take. A slide changes no sound.
- Hits within tolerance after the slide are not touched.
- Each remaining hit is moved by sliding its own audio: the take is cut 5 ms before each moved
  hit's onset (and before the next hit after it); the segment from a hit to the next cut is
  placed at its target, sample for sample, same cuts on every channel.
- Where a move opens a gap, only the decay before the moved hit is lengthened (overlap-add of
  its own frames, never the first 70 ms after an attack). Where a move closes a gap, the end of
  the previous decay is trimmed with a 3 ms fade. Attacks are never stretched, layered or
  crossfaded.
- Groups (flams, doubles under 50 ms, and any run of hits closer than 3/4 of a step) move as
  one rigid block anchored on their loudest hit.
- A hit is marked "retake" and left as played when its move exceeds 60 ms, when moving it would
  put it within 20 ms of a neighbour, or when the decay it would have to lengthen is shorter
  than 35 ms.
- A hit on the section's first bar line is placed 2 ms after the line so an exported file never
  starts inside an attack.
- The raw take is never overwritten; the fixed audio is derived and can be recomputed. Clicking
  a hit's dot toggles it between "fix" and "leave as played".
- Listen: raw or fixed, with the song and click, from any bar of the take.

Acceptance for the function (tests with synthetic takes of decaying noise bursts):
attack regions (first 20 ms of each hit) in the output are bit-identical to the input at their
new positions; peak level unchanged within 0.1 dB; after fixing, every non-"retake" hit is
within 3 ms of its target; total length unchanged; with all hits within tolerance the output
equals the slid input exactly.

### 6. Keep, retake, sections

- "Keep" stores the selected take (raw audio, hits, fix choices, sample rate, section, bars)
  in IndexedDB keyed by song + section, replacing any earlier kept take after a confirm.
- Timeline chips show a mark per section: nothing, recorded this session, kept.
- Unkept takes live in memory only, as today.

### 7. Export

- "Send section": downloads `<Song>_<Section>_drop-at-bar-<N>.wav`, 24-bit, the capture's
  channel count and sample rate. It starts exactly on the section's first bar line and is a
  whole number of bars long (the section's bars). Audio past the end is faded over 20 ms.
  The lead-in is not included.
- "Send whole song so far": `<Song>_drums_drop-at-bar-1.wav`, starts at bar 1, silence where
  nothing is kept, every kept section in place with its full ring-out tail mixed over the
  start of what follows (so a crash across a section line is not cut).
- Uses the fixed audio where a fix is on, raw otherwise. Plain browser downloads.

### 8. Section notes (owner, 2026-12-07)

The owner gets written direction from bandmates per section (for example "drop the
double-time in the bridge", "outro: same as chorus but heavier") and wants it in front of him
while he plays.

- Each section of a song has a free-text note. In song mode a notes strip shows the note of the
  section the playhead is in, large enough to read from the kit, and switches as the song moves
  to the next section. During a lead-in it already shows the note of the section about to start.
- Edit in place (click the note, type, click away). A "Paste notes" box takes a pasted block
  with headings in square brackets (`[CHORUS]`, `[INSTRUMENTAL / SOLO]`, `[BRIDGE]`, `[OUTRO]`)
  and offers each chunk to the section whose name matches best (Chorus -> every chorus,
  Instrumental / Solo -> the solo); the owner confirms or changes each match before it is saved.
  Text is kept word for word; nothing is rewritten or summarised.
- Notes are bandmates' private words: stored in the browser only (same local store as kept
  takes), never in the song data files or the repo.

## Testing

- Add vitest as a dev dependency. Unit tests for `fixTake`, hit-to-target matching, backing
  offset maths, and export placement (a section's first sample lands on its bar line; whole
  song length; tails mixed).
- Manual check in Chrome with a real interface: sync of backing track against the click over a
  full song (no drift), a recorded section exported and dropped into a DAW lines up with the
  click there.

## Left to the builder

File and component layout, IndexedDB schema details, styling within the existing look, exact
wording of labels (plain spoken words), and how the Record panel is reached from song mode.
