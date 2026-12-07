import { useState } from "react";
import { store, saveStore } from "../engine/core/store.js";

const LOCKED = "Stop recording to change it";

/* The recorder's settings. The session reads them from the store when it
   starts or measures, so a change counts from the next take or analysis.
   `onChange` re-renders the panel, which re-measures the selected take.
   Lead-in and muting are only read at the start of a recording, so they are
   locked while one runs. */
export default function RecordSettings({ recording, onChange }) {
  const [tol, setTol] = useState(store.recTolMs);   // shown live while dragging
  const set = (k, v) => { store[k] = v; saveStore(); onChange(); };
  // Measuring a take is heavy: save and re-measure once the slider is let go.
  const commitTol = () => { if (tol !== store.recTolMs) set("recTolMs", tol); };
  return (
    <details className="recp-set">
      <summary>Settings</summary>
      <div className="recp-set-row">
        <label>
          How strict
          <input type="range" min="15" max="40" step="1" value={tol} aria-valuetext={`${tol} ms`}
            onChange={(e) => setTol(+e.target.value)} onPointerUp={commitTol} onKeyUp={commitTol} onBlur={commitTol} />
          <span>{tol} ms</span>
        </label>
        <span className="rec-act">
          <label>
            Lead-in
            <select value={store.recLeadBars} disabled={recording} onChange={(e) => { set("recLeadBars", +e.target.value); e.target.blur(); }}>
              <option value={1}>1 bar</option>
              <option value={2}>2 bars</option>
            </select>
          </label>
          {recording && <span className="rec-why">{LOCKED}</span>}
        </span>
        <span className="rec-act">
          <label>
            <input type="checkbox" checked={store.recMuteWritten} disabled={recording}
              onChange={(e) => set("recMuteWritten", e.target.checked)} />
            Mute written part while recording
          </label>
          {recording && <span className="rec-why">{LOCKED}</span>}
        </span>
      </div>
      <div className="rec-why">Hits within {tol} ms of the beat count as on time.</div>
    </details>
  );
}
