import { Recorder } from "../engine/midi/recorder.js";

// "42 of 58 on time, 11 fixable, 5 need a retake". Hits off the grid on
// purpose count as on time; hits the owner left as played get their own count.
export function summaryLine(s) {
  return `${s.ok + s.asplayed} of ${s.total} on time, ${s.fix} fixable, ${s.retake} need${s.retake === 1 ? "s" : ""} a retake` +
    (s.left ? `, ${s.left} left as played` : "");
}

/* This section's takes, newest first. `line(take)` is the text under each
   take; `short(take)` is why a take stopped part way can't be kept (it shows
   greyed, still selectable to listen to). */
export default function TakeList({ takes, selected, onSelect, line, short, empty }) {
  if (!takes.length) return <div className="rec-status">{empty}</div>;
  return (
    <div className="rec-takes">
      {takes.slice().reverse().map((t) => {
        const g = Recorder.grade(t), why = short(t);
        return (
          <button key={t.n} className={"rec-take recp-take" + (t === selected ? " on" : "") + (why ? " short" : "")}
            aria-pressed={t === selected} onClick={() => onSelect(t)}>
            <span className="rec-take-lbl">
              <span>Take {t.n}</span>
              <small>{why || line(t)}</small>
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
