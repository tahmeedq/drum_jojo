import { describe, it, expect } from "vitest";
import { parseNotes, matchSections } from "../../src/engine/rec/notes.js";

const BLOCK = `[CHORUS]
Keep the ride open, don't crash on every bar.

[INSTRUMENTAL / SOLO]

  Half time under the solo.

Back to full time on the last four.

[BRIDGE]
Toms only.
[OUTRO]
Same as chorus but heavier!
`;

describe("parseNotes", () => {
  it("splits a pasted block at its bracket headings, word for word", () => {
    expect(parseNotes(BLOCK)).toEqual([
      { heading: "CHORUS", body: "Keep the ride open, don't crash on every bar." },
      { heading: "INSTRUMENTAL / SOLO", body: "  Half time under the solo.\n\nBack to full time on the last four." },
      { heading: "BRIDGE", body: "Toms only." },
      { heading: "OUTRO", body: "Same as chorus but heavier!" },
    ]);
  });

  it("keeps text before the first heading under an empty heading", () => {
    expect(parseNotes("From the band:\nall soft\n\n[VERSE]\nRim clicks")).toEqual([
      { heading: "", body: "From the band:\nall soft" },
      { heading: "VERSE", body: "Rim clicks" },
    ]);
  });

  it("does not take brackets inside a line for a heading", () => {
    expect(parseNotes("[INTRO]\nPlay the fill [like the demo] twice")).toEqual([
      { heading: "INTRO", body: "Play the fill [like the demo] twice" },
    ]);
  });

  it("returns nothing for empty text", () => {
    expect(parseNotes("")).toEqual([]);
    expect(parseNotes("  \n\n ")).toEqual([]);
  });
});

describe("matchSections", () => {
  it("matches any part of a heading split by a slash", () => {
    expect(matchSections("INSTRUMENTAL / SOLO", ["Violin solo", "Verse 1"])).toEqual(["Violin solo"]);
    expect(matchSections("Instrumental / Solo", ["Instrumental", "Guitar solo", "Outro"]))
      .toEqual(["Instrumental", "Guitar solo"]);
  });

  it("leaves out a pre-chorus unless the heading says pre", () => {
    expect(matchSections("CHORUS", ["Pre-chorus", "Final chorus", "Lift"])).toEqual(["Final chorus"]);
    expect(matchSections("CHORUS", ["Prechorus", "Pre chorus", "Chorus 1"])).toEqual(["Chorus 1"]);
    expect(matchSections("PRE-CHORUS", ["Pre-chorus", "Final chorus"])).toEqual(["Pre-chorus"]);
  });

  it("matches every section with the word, ignoring case", () => {
    expect(matchSections("VERSE", ["Verse 1", "Verse 2"])).toEqual(["Verse 1", "Verse 2"]);
  });

  it("returns nothing when no name matches", () => {
    expect(matchSections("BRIDGE", ["Intro", "Verse 1"])).toEqual([]);
    expect(matchSections("", ["Intro"])).toEqual([]);
  });
});
