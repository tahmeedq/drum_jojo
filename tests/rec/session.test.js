import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { makeTake } from "../helpers/synth.js";
import { S } from "../../src/engine/state.js";
import { store } from "../../src/engine/core/store.js";
import { takes } from "../../src/engine/midi/recorder.js";
import { sectionsOf, sectionKey, rangeSection } from "../../src/engine/rec/sections.js";
import { sectionAudio } from "../../src/engine/rec/exporter.js";
import { analyze } from "../../src/engine/rec/timing.js";
import { fixTake } from "../../src/engine/rec/fix.js";
import { getKept, deleteKept } from "../../src/engine/rec/db.js";
import {
  Session, toKept, canKeep, covers, leadStart, analyzeTake, exportSection, exportSong,
  fixLeave, relabel, listenFrom, sectionIn,
} from "../../src/engine/rec/session.js";

const BPM = 75, RATE = 48000, SPB = 60 / BPM;
const part = (label, bars = 1) => ({ label, bars, pattern: { sub: 4, beats: 4, tracks: { snare: "x".repeat(16) } } });
// Bars 1-2 lead parts, the Verse is bars 3-4, the Outro bar 5.
const song = { name: "Test", bpm: BPM, parts: [part("Intro · a"), part("Intro · b"), part("Verse", 2), part("Outro")] };
const verse = sectionsOf(song)[1];

// A take whose audio sample 0 is song beat `startBeat`; hit beats are song
// beats. Its audio runs to `endBeat` plus a 0.4 s ring-out.
function takeAt(startBeat, hits, { endBeat = 16, bars = Math.ceil((endBeat - startBeat) / 4), bpm = BPM } = {}) {
  const t = makeTake({ rate: RATE, bpm, bars, hits: hits.map((h, i) => ({ seed: i + 1, ...h, beat: h.beat - startBeat })) });
  t.hits.forEach((h) => (h.beat += startBeat));
  return { ...t, startBeat, endBeat, bpm, songBpm: BPM, beats: 4, name: song.name, n: 1 };
}
// Quarter notes from `from` to the Verse's end, the Verse downbeat `missMs` off.
const quarters = (from, missMs = 0) =>
  Array.from({ length: 16 - from }, (_, k) => ({ beat: from + k, ...(from + k === 8 && { missMs }) }));
const firstSound = (chan) => chan.findIndex((v) => v !== 0);

describe("leadStart", () => {
  it("starts the loop the lead-in's bars before the section", () => {
    expect(leadStart(song, verse, 1)).toBe(1);
    expect(leadStart(song, verse, 2)).toBe(0);
  });
  it("never starts before bar 1", () => {
    expect(leadStart(song, sectionsOf(song)[0], 2)).toBe(0);
  });
  it("starts at the first bar of a part the lead-in falls inside", () => {
    const long = { ...song, parts: [part("Intro", 4), part("Verse", 2)] };
    expect(leadStart(long, sectionsOf(long)[1], 1)).toBe(0);
  });
});

describe("covers and canKeep", () => {
  it("covers a section from a lead-in start to past its end", () => {
    expect(covers(takeAt(4, []), verse, song)).toBe(true);
    expect(covers(takeAt(4, [], { endBeat: 15.9 }), verse, song)).toBe(true); // within half a 16th
    expect(covers(takeAt(8.2, []), verse, song)).toBe(false);
  });

  it("refuses a take stopped before the section ended", () => {
    expect(canKeep(takeAt(4, [], { endBeat: 14 }), verse, song)).toEqual({ ok: false, reason: "Stopped before the section ended" });
  });
  it("refuses a take at a practice tempo", () => {
    expect(canKeep(takeAt(4, [], { bpm: 70 }), verse, song)).toEqual({ ok: false, reason: "Recorded at a practice tempo" });
  });
  it("refuses a take whose audio is still coming in", () => {
    expect(canKeep({ ...takeAt(4, []), audio: "pending" }, verse, song)).toEqual({ ok: false, reason: "Still saving the audio" });
  });
  it("refuses a take that tempo matched when recorded but the song has since changed", () => {
    expect(canKeep(takeAt(4, []), verse, { ...song, bpm: 80 })).toEqual({ ok: false, reason: "The song's tempo changed since this take" });
  });
  it("refuses a take of another song", () => {
    expect(canKeep({ ...takeAt(4, []), name: "Other" }, verse, song)).toEqual({ ok: false, reason: "This take belongs to another song" });
  });
  it("refuses a section that is not in this song", () => {
    const no = { ok: false, reason: "This section is not in this song" };
    expect(canKeep(takeAt(4, []), { ...verse, firstBar: 4 }, song)).toEqual(no);
    expect(canKeep(takeAt(4, []), { ...verse, end: 9 }, song)).toEqual(no);
    expect(canKeep(takeAt(4, []), { ...verse, lastBar: 3 }, song)).toEqual(no);
    expect(canKeep(takeAt(4, []), null, song)).toEqual(no);
    expect(sectionIn(song, rangeSection(song, 1, 2))).toBe(true);
    expect(sectionIn(song, verse)).toBe(true);
  });
  it("allows a whole take at the song's tempo", () => {
    expect(canKeep(takeAt(4, []), verse, song)).toEqual({ ok: true });
  });
});

