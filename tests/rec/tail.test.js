import { describe, it, expect } from "vitest";
import { tailEnd, takeSpans } from "../../src/engine/midi/recorder.js";

describe("tailEnd", () => {
  it("rings out one bar after a stop", () => expect(tailEnd(10, 3.2, null)).toBeCloseTo(13.2, 9));
  it("ends 5 ms before the next pass's first hit", () => expect(tailEnd(10, 3.2, 11)).toBeCloseTo(10.995, 9));
  it("never ends before the take", () => expect(tailEnd(10, 3.2, 10.001)).toBe(10));
  it("is at most one bar", () => expect(tailEnd(10, 3.2, 20)).toBeCloseTo(13.2, 9));
});

// The coach panel's listen-back and WAV span (nCoach) must stay sample for
// sample what it was before takes got tails: the old formula, guarded.
describe("takeSpans", () => {
  const rnd = ((seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646)(12345);
  const old = (a, b, lag, rate) => Math.max(0, Math.round((b + lag - (a + lag)) * rate));
  it("matches the old sizing over random takes", () => {
    for (let k = 0; k < 400; k++) {
      const rate = [44100, 48000, 96000][k % 3], startTime = 1 + rnd() * 500, lag = rnd() * 0.2;
      const endTime = startTime + 0.5 + rnd() * 30, bar = 1 + rnd() * 3, stopped = rnd() < 0.5;
      const next = rnd() < 0.5 ? null : endTime + rnd() * 2;
      const audioEnd = tailEnd(endTime, bar, next), coachEnd = endTime + (stopped ? 1 : 0);
      const cut = next !== null && next - 0.005 < endTime + bar;
      const s = takeSpans({ startTime, endTime, coachEnd, audioEnd, lag, rate, cut });
      expect(s.nCoach).toBe(old(startTime, coachEnd, lag, rate));
      expect(s.nTail).toBe(old(startTime, audioEnd, lag, rate));
      expect(s.tailFrom).toBe(old(startTime, endTime, lag, rate));
      expect(s.n(endTime)).toBe(s.tailFrom);
      expect(s.fade).toBe(cut ? Math.min(s.nTail - s.tailFrom, Math.round(0.02 * rate)) : 0);
    }
  });
});
