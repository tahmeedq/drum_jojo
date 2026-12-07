// Fix timing on the real recording. The whole take slides by its shared
// offset; each mistimed group is cut 5 ms before its first onset and its
// segment placed at the target, sample for sample. Only decays ever change:
// a gap is filled by lengthening a decay from its own frames, never within
// 70 ms of an attack; an overlap ends the outgoing decay with a crossfade
// into the next segment's 5 ms lead-in. Attacks are never stretched, layered
// or crossfaded; a move that would need that is dropped and the group stays
// as played. Pure: no DOM, no Web Audio, so it runs under node.
//
// fixTake(audio, analysis, { leave }) -> {
//   chans          same length and channel count as the input
//   moved          groups moved
//   exact          per output sample, 1 where it is an untouched input sample
//   held           take.hits indexes (every member) of groups analyze() said
//                  to fix that stay as played because no clean move exists.
//                  With the "retake" status, this is the truth for what the
//                  UI shows as "retake".
//   offsetUsedSec  the slide applied: analyze()'s offsetSec, clamped so no
//                  attack leaves the buffer
// }
// `leave` holds take.hits indexes; any member in it leaves its whole group.

const PRE_CUT = 0.005;
const MIN_CUT = 0.02;     // closer cuts merge with the segment before
const ATTACK = 0.02;
const PROTECT = 0.07;     // after the last attack of a segment: never stretched
const MIN_DECAY = 0.035;  // the least decay worth stretching
const MAX_STRETCH = 2;    // a decay may at most double
const END_FADE = 0.02;    // where a slide or move pushes audio off the end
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
  const ons = hits.map((h) => smp(h.onsetSec));

  // The slide, clamped so every attack's first 20 ms stays in the buffer
  // (and clear of the end fade when the slide pushes audio off the end).
  let base = smp(offsetSec);
  if (ons.length && base > 0) base = Math.max(0, Math.min(base, n - smp(ATTACK + END_FADE) - Math.max(...ons)));
  if (ons.length && base < 0) base = Math.max(base, -Math.min(...ons));
  const used = base === smp(offsetSec) ? offsetSec : base / rate;

  // Segments in onset order; the first holds the audio before the first cut.
  const segs = [{ cut: 0, first: 0, last: null, shift: base, own: null, merged: [] }];
  const groups = new Map();
  for (const h of hits) groups.set(h.group, [...(groups.get(h.group) || []), h]);
  for (const g of [...groups.values()].sort((a, b) => a[0].onsetSec - b[0].onsetSec)) {
    const lead = g.find((h) => h.lead), at = g.map((h) => smp(h.onsetSec));
    const first = Math.min(...at), last = Math.max(...at), cut = Math.max(0, first - smp(PRE_CUT));
    const fix = lead.status === "fix" && !g.some((h) => leave.has(h.i));
    const idx = g.map((h) => h.i), prev = segs.at(-1);
    if (cut - prev.cut < smp(MIN_CUT)) {
      prev.last = last;
      if (fix) prev.merged.push(...idx);
      continue;
    }
    const shift = fix ? smp(lead.targetSec - lead.onsetSec + (used - offsetSec)) : base;
    segs.push({ cut, first, last, shift, own: fix ? idx : null, merged: [] });
  }
  segs.forEach((sg, k) => {
    sg.len = (segs[k + 1]?.cut ?? n) - sg.cut;
    sg.hold = sg.last === null ? 0 : sg.last - sg.cut + smp(ATTACK);
    sg.protect = (sg.last ?? sg.cut) - sg.cut + smp(PROTECT);
  });
  const room = (k) => (k < segs.length - 1 ? segs[k + 1].cut + segs[k + 1].shift - segs[k].cut - segs[k].shift : segs[k].len);

  // The segment whose move must go, or null when segment k places cleanly:
  // a shortened segment keeps its attacks, a lengthened one has at least
  // 35 ms of decay beyond the protected head and at most doubles it, and a
  // moved attack stays inside the buffer.
  const bad = (k) => {
    const sg = segs[k], L = room(k), next = segs[k + 1];
    const blame = next && next.shift !== base ? next : sg;
    const tail = sg.len - sg.protect;
    if (L < sg.len && L < sg.hold) return blame;
    if (L > sg.len && (tail < smp(MIN_DECAY) || L - sg.protect > MAX_STRETCH * tail)) return blame;
    if (sg.shift !== base && sg.last !== null) {
      const end = n - (k === segs.length - 1 && sg.shift > 0 ? smp(END_FADE) : 0);
      if (sg.first + sg.shift < 0 || sg.last + sg.shift + smp(ATTACK) > end) return sg;
    }
    return null;
  };
  for (let k = 0; k < segs.length; ) {
    const drop = bad(k);
    if (!drop) { k++; continue; }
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
    const L = room(k), at = sg.cut + sg.shift, keep = L > sg.len ? sg.protect : Math.min(L, sg.len);
    chans.forEach((c, ch) => write(ch, c.subarray(sg.cut, sg.cut + keep), at, true));
    if (L > sg.len) {
      // One plan from the mono sum for every channel keeps the stereo image.
      const from = sg.cut + keep, to = sg.cut + sg.len, m = L - keep;
      const mono = new Float32Array(to - from);
      chans.forEach((c) => c.subarray(from, to).forEach((v, i) => (mono[i] += v)));
      const plan = olaPlan(mono, m, rate);
      chans.forEach((c, ch) => write(ch, render(c.subarray(from, to), plan, m), at + keep, false));
    }
  });

  // A shortened decay carries on under the next segment's lead-in, fading
  // out as the lead-in fades in, so neither stops dead before the attack.
  segs.forEach((sg, k) => {
    const L = room(k), next = segs[k + 1];
    if (L >= sg.len) return;
    const xf = next.first - next.cut, at = sg.cut + sg.shift + L;
    for (let t = 0; t < xf; t++) {
      const d = at + t, g = (t + 1) / (xf + 1);
      if (d < 0 || d >= n) continue;
      chans.forEach((c, ch) => (out[ch][d] = out[ch][d] * g + c[sg.cut + L + t] * (1 - g)));
      exact[d] = 0;
    }
  });

  // Audio pushed off the end fades out rather than stopping dead.
  const last = segs.at(-1);
  if (last.cut + last.shift + last.len > n) {
    const e = Math.min(n, smp(END_FADE));
    for (let d = n - e; d < n; d++) {
      out.forEach((o) => (o[d] *= (n - 1 - d) / e));
      exact[d] = 0;
    }
  }

  return {
    chans: out,
    moved: segs.filter((sg) => sg.shift !== base).length,
    exact,
    held: segs.flatMap((sg) => [...(sg.own && sg.shift === base ? sg.own : []), ...sg.merged]).sort((a, b) => a - b),
    offsetUsedSec: used,
  };
}
