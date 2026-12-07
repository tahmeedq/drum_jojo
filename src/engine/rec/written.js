// A kept take as the written part: the pads the kit reported, on the steps
// the timing check heard them at. Nothing is guessed from the sound.
// Saved bars live in store.written[songName][partIndex] = { sub, tracks }
// and are laid over the built-in song each time it is opened.

const ACCENT = 0.85, GHOST = 0.45;   // of the take's loudest hit
const REST = "hat";                  // a bar with no hits still needs one track

const oneBarEach = (song, sec) => {
  for (let i = sec.start; i <= sec.end; i++) {
    const p = song.parts[i];
    if (!p || (p.bars || 1) !== 1 || !p.pattern || (p.pattern.bars || 1) !== 1) return false;
  }
  return true;
};

export function canWrite(song, sec) {
  if (!song || !sec) return { ok: false, reason: "No section" };
  if (!oneBarEach(song, sec)) return { ok: false, reason: "This song's bars are not written one by one" };
  return { ok: true };
}

// rows: analyze().hits; vels[row.i]: that hit's velocity. One { sub, tracks }
// per bar of the section. A hit goes on the nearest 32nd; a bar with a hit
// between the 16ths is written in 32nds, the others in 16ths.
export function barsFromHits(rows, vels, { startBeat, bpm, beats, offsetSec }, sec) {
  const spb = 60 / bpm, count = sec.lastBar - sec.firstBar + 1, per = beats * 8;
  const top = Math.max(1, ...rows.map((r) => vels[r.i] || 0));
  const cells = Array.from({ length: count }, () => ({}));   // bar -> voice -> step32 -> vel
  for (const r of rows) {
    if (!r.voice) continue;
    const sec0 = r.targetSec ?? r.onsetSec + offsetSec;
    const s32 = Math.round((startBeat + sec0 / spb) * 8) - (sec.firstBar - 1) * per;
    const bar = Math.floor(s32 / per);
    if (s32 < 0 || bar >= count) continue;
    const row = (cells[bar][r.voice] ||= {}), step = s32 - bar * per, vel = vels[r.i] || 1;
    row[step] = Math.max(row[step] || 0, vel);
  }
  return cells.map((voices) => {
    const fine = Object.values(voices).some((row) => Object.keys(row).some((s) => s % 2));
    const sub = fine ? 8 : 4, div = fine ? 1 : 2, tracks = {};
    for (const [voice, row] of Object.entries(voices)) {
      const line = new Array(beats * sub).fill(".");
      for (const [s, vel] of Object.entries(row)) {
        line[s / div] = vel >= ACCENT * top ? "X" : vel <= GHOST * top ? "o" : "x";
      }
      tracks[voice] = line.join("");
    }
    if (!Object.keys(tracks).length) tracks[REST] = ".".repeat(beats * sub);
    return { sub, tracks };
  });
}

const originals = new WeakMap();   // part -> the pattern the song shipped with

const clean = (p) => Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("_")));

// Lays the saved bars over `song` (in place). Safe to call again.
export function applyWritten(song, saved) {
  const mine = saved?.[song.name];
  if (!mine) return;
  for (const [idx, bar] of Object.entries(mine)) {
    const part = song.parts[idx];
    if (!part || !bar?.tracks || !oneBarEach(song, { start: +idx, end: +idx })) continue;
    if (!originals.has(part)) originals.set(part, part.pattern);
    part.pattern = { ...clean(originals.get(part)), sub: bar.sub, tracks: { ...bar.tracks } };
  }
}

// Puts the shipped bars back for these part indexes and forgets the saved ones.
export function clearWritten(song, saved, idxs) {
  for (const idx of idxs) {
    const part = song.parts[idx];
    if (part && originals.has(part)) { part.pattern = originals.get(part); originals.delete(part); }
    if (saved?.[song.name]) delete saved[song.name][idx];
  }
}

// Part indexes of the section that hold a saved bar.
export const writtenIn = (song, saved, sec) => {
  const mine = saved?.[song.name] || {}, out = [];
  for (let i = sec.start; i <= sec.end; i++) if (mine[i]) out.push(i);
  return out;
};
