import { useRef, useState } from "react";
import { S } from "../engine/state.js";
import { songLoopRange } from "../engine/core/scheduler.js";
import { Recorder } from "../engine/midi/recorder.js";
import { AudioIn } from "../engine/audio/input.js";
import { Session } from "../engine/rec/session.js";
import { sectionsOf, rangeSection, sectionKey } from "../engine/rec/sections.js";
import { useBus, useForceRender, useRenderOn } from "../hooks/useBus.js";
import { useKept } from "../hooks/useKept.js";
import TakeList, { summaryLine } from "./TakeList.jsx";
import TimingView from "./TimingView.jsx";
import RecordSettings from "./RecordSettings.jsx";
import "../styles/record.css";

const DEFAULT = { fixed: true, leave: [] };

// A button whose disabled reason sits beside it as text, not only in a tooltip.
function Act({ why, children, ...props }) {
  return (
    <span className="rec-act">
      <button className="mini" disabled={!!why} {...props}>{children}</button>
      {why && <span className="rec-why">{why}</span>}
    </span>
  );
}

/* Record a section in takes, see each hit against the grid, fix, keep and send. */
export default function RecordPanel() {
  useRenderOn(["view", "songLoop", "recTake", "recState", "recSession", "transport"]);
  const render = useForceRender();
  const song = S.mode === "song" ? S.song : null;
  const [pick, setPick] = useState(null);          // section index, "loop", or null = the playhead's
  const [chosen, setChosen] = useState(null);      // selected take; falls back to the newest
  const [hearing, setHearing] = useState(null);    // { take, fixed } while listening back
  const [ain, setAin] = useState(AudioIn.on);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const opts = useRef(new WeakMap());             // take -> { fixed, leave }: per take, default fix on
  const kept = useKept();
  useBus("recListen", (d) => setHearing(d.take ? d : null));
  useBus("audioIn", (d) => setAin(d.on));
  useBus("recTake", (d) => { if (d.last) setChosen(null); });   // a new pass: show it
  // A new song clears the session's section: start this panel over too.
  useBus("recSession", (d) => {
    setConfirm(false);
    if (d.section === null) { setPick(null); setChosen(null); setErr(""); }
    else if (d.state === "recording") setErr("");
  });

  if (!song) return null;
  const sections = sectionsOf(song), loop = songLoopRange(), loopSec = loop && rangeSection(song, loop.start, loop.end);
  const here = Math.max(0, sections.findIndex((s) => S.songIdx >= s.start && S.songIdx <= s.end));
  const choice = pick === "loop" && !loop ? null : pick;
  const sec = Session.recording ? Session.section
    : choice === "loop" ? loopSec : sections[choice ?? here];
  if (!sec) return null;
  const takes = Session.takesFor(sec);
  const take = takes.includes(chosen) ? chosen : takes.at(-1) || null;
  const o = (take && opts.current.get(take)) || DEFAULT;
  const setOpt = (patch) => { opts.current.set(take, { ...o, ...patch }); setConfirm(false); render(); };
  const analysis = take && Session.analysis(take, sec, { fixed: o.fixed, leave: o.leave });
  const keptHere = kept.list.some((k) => k.key === sectionKey(song.name, sec));

  // Errors come back as plain words from the session and the store.
  const run = (p) => {
    setErr(""); setBusy(true);
    return Promise.resolve().then(p).catch((e) => setErr(e.message)).finally(() => setBusy(false));
  };
  const listenWhy = !take ? "No take yet" : S.playing ? "Stop the song to listen back"
    : take.audio === "pending" ? "Still saving the audio…" : !take.audio ? "No kit sound was recorded" : "";
  const listen = (fixed, fromBar = null) => {
    if (listenWhy) return setErr(listenWhy);
    if (hearing && hearing.take === take && hearing.fixed === fixed && fromBar === null) return Session.stopListen();
    setErr("");
    Session.listen(take, sec, { fixed, leave: o.leave, fromBar });
  };
  // Leaving one hit of a flam or a double leaves its whole group, so undoing it does too.
  const toggle = (i) => {
    const h = analysis.hits.find((x) => x.i === i);
    const group = (j) => analysis.hits.find((x) => x.i === j)?.group;
    setOpt({ leave: h.left ? o.leave.filter((j) => j !== i && group(j) !== h.group) : [...o.leave, i] });
  };
  // Pin the choice, or the panel would follow the playhead away from the takes.
  const record = () => {
    setErr("");
    const r = Session.start(sec);
    if (r.ok) setPick(choice ?? here); else setErr(r.reason);
  };
  const keep = () => run(() => Session.keep(take, sec, { fixed: o.fixed, leave: o.leave })).then(() => setConfirm(false));
  const can = take ? Session.canKeep(take, sec) : { ok: false, reason: "No take yet" };
  const playingLabel = (fixed) => (hearing && hearing.take === take && hearing.fixed === fixed ? "Stop" : null);

  return (
    <section className="recp" aria-label="Record a section">
      <div className="cal-head"><span className="cal-lbl">Record a section</span></div>

      <div className="recp-row">
        <label className="recp-pick">
          <span className="tp-label">Section</span>
          {/* While recording the loop is the session's lead-in + section, so only that shows. */}
          {Session.recording
            ? <select value="rec" disabled><option value="rec">{sec.name} · bars {sec.firstBar}-{sec.lastBar}</option></select>
            : <select value={choice ?? here}
                onChange={(e) => { setPick(e.target.value === "loop" ? "loop" : +e.target.value); setChosen(null); setConfirm(false); }}>
                {sections.map((s, i) => <option key={i} value={i}>{s.name} · bars {s.firstBar}-{s.lastBar}</option>)}
                {loop && <option value="loop">The looped range · bars {loopSec.firstBar}-{loopSec.lastBar}</option>}
              </select>}
        </label>
        {Session.recording
          ? <button className="rec-arm on" onClick={() => Session.stop()}>■ Stop</button>
          : <button className="rec-arm" onClick={record}>● Record</button>}
      </div>

      <RecordSettings recording={Session.recording} onChange={render} />

      {Session.recording && <div className="recp-live" role="status">
        Recording {sec.name}{Recorder.state().live ? `: take ${Recorder.state().takes + 1}` : ""}
      </div>}
      {!ain && <div className="rec-status recp-warn">
        No kit sound coming in. Turn it on under Kit audio in the coach panel on the right (Record takes).
        Takes without it show timing but can't be kept.
      </div>}

      <TakeList takes={takes} selected={take} onSelect={(t) => { setChosen(t); setConfirm(false); }}
        analyse={(t) => Session.analysis(t, sec, opts.current.get(t) || DEFAULT)} />

      {take && <>
        {analysis
          ? <>
              <div className="recp-summary">{summaryLine(analysis.summary)}</div>
              {!o.fixed && <div className="rec-status">Fix timing is off: this take goes out as played, apart from its first downbeat landing on the bar line.</div>}
              <TimingView take={take} sec={sec} song={song} analysis={analysis} onToggle={o.fixed ? toggle : null} onListenFrom={(b) => listen(o.fixed, b)} />
            </>
          : <div className="rec-status">Still saving the audio…</div>}

        <div className="rec-actions">
          <Act why={listenWhy} onClick={() => listen(false)}>{playingLabel(false) || "Listen raw"}</Act>
          <Act why={listenWhy} onClick={() => listen(true)}>{playingLabel(true) || "Listen fixed"}</Act>
          <button className={"mini" + (o.fixed ? " on" : "")} aria-pressed={o.fixed} onClick={() => setOpt({ fixed: !o.fixed })}>
            Fix timing: {o.fixed ? "on" : "off"}
          </button>
          {confirm
            ? <span className="rec-confirm">
                <span>Replace the kept take?</span>
                <button className="mini" disabled={busy} onClick={keep}>Yes</button>
                <button className="mini" onClick={() => setConfirm(false)}>No</button>
              </span>
            : <Act why={can.ok ? (busy ? "Saving…" : "") : can.reason} onClick={() => (keptHere ? setConfirm(true) : keep())}>Keep</Act>}
          <Act why={Session.recording ? "Already recording" : ""} onClick={record}>Retake</Act>
        </div>
      </>}

      <div className="rec-actions">
        <Act why={keptHere ? "" : "Keep a take of this section first"} onClick={() => run(() => Session.send(sec))}>Send to GarageBand</Act>
        <Act why={kept.list.length ? "" : "Keep a take of a section first"} onClick={() => run(() => Session.sendSong())}>Send whole song so far</Act>
      </div>

      {(err || kept.err) && <div className="rec-status rec-err" role="alert">{err || kept.err}</div>}
    </section>
  );
}
