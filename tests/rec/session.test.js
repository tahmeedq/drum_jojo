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
import { getKept, deleteKept, putKept, listKept } from "../../src/engine/rec/db.js";
import { on } from "../../src/engine/state.js";
import { Audio } from "../../src/engine/audio/engine.js";
import {
  Session, toKept, canKeep, covers, touches, overlapping, leadStart, analyzeTake, exportSection, exportSong,
  fixLeave, relabel, listenFrom, sectionIn, copyKeptTo, splitAround, barsSection,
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
  it("refuses a take whose kit sound stopped while MIDI hits kept coming", () => {
    const t = takeAt(4, quarters(4));
    expect(canKeep(t, verse, song)).toEqual({ ok: true });
    const cut = Math.round(4 * SPB * RATE); // silence from the section's first bar line on
    t.audio = { ...t.audio, chans: t.audio.chans.map((c) => { const x = c.slice(); x.fill(0, cut); return x; }) };
    expect(canKeep(t, verse, song)).toEqual({ ok: false, reason: "The kit sound stopped during this take" });
    // No MIDI hits in the section: a quiet pass is not a cut.
    expect(canKeep({ ...t, hits: t.hits.filter((h) => h.beat < 8) }, verse, song)).toEqual({ ok: true });
  });
});

describe("touches", () => {
  it("takes a take stopped inside the section, not one stopped in its lead-in or begun after it", () => {
    expect(touches(takeAt(4, [], { endBeat: 12 }), verse, song)).toBe(true);
    expect(touches(takeAt(4, []), verse, song)).toBe(true);
    expect(touches(takeAt(4, [], { endBeat: 8 }), verse, song)).toBe(false);
    expect(touches(takeAt(9, []), verse, song)).toBe(false);
    // A Verse take's lead-in sits in the Intro: it is not an Intro take.
    expect(touches(takeAt(4, []), sectionsOf(song)[0], song)).toBe(false);
  });
});

