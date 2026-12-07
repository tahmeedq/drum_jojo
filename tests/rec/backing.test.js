import { describe, it, expect } from "vitest";
import { backingOffsetSec, isJump } from "../../src/engine/audio/backing.js";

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
