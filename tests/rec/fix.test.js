import { describe, it, expect } from "vitest";
import { burst, makeTake, attackAt } from "../helpers/synth.js";
import { analyze } from "../../src/engine/rec/timing.js";
import { fixTake, stretchDecay } from "../../src/engine/rec/fix.js";

const BPM = 75, SPB = 60 / BPM, BARS = 4;
const song = {
  name: "Test", bpm: BPM,
  parts: [{ label: "Snare", bars: BARS, pattern: { sub: 4, beats: 4, tracks: { snare: "x".repeat(16) } } }],
};
// 16ths from beat 0.5 on, so the slide never pushes the first attack off the start.
// 62 hits keep one 45 ms outlier's pull on the shared offset under 1 ms.
const run = (miss = () => 0) =>
  Array.from({ length: BARS * 16 - 2 }, (_, j) => ({ beat: (j + 2) / 4, missMs: miss(j + 2), seed: j + 3 }));
const MOVED = 21; // 16th number, beat 5.25: not on a bar line; take.hits[MOVED - 2]

const shifted = (chan, by) => {
  const out = new Float32Array(chan.length);
  for (let i = 0; i < chan.length; i++) if (i - by >= 0 && i - by < chan.length) out[i] = chan[i - by];
  return out;
};
// Where fixTake puts a hit: its group's cut moves by round((offset + move) * rate).
const shiftOf = (res, h, rate, moved = true) => {
  const move = moved && h.status === "fix" ? h.targetSec - h.onsetSec - res.offsetSec : 0;
  return Math.round((res.offsetSec + move) * rate);
};
const peak = (chans) => chans.reduce((p, c) => c.reduce((q, v) => Math.max(q, Math.abs(v)), p), 0);

