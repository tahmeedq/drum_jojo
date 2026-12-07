// Fix timing on the real recording. The whole take slides by its shared
// offset; each mistimed group is cut 5 ms before its first onset and its
// segment placed at the target, sample for sample. Only decays ever change:
// a gap is filled by lengthening the decay before the next cut from its own
// frames, an overlap trims the decay's end with a short fade. Attacks are
// never stretched, layered or crossfaded; a move that would need that is
// dropped and the group stays as played.
// Pure: no DOM, no Web Audio, so it runs under node.

const PRE_CUT = 0.005;
const MIN_CUT = 0.02;     // closer cuts merge with the segment before
const ATTACK = 0.02;
const PROTECT = 0.07;     // after the last attack of a segment: never stretched
const MIN_DECAY = 0.035;  // the least decay worth stretching
const FADE = 0.003;
const FRAME = 0.03;
const SEEK = 0.01;

const hann = (n) => Float32Array.from({ length: n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));

// Where each overlap-add frame reads (a) and writes (s). Frames read through x
// slower than they write, each from wherever best continues the frame before,
// so most of the output is x itself and only a few splices are new. The first
// and last frames are pinned to x's ends so the result joins the untouched
// audio on both sides.
function olaPlan(x, m, rate) {
  const F = Math.round(FRAME * rate), H = F >> 1, T = Math.round(SEEK * rate), n = x.length;
  const frames = [{ a: 0, s: 0 }];
  for (let s = H; s < m - F; s += H) {
    const prev = frames.at(-1), c = prev.a + s - prev.s, ov = Math.min(prev.s + F - s, n - c);
    const nominal = Math.round((s * (n - F)) / (m - F));
    let best = nominal, score = -Infinity;
    for (let a = Math.max(0, nominal - T); a <= Math.min(n - F, nominal + T); a++) {
      let dot = 0, en = 1e-12;
      for (let t = 0; t < ov; t++) { dot += x[a + t] * x[c + t]; en += x[a + t] * x[a + t]; }
      if (dot / Math.sqrt(en) > score) { score = dot / Math.sqrt(en); best = a; }
    }
    frames.push({ a: best, s });
  }
  frames.push({ a: n - F, s: m - F });
  return { frames, F, H };
}

// Normalised overlap-add: every output sample is a weighted mean of input
// samples, so nothing gets louder than the decay it came from.
function render(x, { frames, F, H }, m) {
  const w = hann(F), out = new Float32Array(m), sum = new Float32Array(m);
  frames.forEach(({ a, s }, j) => {
    for (let t = 0; t < F; t++) {
      const g = (j === 0 && t < H) || (j === frames.length - 1 && t >= H) ? 1 : w[t];
      out[s + t] += g * x[a + t];
      sum[s + t] += g;
    }
  });
  for (let i = 0; i < m; i++) out[i] /= sum[i];
  return out;
}

export function stretchDecay(x, m, rate) {
  if (m <= x.length) return x.slice(0, m);
  const out = new Float32Array(m);
  if (x.length < Math.round(FRAME * rate)) {
    out.set(x);
    return out;
  }
  return render(x, olaPlan(x, m, rate), m);
}

export function fixTake({ rate, chans }, { offsetSec, hits }, { leave = new Set() } = {}) {
  const n = chans[0]?.length || 0, smp = (sec) => Math.round(sec * rate);
  const base = smp(offsetSec);

  // Segments in onset order. `hold` is how much of a segment must stay exact
  // (through its last attack), `protect` how much may never be stretched.
  const segs = [{ cut: 0, hold: 0, protect: smp(PROTECT), shift: base, wants: [] }];
  const groups = new Map();
  for (const h of hits) groups.set(h.group, [...(groups.get(h.group) || []), h]);
  for (const g of [...groups.values()].sort((a, b) => a[0].onsetSec - b[0].onsetSec)) {
    const lead = g.find((h) => h.lead);
    const last = smp(Math.max(...g.map((h) => h.onsetSec)));
    const cut = Math.max(0, smp(Math.min(...g.map((h) => h.onsetSec)) - PRE_CUT));
    const fix = lead.status === "fix" && !leave.has(lead.i);
    const prev = segs.at(-1);
    if (cut - prev.cut < smp(MIN_CUT)) {
      Object.assign(prev, { hold: last - prev.cut + smp(ATTACK), protect: last - prev.cut + smp(PROTECT) });
      if (fix) prev.wants.push(lead.i);
      continue;
    }
    const shift = fix ? smp(lead.targetSec - lead.onsetSec) : base;
    segs.push({ cut, hold: last - cut + smp(ATTACK), protect: last - cut + smp(PROTECT), shift, wants: fix ? [lead.i] : [] });
  }
  segs.forEach((sg, k) => {
    sg.len = (segs[k + 1]?.cut ?? n) - sg.cut;
    sg.head = Math.min(sg.protect, sg.len - smp(MIN_DECAY));
  });
  const room = (k) => (k < segs.length - 1 ? segs[k + 1].cut + segs[k + 1].shift - segs[k].cut - segs[k].shift : segs[k].len);
  const clean = (sg, L) => L === sg.len || (L < sg.len ? L >= sg.hold + smp(FADE) : sg.head >= sg.hold);

  // Drop moves that would cut into an attack or stretch too little decay,
  // later group first, until every segment can be placed cleanly.
  for (let k = 0; k < segs.length - 1; ) {
    if (clean(segs[k], room(k))) { k++; continue; }
    const drop = segs[k + 1].shift !== base ? segs[k + 1] : segs[k];
    drop.shift = base;
    k = Math.max(0, k - 1);
  }

  const out = chans.map(() => new Float32Array(n)), exact = new Uint8Array(n);
  const write = (ch, src, at, isExact) => {
    for (let j = Math.max(0, -at); j < src.length && at + j < n; j++) {
      out[ch][at + j] = src[j];
      exact[at + j] = isExact ? 1 : 0;
    }
  };
  segs.forEach((sg, k) => {
    const L = room(k), at = sg.cut + sg.shift;
    const keep = L > sg.len ? sg.head : L < sg.len ? L - Math.min(smp(FADE), L) : L;
    chans.forEach((c, ch) => write(ch, c.subarray(sg.cut, sg.cut + keep), at, true));
    if (L < sg.len) {
      chans.forEach((c, ch) => {
        const tail = c.slice(sg.cut + keep, sg.cut + L);
        tail.forEach((v, t) => (tail[t] = v * (1 - (t + 1) / tail.length)));
        write(ch, tail, at + keep, false);
      });
    } else if (L > sg.len) {
      // One plan from the mono sum for every channel keeps the stereo image.
      const from = sg.cut + keep, to = sg.cut + sg.len, m = L - keep;
      const mono = new Float32Array(to - from);
      chans.forEach((c) => c.subarray(from, to).forEach((v, i) => (mono[i] += v)));
      const plan = olaPlan(mono, m, rate);
      chans.forEach((c, ch) => write(ch, render(c.subarray(from, to), plan, m), at + keep, false));
    }
  });

  const moved = segs.filter((sg) => sg.shift !== base).length;
  const held = segs.flatMap((sg) => (sg.shift === base ? sg.wants : sg.wants.slice(1)));
  return { chans: out, moved, exact, held };
}
