# Manual browser check: section recorder

Run in Chrome on macOS with the e-kit: module audio into the USB interface, module MIDI
into the Mac, the system output set to the interface. `npm run dev`, open the page.

## Record, fix, keep, send

1. Open a song in song mode (for example Mukti). Under Song audio, choose the song's
   backing file (no drums). The click jumps to 120% if it was lower.
2. In the coach panel: Connect MIDI, and under Kit audio pick the module's input. The
   input meter moves when you hit a pad.
3. In "Record a section", pick a section. Check the notes strip shows that section's note
   (or one line, "Notes: none yet.", for a song without notes).
4. Press Record. The count-in plays, then a bar of lead-in, then the section; the song
   audio plays with the click. Play the section through, let it loop once, press Stop.
   While it runs, the takes say "Checking timing after you stop" and clicks stay steady.
5. After Stop each take shows "Checking timing…" and then its summary line. Check the
   timing view: a row per bar, each hit drawn where you played it, early/late marks and
   figures that match what you heard.
6. Click a late or early mark to leave it as played; click it again to undo. Turn Fix
   timing off and on.
7. Listen raw, then Listen fixed: the drums sound the same (no pumping, no smeared
   attacks); only the moved hits sit tighter. Click a bar number to listen from there.
8. Keep. The section's chip in the timeline shows "take kept", and a "Kept take" row
   appears with its date.
9. Reload the page. Open the same song and section: the "Kept take" row is still there.
   Listen to it: it is what Listen fixed played.
10. Send to GarageBand. The file is named `<Song>_<Section>_drop-at-bar-<N>.wav`.
11. In a DAW set to the song's tempo, drop the file at bar N. Play it against the DAW's
    click: the section's first downbeat lands on bar N, and every fixed hit sits on the
    DAW's grid. The file is a whole number of bars and fades out at its end.
12. Send whole song so far: the file starts at bar 1 with silence where nothing is kept,
    and the last kept section's ring-out is not cut.

Also check: stop a take part way through the section (it shows greyed, "Stopped before
the section ended", Listen raw only); Keep a take over bars already kept in another
range (the confirm names those bars); Remove kept take; pull the audio cable during a
take (the panel says no kit sound is coming in, and Keep refuses that take).

## Coach panel regression check

With the Record panel unused and no song audio loaded:

1. Open a pattern (not song mode). In the coach panel, arm Rec, play a few bars, stop.
2. The take appears with its grade. ▶ plays it back with the kit sound.
3. Download `.mid` and `.wav`. Drop both in the DAW at bar 1: the MIDI notes and the
   audio hits line up with each other and the take's bars.
4. In song mode with unkept takes, "clear" asks "Discard N takes that are not kept?"
   first; in pattern mode it clears straight away as before.
