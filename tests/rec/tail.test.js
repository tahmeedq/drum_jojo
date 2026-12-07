import { describe, it, expect } from "vitest";
import { tailEnd } from "../../src/engine/midi/recorder.js";

describe("tailEnd", () => {
  it("rings out one bar after a stop", () => expect(tailEnd(10, 3.2, null)).toBeCloseTo(13.2, 9));
  it("ends 5 ms before the next pass's first hit", () => expect(tailEnd(10, 3.2, 11)).toBeCloseTo(10.995, 9));
  it("never ends before the take", () => expect(tailEnd(10, 3.2, 10.001)).toBe(10));
  it("is at most one bar", () => expect(tailEnd(10, 3.2, 20)).toBeCloseTo(13.2, 9));
});
