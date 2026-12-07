import { describe, it, expect } from "vitest";
import { burst, makeTake, attackAt } from "./synth.js";

describe("synthetic takes", () => {
  it("places a late hit at its played time", () => {
    const { audio, hits } = makeTake({ hits: [{ beat: 1, missMs: 30, seed: 1 }] });
    const ch = audio.chans[0];
    expect(audio.rate).toBe(48000);
    expect(ch.findIndex((v) => v !== 0)).toBe(Math.round((0.8 + 0.030) * 48000));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ note: 38, vel: 100 });
    expect(hits[0].t).toBeCloseTo(0.83, 9);
    expect(hits[0].beat).toBeCloseTo(1 + 0.030 / 0.8, 9);
  });

  it("is deterministic for a seed and differs across seeds", () => {
    expect(burst(48000, 0.2, 7)).toEqual(burst(48000, 0.2, 7));
    expect(burst(48000, 0.2, 7)).not.toEqual(burst(48000, 0.2, 8));
  });

  it("peaks at 0.8", () => {
    const b = burst(48000, 0.2, 3);
    const peak = b.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    expect(peak).toBeCloseTo(0.8, 3);
  });

  it("fills every channel and slices an attack", () => {
    const { audio } = makeTake({ chans: 2, hits: [{ beat: 0, seed: 2 }] });
    expect(audio.chans).toHaveLength(2);
    expect(audio.chans[1]).toEqual(audio.chans[0]);
    const a = attackAt(audio.chans[0], 48000, 0);
    expect(a).toHaveLength(960);
    a[0] = 99;
    expect(audio.chans[0][0]).not.toBe(99);
  });
});
