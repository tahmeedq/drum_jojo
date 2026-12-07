import { describe, it, expect } from "vitest";
import { makeTake } from "../helpers/synth.js";
import { wavBytes } from "../../src/engine/audio/input.js";
import {
  sectionAudio, songAudio, sectionFileName, songFileName, resample,
} from "../../src/engine/rec/exporter.js";

const BPM = 75, BEATS = 4, SPB = 60 / BPM, BAR = BEATS * SPB, LEAD = 4;
const sec = (firstBar, bars = 2, name = "Part") => ({ name, firstBar, lastBar: firstBar + bars - 1, bars });

// A kept take of a 2-bar section after a 1-bar lead-in. Hit beats count from
// the section's first bar line; extra bars leave room for a tail.
const kept = ({ firstBar = 1, rate = 48000, hits = [{ beat: 0 }], chans = 1, bars = 3 } = {}) => {
  const take = makeTake({
    rate, bpm: BPM, bars, chans,
    hits: hits.map((h, i) => ({ seed: i + 1, ...h, beat: h.beat + LEAD })),
  });
  return { sec: sec(firstBar), bpm: BPM, beats: BEATS, rate, chans: take.audio.chans, leadBeats: LEAD };
};

// Bursts start out of exact silence and last 0.4 s, so the first non-zero
// sample after a gap is an onset.
const onsets = (chan, rate) => {
  const out = [];
  for (let i = 0; i < chan.length; i++) {
    if (chan[i] !== 0) { out.push(i / rate); i += Math.round(0.45 * rate); }
  }
  return out;
};
const silent = (chan, from, to) => chan.subarray(from, to).every((v) => v === 0);

describe("sectionAudio", () => {
  it("starts on the section's first bar line and is a whole number of bars long", () => {
    const out = sectionAudio(kept());
    expect(out.rate).toBe(48000);
    expect(out.chans[0].length).toBe(Math.round(6.4 * 48000));
    expect(onsets(out.chans[0], 48000)[0] * 48000).toBeLessThanOrEqual(1);
  });

  it("fades the last 20 ms to silence", () => {
    const k = kept({ hits: [{ beat: 7.9 }] }); // a hit ringing across the section end
    const out = sectionAudio(k).chans[0], n = out.length;
    expect(Math.abs(out[n - 1])).toBe(0);
    const raw = k.chans[0][Math.round(LEAD * SPB * 48000) + n - Math.round(0.03 * 48000)];
    expect(out[n - Math.round(0.03 * 48000)]).toBe(raw); // untouched before the fade
  });

  it("refuses a take shorter than the section", () => {
    const k = kept();
    k.chans = k.chans.map((c) => c.slice(0, Math.round((LEAD * SPB + 6) * 48000)));
    expect(() => sectionAudio(k)).toThrow("take is shorter than the section");
  });

  it("keeps every channel", () => {
    expect(sectionAudio(kept({ chans: 2 })).chans).toHaveLength(2);
  });
});

