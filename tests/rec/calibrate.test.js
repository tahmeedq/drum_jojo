import { describe, it, expect } from "vitest";
import { missOf, settingFor } from "../../src/engine/midi/calibrate.js";

describe("timing check", () => {
  it("matches a hit to its click and says how late it was", () => {
    const { k, ms } = missOf(10 + 5 * 0.75 + 0.02, 10, 0.75);
    expect(k).toBe(5);
    expect(ms).toBeCloseTo(20, 6);
  });
  it("reads an early hit as negative", () => expect(missOf(10 + 0.75 - 0.03, 10, 0.75).ms).toBeCloseTo(-30, 6));
  it("sets the delay to the middle hit, so one wild hit does not move it", () =>
    expect(settingFor([18, 22, 20, 21, 19, 140, 20, 23])).toBe(21));
  it("keeps the delay inside the slider's range", () => expect(settingFor([300, 300, 300])).toBe(120));
});
