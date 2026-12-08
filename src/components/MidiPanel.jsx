import TimingCheck from "./TimingCheck.jsx";
import { useEffect, useRef, useState } from "react";
import { S, on } from "../engine/state.js";
import { MIDI } from "../engine/midi/midi.js";
import { Recorder, takes } from "../engine/midi/recorder.js";
import { Audio } from "../engine/audio/engine.js";
import { AudioIn } from "../engine/audio/input.js";
import { Session } from "../engine/rec/session.js";
import { store, saveStore } from "../engine/core/store.js";
import { useForceRender } from "../hooks/useBus.js";
import "../styles/a11y.css";

/** Build a screen-reader announcement string for a graded MIDI hit.
 *  @param {"perfect"|"good"|"off"} rating
 *  @param {number} deltaMs  Signed offset in ms (negative = rushing)
 *  @returns {string}
 */
function hitAnnouncement(rating, deltaMs) {
  const label = rating === "perfect" ? "Perfect" : rating === "good" ? "Good" : "Off";
  if (deltaMs == null) return label;
  const abs = Math.abs(Math.round(deltaMs));
  if (abs <= 5) return `${label}, on time`;
  const dir = deltaMs < 0 ? "early (rushing)" : "late (dragging)";
  return `${label}, ${abs} ms ${dir}`;
}

const pct = (ms) => Math.max(-50, Math.min(50, ms)) + 50;   // -50..50ms → 0..100%

