import { describe, it, expect } from "vitest";
import { zeroFrom } from "../../src/engine/midi/midi.js";

describe("zeroFrom", () => {
  const late = Array.from({ length: 20 }, (_, i) => 30 + (i % 5) - 2);
  it("moves the setting by the middle miss", () => expect(zeroFrom(late, 0)).toBe(30));
  it("adds to the setting already there", () => expect(zeroFrom(late, 10)).toBe(40));
  it("ignores a few wild hits", () => expect(zeroFrom([...late, 170, 160, -150], 0)).toBe(30));
  it("leaves it alone on too few hits", () => expect(zeroFrom(late.slice(0, 10), 0)).toBe(0));
  it("leaves it alone when already centred", () => expect(zeroFrom(late.map((d) => d - 30), 12)).toBe(12));
  it("stays inside the slider's range", () => expect(zeroFrom(late.map((d) => d + 200), 0)).toBe(120));
});
