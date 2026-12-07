// Sections and bar numbers for the section recorder. Part 1 of a song is
// bar 1, so these numbers match the DAW the takes are dropped into.

const barsOf = (part) => part.bars || 1;

// "Intro · 3 (bass)" belongs to "Intro"; a label without the dot is its own section.
export const sectionName = (label) => label.split(" · ")[0];

export function barOfPart(song, idx) {
  let bar = 1;
  for (let i = 0; i < idx; i++) bar += barsOf(song.parts[i]);
  return bar;
}

export function rangeSection(song, start, end) {
  const firstBar = barOfPart(song, start);
  const lastBar = barOfPart(song, end + 1) - 1;
  return { name: `bars ${firstBar}-${lastBar}`, start, end, firstBar, lastBar, bars: lastBar - firstBar + 1 };
}

export function sectionsOf(song) {
  const out = [];
  song.parts.forEach((part, i) => {
    const name = sectionName(part.label), last = out.at(-1);
    if (last && last.name === name) last.end = i;
    else out.push({ name, start: i, end: i });
  });
  return out.map((s) => ({ ...rangeSection(song, s.start, s.end), name: s.name }));
}

export const sectionKey = (songName, sec) => `${songName}|${sec.firstBar}|${sec.lastBar}`;

export const beatsPerBar = (song) => song.parts[0]?.pattern?.beats || 4;

// Written notes of one bar. Only inline patterns are read; parts that point
// at a library groove (ref/src) come back as an empty bar of 16ths.
export function stepsOfBar(song, bar) {
  const bpb = beatsPerBar(song);
  let first = 1, part;
  for (part of song.parts) {
    if (bar < first + barsOf(part)) break;
    first += barsOf(part);
  }
  const pat = part?.pattern?.tracks ? part.pattern : { sub: 4, beats: bpb, tracks: {} };
  const sub = pat.sub || 4, perBar = sub * (pat.beats || bpb);
  // A pattern shorter than its part loops, so wrap the bar inside it.
  const off = ((bar - first) % (pat.bars || 1)) * perBar;
  const steps = Array.from({ length: perBar }, (_, step) => ({
    step,
    beat: (bar - 1) * bpb + step / sub,
    voices: Object.keys(pat.tracks).filter((v) => (pat.tracks[v][off + step] || ".") !== "."),
  }));
  return { sub, steps };
}