describe("toKept", () => {
  it("counts the lead-in from the take's start: 1 bar is 4 beats", () => {
    const k = toKept(takeAt(4, quarters(4)), verse, song);
    expect(k.leadBeats).toBe(4);
    expect(k).toMatchObject({ key: sectionKey(song.name, verse), songName: song.name, bpm: BPM, beats: 4, rate: RATE, startBeat: 4 });
    expect(firstSound(sectionAudio(k).chans[0])).toBe(0); // the downbeat, on the bar line
  });

  it("counts a 2-bar lead-in as 8 beats", () => {
    const k = toKept(takeAt(0, quarters(0)), verse, song);
    expect(k.leadBeats).toBe(8);
    expect(firstSound(sectionAudio(k).chans[0])).toBe(0);
  });

  it("keeps the raw audio with its tail and everything needed to redo the fix", () => {
    const t = takeAt(4, quarters(4, -40));
    const k = toKept(t, verse, song, { fixed: false, leave: [3, 5], tolMs: 30 });
    expect(k.chans[0]).toEqual(t.audio.chans[0]);
    expect(k.chans[0]).not.toBe(t.audio.chans[0]);
    expect(k).toMatchObject({ fixed: false, leave: [3, 5], tolMs: 30, hits: t.hits });
  });

  it("trims a longer take to 2 bars before the section and cuts what followed it", () => {
    // Beats -4 to 15 (take hits 0-19), then the Outro played from its 2nd beat.
    const t = takeAt(-4, [...quarters(-4), { beat: 17, seed: 77 }, { beat: 18, seed: 78 }], { endBeat: 20 });
    const k = toKept(t, verse, song, { leave: [1, 13, 20] });
    expect(k.startBeat).toBe(0);
    expect(k.leadBeats).toBe(8);
    expect(k.hits.map((h) => h.beat)).toEqual(t.hits.slice(4, 20).map((h) => h.beat));
    expect(k.leave).toEqual([9]); // take hit 13 is kept hit 9; hit 1 and the Outro's hit 20 are gone
    expect(firstSound(sectionAudio(k).chans[0])).toBe(0);
    // The ring-out stops 5 ms before the Outro's first hit.
    expect(Math.abs(k.chans[0].length - (17 * SPB - 0.005) * RATE)).toBeLessThanOrEqual(1);
  });
});

describe("listenFrom", () => {
  const t = takeAt(4, [], { endBeat: 16 });
  it("starts at a bar inside the take, that far into its audio", () => {
    expect(listenFrom(t, song, 3)).toEqual({ beat: 8, takeOffset: 4 * SPB });
  });
  it("starts at the take's start for no bar or a bar before it", () => {
    expect(listenFrom(t, song, null)).toEqual({ beat: 4, takeOffset: 0 });
    expect(listenFrom(t, song, 1)).toEqual({ beat: 4, takeOffset: 0 });
  });
});

