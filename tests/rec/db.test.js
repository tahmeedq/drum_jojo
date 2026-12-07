import "fake-indexeddb/auto";
import { describe, it, expect } from "vitest";
import {
  putBacking, getBacking, deleteBacking,
  putKept, getKept, listKept, deleteKept,
  putNotes, getNotes,
} from "../../src/engine/rec/db.js";

const noise = (n, seed) => {
  const a = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) { s = (s * 16807) % 2147483647; a[i] = s / 2147483647 - 0.5; }
  return a;
};
const kept = (key, songName, seed = 1) => ({
  key, songName, sec: { name: "Part", firstBar: 3, lastBar: 6, bars: 4 }, bpm: 75, beats: 4,
  rate: 48000, chans: [noise(64, seed), noise(64, seed + 1)], leadBeats: 4,
  hits: [{ t: 0.1, note: 38 }], startBeat: 8, leave: [2, 5], fixed: true, tolMs: 25, savedAt: 1000 + seed,
});

describe("local store", () => {
  it("round-trips a backing track with real Float32Arrays", async () => {
    const chans = [noise(128, 7), noise(128, 8)];
    await putBacking("Song X", { fileName: "made-up.wav", rate: 44100, chans, offsetMs: 12 });
    const got = await getBacking("Song X");
    expect(got.fileName).toBe("made-up.wav");
    expect(got.rate).toBe(44100);
    expect(got.offsetMs).toBe(12);
    expect(got.chans[0]).toBeInstanceOf(Float32Array);
    expect(Array.from(got.chans[1])).toEqual(Array.from(chans[1]));
    await deleteBacking("Song X");
    expect(await getBacking("Song X")).toBeNull();
  });

  it("round-trips a kept take", async () => {
    const k = kept("A|Part", "A");
    await putKept(k.key, k);
    const got = await getKept("A|Part");
    expect(got.chans[0]).toBeInstanceOf(Float32Array);
    expect(Array.from(got.chans[0])).toEqual(Array.from(k.chans[0]));
    expect({ ...got, chans: null }).toEqual({ ...k, chans: null });
    await deleteKept("A|Part");
    expect(await getKept("A|Part")).toBeNull();
  });

  it("lists only one song's takes and replaces by key", async () => {
    await putKept("A|1", kept("A|1", "A", 1));
    await putKept("A|1", kept("A|1", "A", 2));
    await putKept("A|2", kept("A|2", "A", 3));
    await putKept("B|1", kept("B|1", "B", 4));
    const list = await listKept("A");
    expect(list.map((k) => k.key).sort()).toEqual(["A|1", "A|2"]);
    expect(list.find((k) => k.key === "A|1").savedAt).toBe(1002);
  });

  it("round-trips notes, {} for an unknown song", async () => {
    await putNotes("Song N", { Intro: "watch the fill", Verse: "" });
    expect(await getNotes("Song N")).toEqual({ Intro: "watch the fill", Verse: "" });
    expect(await getNotes("Nobody")).toEqual({});
  });

  it("rejects in plain words without IndexedDB", async () => {
    const idb = globalThis.indexedDB;
    delete globalThis.indexedDB;
    try {
      await expect(putKept("A|x", kept("A|x", "A"))).rejects.toThrow("This browser can't save recordings here.");
    } finally {
      globalThis.indexedDB = idb;
    }
  });
});
