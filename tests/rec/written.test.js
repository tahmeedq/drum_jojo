import { describe, it, expect } from "vitest";
import { barsFromHits, canWrite, applyWritten, clearWritten } from "../../src/engine/rec/written.js";

const SPB = 0.8;
const sec = { start: 0, end: 1, firstBar: 1, lastBar: 2 };
// rows as analyze returns them, vel looked up by row.i
const row = (i, voice, beat, extra = {}) => ({ i, voice, onsetSec: beat * SPB, targetSec: beat * SPB, status: "ok", ...extra });

describe("barsFromHits", () => {
  it("writes each hit on its 16th, one pattern per bar", () => {
    const rows = [row(0, "floor", 0), row(1, "floor", 0.75), row(2, "snare", 1), row(3, "kick", 4), row(4, "snare", 7.5)];
    const vels = [100, 60, 100, 60, 60];
    const bars = barsFromHits(rows, vels, { startBeat: 0, bpm: 75, beats: 4, offsetSec: 0 }, sec);
    expect(bars).toHaveLength(2);
    expect(bars[0]).toEqual({ sub: 4, tracks: { floor: "X..x............", snare: "....X..........." } });
    expect(bars[1]).toEqual({ sub: 4, tracks: { kick: "x...............", snare: "..............x." } });
  });

  it("switches a bar to 32nds when a hit sits between the 16ths", () => {
    const rows = [row(0, "floor", 1.75), row(1, "floor", 1.875), row(2, "floor", 2), row(3, "kick", 4)];
    const bars = barsFromHits(rows, [70, 70, 70, 100], { startBeat: 0, bpm: 75, beats: 4, offsetSec: 0 }, sec);
    expect(bars[0].sub).toBe(8);
    expect(bars[0].tracks.floor).toBe("..............xxx" + ".".repeat(15));
    expect(bars[1].sub).toBe(4);
  });

  it("places a hit left as played from its own sound, and marks soft hits as ghosts", () => {
    const rows = [row(0, "snare", 0), { i: 1, voice: "snare", onsetSec: 0.5 * SPB + 0.06, targetSec: null, status: "asplayed" }];
    const bars = barsFromHits(rows, [100, 30], { startBeat: 0, bpm: 75, beats: 4, offsetSec: -0.05 }, sec);
    expect(bars[0].tracks.snare).toBe("X.o.............");
  });

  it("keeps the louder of two hits on one step, drops hits outside the section and unknown pads", () => {
    const rows = [row(0, "snare", 0.99), row(1, "snare", 1), row(2, "kick", 8), row(3, null, 2), row(4, "kick", -0.25)];
    const bars = barsFromHits(rows, [30, 100, 100, 100, 100], { startBeat: 0, bpm: 75, beats: 4, offsetSec: 0 },
      sec).map((b) => b.tracks);
    expect(bars[0]).toEqual({ snare: "....X..........." });
    expect(bars[1]).toEqual({ hat: "................" });
  });

  it("takes the take's start into account", () => {
    const rows = [{ i: 0, voice: "kick", onsetSec: 3.2, targetSec: 3.2, status: "ok" }];
    const bars = barsFromHits(rows, [80], { startBeat: -4, bpm: 75, beats: 4, offsetSec: 0 }, sec);
    expect(bars[0].tracks.kick[0]).toBe("X");
  });
});

describe("written parts on a song", () => {
  const song = () => ({
    name: "T", bpm: 75,
    parts: [
      { label: "A · 1", bars: 1, pattern: { name: "A · 1", sub: 4, beats: 4, tracks: { hat: "x".repeat(16) } } },
      { label: "A · 2", bars: 1, pattern: { name: "A · 2", sub: 4, beats: 4, tracks: { hat: "x".repeat(16) } } },
      { label: "B", bars: 4, pattern: { name: "B", sub: 4, beats: 4, tracks: { hat: "x".repeat(16) } } },
    ],
  });

  it("refuses a section whose bars are not written one by one", () => {
    expect(canWrite(song(), { start: 0, end: 1 }).ok).toBe(true);
    expect(canWrite(song(), { start: 2, end: 2 }).ok).toBe(false);
  });

  it("applies saved bars over the song and puts the original back", () => {
    const s = song(), saved = { T: { 1: { sub: 8, tracks: { kick: "x".padEnd(32, ".") } } } };
    applyWritten(s, saved);
    expect(s.parts[1].pattern).toMatchObject({ name: "A · 2", sub: 8, beats: 4, tracks: { kick: "x".padEnd(32, ".") } });
    expect(s.parts[1].pattern._ready).toBeFalsy();
    expect(s.parts[0].pattern.tracks).toEqual({ hat: "x".repeat(16) });
    applyWritten(s, saved);   // twice is the same as once
    clearWritten(s, saved, [1]);
    expect(saved.T).toEqual({});
    expect(s.parts[1].pattern).toMatchObject({ sub: 4, tracks: { hat: "x".repeat(16) } });
  });

  it("ignores saved bars that no longer fit the song", () => {
    const s = song();
    applyWritten(s, { T: { 2: { sub: 4, tracks: { kick: "x".padEnd(16, ".") } }, 9: { sub: 4, tracks: {} } } });
    expect(s.parts[2].pattern.tracks).toEqual({ hat: "x".repeat(16) });
  });
});
