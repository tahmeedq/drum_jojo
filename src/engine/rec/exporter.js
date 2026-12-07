// Kept takes turned into audio for the DAW: one file per section that drops
// in at its bar, and one file of the whole song from bar 1. Pure: the caller
// writes the WAV (wavBytes) and downloads it.

const END_FADE_SEC = 0.02;

const secToSamples = (sec, rate) => Math.round(sec * rate);
const sectionSec = (k) => (k.sec.bars * k.beats * 60) / k.bpm;

// From the section's first bar line, `len` samples, past which the take must
// not end: a short take would otherwise slide the next section's drums.
function cut(k, len) {
  const from = secToSamples((k.leadBeats * 60) / k.bpm, k.rate);
  if (k.chans[0].length < from + secToSamples(sectionSec(k), k.rate)) throw new Error("take is shorter than the section");
  return k.chans.map((c) => c.slice(from, Math.min(c.length, from + len)));
}

function fadeOut(chans, rate) {
  const n = chans[0].length, fade = Math.min(n, secToSamples(END_FADE_SEC, rate));
  for (const c of chans) for (let i = n - fade; i < n; i++) c[i] *= (n - 1 - i) / fade;
  return chans;
}

export function resample(chans, from, to) {
  if (from === to) return chans;
  return chans.map((c) => {
    const out = new Float32Array(Math.round((c.length * to) / from));
    for (let i = 0; i < out.length; i++) {
      const x = (i * from) / to, j = Math.floor(x), f = x - j;
      out[i] = (c[j] ?? 0) * (1 - f) + (c[j + 1] ?? 0) * f;
    }
    return out;
  });
}

export function sectionAudio(k) {
  return { rate: k.rate, chans: fadeOut(cut(k, secToSamples(sectionSec(k), k.rate)), k.rate) };
}

// Each section keeps up to a bar of ring-out, summed over the start of what
// follows so a crash across a section line is not cut. The file runs a bar
// past the song's last bar so the last section's ring-out is not cut either.
export function songAudio(keptList, { totalBars, beats, bpm }) {
  if (!keptList.length) return null;
  const rate = keptList[0].rate, bar = (beats * 60) / bpm;
  const nCh = Math.max(...keptList.map((k) => k.chans.length));
  const out = Array.from({ length: nCh }, () => new Float32Array(secToSamples((totalBars + 1) * bar, rate)));
  for (const k of keptList) {
    const src = resample(fadeOut(cut(k, secToSamples(sectionSec(k) + bar, k.rate)), k.rate), k.rate, rate);
    const at = secToSamples((k.sec.firstBar - 1) * bar, rate);
    out.forEach((o, c) => {
      const s = src.length === 1 ? src[0] : src[c];
      if (!s) return;
      const n = Math.min(s.length, o.length - at);
      for (let i = 0; i < n; i++) o[at + i] += s[i];
    });
  }
  return { rate, chans: out };
}

const safe = (s) => s.replace(/[^A-Za-z0-9 _-]/g, "-");

export const sectionFileName = (songName, sec) => `${safe(songName)}_${safe(sec.name)}_drop-at-bar-${sec.firstBar}.wav`;

export const songFileName = (songName) => `${safe(songName)}_drums_drop-at-bar-1.wav`;
