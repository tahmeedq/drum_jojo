import { describe, it, expect } from "vitest";
import { backingOffsetSec, isJump, startPoint, listenPoint } from "../../src/engine/audio/backing.js";

describe("backing offset", () => {
  it("is the song beat in seconds at the song's own tempo", () => {
    expect(backingOffsetSec(8, 75, 0)).toBe(6.4);
  });
  it("adds the per-song offset", () => {
    expect(backingOffsetSec(8, 75, -50)).toBeCloseTo(6.35, 9);
  });
});

describe("jump detection", () => {
  const step = (beat, stepBeats) => ({ beat, stepBeats });

  it("is false for consecutive 16th steps", () => {
    expect(isJump(step(3.75, 0.25), step(4, 0.25))).toBe(false);
  });
  it("is false for consecutive steps in a 32nd-note bar", () => {
    expect(isJump(step(4.875, 0.125), step(5, 0.125))).toBe(false);
    expect(isJump(step(5, 0.125), step(5.125, 0.125))).toBe(false);
  });
  it("is false across a change from 16ths to 32nds", () => {
    expect(isJump(step(7.75, 0.25), step(8, 0.125))).toBe(false);
  });
  it("is false for consecutive triplet steps", () => {
    // The scheduler computes each beat as barBeat + step * (1/3), so rounding differs per step.
    for (let i = 1; i < 12; i++) {
      expect(isJump(step(4 + (i - 1) * (1 / 3), 1 / 3), step(4 + i * (1 / 3), 1 / 3))).toBe(false);
    }
  });
  it("is true when a song loop wraps back", () => {
    expect(isJump(step(31.75, 0.25), step(8, 0.25))).toBe(true);
  });
  it("is true when the song wraps to bar 1", () => {
    expect(isJump(step(63.75, 0.25), step(0, 0.25))).toBe(true);
  });
});

describe("backing start point", () => {
  it("starts a swung odd step on the straight grid, not the swung note time", () => {
    // 75 bpm, 16ths: step 1 of bar 1 is beat 0.25; swing delays its notes by 40 ms.
    const g = { time: 1.04, gridTime: 1, beat: 0.25, stepBeats: 0.25 };
    const p = startPoint(g, 75, 0);
    expect(p.when).toBe(1);
    expect(p.offset).toBeCloseTo(0.2, 9);
  });
  it("applies the per-song offset", () => {
    expect(startPoint({ time: 2, gridTime: 2, beat: 8, stepBeats: 0.25 }, 75, -50).offset).toBeCloseTo(6.35, 9);
  });
});

describe("listen-back start", () => {
  it("plays the song from a bar's beat at the given time", () => {
    expect(listenPoint(10, 8, 75, 0)).toEqual({ when: 10, offset: 6.4 });
    expect(listenPoint(10, 8, 75, 20).offset).toBeCloseTo(6.42, 9);
  });
  it("waits for a file that starts after bar 1", () => {
    const p = listenPoint(10, 0, 75, -50);
    expect(p.offset).toBe(0);
    expect(p.when).toBeCloseTo(10.05, 9);
  });
});
