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
const HEAD = 0.07;         // attack region the fix never stretches
const MIN_DECAY = 0.035;   // decay it needs behind the head to lengthen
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

// Steepest rise between `from` and `to` (seconds). The rise spans 3 frames,
// so the winning frame only says the attack is somewhere in the 3 ms before
// it; the first sample there clearing a tenth of the rise pins it to well
// under 1 ms. Falls back to the MIDI time `t`.
function onsetOf({ mono, env, frame, rate }, t, from, to) {
  const at = (f) => (f >= 0 ? env[f] : 0);
  const lo = Math.max(0, Math.ceil((from * rate) / frame));
  const hi = Math.min(env.length - 1, Math.floor((to * rate) / frame));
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

// pinSec: the section's first bar line, in seconds from audio sample 0. A
// group on it whose first stroke starts before line + 2 ms is moved so that
// stroke is there, whatever the tolerance (pin: true), so the exported
// section never opens mid-attack.
export function analyze(take, song, { tolMs = 25, pinSec = null } = {}) {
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
  // Each search window stops halfway to the neighbouring MIDI times, so the
  // two strokes of a tight flam find their own attacks.
  const times = [...new Set(take.hits.map((h) => secOf(h.beat)))].sort((a, b) => a - b);
  const rows = take.hits.map((h, i) => {
    const t = secOf(h.beat), k = times.indexOf(t);
    const from = k > 0 ? Math.max(t - SEARCH, (times[k - 1] + t) / 2) : t - SEARCH;
    const to = k < times.length - 1 ? Math.min(t + SEARCH, (t + times[k + 1]) / 2) : t + SEARCH;
    return { i, voice: GM_DRUM_MAP[h.note] ?? null, vel: h.vel, onsetSec: onsetOf(sig, t, from, to) };
  });
  const order = [...rows].sort((a, b) => a.onsetSec - b.onsetSec || a.i - b.i);

  // A constant lag (input delay, a player sitting behind the click) must come
  // off before steps are chosen, or a 60 ms lag reads as all off-grid. Each
  // onset's phase within its own step, averaged on the circle by velocity.
  let cos = 0, sin = 0, stepSum = 0, wSum = 0;
  for (const r of rows) {
    const beat = beatOf(r.onsetSec), sub = subAt(beat), a = 2 * Math.PI * beat * sub, w = r.vel || 1;
    cos += w * Math.cos(a); sin += w * Math.sin(a); stepSum += (w * spb) / sub; wSum += w;
  }
  const lag = wSum && (Math.atan2(sin, cos) / (2 * Math.PI)) * (stepSum / wSum);
  const placed = (r) => beatOf(r.onsetSec - lag);

  const groups = [];
  order.forEach((r, k) => {
    const prev = order[k - 1];
    const step = prev && spb / subAt(placed(prev));
    const join = prev && (r.onsetSec - prev.onsetSec <= GROUP ||
      (r.onsetSec - prev.onsetSec < RIGID * step && nearest(placed(r)) === nearest(placed(prev))));
    if (join) groups.at(-1).push(r);
    else groups.push([r]);
  });

  // Each group's grid target, judged on its anchor.
  const plan = groups.map((members, g) => {
    // The anchor is the loudest stroke that sits on the group's grid line: a
    // louder pickup between the lines must not drag its main stroke off grid.
    const loudest = (list) => list.reduce((a, b) => (b.vel > a.vel ? b : a));
    const onLine = members.filter((r) => {
      const b = placed(r);
      return Math.abs(b - nearest(b)) <= OFF_GRID / subAt(b);
    });
    const lead = loudest(onLine.length ? onLine : members);
    members.forEach((r) => Object.assign(r, { group: g, lead: r === lead }));
    const beat = placed(lead), sub = subAt(beat), grid = nearest(beat);
    let target = grid;
    if (Math.abs(beat - grid) > OFF_GRID / sub) {
      const near = [Math.floor(beat * sub) / sub, Math.ceil(beat * sub) / sub]
        .filter((n) => Math.abs(beat - n) <= 0.5 / sub && lead.voice && written(n, lead.voice))
        .sort((a, b) => Math.abs(beat - a) - Math.abs(beat - b));
      target = near.length ? near[0] : null;
    }
    return { members, lead, gridSec: target === null ? null : secOf(target), target };
  });

  // The slide is the mean miss of the anchors already within tolerance, so
  // the hits that need fixing do not drag the ones that do not.
  const gridded = plan.filter((p) => p.gridSec !== null);
  let offsetSec = lag ? -lag : 0;
  for (let pass = 0; pass < 2; pass++) {
    const near = gridded.filter((p) => Math.abs(p.lead.onsetSec + offsetSec - p.gridSec) * 1000 <= tolMs);
    if (near.length) offsetSec = -near.reduce((s, p) => s + p.lead.onsetSec - p.gridSec, 0) / near.length;
  }

  plan.forEach((p, g) => {
    if (p.gridSec === null) {
      p.members.forEach((r) => Object.assign(r, { targetSec: null, missMs: null, status: "asplayed" }));
      return;
    }
    const onBar = Math.abs(p.target / bpb - Math.round(p.target / bpb)) < 1e-9;
    const targetSec = p.gridSec + (onBar ? BAR_LINE : 0);
    const miss = p.lead.onsetSec + offsetSec - p.gridSec;
    const first = p.members[0].onsetSec, last = p.members.at(-1).onsetSec;
    const prev = plan[g - 1]?.members, prevLast = prev ? prev.at(-1).onsetSec : null;
    const nextFirst = g < plan.length - 1 ? plan[g + 1].members[0].onsetSec : null;
    // The pin is judged and placed on the group's first stroke: a flam grace
    // ahead of the downbeat goes 2 ms after the line and the main stroke
    // lands later by the flam's width, so the file never opens in the grace.
    const pin = pinSec !== null && Math.abs(p.gridSec - pinSec) < 1e-6 && first + offsetSec < pinSec + BAR_LINE;
    const graced = pin && first < p.lead.onsetSec;
    const move = graced ? p.gridSec + BAR_LINE - (first + offsetSec) : targetSec - (p.lead.onsetSec + offsetSec);
    let status = "fix", why;
    if (!pin && Math.abs(miss) * 1000 <= tolMs) status = "ok";
    else if (Math.abs(miss) > MAX_MOVE || (graced && Math.abs(move) > MAX_MOVE)) [status, why] = ["retake", "too far"];
    else if ((prevLast !== null && first + move - prevLast <= NEIGHBOUR) ||
      (nextFirst !== null && nextFirst - (last + move) <= NEIGHBOUR)) [status, why] = ["retake", "crowded"];
    else if (move > 0 && prev && first - prev[0].onsetSec < HEAD + MIN_DECAY) {
      [status, why] = ["retake", "short decay"];
    }
    p.members.forEach((r) => Object.assign(r, {
      targetSec: r.onsetSec + offsetSec + move, missMs: miss * 1000, status, ...(why && { why }),
      ...(pin && status === "fix" && { pin: true }),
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
