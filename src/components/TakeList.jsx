import { Recorder } from "../engine/midi/recorder.js";

// "42 of 58 on time, 11 fixable, 5 need a retake". Hits off the grid on
// purpose count as on time; hits the owner left as played get their own count.
export function summaryLine(s) {
  return `${s.ok + s.asplayed} of ${s.total} on time, ${s.fix} fixable, ${s.retake} need${s.retake === 1 ? "s" : ""} a retake` +
    (s.left ? `, ${s.left} left as played` : "");
}

/* This section's takes, newest first. `analyse(take)` is null while its audio saves. */
export default function TakeList({ takes, selected, onSelect, analyse }) {
  if (!takes.length) return <div className="rec-status">No takes of this section yet. Press Record and play it through.</div>;
  return (
    <div className="rec-takes">
      {takes.slice().reverse().map((t) => {
        const a = analyse(t), g = Recorder.grade(t);
        return (
          <button key={t.n} className={"rec-take recp-take" + (t === selected ? " on" : "")}
            aria-pressed={t === selected} onClick={() => onSelect(t)}>
            <span className="rec-take-lbl">
              <span>Take {t.n}</span>
              <small>{a ? summaryLine(a.summary) : "Still saving the audio…"}</small>
            </span>
            {g && <small className="rec-grade" title={`Average distance from the beat grid over ${g.n} hits`}>
              <b className={"g-" + g.letter}>{g.letter}</b> ±{Math.round(g.mad)}ms
            </small>}
          </button>
        );
      })}
    </div>
  );
}
