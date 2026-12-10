import { describe, it, expect, vi } from "vitest";
vi.mock("../src/engine/audio/engine.js", () => ({ Audio: { ctx: null } }));
vi.mock("../src/engine/state.js", () => ({ emit: () => {} }));
const { messagesFor } = await import("../src/engine/midi/out.js");

const notes = (m) => m.filter((x) => x.data[0] === 0x99).map((x) => x.data[1]);
const pedal = (m) => m.find((x) => x.data[0] === 0xb9);

describe("kit out messages", () => {
  it("plays drums on channel 10 with louder accents and softer ghosts", () => {
    expect(notes(messagesFor("kick", 0.8))).toEqual([36]);
    expect(notes(messagesFor("snare", 0.8))).toEqual([38]);
    expect(notes(messagesFor("floor", 0.8))).toEqual([43]);
    const v = (vel) => messagesFor("snare", vel)[0].data[2];
    expect(v(0.3)).toBeLessThan(v(0.8));
    expect(v(0.8)).toBeLessThan(v(1.05));
  });
  it("sets the hi-hat pedal before every hat note, tighter for ghosts", () => {
    const normal = messagesFor("hat", 0.8), ghost = messagesFor("hat", 0.3);
    expect(normal[0].data[0]).toBe(0xb9);
    expect(normal[0].early).toBeGreaterThan(normal[1].early);
    expect(pedal(ghost).data[2]).toBeGreaterThan(pedal(normal).data[2]);
    expect(notes(normal)).toEqual(notes(ghost));
  });
  it("plays the open hat on the edge with the pedal up", () => {
    const m = messagesFor("openhat", 0.8);
    expect(notes(m)).toEqual([26]);
    expect(pedal(m).data[2]).toBeLessThan(40);
  });
  it("plays the ride bell on an accent, the bow otherwise", () => {
    expect(notes(messagesFor("ride", 1.05))).toEqual([53]);
    expect(notes(messagesFor("ride", 0.8))).toEqual([51]);
  });
  it("has nothing for a voice the module does not play", () => {
    expect(messagesFor("cowbell", 0.8)).toBeNull();
  });
});