for (const rate of [48000, 44100]) {
  for (const nch of [1, 2]) {
    describe(`fixTake at ${rate} Hz, ${nch} channel${nch > 1 ? "s" : ""}`, () => {
      const take = (hits) => ({ ...makeTake({ rate, bpm: BPM, bars: BARS, hits, chans: nch }), startBeat: 0, bpm: BPM });

      it("only slides a take whose hits are all within tolerance", () => {
        const t = take(run((k) => (k % 2 ? 12 : 8)));
        const res = analyze(t, song);
        expect(res.summary.ok).toBe(res.summary.total);
        const out = fixTake(t.audio, res);
        const by = Math.round(res.offsetSec * rate);
        expect(by).not.toBe(0);
        expect(out.moved).toBe(0);
        out.chans.forEach((c, ch) => expect(c).toEqual(shifted(t.audio.chans[ch], by)));
        expect(out.exact.slice(0, by > 0 ? by : 0).every((v) => v === 0)).toBe(true);
        expect(out.exact.slice(by > 0 ? by : 0, by < 0 ? by : undefined).every((v) => v === 1)).toBe(true);
      });

      const checkMove = (missMs) => {
        const t = take(run((k) => (k === MOVED ? missMs : 0)));
        const res = analyze(t, song);
        const k = MOVED - 2;
        expect(res.hits[k].status).toBe("fix");
        const out = fixTake(t.audio, res);
        expect(out.moved).toBe(1);

        // Re-analysed with the MIDI moved to the targets, everything is on time.
        const fixed = {
          audio: { rate, chans: out.chans },
          hits: t.hits.map((h, j) => ({ ...h, beat: res.hits[j].targetSec / SPB })),
          startBeat: 0, bpm: BPM,
        };
        const again = analyze(fixed, song);
        expect(Math.abs(again.offsetSec)).toBeLessThan(0.001);
        again.hits.forEach((h) => expect(Math.abs(h.missMs)).toBeLessThanOrEqual(3));

        // Every attack, moved or only slid, is the recorded one.
        res.hits.forEach((h) => {
          const at = Math.round(h.onsetSec * rate) + shiftOf(res, h, rate);
          for (let ch = 0; ch < nch; ch++) {
            expect(out.chans[ch].slice(at, at + Math.round(0.02 * rate))).toEqual(attackAt(t.audio.chans[ch], rate, h.onsetSec));
          }
          expect(out.exact.slice(at, at + Math.round(0.02 * rate)).every((v) => v === 1)).toBe(true);
        });

        expect(out.chans).toHaveLength(nch);
        out.chans.forEach((c) => {
          expect(c.length).toBe(t.audio.chans[0].length);
          expect(c.every((v) => Number.isFinite(v))).toBe(true);
        });
        expect(Math.abs(20 * Math.log10(peak(out.chans) / peak(t.audio.chans)))).toBeLessThan(0.1);
        expect(out.exact.some((v) => v === 0)).toBe(true);
        return { t, res, out, k };
      };

      it("moves a hit played 45 ms late onto the grid", () => checkMove(45));

      it("moves a hit played 45 ms early, lengthening only the decay before it", () => {
        const { t, res, out, k } = checkMove(-45);
        const prev = res.hits[k - 1], h = res.hits[k];
        const prevAt = Math.round(prev.onsetSec * rate) + shiftOf(res, prev, rate);
        const at = Math.round(h.onsetSec * rate) + shiftOf(res, h, rate);
        expect(at - prevAt).toBeGreaterThan(Math.round((h.onsetSec - prev.onsetSec + 0.04) * rate));
        const head = Math.round(0.07 * rate);
        for (let ch = 0; ch < nch; ch++) {
          expect(out.chans[ch].slice(prevAt, prevAt + head)).toEqual(attackAt(t.audio.chans[ch], rate, prev.onsetSec, 70));
        }
        expect(out.exact.slice(prevAt, prevAt + head).every((v) => v === 1)).toBe(true);
        expect(out.exact.slice(prevAt + head, at).some((v) => v === 0)).toBe(true);
      });

      it("leaves a hit as played when asked", () => {
        const t = take(run((k) => (k === MOVED ? 45 : 0)));
        const res = analyze(t, song);
        const k = MOVED - 2;
        const out = fixTake(t.audio, res, { leave: new Set([res.hits[k].i]) });
        const by = Math.round(res.offsetSec * rate);
        expect(out.moved).toBe(0);
        out.chans.forEach((c, ch) => expect(c).toEqual(shifted(t.audio.chans[ch], by)));
      });

      it("does not move a retake", () => {
        const t = take(run((k) => (k === MOVED ? 90 : 0)));
        const res = analyze(t, song);
        expect(res.hits[MOVED - 2].status).toBe("retake");
        const out = fixTake(t.audio, res);
        expect(out.moved).toBe(0);
        out.chans.forEach((c, ch) => expect(c).toEqual(shifted(t.audio.chans[ch], Math.round(res.offsetSec * rate))));
      });

      it("drops what a late move pushes past the end", () => {
        const t = take(run((k) => (k === BARS * 16 - 1 ? -40 : 0)));
        const end = Math.round(((BARS * 16 - 1) / 4 * SPB + 0.1) * rate);
        t.audio.chans = t.audio.chans.map((c) => c.slice(0, end));
        const res = analyze(t, song);
        const h = res.hits.at(-1);
        expect(h.status).toBe("fix");
        const out = fixTake(t.audio, res);
        expect(out.moved).toBe(1);
        out.chans.forEach((c) => {
          expect(c.length).toBe(end);
          expect(c.every((v) => Number.isFinite(v))).toBe(true);
        });
        const at = Math.round(h.onsetSec * rate) + shiftOf(res, h, rate);
        expect(out.chans[0].slice(at, at + Math.round(0.02 * rate))).toEqual(attackAt(t.audio.chans[0], rate, h.onsetSec));
      });

      it("moves a flam as one block", () => {
        const t = take([
          ...run().filter((h) => h.beat !== 6.5),
          { beat: 6.5, missMs: 10, seed: 98 },
          { beat: 6.5, missMs: 40, seed: 99 },
        ]);
        const grace = t.hits.length - 2, main = t.hits.length - 1;
        t.hits[grace].vel = 60;
        const res = analyze(t, song);
        const g = res.hits[grace], m = res.hits[main];
        expect(g.group).toBe(m.group);
        expect(m.status).toBe("fix");
        const out = fixTake(t.audio, res);
        expect(out.moved).toBe(1);
        const by = shiftOf(res, m, rate);
        expect(by).not.toBe(Math.round(res.offsetSec * rate));
        for (const h of [g, m]) {
          const at = Math.round(h.onsetSec * rate) + by;
          expect(out.chans[0].slice(at, at + Math.round(0.02 * rate))).toEqual(attackAt(t.audio.chans[0], rate, h.onsetSec));
        }
      });
    });
  }

  describe(`moves that cannot be made cleanly at ${rate} Hz`, () => {
    // Two bursts 55 ms apart: too little decay to stretch, too little room to shrink.
    const two = makeTake({ rate, bpm: 60, bars: 1, hits: [{ beat: 0.5 }, { beat: 0.555, seed: 2 }] });
    const plan = (moveSec) => ({
      offsetSec: 0,
      hits: [
        { i: 0, group: 0, lead: true, onsetSec: 0.5, status: "ok", targetSec: 0.5 },
        { i: 1, group: 1, lead: true, onsetSec: 0.555, status: "fix", targetSec: 0.555 + moveSec },
      ],
    });

    for (const [why, moveSec] of [["lengthen", 0.02], ["shorten", -0.03]]) {
      it(`leaves a group as played rather than ${why} into an attack`, () => {
        const out = fixTake(two.audio, plan(moveSec));
        expect(out.moved).toBe(0);
        expect(out.held).toEqual([1]);
        expect(out.chans[0]).toEqual(two.audio.chans[0]);
      });
    }
  });

  describe(`stereo at ${rate} Hz`, () => {
    it("cuts and places both channels the same way", () => {
      for (const missMs of [45, -45]) {
        const t = { ...makeTake({ rate, bpm: BPM, bars: BARS, hits: run((k) => (k === MOVED ? missMs : 0)) }), startBeat: 0, bpm: BPM };
        const left = t.audio.chans[0];
        t.audio.chans = [left, left.map((v) => v * 0.5)];
        const out = fixTake(t.audio, analyze(t, song));
        expect(out.moved).toBe(1);
        const [l, r] = out.chans;
        let worst = 0;
        for (let i = 0; i < l.length; i++) worst = Math.max(worst, Math.abs(r[i] - l[i] * 0.5));
        expect(worst).toBeLessThan(1e-6);
      }
    });
  });

  describe(`stretchDecay at ${rate} Hz`, () => {
    const ms = (v) => Math.round((v / 1000) * rate);
    const rms = (x) => Math.sqrt(x.reduce((s, v) => s + v * v, 0) / x.length);

    it("lengthens a decay from its own frames", () => {
      const x = burst(rate, 0.27, 5).slice(ms(70));
      expect(x.length).toBe(ms(200));
      const y = stretchDecay(x, ms(260), rate);
      expect(y.length).toBe(ms(260));
      expect(y.slice(0, ms(15))).toEqual(x.slice(0, ms(15)));
      expect(rms(y.slice(-ms(60)))).toBeLessThan(rms(y.slice(0, ms(60))));
      const top = x.reduce((p, v) => Math.max(p, Math.abs(v)), 0);
      expect(y.every((v) => Math.abs(v) <= top * 1.05)).toBe(true);
    });

    it("trims, and pads what is too short to stretch", () => {
      const x = burst(rate, 0.1, 6);
      expect(stretchDecay(x, ms(60), rate)).toEqual(x.slice(0, ms(60)));
      const short = x.slice(0, ms(20)), y = stretchDecay(short, ms(50), rate);
      expect(y.slice(0, short.length)).toEqual(short);
      expect(y.slice(short.length).every((v) => v === 0)).toBe(true);
    });
  });
}
