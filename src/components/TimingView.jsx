import { ROWS } from "../engine/data/index.js";
import { beatsPerBar, stepsOfBar } from "../engine/rec/sections.js";

// Why a hit can't be moved, in words.
const WHY = {
  "too far": "too far off to move",
  crowded: "too close to the hit next to it",
  "short decay": "not enough ring before it to stretch",
  "can't move cleanly": "can't be moved cleanly",
};
// Shape carries the status as well as colour: filled = on time, arrows = early/late
// (hollow when left as played), cross = retake, diamond = deliberately off the grid.
const GLYPH = { ok: "●", early: "◀", late: "▶", earlyleft: "◁", lateleft: "▷", retake: "✕", asplayed: "◆" };

const voiceName = (v) => (ROWS.find((r) => r.id === v)?.label || v || "unknown pad").toLowerCase();
const ms = (m) => `${Math.abs(Math.round(m))} ms ${m < 0 ? "early" : "late"}`;
const signed = (m) => (m > 0 ? "+" : m < 0 ? "−" : "") + Math.abs(Math.round(m));

function look(h, left) {
  if (h.status === "fix") {
    const dir = h.missMs < 0 ? "early" : "late";
    return {
      cls: dir + (left ? " left" : "") + (h.pin ? " pin" : ""),
      glyph: GLYPH[dir + (left ? "left" : "")],
      what: h.pin ? "always moves onto the bar line, locked" : left ? "left as played" : "will be fixed",
    };
  }
  if (h.status === "retake") return { cls: "retake", glyph: GLYPH.retake, what: "redo, " + (WHY[h.why] || "can't be moved") };
  if (h.status === "asplayed") return { cls: "asplayed", glyph: GLYPH.asplayed, what: "off the grid on purpose, kept as played" };
  return { cls: "ok", glyph: GLYPH.ok, what: "on time" };
}

/* The selected take, bar by bar, against the written grid. Only the section's
   own bars are drawn: the lead-in and the ring-out are left out. A hit sits in
   the row of the beat it was aimed at, drawn at its real time, so an early
   downbeat overhangs its own bar's left edge instead of ending the bar before.
   Fix dots are
   buttons that toggle "leave as played" (plain marks when onToggle is null, as
   with Fix off nothing moves); the bar number plays from that bar. A take
   stopped part way shows the bars it reached. */
export default function TimingView({ take, sec, song, analysis, onToggle, onListenFrom, onRedo, redoWhy, legend = true, quiet = false, hot = [] }) {
  const bpb = beatsPerBar(song), spb = 60 / take.bpm;
  const lastBar = Math.min(sec.lastBar, Math.floor((take.endBeat - 1e-6) / bpb) + 1);
  const bars = [];
  for (let b = sec.firstBar; b <= lastBar; b++) bars.push({ bar: b, sub: stepsOfBar(song, b).sub, hits: [] });
  let before = 0, after = 0;
  for (const h of analysis.hits) {
    const real = (h.onsetSec + analysis.offsetSec) / spb, aimed = h.missMs === null || h.missMs === undefined ? 0 : h.missMs / 1000 / spb;
    const beat = take.startBeat + real, bar = Math.floor((beat - aimed) / bpb + 1e-6) + 1;
    const row = bars[bar - sec.firstBar];
    if (row) row.hits.push({ ...h, pos: (beat - (bar - 1) * bpb) / bpb });
    else if (bar < sec.firstBar) before++;
    else after++;
  }
  // Lanes for the voices drawn in these bars only, the same in every row.
  const drawn = bars.flatMap((b) => b.hits);
  const voices = ROWS.map((r) => r.id).filter((v) => drawn.some((h) => h.voice === v));
  const lane = (v) => Math.max(0, voices.indexOf(v));
  const lanes = Math.max(1, voices.length);
  // A pickup just before the first bar line must not vanish without a word.
  const count = (n, where) => `${n} hit${n === 1 ? "" : "s"} ${where} ${n === 1 ? "is" : "are"} not shown`;
  const hidden = [before && count(before, "in the lead-in"), after && count(after, "after the section")].filter(Boolean);

  return (
    <div className="tv" style={{ "--lanes": lanes }}>
      {legend && <div className="tv-legend" aria-hidden="true">
        <span className="ok">{GLYPH.ok} on time</span>
        <span className="early">{GLYPH.early} early</span>
        <span className="late">{GLYPH.late} late</span>
        <span className="left">{GLYPH.earlyleft}{GLYPH.lateleft} left as played</span>
        <span className="retake">{GLYPH.retake} redo</span>
        <span className="asplayed">{GLYPH.asplayed} off the grid</span>
      </div>}
      {!quiet && hidden.length > 0 && <div className="tv-hidden">{hidden.join("; ")}</div>}
      {onToggle && voices.length > 0 && <div className="tv-voices">Click a late or early mark to leave it as played.</div>}
      {bars.map(({ bar, sub, hits }) => {
        const timed = hits.filter((h) => h.missMs !== null && h.missMs !== undefined);
        const worst = timed.length ? timed.reduce((a, h) => (Math.abs(h.missMs) > Math.abs(a.missMs) ? h : a)) : null;
        return (
          <div className="tv-row" key={bar}>
            <button className="tv-bar" onClick={() => onListenFrom(bar)} aria-label={`Listen from bar ${bar}`}
              title={`Listen from bar ${bar}`}>{bar}</button>
            <div className="tv-lanes" aria-hidden="true">
              {voices.map((v) => <span key={v}>{ROWS.find((r) => r.id === v)?.label || v}</span>)}
            </div>
            <div className="tv-track">
              {Array.from({ length: sub * bpb }, (_, k) => (
                <i key={k} className={"tv-tick" + (k % sub === 0 ? " beat" : "")} style={{ left: (k / (sub * bpb)) * 100 + "%" }} />
              ))}
              {hits.map((h) => {
                const l = look(h, !!h.left);
                const name = `${voiceName(h.voice)}, ${h.missMs === null || h.missMs === undefined ? "" : ms(h.missMs) + ", "}${l.what}`;
                const style = { left: h.pos * 100 + "%", top: `calc(${(lane(h.voice) + 0.5) / lanes} * 100%)` };
                return h.status === "fix" && !h.pin && onToggle
                  ? <button key={h.i} className={"tv-dot " + l.cls} style={style} title={name} aria-label={name}
                      onClick={() => onToggle(h.i)}>{l.glyph}</button>
                  : <span key={h.i} className={"tv-dot " + l.cls} style={style} title={name} role="img" aria-label={name}>
                      {l.glyph}{h.pin && <small className="tv-lock" aria-hidden="true">🔒</small>}
                    </span>;
              })}
            </div>
            <span className="tv-worst" title="Furthest off in this bar, ms">{worst ? signed(worst.missMs) : ""}</span>
            {onRedo && <button className={"mini tv-redo" + (hot.includes(bar) ? " hot" : "")} disabled={!!redoWhy} title={redoWhy || `Record bar ${bar} again and swap only that bar`}
              onClick={() => onRedo(bar)}>Redo bar {bar}</button>}
          </div>
        );
      })}
    </div>
  );
}
