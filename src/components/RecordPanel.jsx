import { useEffect, useRef, useState } from "react";
import { S } from "../engine/state.js";
import { songLoopRange, setSongLoop } from "../engine/core/scheduler.js";
import { Recorder } from "../engine/midi/recorder.js";
import { AudioIn } from "../engine/audio/input.js";
import { Session, covers, overlapping, barsSection } from "../engine/rec/session.js";
import { sectionsOf, rangeSection } from "../engine/rec/sections.js";
import { useBus, useForceRender, useRenderOn } from "../hooks/useBus.js";
import { useKept } from "../hooks/useKept.js";
import TakeList, { summaryLine } from "./TakeList.jsx";
import TimingView from "./TimingView.jsx";
import RecordSettings from "./RecordSettings.jsx";
import "../styles/record.css";

const DEFAULT = { fixed: true, leave: [] };
const SHORT = "Stopped before the section ended";
const NO_HITS = "No MIDI hits: timing can't be checked. This take goes out as played.";
const AFTER_STOP = "Checking timing after you stop";
const CHECKING = "Checking timing…";

const bars = (sec) => `${sec.firstBar}-${sec.lastBar}`;
const list = (xs) => (xs.length < 2 ? xs[0] : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const savedOn = (t) => new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

// A button whose disabled reason sits beside it as text, not only in a tooltip.
function Act({ why, cls = "", children, ...props }) {
  return (
    <span className="rec-act">
      <button className={"mini" + cls} disabled={!!why} {...props}>{children}</button>
      {why && <span className="rec-why">{why}</span>}
    </span>
  );
}

/* Record a section in takes, see each hit against the grid, fix, keep and send. */
export default function RecordPanel() {
  useRenderOn(["view", "songLoop", "recTake", "recState", "recSession", "transport", "recAnalysis"]);
  const render = useForceRender();
  const song = S.mode === "song" ? S.song : null;
  const [pick, setPick] = useState(null);          // section index, "loop", or null = the playhead's
  const [asked, setAsked] = useState(false);       // a section was picked or Record pressed
  const [chosen, setChosen] = useState(null);      // selected take; falls back to the newest
  const [hearing, setHearing] = useState(null);    // { take, fixed } while listening back (a take or a kept take)
  const [ain, setAin] = useState(AudioIn.on);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false);   // Keep would replace kept takes: asking
  const [removing, setRemoving] = useState(null);  // key of the kept take whose removal is being asked
  const [copyBar, setCopyBar] = useState({});      // kept key -> the bar typed into "Copy to bar"
  const [back, setBack] = useState(null);          // the section a "Redo bar" came from: Keep returns there
  const [note, setNote] = useState("");
  const [writing, setWriting] = useState(null);    // key of the kept take whose "written part" is being asked
  const [busy, setBusy] = useState(false);
  const opts = useRef(new WeakMap());             // take -> { fixed, leave }: per take, default fix on
  const want = useRef([]);                        // takes to measure once idle, selected first
  const kept = useKept();
  useBus("recListen", (d) => setHearing(d.take ? d : null));
  useBus("audioIn", (d) => setAin(d.on));
  useBus("recTake", (d) => { if (d.last) setChosen(null); });   // a new pass: show it
  // A new song clears the session's section: start this panel over too.
  useBus("recSession", (d) => {
    setConfirm(false); setRemoving(null);
    if (d.section === null) { setPick(null); setChosen(null); setErr(""); setAsked(false); }
    else if (d.state === "recording") setErr("");
  });
  // Measuring is heavy: never in a render, never while the transport runs.
  want.current = [];
  useEffect(() => { if (want.current.length) Session.warm(want.current); });

  if (!song) return null;
  const sections = sectionsOf(song), loop = songLoopRange(), loopSec = loop && rangeSection(song, loop.start, loop.end);
  const here = Math.max(0, sections.findIndex((s) => S.songIdx >= s.start && S.songIdx <= s.end));
  const choice = pick === "loop" && !loop ? null : pick;
  const sec = Session.recording ? Session.section
    : choice === "loop" ? loopSec : sections[choice ?? here];
  if (!sec) return null;
  const takes = Session.takesFor(sec);
  const take = takes.includes(chosen) ? chosen : takes.at(-1) || null;
  const optsOf = (t) => opts.current.get(t) || DEFAULT;
  const o = (take && optsOf(take)) || DEFAULT;
  const setOpt = (patch) => { opts.current.set(take, { ...o, ...patch }); setConfirm(false); render(); };
  const ready = (t) => (Session.recording ? null : Session.analysisReady(t, sec, optsOf(t)));
  const analysis = take && ready(take);
  if (!Session.recording && !S.playing) {
    want.current = [take, ...takes.filter((t) => t !== take)]
      .filter((t) => t && t.audio !== "pending" && !ready(t)).map((t) => ({ take: t, sec, opts: optsOf(t) }));
  }
  const short = (t) => (covers(t, sec, song) ? "" : SHORT);
  const noHits = take && !take.hits.length;
  const line = (t) => (t.audio === "pending" ? "Still saving the audio…"
    : Session.recording || (S.playing && !ready(t)) ? AFTER_STOP
    : !t.hits.length ? "No MIDI hits" : ready(t) ? summaryLine(ready(t).summary) : CHECKING);
  const keptHere = overlapping(kept.list, sec);

  // Errors come back as plain words from the session and the store.
  const run = (p) => {
    setErr(""); setBusy(true);
    return Promise.resolve().then(p).catch((e) => setErr(e.message)).finally(() => setBusy(false));
  };
  // One bar again: loop just that bar, record it, and Keep swaps only that bar.
  const redo = (bar) => {
    const one = barsSection(song, bar, bar);
    if (!one) { setErr("That bar cannot be recorded on its own in this song"); return; }
    setErr(""); setAsked(true); setConfirm(false);
    setSongLoop({ start: one.start, end: one.end });
    const r = Session.start(one);
    if (r.ok) { if (pick !== "loop") setBack(choice ?? here); setPick("loop"); setChosen(null); setNote(""); } else setErr(r.reason);
  };
  const listenWhy = !take ? "No take yet" : S.playing ? "Stop the song to listen back"
    : take.audio === "pending" ? "Still saving the audio…" : !take.audio ? "No kit sound was recorded" : "";
  const outWhy = listenWhy || (short(take) ? SHORT : noHits ? "No MIDI hits" : "");
  // raw: the take as played; else as it goes out (this Fix setting and leave set).
  const listen = (raw, fromBar = null) => {
    const why = raw ? listenWhy : outWhy;
    if (why) return setErr(why);
    if (hearing && hearing.take === take && hearing.fixed === !raw && fromBar === null) return Session.stopListen();
    setErr("");
    Session.listen(take, sec, { raw, fixed: o.fixed, leave: o.leave, fromBar });
  };
  const listenKept = (k) => {
    if (S.playing) return setErr("Stop the song to listen back");
    if (hearing && hearing.take === k) return Session.stopListen();
    setErr("");
    Session.listenKept(k);
  };
  // Leaving one hit of a flam or a double leaves its whole group, so undoing it does too.
  const toggle = (i) => {
    const h = analysis.hits.find((x) => x.i === i);
    const group = (j) => analysis.hits.find((x) => x.i === j)?.group;
    setOpt({ leave: h.left ? o.leave.filter((j) => j !== i && group(j) !== h.group) : [...o.leave, i] });
  };
  // Pin the choice, or the panel would follow the playhead away from the takes.
  const record = () => {
    setErr(""); setAsked(true); setNote("");
    const r = Session.start(sec);
    if (r.ok) setPick(choice ?? here); else setErr(r.reason);
  };
  const keep = () => run(() => Session.keep(take, sec, { fixed: o.fixed, leave: o.leave, replacing: keptHere.map((k) => k.key) }))
    .then((done) => {
      setConfirm(false);
      if (!done || back === null || pick !== "loop") return;
      // A redone bar is in: back to the whole section, with every bar still kept.
      setNote(`Bar ${sec.firstBar} swapped in. Every other bar is still kept.`);
      setSongLoop(null); setPick(back); setBack(null); setChosen(null);
    });
  const can = take ? Session.canKeep(take, sec) : { ok: false, reason: "No take yet" };
  // Keep must know what it replaces before it can ask.
  // Nothing reads or writes kept audio mid-take: a store read on the main thread can stall the click.
  const recWhy = Session.recording ? "Stop recording first" : "";
  const keepWhy = recWhy || (!can.ok ? can.reason : kept.loading ? "Checking for a kept take…" : busy ? "Saving…" : "");
  const playing = (t, fixed) => hearing && hearing.take === t && hearing.fixed === fixed;
  const fixWhy = noHits ? "No MIDI hits" : "";   // the summary line above says the rest

  return (
    <section className="recp" aria-label="Record a section">
      <div className="cal-head"><span className="cal-lbl">Record a section</span></div>

      <div className="recp-row">
        <label className="recp-pick">
          <span className="tp-label">Section</span>
          {/* While recording the loop is the session's lead-in + section, so only that shows. */}
          {Session.recording
            ? <select value="rec" disabled><option value="rec">{sec.name} · bars {bars(sec)}</option></select>
            : <select value={choice ?? here}
                onChange={(e) => {
                  setPick(e.target.value === "loop" ? "loop" : +e.target.value); setAsked(true);
                  setChosen(null); setConfirm(false); setRemoving(null); e.target.blur();
                }}>
                {sections.map((s, i) => <option key={i} value={i}>{s.name} · bars {bars(s)}</option>)}
                {loop && <option value="loop">The looped range · bars {bars(loopSec)}</option>}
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
      {!ain && (asked || Session.recording) && <div className="rec-status recp-warn">
        No kit sound coming in. Turn it on under Kit audio in the coach panel before you record.
      </div>}

      {keptHere.map((k) => (
        <div className="rec-take recp-kept" key={k.key}>
          <span className="rec-take-lbl">
            <span>Kept take{bars(k.sec) === bars(sec) ? "" : `, bars ${bars(k.sec)}`}</span>
            <small>saved {savedOn(k.savedAt)}{k.fixed ? "" : ", Fix timing off"}</small>
          </span>
          <span className="rec-actions">
            <Act why={S.playing ? "Stop the song to listen back" : ""} onClick={() => listenKept(k)}>
              {hearing && hearing.take === k ? "Stop" : "Listen"}
            </Act>
            <Act why={recWhy || (busy ? "Saving…" : "")} onClick={() => run(() => Session.send(k))}>Send to GarageBand</Act>
            {removing === k.key
              ? <span className="rec-confirm">
                  <span>Remove the kept take for bars {bars(k.sec)}?</span>
                  <Act why={recWhy || (busy ? "Removing…" : "")} onClick={() => {
                    if (hearing && hearing.take === k) Session.stopListen();
                    run(() => Session.removeKept(k)).then(() => setRemoving(null));
                  }}>Yes</Act>
                  <button className="mini" onClick={() => setRemoving(null)}>No</button>
                </span>
              : <Act why={recWhy} onClick={() => setRemoving(k.key)}>Remove kept take</Act>}
            <span className="rec-act recp-copy">
              <label>Copy to bar <input type="number" min="1" value={copyBar[k.key] ?? ""} aria-label="Bar to copy this take to"
                onChange={(e) => setCopyBar({ ...copyBar, [k.key]: e.target.value })} /></label>
              <Act why={recWhy || (busy ? "Saving…" : copyBar[k.key] ? "" : "Type a bar number")}
                onClick={() => run(() => Session.copyKept(k, +copyBar[k.key])).then(() => setCopyBar({ ...copyBar, [k.key]: "" }))}>Copy</Act>
            </span>
            {writing === k.key
              ? <span className="rec-confirm">
                  <span>Replace the written part for bars {bars(k.sec)} with what you played?</span>
                  <Act why={Session.canWrite(k.sec).reason || ""} onClick={() => {
                    try { Session.writePart(k); setErr(""); } catch (e) { setErr(e.message); }
                    setWriting(null);
                  }}>Yes</Act>
                  <button className="mini" onClick={() => setWriting(null)}>No</button>
                </span>
              : <Act why={Session.canWrite(k.sec).reason || ""} onClick={() => setWriting(k.key)}>Use as the written part</Act>}
            {Session.writtenBars(k.sec).length > 0 && writing !== k.key &&
              <Act why={Session.canWrite(k.sec).reason || ""} onClick={() => {
                try { Session.unwrite(k.sec); setErr(""); } catch (e) { setErr(e.message); }
              }}>Put the original part back</Act>}
          </span>
        </div>
      ))}

      <TakeList takes={takes} selected={take} line={line} short={short}
        empty={keptHere.length ? "No new takes of this section yet." : "No takes of this section yet. Press Record and play it through."}
        onSelect={(t) => { setChosen(t); setConfirm(false); }} />

      {/* Actions sit right under the summary: he should not scroll past every bar to keep a take. */}
      {take && <div className="recp-summary">{short(take) ? SHORT : noHits ? NO_HITS : line(take)}</div>}
      {take && <div className="rec-actions">
        <Act why={listenWhy} onClick={() => listen(true)}>{playing(take, false) ? "Stop" : "Listen raw"}</Act>
        <Act why={outWhy} onClick={() => listen(false)}>
          {playing(take, true) ? "Stop" : o.fixed ? "Listen fixed" : "Listen as it goes out"}
        </Act>
        <Act why={fixWhy} cls={o.fixed && !noHits ? " on" : ""} aria-pressed={o.fixed && !noHits} onClick={() => setOpt({ fixed: !o.fixed })}>
          Fix timing: {o.fixed && !noHits ? "on" : "off"}
        </Act>
        {confirm
          ? <span className="rec-confirm">
              <span>{keptHere.some((k) => k.sec.firstBar < sec.firstBar || k.sec.lastBar > sec.lastBar)
                ? `Replace only bars ${bars(sec)}? The other bars of the kept take for bars ${list(keptHere.map((k) => bars(k.sec)))} stay.`
                : `Replace the kept take${keptHere.length > 1 ? "s" : ""} for bars ${list(keptHere.map((k) => bars(k.sec)))}?`}</span>
              <Act why={keepWhy} onClick={keep}>Yes</Act>
              <button className="mini" onClick={() => setConfirm(false)}>No</button>
            </span>
          : <Act why={keepWhy} onClick={() => (keptHere.length ? setConfirm(true) : keep())}>Keep</Act>}
        <Act why={Session.recording ? "Already recording" : ""} onClick={record}>Retake</Act>
      </div>}

      <div className="rec-actions">
        {!keptHere.length && <Act why="Keep a take of this section first">Send to GarageBand</Act>}
        <Act why={recWhy || (kept.list.length ? "" : "Keep a take of a section first")} onClick={() => run(() => Session.sendSong())}>Send whole song so far</Act>
      </div>

      {note && !err && <div className="rec-status" role="status">{note}</div>}
      {(err || kept.err) && <div className="rec-status rec-err" role="alert">{err || kept.err}</div>}

      {take && analysis && !noHits && <>
        {!o.fixed && <div className="rec-status">Fix timing is off: this take goes out as played, apart from its first downbeat landing on the bar line.</div>}
        <TimingView take={take} sec={sec} song={song} analysis={analysis} onToggle={o.fixed ? toggle : null}
          onListenFrom={(b) => listen(!!short(take), b)}
          onRedo={sec.firstBar === sec.lastBar ? null : redo} redoWhy={Session.recording ? "Stop recording first" : ""} />
      </>}
    </section>
  );
}