describe("songAudio", () => {
  const opts = { totalBars: 12, beats: BEATS, bpm: BPM };

  it("is null with nothing kept", () => {
    expect(songAudio([], opts)).toBeNull();
  });

  it("places each section on its bar with silence between", () => {
    const out = songAudio([kept({ firstBar: 3 }), kept({ firstBar: 11, hits: [{ beat: 1 }] })], opts);
    const rate = 48000, ch = out.chans[0];
    expect(out.rate).toBe(rate);
    expect(ch.length).toBe(Math.round(13 * BAR * rate)); // the song and a bar of ring-out
    const at = onsets(ch, rate);
    expect(at).toHaveLength(2);
    expect(at[0]).toBeCloseTo(2 * BAR, 4);
    expect(at[1]).toBeCloseTo(10 * BAR + SPB, 4);
    expect(silent(ch, 0, Math.round(2 * BAR * rate))).toBe(true);
    expect(silent(ch, Math.round(5 * BAR * rate), Math.round(10 * BAR * rate))).toBe(true);
  });

  it("mixes a tail over what follows but leaves it out of the section file", () => {
    const k = kept({ firstBar: 3, hits: [{ beat: 0 }, { beat: 8 + 0.5 / SPB }], bars: 4 });
    expect(onsets(sectionAudio(k).chans[0], 48000)).toHaveLength(1);
    const next = kept({ firstBar: 5, hits: [{ beat: 2 }] });
    const at = onsets(songAudio([k, next], opts).chans[0], 48000);
    expect(at).toHaveLength(3);
    expect(at[1]).toBeCloseTo(4 * BAR + 0.5, 4);
    expect(at[2]).toBeCloseTo(4 * BAR + 2 * SPB, 4);
  });

  it("keeps the last section's ring-out past the song's last bar", () => {
    const k = kept({ firstBar: 11, hits: [{ beat: 0 }, { beat: 8 + 0.5 / SPB }], bars: 4 });
    const at = onsets(songAudio([k], opts).chans[0], 48000);
    expect(at).toHaveLength(2);
    expect(at[1]).toBeCloseTo(12 * BAR + 0.5, 4);
    expect(onsets(songAudio([k], opts).chans[0], 48000)[0]).toBeCloseTo(10 * BAR, 4); // still from bar 1
  });

  it("lines up takes recorded at different sample rates", () => {
    const out = songAudio([kept({ firstBar: 3, rate: 44100 }), kept({ firstBar: 11, rate: 48000 })], opts);
    expect(out.rate).toBe(44100);
    expect(out.chans[0].length).toBe(Math.round(13 * BAR * 44100));
    const at = onsets(out.chans[0], 44100);
    expect(Math.abs(at[0] - 2 * BAR)).toBeLessThan(0.001);
    expect(Math.abs(at[1] - 10 * BAR)).toBeLessThan(0.001);
  });

  it("spreads a mono take over both channels of a stereo song", () => {
    const out = songAudio([kept({ firstBar: 3, chans: 2 }), kept({ firstBar: 11 })], opts);
    expect(out.chans).toHaveLength(2);
    const at = Math.round(10 * BAR * 48000);
    expect(out.chans[1].subarray(at, at + 100)).toEqual(out.chans[0].subarray(at, at + 100));
    expect(Math.max(...out.chans[1].subarray(at, at + 2000).map(Math.abs))).toBeGreaterThan(0.5);
  });
});

describe("resample", () => {
  it("is the identity at the same rate", () => {
    const c = [new Float32Array([0.1, 0.2, 0.3])];
    expect(resample(c, 48000, 48000)).toBe(c);
  });

  it("interpolates linearly", () => {
    const [out] = resample([new Float32Array([0, 1, 0, -1])], 1000, 2000);
    expect(out).toHaveLength(8);
    expect(Array.from(out.subarray(0, 7))).toEqual([0, 0.5, 1, 0.5, 0, -0.5, -1]);
  });
});

describe("file names", () => {
  it("names a section by the bar to drop it at", () => {
    expect(sectionFileName("Mukti", { name: "Verse 1", firstBar: 11 })).toBe("Mukti_Verse 1_drop-at-bar-11.wav");
  });

  it("replaces characters a file name cannot hold", () => {
    expect(sectionFileName("Mukti", { name: "Instrumental / Solo", firstBar: 27 }))
      .toBe("Mukti_Instrumental - Solo_drop-at-bar-27.wav");
    expect(sectionFileName("A:B", { name: "x.y", firstBar: 1 })).toBe("A-B_x-y_drop-at-bar-1.wav");
  });

  it("names the whole song from bar 1", () => {
    expect(songFileName("Mukti")).toBe("Mukti_drums_drop-at-bar-1.wav");
  });
});

describe("WAV output", () => {
  it("writes a 24-bit file with the take's rate and length", () => {
    const { rate, chans } = sectionAudio(kept({ chans: 2 }));
    const bytes = wavBytes(chans, rate), v = new DataView(bytes.buffer);
    const n = Math.round(6.4 * 48000);
    expect(bytes.length).toBe(44 + n * 2 * 3);
    expect(v.getUint16(22, true)).toBe(2);
    expect(v.getUint32(24, true)).toBe(48000);
    expect(v.getUint16(34, true)).toBe(24);
    expect(v.getUint32(40, true)).toBe(n * 2 * 3);
  });
});
