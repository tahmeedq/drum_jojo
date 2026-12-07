// Synthetic drum takes for tests: seeded noise bursts, never real recordings.

const mulberry32 = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const BURST_SEC = 0.4; // ~6.7 decay time constants: tail is inaudible

// Noise with a 1 ms linear attack and a 60 ms exponential decay, scaled so
// the loudest sample is exactly 0.8. The ramp starts at 1/attack (not 0) so
// sample 0 is the onset.
export function burst(rate, lenSec, seed) {
  const rnd = mulberry32(seed);
  const n = Math.round(lenSec * rate), att = Math.max(1, Math.round(rate / 1000));
  const out = new Float32Array(n);
  let peak = 0;
  for (let i = 0; i < n; i++) {
    const env = i < att ? (i + 1) / att : Math.exp(-(i - att) / (0.06 * rate));
    out[i] = (rnd() * 2 - 1) * env;
    peak = Math.max(peak, Math.abs(out[i]));
  }
  for (let i = 0; i < n; i++) out[i] *= 0.8 / peak;
  return out;
}

// A take in 4/4: one burst per hit at its played time (beat + miss), plus
// the MIDI hits the controller would have logged for it. Sample 0 = beat 0.
export function makeTake({ rate = 48000, bpm = 75, bars = 2, hits = [], chans = 1 } = {}) {
  const spb = 60 / bpm;
  const len = Math.round((bars * 4 * spb + BURST_SEC) * rate);
  const data = new Float32Array(len);
  const midi = hits.map(({ beat, missMs = 0, seed = 1 }) => {
    const t = beat * spb + missMs / 1000;
    const b = burst(rate, BURST_SEC, seed), at = Math.round(t * rate);
    for (let i = 0; i < b.length && at + i < len; i++) data[at + i] += b[i];
    return { note: 38, vel: 100, beat: t / spb, t };
  });
  return {
    audio: { rate, chans: Array.from({ length: chans }, () => data.slice()) },
    hits: midi,
  };
}

export function attackAt(chan, rate, sec, ms = 20) {
  const at = Math.round(sec * rate);
  return chan.slice(at, at + Math.round((ms / 1000) * rate));
}
