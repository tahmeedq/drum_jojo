import { useEffect, useRef, useState } from "react";
import { S, emit } from "../engine/state.js";
import { Audio } from "../engine/audio/engine.js";
import { Backing } from "../engine/audio/backing.js";
import { store, saveStore } from "../engine/core/store.js";
import { useRenderOn } from "../hooks/useBus.js";
import "../styles/record.css";

// The real song under song mode, from a file on this computer.
export default function SongAudio() {
  useRenderOn(["backing", "view"]);
  const name = S.mode === "song" && S.song ? S.song.name : null;
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [vol, setVol] = useState(store.volBacking);
  const fileRef = useRef(null);

  useEffect(() => {
    setErr("");
    if (name !== null) Backing.load(name).catch((e) => setErr(e.message));
  }, [name]);

  if (name === null) return null;

  // Resolves true on success; a failure shows its plain-words message.
  const run = (p) => {
    setErr(""); setBusy(true);
    return p.then(() => true, (e) => { setErr(e.message); return false; }).finally(() => setBusy(false));
  };
  const pick = (e) => {
    const f = e.target.files[0];
    e.target.value = "";                 // picking the same file again still fires
    if (!f) return;
    run(Backing.setFile(name, f).then(() => {
      // The click has to sit on top of a full song: 120% unless already louder.
      if (store.volClick < 120) {
        store.volClick = 120; Audio.setClickVolume(120); saveStore();
        emit("mix");                     // the transport's click slider shows the new value
      }
    }));
  };
  return (
    <div className="songaudio">
      <span className="tp-label">Song audio</span>
      <input ref={fileRef} type="file" accept="audio/*" hidden onChange={pick} />
      <button className="mini" disabled={busy} onClick={() => fileRef.current.click()}>
        {Backing.loaded ? "Change file" : "Choose file"}
      </button>
      {Backing.loaded && <>
        <span className="mixval" title={Backing.fileName}>{Backing.fileName}</span>
        <button className="mini" disabled={busy} onClick={() => run(Backing.remove(name))}>Remove</button>
        <OffsetField key={name + "|" + Backing.offsetMs} onCommit={(ms) => run(Backing.setOffset(ms))} />
        <div className="mixrow">
          <span className="mixlbl">Song</span>
          <input type="range" min="0" max="100" value={vol}
            onChange={(e) => { const n = +e.target.value; setVol(n); store.volBacking = n; Backing.setVolume(n); saveStore(); }} />
          <span className="mixval">{vol}</span>
        </div>
      </>}
      {err ? <span className="rec-why rec-err" role="alert">{err}</span>
        : Backing.muteReason && <span className="rec-why">{Backing.muteReason}</span>}
    </div>
  );
}

// Saving the offset rewrites the stored audio, so commit on blur / Enter, not per keystroke.
// A saved offset remounts the field (its key); a failed one puts back the value in use.
function OffsetField({ onCommit }) {
  const [v, setV] = useState(String(Backing.offsetMs));
  const undo = () => setV(String(Backing.offsetMs));
  const commit = () => {
    const n = v.trim() === "" ? NaN : Math.round(+v);
    if (!Number.isFinite(n)) return undo();
    onCommit(n).then((ok) => { if (!ok) undo(); });
  };
  return (
    <label className="bpmrow" title="How far into the file bar 1 starts, in ms (negative if the file starts after bar 1)">
      <span className="tp-label">Offset ms</span>
      <input type="number" step="1" value={v} onChange={(e) => setV(e.target.value)}
        onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
    </label>
  );
}
