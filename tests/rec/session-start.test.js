import "fake-indexeddb/auto";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { makeTake } from "../helpers/synth.js";

// The transport and recorder, stubbed: start()/stop() must put back exactly
// what they changed.
vi.mock("../../src/engine/core/scheduler.js", async () => {
  const { S, emit } = await import("../../src/engine/state.js");
  return {
    play: vi.fn(() => { S.playing = true; emit("transport", { playing: true }); }),
    stop: vi.fn(() => { if (!S.playing) return; S.playing = false; emit("transport", { playing: false }); }),
    setSongLoop: vi.fn((r) => { S.songLoop = r; }),
    setSongPart: vi.fn(),
    setBpm: vi.fn((v) => { S.bpm = v; }),
  };
});
vi.mock("../../src/engine/midi/recorder.js", () => {
  let armed = false;
  return {
    takes: [],
    tailEnd: (end, bar, next) => (next === null ? end + bar : Math.max(end, Math.min(end + bar, next - 0.005))),
    Recorder: { get armed() { return armed; }, arm: vi.fn((v) => { armed = !!v; }), stopPreview: vi.fn() },
  };
});

const { S, on } = await import("../../src/engine/state.js");
const { store } = await import("../../src/engine/core/store.js");
const { Recorder, takes } = await import("../../src/engine/midi/recorder.js");
const { emit } = await import("../../src/engine/state.js");
const { listKept, deleteKept } = await import("../../src/engine/rec/db.js");
const { play, stop } = await import("../../src/engine/core/scheduler.js");
const { Session } = await import("../../src/engine/rec/session.js");
const { sectionsOf } = await import("../../src/engine/rec/sections.js");

const part = (label, bars = 1) => ({ label, bars, pattern: { sub: 4, beats: 4, tracks: { snare: "x".repeat(16) } } });
const song = { name: "Test", bpm: 75, parts: [part("Intro"), part("Verse", 2), part("Outro")] };
const [, verse, outro] = sectionsOf(song);
const before = { loop: { start: 0, end: 0 }, mute: false, armed: true };
const now = () => ({ loop: S.songLoop, mute: S.guideMute, armed: Recorder.armed });

describe("Session start and stop", () => {
  beforeEach(() => {
    Session.stop();
    Object.assign(S, { mode: "song", song, playing: false, songLoop: before.loop, guideMute: before.mute });
    Recorder.arm(before.armed);
    store.recLeadBars = 1; store.recMuteWritten = true;
    play.mockClear();
  });

  it("records the section with its lead-in, then puts everything back", () => {
    const seen = [];
    const off = on("recSession", (d) => seen.push(d.state));
    expect(Session.start(verse)).toEqual({ ok: true });
    expect(now()).toEqual({ loop: { start: 0, end: 1 }, mute: true, armed: true });
    expect(S.playing).toBe(true);
    expect(Session.recording).toBe(true);
    Session.stop();
    off();
    expect(now()).toEqual(before);
    expect(S.playing).toBe(false);
    expect(Session.recording).toBe(false);
    expect(seen).toEqual(["recording", "idle"]);
  });

  it("puts back the state from before the first start when started twice", () => {
    Session.start(verse);
    Session.start(outro);
    expect(S.songLoop).toEqual({ start: 1, end: 2 });
    Session.stop();
    expect(now()).toEqual(before);
  });

  it("puts everything back when the transport is stopped elsewhere", () => {
    Session.start(verse);
    stop();
    expect(now()).toEqual(before);
    expect(Session.recording).toBe(false);
  });

  it("changes nothing when stopped without a start", () => {
    S.playing = true; // something else is playing
    Session.stop();
    expect(now()).toEqual(before);
    expect(S.playing).toBe(true);
    S.playing = false;
  });

  it("refuses outside song mode and leaves the loop alone", () => {
    S.mode = "pattern";
    expect(Session.start(verse)).toEqual({ ok: false, reason: "Open a song first" });
    expect(now()).toEqual(before);
    expect(play).not.toHaveBeenCalled();
  });

  it("refuses a section that is not in the open song", () => {
    expect(Session.start({ ...verse, firstBar: 5 })).toEqual({ ok: false, reason: "This section is not in this song" });
    expect(now()).toEqual(before);
  });

  it("measures no take while recording, and does once stopped", async () => {
    const { makeTake } = await import("../helpers/synth.js");
    const t = { ...makeTake({ bpm: 75, bars: 4, hits: [0, 4, 5, 6, 7, 8].map((beat, k) => ({ beat, seed: k + 1 })) }), startBeat: 0, endBeat: 16, bpm: 75, name: "Test" };
    const job = [{ take: t, sec: verse, opts: { fixed: true, leave: [] } }];
    const seen = [];
    const off = on("recAnalysis", (d) => seen.push(d.take));
    Session.start(verse);
    Session.warm(job);
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toEqual([]);
    expect(Session.analysisReady(t, verse, job[0].opts)).toBeNull();
    Session.stop();
    Session.warm(job);
    await new Promise((r) => setTimeout(r, 30));
    off();
    expect(seen).toEqual([t]);
    expect(Session.analysisReady(t, verse, job[0].opts)).not.toBeNull();
  });

  it("clears the section when another song is opened", () => {
    Session.start(verse);
    Session.stop();
    expect(Session.section).toBe(verse);
    const seen = [];
    const off = on("recSession", (d) => seen.push(d));
    S.song = { ...song, name: "Other" };
    Session.takesFor(verse);
    off();
    expect(Session.section).toBeNull();
    expect(seen).toEqual([{ section: null, state: "idle" }]);
  });
});