describe("analysis", () => {
  beforeEach(() => { S.song = song; store.recTolMs = 25; });

  it("shows a hit the fix cannot place as a retake, never as a fix", () => {
    // The Verse's downbeat 35 ms early, with the audio ending 10 ms after its
    // bar line: moving it would push its attack off the end.
    const t = takeAt(4, [...[4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5].map((beat) => ({ beat })), { beat: 8, missMs: -35 }]);
    t.audio.chans = t.audio.chans.map((c) => c.slice(0, Math.round((4 * SPB + 0.01) * RATE)));
    const plain = analyzeTake(t, null, song, 25);
    expect(analyze(t, song).hits[8].status).toBe("fix");
    expect(plain.hits[8]).toMatchObject({ status: "retake", why: "can't move cleanly" });
    expect(plain.summary).toMatchObject({ fix: 0, retake: 1 });
  });

  it("pins the section downbeat and caches per take and tolerance", () => {
    const t = takeAt(4, quarters(4, -8));
    const a = Session.analysis(t, verse);
    expect(a.hits[4]).toMatchObject({ status: "fix", pin: true });
    expect(Session.analysis(t, verse)).toBe(a);
    store.recTolMs = 30;
    expect(Session.analysis(t, verse)).not.toBe(a);
  });

  // Hit 4 late and hit 5 early pull toward each other: the fix cannot move
  // both, but leaving 4 as played leaves room for 5.
  const pair = () => {
    const one = { ...song, parts: [part("Snare", 2)] };
    const hits = [1, 2, 3, 3.75, { beat: 4.25, missMs: 42 }, { beat: 4.5, missMs: -38 }, 4.75, 5.5, 6, 7]
      .map((h, k) => ({ seed: k + 1, ...(typeof h === "number" ? { beat: h } : h) }));
    return { one, t: takeAt(0, hits, { endBeat: 8 }) };
  };

  it("labels follow the leave set: leaving one hit lets its neighbour move", () => {
    const { one, t } = pair();
    S.song = one;
    const all = Session.analysis(t, null);
    expect(all.hits[5]).toMatchObject({ status: "retake", why: "can't move cleanly" });
    expect(all.hits[4].status).toBe("fix");
    const left = Session.analysis(t, null, { leave: [4] });
    expect(left.hits[4]).toMatchObject({ status: "fix", left: true });
    expect(left.hits[5].status).toBe("fix");
    expect(left.summary).toMatchObject({ fix: 1, left: 1, retake: 0 });
  });

  it("labels are what fixTake does, for every leave set", () => {
    const { one, t } = pair();
    S.song = one;
    const raw = analyze(t, one);
    for (const leave of [[], [4], [5], [4, 5], [0, 5]]) {
      const a = Session.analysis(t, null, { leave });
      const out = fixTake(t.audio, raw, { leave: new Set(leave) });
      expect(a.hits.filter((h) => h.why === "can't move cleanly").map((h) => h.i)).toEqual(out.held);
      expect(new Set(a.hits.filter((h) => h.status === "fix" && !h.left).map((h) => h.group)).size).toBe(out.moved);
    }
  });

  it("caches per leave set", () => {
    const { one, t } = pair();
    S.song = one;
    const a = Session.analysis(t, null, { leave: [4] });
    expect(Session.analysis(t, null, { leave: [4] })).toBe(a);
    expect(Session.analysis(t, null)).not.toBe(a);
  });

  it("never leaves the bar-line pin, Fix on or off", () => {
    const a = analyze(takeAt(4, quarters(4, -8)), song, { pinSec: 4 * SPB });
    expect(a.hits[4].pin).toBe(true);
    expect(fixLeave(a, { fixed: true, leave: [4, 6] })).toEqual(new Set([6]));
    expect(fixLeave(a, { fixed: false, leave: [4] }).has(4)).toBe(false);
    const shown = Session.analysis(takeAt(4, quarters(4, -8)), verse, { leave: [4] });
    expect(shown.hits[4]).toMatchObject({ status: "fix", pin: true });
    expect(shown.hits[4].left).toBeUndefined();
  });

  it("keeps the pin flag on a pin the fix cannot place", () => {
    const a = relabel({ hits: [{ i: 0, group: 0, status: "fix", pin: true }], summary: {} }, [0]);
    expect(a.hits[0]).toMatchObject({ status: "retake", why: "can't move cleanly", pin: true });
  });

  it("with Fix off shows every fix but the pin as left as played", () => {
    const t = takeAt(4, quarters(4, -8));
    t.hits[6].beat += 0.04 / SPB; // beat 10, 40 ms late
    const on = Session.analysis(t, verse);
    expect(on.hits[6].status).toBe("fix");
    const off = Session.analysis(t, verse, { fixed: false });
    expect(off).not.toBe(on);
    expect(off.hits[4]).toMatchObject({ status: "fix", pin: true });
    expect(off.hits[4].left).toBeUndefined();
    expect(off.hits[6]).toMatchObject({ status: "fix", left: true });
    expect(off.summary).toMatchObject({ fix: 1, left: 1 });
    expect(Session.analysis(t, verse, { fixed: false })).toBe(off);
  });

  it("waits for the audio", () => {
    expect(Session.analysis({ ...takeAt(4, quarters(4)), audio: "pending" }, verse)).toBeNull();
  });

  it("measures a take with no kit sound and marks nothing to fix", () => {
    const t = { ...takeAt(4, quarters(4, -40)), audio: null };
    const a = Session.analysis(t, verse);
    expect(a.summary.total).toBe(12);
    expect(a.summary.fix).toBe(0);
  });
});

