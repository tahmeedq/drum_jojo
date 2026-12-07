import { store, saveStore } from "../engine/core/store.js";

/* The recorder's settings. The session reads them from the store when it
   starts or measures, so a change counts from the next take or analysis.
   `onChange` re-renders the panel, which re-measures the selected take. */
export default function RecordSettings({ recording, onChange }) {
  const set = (k, v) => { store[k] = v; saveStore(); onChange(); };
  return (
    <details className="recp-set">
      <summary>Settings</summary>
      <div className="recp-set-row">
        <label>
          How strict
          <input type="range" min="15" max="40" step="1" value={store.recTolMs}
            aria-valuetext={`${store.recTolMs} ms`} onChange={(e) => set("recTolMs", +e.target.value)} />
          <span>{store.recTolMs} ms</span>
        </label>
        <span className="rec-act">
          <label>
            Lead-in
            <select value={store.recLeadBars} disabled={recording} onChange={(e) => { set("recLeadBars", +e.target.value); e.target.blur(); }}>
              <option value={1}>1 bar</option>
              <option value={2}>2 bars</option>
            </select>
          </label>
          {recording && <span className="rec-why">Stop recording to change it</span>}
        </span>
        <label>
          <input type="checkbox" checked={store.recMuteWritten} onChange={(e) => { set("recMuteWritten", e.target.checked); e.target.blur(); }} />
          Mute written part while recording
        </label>
      </div>
      <div className="rec-why">Hits within {store.recTolMs} ms of the beat count as on time.</div>
    </details>
  );
}
