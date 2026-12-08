import { Calibrate } from "../engine/midi/calibrate.js";
import { useRenderOn } from "../hooks/useBus.js";
import "../styles/record.css";

const SPAN = 60;   // ms shown either side of the click
const word = (ms) => (Math.abs(ms) < 3 ? "on the click" : `${Math.abs(ms)} ms ${ms > 0 ? "late" : "early"}`);

// The timing check: a strip with the click in the middle and a dot per hit.
export default function TimingCheck({ why, button = true }) {
  useRenderOn(["calib"]);
  const { phase, hits, need, offset, result } = Calibrate.state();
  if (phase === "idle") return !button ? null : (
    <div className="recp-connect">
      <button className="mini" disabled={!!why} onClick={() => Calibrate.start()}>Check timing</button>
      <span className="rec-why">{why || "Hit along with a click to set the kit's delay."}</span>
    </div>
  );
  const last = hits.at(-1);
  return (
    <div className="tc" role="status">
      <div className="tc-msg">
        {phase === "measure" && <>Hit any pad on each click. <b>{hits.length} of {need}</b></>}
        {phase === "check" && <>Delay set to {offset} ms. Keep going to check it. <b>{hits.length} of {need}</b></>}
        {phase === "done" && <>Done. Delay set to <b>{offset} ms</b>. Your hits landed within <b>{result.within} ms</b> of the click{Math.abs(result.avg) >= 8 ? `, about ${word(result.avg)} on average. Check again to tighten it` : ""}.</>}
      </div>
      <div className="tc-strip" aria-hidden="true">
        <span className="tc-mid" />
        {hits.map((ms, i) => (
          <span key={i} className={"tc-dot" + (i === hits.length - 1 ? " new" : "") + (Math.abs(ms) <= 25 ? " ok" : "")}
            style={{ left: `${50 + Math.max(-SPAN, Math.min(SPAN, ms)) / SPAN * 50}%` }} />
        ))}
        <small className="tc-l">early</small><small className="tc-r">late</small>
      </div>
      <div className="tc-foot">
        <span>{last === undefined ? " " : `Last hit: ${word(last)}`}</span>
        {phase === "done"
          ? <button className="mini" onClick={() => Calibrate.start()}>Check again</button>
          : <button className="mini" onClick={() => Calibrate.stop()}>Stop</button>}
      </div>
    </div>
  );
}