describe("Session", () => {
  beforeEach(() => { S.song = song; store.recTolMs = 25; takes.length = 0; });
  afterEach(async () => { await deleteKept(sectionKey(song.name, verse)); });

  it("lists the takes that cover a section", () => {
    const whole = takeAt(4, []), short = takeAt(4, [], { endBeat: 12 }), other = { ...takeAt(4, []), name: "Other" };
    takes.push(whole, short, other);
    expect(Session.takesFor(verse)).toEqual([whole]);
  });

  it("keeps a take with Fix off and still starts the file clear of the downbeat's attack", async () => {
    const t = takeAt(4, quarters(4, -8));
    await Session.keep(t, verse, { fixed: false, leave: [] });
    const kept = await getKept(sectionKey(song.name, verse));
    expect(kept.chans[0]).toEqual(t.audio.chans[0]); // stored raw
    const out = exportSection(kept, song).chans[0];
    // The attack lands 2 ms in (give or take the onset finder's fraction of a ms).
    expect(Math.abs(firstSound(out) / RATE - 0.002)).toBeLessThan(0.0005);
    // Raw, the file would open 8 ms into the attack.
    expect(firstSound(sectionAudio(kept).chans[0])).toBe(0);
  });

  it("refuses to keep a take that cannot be kept", async () => {
    await expect(Session.keep(takeAt(4, [], { bpm: 70 }), verse, {})).rejects.toThrow("Recorded at a practice tempo");
    await expect(Session.keep({ ...takeAt(4, quarters(4)), name: "Other" }, verse, {})).rejects.toThrow("This take belongs to another song");
    await expect(Session.keep(takeAt(4, quarters(4)), { ...verse, firstBar: 2 }, {})).rejects.toThrow("This section is not in this song");
    expect(await getKept(sectionKey(song.name, verse))).toBeNull();
  });

  it("refuses the whole song when a kept section is at another tempo", async () => {
    await Session.keep(takeAt(4, quarters(4)), verse, {});
    const kept = await getKept(sectionKey(song.name, verse));
    expect(() => exportSong([kept], { ...song, bpm: 80 })).toThrow("A kept section was recorded at a different tempo: Verse");
    S.song = { ...song, bpm: 80 };
    await expect(Session.sendSong()).rejects.toThrow("A kept section was recorded at a different tempo: Verse");
  });

  it("passes storage errors on and leaves the takes alone", async () => {
    const t = takeAt(4, quarters(4));
    takes.push(t);
    const before = t.audio.chans[0].slice(), idb = globalThis.indexedDB;
    delete globalThis.indexedDB;
    try {
      await expect(Session.keep(t, verse, { fixed: true, leave: [] })).rejects.toThrow("This browser can't save recordings here.");
    } finally {
      globalThis.indexedDB = idb;
    }
    expect(takes).toEqual([t]);
    expect(t.audio.chans[0]).toEqual(before);
  });

  it("puts a kept section in place in the whole song", async () => {
    await Session.keep(takeAt(4, quarters(4)), verse, { fixed: true, leave: [] });
    const out = exportSong([await getKept(sectionKey(song.name, verse))], song);
    expect(out.chans[0].length).toBe(Math.round(5 * 4 * SPB * RATE));
    expect(Math.abs(firstSound(out.chans[0]) / RATE - 8 * SPB - 0.002)).toBeLessThan(0.0005);
  });
});
