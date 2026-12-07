import { describe, it, expect } from "vitest";
import { MUKTI } from "../../src/engine/data/mukti.js";
import {
  sectionName, barOfPart, sectionsOf, rangeSection, sectionKey, beatsPerBar, stepsOfBar,
} from "../../src/engine/rec/sections.js";

const bars4 = {
  name: "Test",
  parts: [1, 2, 3, 4].map((n) => ({
    label: `Bar ${n}`, bars: 1, pattern: { sub: 4, beats: 4, tracks: { snare: "x..............." } },
  })),
};

describe("section names and bars", () => {
  it("takes the text before the dot", () => {
    expect(sectionName("Intro · 3 (bass)")).toBe("Intro");
    expect(sectionName("Count-in 1")).toBe("Count-in 1");
  });

  it("counts part 1 as bar 1 and honours multi-bar parts", () => {
    expect(barOfPart(MUKTI, 0)).toBe(1);
    expect(barOfPart(MUKTI, 2)).toBe(3);
    const song = { parts: [{ label: "A", bars: 2 }, { label: "B" }, { label: "C", bars: 4 }] };
    expect(barOfPart(song, 1)).toBe(3);
    expect(barOfPart(song, 2)).toBe(4);
  });
});

describe("sectionsOf", () => {
  const secs = sectionsOf(MUKTI);

  it("groups Mukti's parts by section name", () => {
    expect(secs).toContainEqual(expect.objectContaining({ name: "Intro", firstBar: 3, lastBar: 10, bars: 8 }));
    expect(secs).toContainEqual(expect.objectContaining({ name: "Verse 1", firstBar: 11, lastBar: 18 }));
    expect(secs[0]).toMatchObject({ name: "Count-in 1", firstBar: 1, lastBar: 1, bars: 1, start: 0, end: 0 });
    expect(secs[1]).toMatchObject({ name: "Count-in 2", firstBar: 2, lastBar: 2, bars: 1, start: 1, end: 1 });
  });

  it("tiles the song with no gap or overlap", () => {
    secs.forEach((s, i) => {
      expect(s.bars).toBe(s.lastBar - s.firstBar + 1);
      if (i) {
        expect(s.firstBar).toBe(secs[i - 1].lastBar + 1);
        expect(s.start).toBe(secs[i - 1].end + 1);
      }
    });
    expect(secs[0].start).toBe(0);
    expect(secs.at(-1).end).toBe(MUKTI.parts.length - 1);
    expect(secs.at(-1).lastBar).toBe(91);
  });

  it("gives one section per bar when labels have no dot", () => {
    expect(sectionsOf(bars4).map((s) => [s.name, s.firstBar, s.bars])).toEqual([
      ["Bar 1", 1, 1], ["Bar 2", 2, 1], ["Bar 3", 3, 1], ["Bar 4", 4, 1],
    ]);
  });
});

describe("ranges and keys", () => {
  it("names a chip range by its bars", () => {
    expect(rangeSection(bars4, 1, 2)).toEqual({ name: "bars 2-3", start: 1, end: 2, firstBar: 2, lastBar: 3, bars: 2 });
  });

  it("keys a section by song and bars", () => {
    const intro = sectionsOf(MUKTI).find((s) => s.name === "Intro");
    expect(sectionKey("Mukti", intro)).toBe("Mukti|3|10");
  });
});

describe("written notes per bar", () => {
  it("reads beats per bar from the first part", () => {
    expect(beatsPerBar(MUKTI)).toBe(4);
    expect(beatsPerBar({ parts: [{ pattern: { beats: 3 } }] })).toBe(3);
    expect(beatsPerBar({ parts: [{ ref: ["groove", "x"] }] })).toBe(4);
  });

  it("lists bar 11's 16ths with absolute beats", () => {
    const { sub, steps } = stepsOfBar(MUKTI, 11);
    expect(sub).toBe(4);
    expect(steps).toHaveLength(16);
    expect(steps[0].step).toBe(0);
    expect(steps[0].beat).toBe(40);
    expect(steps[0].voices).toEqual(expect.arrayContaining(["crash", "kick"]));
    expect(steps[1].beat).toBe(40.25);
  });

  it("returns 32 steps for a sub 8 bar", () => {
    const bar = MUKTI.parts.findIndex((p) => p.pattern.sub === 8) + 1;
    const { sub, steps } = stepsOfBar(MUKTI, bar);
    expect(sub).toBe(8);
    expect(steps).toHaveLength(32);
    expect(steps[1].beat - steps[0].beat).toBe(0.125);
  });

  it("loops a one-bar pattern across a multi-bar part", () => {
    const song = { parts: [{ label: "A", bars: 2, pattern: { sub: 4, beats: 4, tracks: { kick: "x..............." } } }] };
    const { steps } = stepsOfBar(song, 2);
    expect(steps[0]).toEqual({ step: 0, beat: 4, voices: ["kick"] });
  });

  it("gives empty 16ths for a referenced pattern", () => {
    const song = { parts: [{ label: "Intro", ref: ["groove", "Basic Rock Beat"], bars: 2 }] };
    const { sub, steps } = stepsOfBar(song, 2);
    expect(sub).toBe(4);
    expect(steps).toHaveLength(16);
    expect(steps.every((s) => s.voices.length === 0)).toBe(true);
    expect(steps[0].beat).toBe(4);
  });
});