export default function MidiPanel() {
  const rerender = useForceRender();
  const ticksRef = useRef(null);
  const needleRef = useRef(null);
  const [on_, setOn] = useState(S.midiOn);
  const [inputs, setInputs] = useState([]);
  const [status, setStatus] = useState(
    MIDI.supported ? "Connect an electronic kit to grade your timing in real time."
                   : "Web MIDI isn't available in this browser — try Chrome or Edge.");
  const [stats, setStats] = useState({ samples: 0 });
  const [offset, setOffset] = useState(store.midiOffset);
  // Aria-live announcement for each graded hit.
  // { msg, seq } — incrementing seq causes the span to remount even when
  // msg text is identical, ensuring screen readers re-announce each hit.
  const [hitAnn, setHitAnn] = useState({ msg: "", seq: 0 });
  const [rec, setRec] = useState(Recorder.state());
  const [quant, setQuant] = useState(false);
  const [hearing, setHearing] = useState(0);   // take number being listened back, 0 = none
  const [ain, setAin] = useState({ on: AudioIn.on, label: AudioIn.label });   // kit audio input
  const [devs, setDevs] = useState([]);
  const [ainErr, setAinErr] = useState("");
  const [discard, setDiscard] = useState(0);   // section takes not kept that "clear" would drop: asking
  const levelRef = useRef(null);

  useEffect(() => {
    const offState = on("midiState", (d) => {
      setOn(d.on); setInputs(d.inputs || []);
      setStatus(d.on
        ? (d.inputs.length ? "Listening: " + d.inputs.join(", ") : "Connected — waiting for a device…")
        : (MIDI.supported ? "Connect an electronic kit to grade your timing in real time."
                          : "Web MIDI isn't available in this browser — try Chrome or Edge."));
    });
    const offStats = on("timingStats", (d) => {
      setStats(d);
      const needle = needleRef.current;
      if (needle) {
        needle.style.left = pct(d.mean) + "%";
        needle.classList.toggle("good", d.samples > 0 && Math.abs(d.mean) <= 20);
      }
    });
    const offHit = on("midiHit", (d) => {
      if (!d.matched || d.deltaMs == null || !ticksRef.current) return;
      // Existing visual tick
      const t = document.createElement("div");
      t.className = "tick " + d.rating + (d.dynOk === false ? " dynbad" : "");
      t.style.left = pct(d.deltaMs) + "%";
      ticksRef.current.appendChild(t);
      setTimeout(() => t.remove(), 1400);
      // Screen-reader announcement — increment seq so span remounts and
      // aria-live fires even if the rating text is unchanged from last hit.
      setHitAnn((prev) => ({ msg: hitAnnouncement(d.rating, d.deltaMs), seq: prev.seq + 1 }));
    });
    const offCal = on("midiCal", (d) => setOffset(d.offset));
    const offRec = on("recState", (d) => setRec(d));
    const offTake = on("recTake", () => setRec(Recorder.state()));
    const offHear = on("recPreview", (d) => setHearing(d.n));
    const offAin = on("audioIn", (d) => setAin(d));
    // Input meter: peak on a -60…0 dBFS scale, written straight to the DOM (~20×/s).
    const offLvl = on("audioLevel", ({ peak }) => {
      const el = levelRef.current; if (!el) return;
      el.style.width = Math.max(0, Math.min(100, (20 * Math.log10(peak + 1e-9) + 60) / 60 * 100)) + "%";
      el.classList.toggle("clip", peak > 0.98);
    });
    // Labels are only readable once the browser has granted audio access.
    if (navigator.mediaDevices) AudioIn.devices().then((d) => { if (d.some((x) => x.label !== "Audio input")) setDevs(d); }).catch(() => {});
    return () => { offState(); offStats(); offHit(); offCal(); offRec(); offTake(); offHear(); offAin(); offLvl(); };
  }, []);

  // Kit audio: "" = off, "ask" = first-time access (opens the default input, then lists the
  // rest and switches to a Roland/V-Drums module if one is there), else a device id.
  const pickInput = async (v) => {
    setAinErr("");
    try {
      if (!v) return AudioIn.close();
      await AudioIn.open(v === "ask" ? undefined : v);
      const d = await AudioIn.devices(); setDevs(d);
      const kit = d.find((x) => /roland|v-?drums|\bv\d\d\b|td-?\d/i.test(x.label));
      if (v === "ask" && kit && kit.id !== store.audioIn) await AudioIn.open(kit.id);
    } catch (err) {
      setAinErr(err.name === "NotAllowedError" ? "Audio access was blocked — allow it in the browser's site settings." : err.message);
    }
  };

  const connect = async () => {
    if (S.midiOn) { MIDI.disable(); return; }
    setStatus("Requesting MIDI access…");
    try { await MIDI.enable(); Audio.setMonitorVolume(store.volMidi); }
    catch (err) { setStatus(err.message); }
  };

  // Timing grade per take; the tightest of two or more graded takes gets a star.
  const grades = new Map(takes.map((t) => [t, Recorder.grade(t)]));
  const graded = takes.filter((t) => grades.get(t));
  const best = graded.length > 1 ? graded.reduce((x, y) => (grades.get(y).mad < grades.get(x).mad ? y : x)) : null;

  const tendency = !stats.samples ? "—"
    : Math.abs(Math.round(stats.mean)) <= 5 ? "Locked in"
    : (stats.mean < 0 ? "−" + Math.abs(Math.round(stats.mean)) + "ms" : "+" + Math.round(stats.mean) + "ms");
  const tendencyTag = !stats.samples ? "" : stats.mean < -5 ? "rushing" : stats.mean > 5 ? "dragging" : "";

  return (
    <section className={"midi-panel" + (on_ ? " active" : "")}>
      <div className="midi-head">
        <div className="midi-title"><span className="midi-ico">🎛️</span><span>E-Drum Timing Coach</span></div>
        <button className={"midi-enable" + (on_ ? " on" : "")} onClick={connect}>
          {on_ ? "Disconnect" : "Connect MIDI"}
        </button>
      </div>
      <div className="midi-status">{status}</div>

      <div className="meter-wrap">
        <div className="meter-scale"><span>RUSH</span><span className="meter-zero">ON TIME</span><span>DRAG</span></div>
        <div className="meter-track">
          <div className="meter-good" />
          <div className="meter-ticks" ref={ticksRef} />
          <div className="meter-needle" ref={needleRef} style={{ left: "50%" }} />
        </div>
      </div>

      <div className="midi-reads">
        <Readout val={stats.samples ? stats.acc + "%" : "—"} lbl="Timing accuracy" />
        <Readout val={tendency} sub={tendencyTag} lbl="Tendency" />
        <Readout val={stats.samples ? "±" + Math.round(stats.spread) + "ms" : "—"} lbl="Consistency" />
        <Readout val={stats.samples ? (stats.dynAcc ?? 0) + "%" : "—"} lbl="Dynamics" />
      </div>

      <div className="midi-rec">
        <div className="cal-head">
          <span className="cal-lbl">Record takes</span>
          <button className={"rec-arm" + (rec.armed ? " on" : "")} onClick={() => Recorder.arm(!rec.armed)}
            title="Arm recording: every play (and every loop pass) becomes a take">
            {rec.armed ? "● REC" : "○ Rec"}
          </button>
        </div>
        <div className="rec-status">
          {rec.armed
            ? (rec.live ? `Recording take ${rec.takes + 1} · ${rec.hits} hit${rec.hits === 1 ? "" : "s"}` : "Armed — press play; each loop pass is a take")
            : ain.on ? "Arm, play along, then export each take as .mid notes and .wav kit audio"
            : "Arm, play along, then export a take as a .mid file for your DAW"}
        </div>
        <div className="rec-audio">
          <label className="rec-audio-lbl" htmlFor="rec-ain">Kit audio</label>
          <select id="rec-ain" value={ain.on ? store.audioIn || "" : ""} onChange={(e) => pickInput(e.target.value)}
            title="Record your module's own sound (e.g. its USB audio) with every take">
            <option value="">Off — MIDI only</option>
            {devs.length ? devs.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)
              : <option value="ask">Choose input…</option>}
          </select>
          {ain.on && <div className="rec-meter" title="Input level"><div ref={levelRef} /></div>}
        </div>
        {ainErr && <div className="rec-status rec-err">{ainErr}</div>}
        {takes.length > 0 && (
          <div className="rec-takes">
            {takes.slice(-5).map((t) => { const [a, b] = Recorder.barsOf(t), g = grades.get(t); return (
              <div className="rec-take" key={t.n}>
                <span className="rec-take-lbl">
                  <span>Take {t.n}{t === best && <span className="rec-best" title="Tightest take — closest to the grid">★</span>}</span>
                  <small>bars {a}–{b} · {t.hits.length} hits{t.audio ? " · audio" : ""}</small>
                  {g && <small className="rec-grade" title={`Average distance from the beat grid over ${g.n} hits (− = ahead of the beat)`}>
                    <b className={"g-" + g.letter}>{g.letter}</b> ±{Math.round(g.mad)}ms
                    {Math.abs(g.bias) >= 3 && ` · ${g.bias < 0 ? "rushes" : "drags"} ${Math.round(Math.abs(g.bias))}ms`}
                  </small>}
                </span>
                <span className="rec-take-btns">
                  <button className="mini" disabled={S.playing}
                    onClick={() => (hearing === t.n ? Recorder.stopPreview() : Recorder.preview(t, { quantize: quant ? 4 : 0 }))}
                    title={S.playing ? "Stop playback to listen back" : "Listen back to this take"}>
                    {hearing === t.n ? "■" : "▶"}
                  </button>
                  {t.hits.length > 0 && <button className="mini" onClick={() => Recorder.download([t], { quantize: quant ? 4 : 0 })} title="Download this take as a Standard MIDI File">.mid</button>}
                  {t.audio && <button className="mini" disabled={!t.audio.chans} onClick={() => Recorder.downloadWav(t)}
                    title={t.audio.chans ? "Download your kit's sound as a WAV starting on the take's first bar" : "Finishing the audio…"}>.wav</button>}
                </span>
              </div>); })}
            <div className="rec-take rec-tools">
              <label className="rec-q"><input type="checkbox" checked={quant} onChange={(e) => setQuant(e.target.checked)} /> quantize to 16ths</label>
              {takes.length > 1 && <button className="mini" onClick={() => Recorder.download(takes.slice(), { quantize: quant ? 4 : 0 })}>all takes .mid</button>}
              {discard
                ? <span className="rec-confirm">
                    <span>Discard {discard} take{discard === 1 ? " that is" : "s that are"} not kept?</span>
                    <button className="mini" onClick={() => { setDiscard(0); Recorder.clear(); }}>Yes</button>
                    <button className="mini" onClick={() => setDiscard(0)}>No</button>
                  </span>
                : <button className="mini" title="Discard all takes"
                    onClick={() => { const n = Session.unkeptCount(); if (n) setDiscard(n); else Recorder.clear(); }}>clear</button>}
            </div>
          </div>
        )}
      </div>

      <TimingCheck button={false} />

      <div className="midi-cal">
        <div className="cal-head">
          <span className="cal-lbl">Latency calibration</span>
          <span className="cal-val">{offset > 0 ? "+" : ""}{offset} ms</span>
        </div>
        <div className="cal-row">
          <input type="range" min="-40" max="120" value={offset}
            onChange={(e) => { setOffset(+e.target.value); MIDI.setOffset(+e.target.value); }} />
          <button className="mini" title="Play a steady groove for a few bars, then click to zero your average"
            disabled={!stats.samples} onClick={() => MIDI.calibrate()}>
            🎯 Auto-zero
          </button>
        </div>
        <div className="cal-hint">Higher = compensates for more input/output delay. Play steadily, then Auto-zero.</div>
      </div>

      <div className="midi-ctrls">
        <button className={"mini" + (S.midiMonitor ? " on" : "")}
          onClick={() => { S.midiMonitor = !S.midiMonitor; store.midiMonitor = S.midiMonitor; saveStore(); rerender(); }}>
          🔈 Hear my hits
        </button>
        <label className="midi-vol" title="Volume of your own hits">
          <span>🎚</span>
          <input type="range" min="0" max="100" defaultValue={store.volMidi}
            onChange={(e) => { store.volMidi = +e.target.value; Audio.setMonitorVolume(store.volMidi); saveStore(); }} />
        </label>
        <button className={"mini" + (S.gradeDynamics ? " on" : "")}
          onClick={() => { S.gradeDynamics = !S.gradeDynamics; rerender(); }} title="Grade accent / ghost velocity">
          🎚 Grade dynamics
        </button>
        <button className="mini" onClick={() => { MIDI.reset(); if (ticksRef.current) ticksRef.current.replaceChildren(); }}>
          ↺ Reset
        </button>
      </div>

      {/* Aria-live region: announces each graded hit to screen readers.
          The inner span is keyed by seq so it remounts on every hit,
          guaranteeing announcement even when the rating text repeats. */}
      <div aria-live="polite" aria-atomic="true" className="sr-only">
        <span key={hitAnn.seq}>{hitAnn.msg}</span>
      </div>
    </section>
  );
}

function Readout({ val, lbl, sub }) {
  return (
    <div className="readout">
      <div className="readout-val">{val}{sub && <span className="readout-sub"> {sub}</span>}</div>
      <div className="readout-lbl">{lbl}</div>
    </div>
  );
}