describe("overlapping", () => {
  const k = (firstBar, lastBar) => ({ key: `Test|${firstBar}|${lastBar}`, sec: { name: "x", firstBar, lastBar } });
  it("finds the kept takes that share a bar with the section", () => {
    const list = [k(1, 2), k(3, 4), k(4, 6), k(7, 8)];
    expect(overlapping(list, verse).map((x) => x.key)).toEqual(["Test|3|4", "Test|4|6"]);
    expect(overlapping(list, { firstBar: 9, lastBar: 9 })).toEqual([]);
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

  it("measures off the critical path: nothing until warmed, then the same result", async () => {
    const t = takeAt(4, quarters(4, -8)), o = { fixed: true, leave: [] };
    expect(Session.analysisReady(t, verse, o)).toBeNull();
    const done = new Promise((r) => { const off = on("recAnalysis", (d) => { if (d.take === t) { off(); r(); } }); });
    Session.warm([{ take: t, sec: verse, opts: o }]);
    expect(Session.analysisReady(t, verse, o)).toBeNull(); // not inside the call
    await done;
    const a = Session.analysisReady(t, verse, o);
    expect(a.hits[4]).toMatchObject({ status: "fix", pin: true });
    expect(Session.analysis(t, verse, o)).toBe(a);
  });

  it("waits for the audio", () => {
    expect(Session.analysis({ ...takeAt(4, quarters(4)), audio: "pending" }, verse)).toBeNull();
  });

  it("plays listen-back dry, past the glue compressor, from the same fix as the labels", () => {
    const t = takeAt(4, quarters(4, -8));
    const conn = [], copied = [], fakeSrc = { connect: (n) => conn.push(n), start() {}, stop() {} };
    const saved = { ctx: Audio.ctx, listenGain: Audio.listenGain };
    Audio.ctx = {
      currentTime: 0, resume() {},
      createBuffer: (n, len) => ({ duration: len / RATE, copyToChannel: (c) => copied.push(c) }),
      createBufferSource: () => fakeSrc,
    };
    Audio.listenGain = { name: "listen" };
    Object.assign(S, { mode: "song", playing: false, click: false });
    try {
      Session.listen(t, verse, { fixed: true, leave: [] });
      Session.stopListen();
    } finally {
      Object.assign(Audio, saved);
    }
    expect(conn).toEqual([{ name: "listen" }]);
    expect(copied[0]).toBe(Session.run(t, verse, { fixed: true, leave: [] }).chans[0]);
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

  it("lists the takes of a section, a take stopped part way through included", () => {
    const whole = takeAt(4, []), short = takeAt(4, [], { endBeat: 12 }), other = { ...takeAt(4, []), name: "Other" };
    const leadOnly = takeAt(4, [], { endBeat: 7 });
    takes.push(whole, short, other, leadOnly);
    expect(Session.takesFor(verse)).toEqual([whole, short]);
  });

  it("counts the takes of the open song that are not kept", async () => {
    const a = takeAt(4, quarters(4)), b = takeAt(4, quarters(4)), other = { ...takeAt(4, []), name: "Other" };
    takes.push(a, b, other);
    Object.assign(S, { mode: "song" });
    expect(Session.unkeptCount()).toBe(2);
    await Session.keep(a, verse, {});
    expect(Session.unkeptCount()).toBe(1);
  });

  it("replaces the kept takes whose bars it shares, and only the ones the owner was asked about", async () => {
    const wide = rangeSection(song, 2, 3); // bars 3-5
    await putKept(sectionKey(song.name, wide), { ...toKept(takeAt(4, quarters(4), { endBeat: 20 }), wide, song), savedAt: 1 });
    await expect(Session.keep(takeAt(4, quarters(4)), verse, {}))
      .rejects.toThrow("Another take was kept for these bars meanwhile. Press Keep again.");
    expect((await listKept(song.name)).map((k) => k.key)).toEqual([sectionKey(song.name, wide)]);
    const seen = [];
    const off = on("keptChanged", (d) => seen.push(d.songName));
    await Session.keep(takeAt(4, quarters(4)), verse, { replacing: [sectionKey(song.name, wide)] });
    off();
    // the wide take's bar outside the verse stays as its own kept take
    expect((await listKept(song.name)).map((k) => k.key).sort()).toEqual([sectionKey(song.name, verse), `${song.name}|5|5`].sort());
    expect(seen).toEqual([song.name]);
  });

  it("removes a kept take", async () => {
    const kept = await Session.keep(takeAt(4, quarters(4)), verse, {});
    const seen = [];
    const off = on("keptChanged", (d) => seen.push(d.songName));
    await Session.removeKept(kept);
    off();
    expect(await getKept(kept.key)).toBeNull();
    expect(seen).toEqual([song.name]);
  });

  it("refuses the whole song when two kept takes share bars", async () => {
    const a = toKept(takeAt(4, quarters(4)), verse, song);
    const wide = rangeSection(song, 2, 3);
    const b = toKept(takeAt(4, quarters(4), { endBeat: 20 }), wide, song);
    expect(() => exportSong([a, b], song)).toThrow("Two kept takes cover the same bars: Verse (bars 3-4) and bars 3-5");
  });

  it("keeps a hit on the section's last 16th in the section file", async () => {
    const t = takeAt(4, [...quarters(4), { beat: 15.75, seed: 90 }]);
    await Session.keep(t, verse, {});
    const kept = await getKept(sectionKey(song.name, verse));
    expect(kept.hits.map((h) => h.beat)).toContain(t.hits.at(-1).beat);
    const out = exportSection(kept, song).chans[0], at = Math.round(7.75 * SPB * RATE);
    expect(out.length).toBe(Math.round(8 * SPB * RATE));
    expect(firstSound(out.subarray(at - 4800)) - 4800).toBeGreaterThan(-48); // on its 16th, within 1 ms
    expect(Math.max(...out.subarray(at, at + 480).map(Math.abs))).toBeGreaterThan(0.5);
  });

  it("starts the file on a flam's grace, not inside its decay", async () => {
    // The Verse downbeat on time with a soft grace 25 ms before it.
    const t = takeAt(4, [...quarters(4), { beat: 8, missMs: -25, seed: 91 }]);
    t.hits.at(-1).vel = 50;
    await Session.keep(t, verse, {});
    const out = exportSection(await getKept(sectionKey(song.name, verse)), song).chans[0];
    expect(Math.abs(firstSound(out) / RATE - 0.002)).toBeLessThan(0.0005);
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
    expect(out.chans[0].length).toBe(Math.round(6 * 4 * SPB * RATE)); // 5 bars and the last one's ring-out
    expect(Math.abs(firstSound(out.chans[0]) / RATE - 8 * SPB - 0.002)).toBeLessThan(0.0005);
  });
});

describe("copyKeptTo", () => {
  const song4 = { name: "C", bpm: 75, parts: Array.from({ length: 6 }, (_, i) => ({ label: `P · ${i + 1}`, bars: 1, pattern: { sub: 4, beats: 4, tracks: { hat: "x".repeat(16) } } })) };
  const kept = (firstBar, leadBeats) => ({
    key: `C|${firstBar}|${firstBar}`, songName: "C", sec: { name: "x", start: firstBar - 1, end: firstBar - 1, firstBar, lastBar: firstBar, bars: 1 },
    bpm: 75, beats: 4, rate: 1000, chans: [Float32Array.from({ length: Math.round((leadBeats + 8) * 800) }, (_, i) => i)],
    startBeat: (firstBar - 1) * 4 - leadBeats, leadBeats,
    hits: [{ note: 38, vel: 90, beat: (firstBar - 1) * 4 - 1 }, { note: 38, vel: 90, beat: (firstBar - 1) * 4 }, { note: 38, vel: 90, beat: (firstBar - 1) * 4 + 2 }],
    leave: [2], fixed: true, tolMs: 25,
  });

  it("moves a kept take by whole bars with the same sound", () => {
    const k = kept(1, 0), c = copyKeptTo({ ...k, hits: k.hits.slice(1), leave: [1] }, song4, 3);
    expect(c.sec).toMatchObject({ firstBar: 3, lastBar: 3, start: 2, end: 2 });
    expect(c.key).toBe("C|3|3");
    expect(c.startBeat).toBe(8);
    expect(c.hits.map((h) => h.beat)).toEqual([8, 10]);
    expect(c.chans[0]).toBe(k.chans[0]);
    expect(c.leave).toEqual([1]);
  });

  it("cuts a lead-in that would start before bar 1", () => {
    const k = kept(3, 4), c = copyKeptTo(k, song4, 1);
    expect(c.startBeat).toBe(0);
    expect(c.leadBeats).toBe(0);
    expect(c.chans[0][0]).toBe(3200);
    expect(c.hits.map((h) => h.beat)).toEqual([0, 2]);
    expect(c.leave).toEqual([1]);
  });

  it("refuses bars the song does not have", () => {
    expect(() => copyKeptTo(kept(1, 0), song4, 7)).toThrow("not in this song");
    expect(() => copyKeptTo(kept(1, 0), song4, 0)).toThrow("not in this song");
  });
});

describe("splitAround", () => {
  const song8 = { name: "C", bpm: 75, parts: Array.from({ length: 8 }, (_, i) => ({ label: `P · ${i + 1}`, bars: 1, pattern: { sub: 4, beats: 4, tracks: { hat: "x".repeat(16) } } })) };
  const RATE = 1000, SPB = 0.8;
  // bars 2-6 kept with one bar of lead-in and one of ring-out; a hit on every beat
  const beats = Array.from({ length: 24 }, (_, i) => i);
  const kept = {
    key: "C|2|6", songName: "C", sec: barsSection(song8, 2, 6), bpm: 75, beats: 4, rate: RATE,
    chans: [Float32Array.from({ length: Math.round(28 * SPB * RATE) }, () => 0.5)],
    startBeat: 0, leadBeats: 4, hits: beats.map((b) => ({ note: 38, vel: 90, beat: b })),
    leave: [9, 18], fixed: false, tolMs: 30, savedAt: 7,
  };

  it("leaves the bars before and after as their own kept takes", () => {
    const [left, right] = splitAround(kept, barsSection(song8, 4, 4), song8);
    expect([left.key, right.key]).toEqual(["C|2|3", "C|5|6"]);
    expect(left.sec).toMatchObject({ firstBar: 2, lastBar: 3 });
    expect([left.startBeat, left.leadBeats]).toEqual([0, 4]);
    expect(left.hits.map((h) => h.beat)).toEqual(beats.filter((b) => b < 12));
    expect(left.leave).toEqual([9]);
    // no ring-out past the line: the old take's next hit sits right on it
    expect(left.chans[0].length).toBe(Math.round(12 * SPB * RATE));
    expect([right.startBeat, right.leadBeats]).toEqual([8, 8]);
    expect(right.hits[0].beat).toBe(8);
    expect(right.leave).toEqual([1, 10]);
    expect(right.chans[0].length).toBe(kept.chans[0].length - Math.round(8 * SPB * RATE));
    expect([left.fixed, left.tolMs, left.savedAt]).toEqual([false, 30, 7]);
  });

  it("gives one piece when the new take sits at an end, none when it covers everything", () => {
    expect(splitAround(kept, barsSection(song8, 5, 7), song8).map((k) => k.key)).toEqual(["C|2|4"]);
    expect(splitAround(kept, barsSection(song8, 1, 8), song8)).toEqual([]);
  });
});
