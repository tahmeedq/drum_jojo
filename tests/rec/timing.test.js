import { describe, it, expect } from "vitest";
import { makeTake } from "../helpers/synth.js";
import { analyze } from "../../src/engine/rec/timing.js";

const BPM = 75, RATE = 48000, SPB = 60 / BPM;
const song = {
  name: "Test", bpm: BPM,
  parts: [{ label: "Snare", bars: 2, pattern: { sub: 4, beats: 4, tracks: { snare: "x".repeat(16) } } }],
};
const take = (hits, bpm = BPM) => ({ ...makeTake({ rate: RATE, bpm, hits }), startBeat: 0, bpm });
// One snare hit per 16th for four beats from `from`, on time unless miss() says otherwise.
const run16 = (miss = () => 0, from = 0) =>
  Array.from({ length: 16 }, (_, k) => ({ beat: from + k / 4, missMs: miss(k), seed: k + 1 }));
const statuses = (res) => res.hits.map((h) => h.status);

describe("analyze", () => {
  it("finds each burst start and leaves small misses alone", () => {
    const hits = run16((k) => (k % 2 ? -5 : 5));
    const res = analyze(take(hits), song);
    expect(statuses(res).every((s) => s === "ok")).toBe(true);
    expect(Math.abs(res.offsetSec)).toBeLessThan(0.001);
    hits.forEach((h, k) => {
      const truth = Math.round((h.beat * SPB + h.missMs / 1000) * RATE) / RATE;
      expect(Math.abs(res.hits[k].onsetSec - truth)).toBeLessThan(0.001);
    });
    expect(res.summary).toEqual({ total: 16, ok: 16, fix: 0, retake: 0, asplayed: 0 });
  });

  it("treats a constant lag as a slide, not a fix", () => {
    const res = analyze(take(run16(() => 40)), song);
    expect(Math.abs(res.offsetSec + 0.04)).toBeLessThan(0.001);
    expect(statuses(res).every((s) => s === "ok")).toBe(true);
  });

  // Hi-hats, so no written note can rescue an off-grid hit. Starts at beat 1
  // so an early first hit still lands inside the audio.
  for (const lagMs of [80, -70]) {
    it(`slides a ${lagMs} ms lag off before choosing steps`, () => {
      const t = take(run16(() => lagMs, 1));
      t.hits.forEach((h) => (h.note = 42));
      const res = analyze(t, song);
      expect(Math.abs(res.offsetSec + lagMs / 1000)).toBeLessThan(0.001);
      expect(statuses(res).every((s) => s === "ok")).toBe(true);
    });
  }

  it("keeps the slide off the hits that need fixing", () => {
    const res = analyze(take([...run16(), { beat: 4.5, missMs: 45, seed: 50 }]), song);
    expect(Math.abs(res.offsetSec)).toBeLessThan(0.0005);
    res.hits.slice(0, 16).forEach((h) => expect(Math.abs(h.missMs)).toBeLessThan(1));
    expect(res.hits[16].status).toBe("fix");
  });

  it("fixes one hit 45 ms late", () => {
    const res = analyze(take(run16((k) => (k === 5 ? 45 : 0))), song);
    const h = res.hits[5];
    expect(h.status).toBe("fix");
    expect(Math.abs(h.missMs - (45 + res.offsetSec * 1000))).toBeLessThan(2);
    expect(res.hits.filter((x) => x.i !== 5).every((x) => x.status === "ok")).toBe(true);
  });

  it("asks for a retake when a hit is 90 ms late", () => {
    const res = analyze(take(run16((k) => (k === 5 ? 90 : 0))), song);
    expect(res.hits[5]).toMatchObject({ status: "retake", why: "too far" });
  });

  it("moves a flam as one block on its louder stroke", () => {
    // Grace 30 ms before a main stroke that is 40 ms late.
    const t = take([
      ...run16().filter((h) => h.beat !== 2.5),
      { beat: 2.5, missMs: 10, seed: 98 },
      { beat: 2.5, missMs: 40, seed: 99 },
    ]);
    const grace = 15, stroke = 16;
    t.hits[grace].vel = 60;
    const res = analyze(t, song);
    const g = res.hits[grace], m = res.hits[stroke];
    expect(g.group).toBe(m.group);
    expect(m.lead).toBe(true);
    expect(g.lead).toBe(false);
    expect([g.status, m.status]).toEqual(["fix", "fix"]);
    expect(g.targetSec - g.onsetSec).toBeCloseTo(m.targetSec - m.onsetSec, 9);
    expect(Math.abs(m.targetSec - 2.5 * SPB)).toBeLessThan(1e-9);
  });

  it("judges a louder 32nd pickup on the grid stroke it leads into", () => {
    // 16ths with a 32nd squeezed in before beat 3, played louder than beat 3.
    const hits = [...run16(), { beat: 1.875, seed: 97 }].sort((a, b) => a.beat - b.beat);
    const t = take(hits);
    const pickup = hits.findIndex((h) => h.beat === 1.875), main = pickup + 1;
    t.hits[main].vel = 70;
    const res = analyze(t, song);
    const p = res.hits[pickup], m = res.hits[main];
    expect(p.group).toBe(m.group);
    expect(m.lead).toBe(true);
    expect([p.status, m.status]).toEqual(["ok", "ok"]);
    expect(res.summary.asplayed).toBe(0);
  });

  it("finds both attacks of a tight flam", () => {
    const t = take([...run16().filter((h) => h.beat !== 2.5), { beat: 2.5, seed: 98 }, { beat: 2.5, missMs: 12, seed: 99 }]);
    t.hits[15].vel = 60;
    const res = analyze(t, song);
    expect(Math.abs(res.hits[16].onsetSec - res.hits[15].onsetSec - 0.012)).toBeLessThan(0.0015);
  });

  it("leaves a deliberate off-grid hit as played", () => {
    const t = take([{ beat: 0 }, { beat: 1 }, { beat: 1.4, seed: 7 }, { beat: 2 }]);
    t.hits[2].note = 42; // hi-hat: nothing written for it in this song
    const res = analyze(t, song);
    expect(res.hits[2]).toMatchObject({ status: "asplayed", targetSec: null, voice: "hat" });
    expect(res.summary.asplayed).toBe(1);
  });

  it("snaps an off-grid hit to a written note of its voice within half a step", () => {
    const t = take([{ beat: 0 }, { beat: 1 }, { beat: 1.4, seed: 7 }, { beat: 2 }]);
    const res = analyze(t, song);
    expect(res.hits[2].status).not.toBe("asplayed");
    expect(Math.abs(res.hits[2].targetSec - 1.5 * SPB)).toBeLessThan(1e-9);
  });

  it("places a bar-line hit 2 ms after the line", () => {
    const res = analyze(take([{ beat: 3 }, { beat: 4 }, { beat: 5 }]), song);
    expect(res.hits[1].status).toBe("ok");
    expect(res.hits[1].targetSec).toBeCloseTo(4 * SPB + 0.002, 9);
    expect(res.hits[0].targetSec).toBeCloseTo(3 * SPB, 9);
  });

  // The section's first bar line is beat 4: an on-time downbeat a hair early
  // would start the exported file inside its attack.
  const pinned = (missMs) =>
    analyze(take([{ beat: 1 }, { beat: 2 }, { beat: 3 }, { beat: 4, missMs }, { beat: 5 }, { beat: 6 }]), song, { pinSec: 4 * SPB });
  it("pins a downbeat 8 ms early to 2 ms after the section's bar line", () => {
    const res = pinned(-8);
    expect(res.hits[3]).toMatchObject({ status: "fix", pin: true });
    expect(res.hits[3].targetSec).toBeCloseTo(4 * SPB + 0.002, 9);
    expect(res.hits.filter((h) => h.i !== 3).every((h) => h.status === "ok" && !h.pin)).toBe(true);
    expect(res.summary).toMatchObject({ ok: 5, fix: 1 });
  });

  it("places a pinned flam so its grace, not its main stroke, is 2 ms after the line", () => {
    // Main stroke on the line, its grace 30 ms before: left alone the grace
    // would sit in the lead-in and the file would open in its decay.
    const t = take([{ beat: 1 }, { beat: 2 }, { beat: 3 }, { beat: 4, missMs: -30, seed: 9 }, { beat: 4 }, { beat: 5 }, { beat: 6 }]);
    t.hits[3].vel = 50;
    const res = analyze(t, song, { pinSec: 4 * SPB });
    const [grace, main] = [res.hits[3], res.hits[4]];
    expect(grace.group).toBe(main.group);
    expect([grace, main].every((h) => h.status === "fix" && h.pin)).toBe(true);
    expect(grace.targetSec).toBeCloseTo(4 * SPB + 0.002, 3);
    expect(main.targetSec - grace.targetSec).toBeCloseTo(main.onsetSec - grace.onsetSec, 9);
    expect(main.targetSec - 4 * SPB).toBeGreaterThan(0.03);
  });

  it("pins a flam whose main stroke is late but whose grace is before the line", () => {
    const t = take([{ beat: 1 }, { beat: 2 }, { beat: 3 }, { beat: 4, missMs: -15, seed: 9 }, { beat: 4, missMs: 10 }, { beat: 5 }, { beat: 6 }]);
    t.hits[3].vel = 50;
    const res = analyze(t, song, { pinSec: 4 * SPB });
    expect(res.hits[3]).toMatchObject({ status: "fix", pin: true });
    expect(res.hits[3].targetSec).toBeCloseTo(4 * SPB + 0.002, 3);
  });

  it("leaves a downbeat 5 ms late alone", () => {
    const res = pinned(5);
    expect(res.hits[3].status).toBe("ok");
    expect(res.hits[3].pin).toBeUndefined();
  });

  it("copes with no hits and with silent audio", () => {
    const empty = analyze(take([]), song);
    expect(empty.hits).toEqual([]);
    expect(empty.summary.total).toBe(0);
    expect(empty.offsetSec).toBe(0);

    const t = take([{ beat: 1, missMs: 8 }, { beat: 2, missMs: -6 }]);
    t.audio.chans.forEach((c) => c.fill(0));
    const res = analyze(t, song);
    t.hits.forEach((h, k) => expect(res.hits[k].onsetSec).toBeCloseTo(h.beat * SPB, 9));
  });

  it("tightens with a smaller tolerance", () => {
    const t = take(run16((k) => (k === 5 ? 20 : 0)));
    expect(analyze(t, song).hits[5].status).toBe("ok");
    expect(analyze(t, song, { tolMs: 15 }).hits[5].status).toBe("fix");
  });

  it("asks for a retake when the move would land on a neighbour", () => {
    // Silent audio, so onsets are exactly the MIDI times. At 220 bpm a 16th is
    // 68 ms: a hat 18.5 ms early and a snare 33 ms late on the same step stay
    // separate groups, and pulling the snare back puts it ~19.5 ms after the hat.
    const bpm = 220, spb = 60 / bpm;
    const hit = (beat, ms = 0, note = 38) => ({ note, vel: 100, beat: beat + ms / 1000 / spb });
    const others = run16().map((h) => h.beat).filter((b) => b < 1.75 || b > 2.25).map((b) => hit(b));
    const build = (hits) => ({ ...makeTake({ rate: RATE, bpm, hits: [] }), hits, startBeat: 0, bpm });
    const crowded = analyze(build([...others, hit(2, -18.5, 42), hit(2, 33)]), song);
    expect(crowded.hits.at(-2).status).toBe("ok");
    expect(crowded.hits.at(-1)).toMatchObject({ status: "retake", why: "crowded" });
    expect(analyze(build([...others, hit(2, 33)]), song).hits.at(-1).status).toBe("fix");
  });

  // At 56 bpm a 32nd is 134 ms. Moving a hit later lengthens the decay before
  // it, which needs 70 ms of untouched head plus 35 ms to stretch: 105 ms.
  const song32 = { ...song, parts: [{ ...song.parts[0], pattern: { sub: 8, beats: 4, tracks: { snare: "x".repeat(32) } } }] };
  const run32 = (earlyMs) => Array.from({ length: 16 }, (_, k) => ({ beat: 1 + k / 8, missMs: k === 8 ? -earlyMs : 0, seed: k + 1 }));
  it("asks for a retake when a late move has no decay to lengthen", () => {
    const res = analyze(take(run32(30), 56), song32); // 104 ms after the previous hit
    expect(res.hits[8]).toMatchObject({ status: "retake", why: "short decay" });
  });

  it("fixes the same early hit when 105 ms of decay is there", () => {
    const res = analyze(take(run32(27), 56), song32); // 107 ms after the previous hit
    expect(res.hits[8].status).toBe("fix");
  });

  it("groups a kick and crash on the same step", () => {
    const t = take([{ beat: 0 }, { beat: 1, seed: 3 }, { beat: 1, seed: 4 }, { beat: 2 }]);
    t.hits[1].note = 36;
    t.hits[2].note = 49;
    const res = analyze(t, song);
    expect(res.hits[1].group).toBe(res.hits[2].group);
    expect(res.hits[0].group).not.toBe(res.hits[1].group);
    expect(res.hits.filter((h) => h.group === res.hits[1].group && h.lead)).toHaveLength(1);
    expect(res.hits[1]).toMatchObject({ voice: "kick", lead: true });
  });
});
