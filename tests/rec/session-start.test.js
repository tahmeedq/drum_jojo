import { describe, it, expect, beforeEach, vi } from "vitest";

// The transport and recorder, stubbed: start()/stop() must put back exactly
// what they changed.
vi.mock("../../src/engine/core/scheduler.js", async () => {
  const { S, emit } = await import("../../src/engine/state.js");
  return {
    play: vi.fn(() => { S.playing = true; emit("transport", { playing: true }); }),
    stop: vi.fn(() => { if (!S.playing) return; S.playing = false; emit("transport", { playing: false }); }),
    setSongLoop: vi.fn((r) => { S.songLoop = r; }),
  };
});
vi.mock("../../src/engine/midi/recorder.js", () => {
  let armed = false;
  return {
    takes: [],
    tailEnd: () => 0,
    Recorder: { get armed() { return armed; }, arm: vi.fn((v) => { armed = !!v; }), stopPreview: vi.fn() },
  };
});

const { S, on } = await import("../../src/engine/state.js");
const { store } = await import("../../src/engine/core/store.js");
const { Recorder } = await import("../../src/engine/midi/recorder.js");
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