describe("Redo one bar in place", () => {
  // The Outro is bar 4; its take starts with bar 3 as the count.
  const pass = (seed) => {
    const hits = [8, 9, 10, 11, 12, 13, 14, 15].map((b, i) => ({ beat: b - 8, seed: seed + i }));
    const t = makeTake({ rate: 48000, bpm: 75, bars: 2, hits });
    t.hits.forEach((h) => (h.beat += 8));
    return { ...t, startBeat: 8, endBeat: 16, bpm: 75, songBpm: 75, beats: 4, name: song.name, n: 1 };
  };
  const redone = () => new Promise((res) => { const off = on("recRedo", (d) => { if (d.state !== "recording") { off(); res(d); } }); });
  const keys = async () => (await listKept(song.name)).map((k) => k.key);

  beforeEach(async () => {
    Session.stop();
    Object.assign(S, { mode: "song", song, playing: false, songLoop: null, guideMute: false });
    takes.length = 0;
    for (const k of await listKept(song.name)) await deleteKept(k.key);
  });

  it("records one pass, stops, and keeps it as that bar", async () => {
    expect(Session.redo(4)).toEqual({ ok: true });
    expect(Session.redoingBar()).toBe(4);
    expect(S.songLoop).toEqual({ start: 1, end: 2 });
    const done = redone(), t = pass(1);
    takes.push(t); emit("recTake", { takes: 1, last: t });
    expect(S.playing).toBe(true);   // the recorder finishes its pass first
    expect(await done).toMatchObject({ state: "done", bar: 4 });
    expect(S.playing).toBe(false);
    expect(Session.redoingBar()).toBe(null);
    expect(await keys()).toEqual(["Test|4|4"]);
  });

  it("replaces what was kept there, and Undo puts the old one back", async () => {
    const first = pass(1);
    takes.push(first);
    const old = await Session.keep(first, outro, {});
    Session.redo(4);
    const done = redone(), t = pass(50);
    takes.push(t); emit("recTake", { takes: 2, last: t });
    await done;
    const now = (await listKept(song.name))[0];
    expect(now.savedAt).not.toBe(old.savedAt);
    expect(Session.canUndo()).toBe(true);
    await Session.undoRedo();
    expect((await listKept(song.name)).map((k) => [k.key, k.savedAt])).toEqual([[old.key, old.savedAt]]);
    expect(Session.canUndo()).toBe(false);
  });

  it("waits for the sound of the pass before keeping it", async () => {
    Session.redo(4);
    const done = redone(), t = pass(1), audio = t.audio;
    t.audio = "pending";
    takes.push(t); emit("recTake", { takes: 1, last: t });
    await new Promise((r) => setTimeout(r, 20));
    expect(await keys()).toEqual([]);
    t.audio = audio; emit("recTake", { takes: 1 });
    expect((await done).state).toBe("done");
  });

  it("replaces nothing when stopped before the bar is through, or when nothing can be kept", async () => {
    Session.redo(4);
    let done = redone();
    Session.stop();
    expect(await done).toEqual({ state: "cancelled", bar: 4 });
    Session.redo(4);
    done = redone();
    const t = { ...pass(1), audio: null };
    takes.push(t); emit("recTake", { takes: 1, last: t });
    expect(await done).toMatchObject({ state: "failed", bar: 4 });
    expect(await keys()).toEqual([]);
  });

  it("keeps a whole-section pass by itself, and Undo puts the old one back", async () => {
    Object.assign(S, { countIn: true, bpm: 60 });
    expect(Session.record(outro)).toEqual({ ok: true });
    expect([S.countIn, S.bpm]).toEqual([false, 75]);   // the lead-in bar is the count, at the song's tempo
    let done = redone(), t = pass(1);
    takes.push(t); emit("recTake", { takes: 1, last: t });
    expect(await done).toEqual({ state: "done", bar: null, replaced: false });
    expect(S.countIn).toBe(true);
    const first = (await listKept(song.name))[0];
    Session.record(outro);
    done = redone(); t = pass(50);
    takes.push(t); emit("recTake", { takes: 2, last: t });
    expect(await done).toEqual({ state: "done", bar: null, replaced: true });
    await Session.undoRedo();
    expect((await listKept(song.name))[0].savedAt).toBe(first.savedAt);
    expect(Session.justRecorded).toBe(true);
  });

  it("refuses a bar that is not a part of its own", () => {
    expect(Session.redo(2).ok).toBe(false);
    expect(S.playing).toBe(false);
  });
});
