// Timing analysis for a recorded take: where each hit really starts in the
// audio, which grid step it belongs on, and whether moving it there is safe.
// Pure: no DOM, no Web Audio, so it runs under node.

import { GM_DRUM_MAP } from "../data/index.js";
import { beatsPerBar, stepsOfBar } from "./sections.js";

const SEARCH = 0.02;       // onset search, ± around the MIDI time
const MIN_RISE = 0.01;     // below this the audio has no attack worth trusting
const GROUP = 0.05;        // flams and doubles
const RIGID = 0.75;        // of a step: closer same-step hits move together
const OFF_GRID = 0.3;      // of a step: further off is deliberate
const MAX_MOVE = 0.06;
const NEIGHBOUR = 0.02;
const MIN_DECAY = 0.035;
const PRE_CUT = 0.005;
const BAR_LINE = 0.002;    // so an exported file never starts inside an attack

// 1 ms peak envelope of the mono sum.
function envelope({ rate, chans }) {
  const n = chans[0]?.length || 0, frame = Math.max(1, Math.round(rate / 1000));
  const mono = new Float32Array(n);
  for (const c of chans) for (let i = 0; i < n; i++) mono[i] += c[i];
  const env = new Float32Array(Math.ceil(n / frame));
  for (let i = 0; i < n; i++) env[(i / frame) | 0] = Math.max(env[(i / frame) | 0], Math.abs(mono[i]));
  return { mono, env, frame, rate };
}

// Steepest rise near the MIDI time. The rise spans 3 frames, so the winning
// frame only says the attack is somewhere in the 3 ms before it; the first
// sample there clearing a tenth of the rise pins it to well under 1 ms.
function onsetOf({ mono, env, frame, rate }, t) {
  const at = (f) => (f >= 0 ? env[f] : 0);
  const lo = Math.max(0, Math.ceil(((t - SEARCH) * rate) / frame));
  const hi = Math.min(env.length - 1, Math.floor(((t + SEARCH) * rate) / frame));
  let best = -1, rise = MIN_RISE;
  for (let f = lo; f <= hi; f++) {
    const r = at(f) - at(f - 3);
    if (r >= rise && (best < 0 || r > rise)) { best = f; rise = r; }
  }
  if (best < 0) return t;
  const thr = at(best - 3) + rise / 10;
  for (let i = Math.max(0, (best - 3) * frame); i < (best + 1) * frame; i++) {
    if (Math.abs(mono[i]) >= thr) return i / rate;
  }
  return (best * frame) / rate;
}

export function analyze(take, song, { tolMs = 25 } = {}) {
  const bpm = take.bpm || song.bpm, spb = 60 / bpm, bpb = beatsPerBar(song);
  const bars = new Map();
  const bar = (b) => {
    if (!bars.has(b)) bars.set(b, stepsOfBar(song, b));
    return bars.get(b);
  };
  const beatOf = (sec) => take.startBeat + sec / spb;
  const secOf = (beat) => (beat - take.startBeat) * spb;
  const barAt = (beat) => Math.floor(beat / bpb + 1e-9) + 1;
  const subAt = (beat) => bar(barAt(beat)).sub;
  const nearest = (beat) => Math.round(beat * subAt(beat)) / subAt(beat);
  const written = (gridBeat, voice) => {
    const b = barAt(gridBeat), { sub, steps } = bar(b);
    return steps[Math.round((gridBeat - (b - 1) * bpb) * sub)]?.voices.includes(voice);
  };

  const sig = take.hits.length ? envelope(take.audio) : null;
  const rows = take.hits.map((h, i) => ({
    i, voice: GM_DRUM_MAP[h.note] ?? null, vel: h.vel,
    onsetSec: onsetOf(sig, secOf(h.beat)),
  }));
  const order = [...rows].sort((a, b) => a.onsetSec - b.onsetSec || a.i - b.i);

  const groups = [];
  order.forEach((r, k) => {
    const prev = order[k - 1];
    const step = prev && spb / subAt(beatOf(prev.onsetSec));
    const join = prev && (r.onsetSec - prev.onsetSec <= GROUP ||
      (r.onsetSec - prev.onsetSec < RIGID * step &&
        nearest(beatOf(r.onsetSec)) === nearest(beatOf(prev.onsetSec))));
    if (join) groups.at(-1).push(r);
    else groups.push([r]);
  });

  // Each group's grid target, judged on its anchor.
  const plan = groups.map((members, g) => {
    const lead = members.reduce((a, b) => (b.vel > a.vel ? b : a));
    members.forEach((r) => Object.assign(r, { group: g, lead: r === lead }));
    const beat = beatOf(lead.onsetSec), sub = subAt(beat), grid = nearest(beat);
    let target = grid;
    if (Math.abs(beat - grid) > OFF_GRID / sub) {
      const near = [Math.floor(beat * sub) / sub, Math.ceil(beat * sub) / sub]
        .filter((n) => Math.abs(beat - n) <= 0.5 / sub && lead.voice && written(n, lead.voice))
        .sort((a, b) => Math.abs(beat - a) - Math.abs(beat - b));
      target = near.length ? near[0] : null;
    }
    return { members, lead, gridSec: target === null ? null : secOf(target), target };
  });

  const gridded = plan.filter((p) => p.gridSec !== null);
  const offsetSec = gridded.length
    ? -gridded.reduce((s, p) => s + p.lead.onsetSec - p.gridSec, 0) / gridded.length : 0;

  plan.forEach((p, g) => {
    if (p.gridSec === null) {
      p.members.forEach((r) => Object.assign(r, { targetSec: null, missMs: null, status: "asplayed" }));
      return;
    }
    const onBar = Math.abs(p.target / bpb - Math.round(p.target / bpb)) < 1e-9;
    const targetSec = p.gridSec + (onBar ? BAR_LINE : 0);
    const miss = p.lead.onsetSec + offsetSec - p.gridSec;
    const move = targetSec - (p.lead.onsetSec + offsetSec);
    const first = p.members[0].onsetSec, last = p.members.at(-1).onsetSec;
    const prevLast = g > 0 ? plan[g - 1].members.at(-1).onsetSec : null;
    const nextFirst = g < plan.length - 1 ? plan[g + 1].members[0].onsetSec : null;
    let status = "fix", why;
    if (Math.abs(miss) * 1000 <= tolMs) status = "ok";
    else if (Math.abs(miss) > MAX_MOVE) [status, why] = ["retake", "too far"];
    else if ((prevLast !== null && first + move - prevLast <= NEIGHBOUR) ||
      (nextFirst !== null && nextFirst - (last + move) <= NEIGHBOUR)) [status, why] = ["retake", "crowded"];
    else if (move > 0 && prevLast !== null && first - prevLast < MIN_DECAY + PRE_CUT) {
      [status, why] = ["retake", "short decay"];
    }
    p.members.forEach((r) => Object.assign(r, {
      targetSec: r.onsetSec + offsetSec + move, missMs: miss * 1000, status, ...(why && { why }),
    }));
  });

  const summary = { total: rows.length, ok: 0, fix: 0, retake: 0, asplayed: 0 };
  rows.forEach((r) => summary[r.status]++);
  return {
    offsetSec,
    hits: rows.map(({ vel, ...r }) => r),
    summary,
  };
}
