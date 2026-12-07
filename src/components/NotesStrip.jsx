import { useEffect, useRef, useState } from "react";
import { S } from "../engine/state.js";
import { songLoopRange } from "../engine/core/scheduler.js";
import { Session } from "../engine/rec/session.js";
import { sectionsOf } from "../engine/rec/sections.js";
import { getNotes, putNotes } from "../engine/rec/db.js";
import { parseNotes, matchSections } from "../engine/rec/notes.js";
import { useBus, useRenderOn } from "../hooks/useBus.js";
import "../styles/record.css";

/* Bandmates' note for the section the playhead is in, big enough to read from
   the kit. During a recording lead-in it already shows the section to come.
   Notes are keyed by section name and kept in this browser only. */
export default function NotesStrip() {
  useRenderOn(["view", "recSession"]);
  const song = S.mode === "song" ? S.song : null, songName = song ? song.name : null;
  const [idx, setIdx] = useState(S.songIdx);
  const [notes, setNotes] = useState({});
  const [err, setErr] = useState("");
  const [edit, setEdit] = useState(null);       // { name, text } being typed; holds its section while the song moves on
  const [pasting, setPasting] = useState(false);
  const cancelled = useRef(false);   // Escape: a blur from the textarea going away must not save
  const current = useRef(songName);  // a write that lands after the song changed must not show here
  current.current = songName;
  useBus("partChanged", (d) => setIdx(d.idx));
  useBus("transport", (d) => { if (!d.playing) setIdx(songLoopRange() ? songLoopRange().start : 0); });

  useEffect(() => {
    setErr(""); setEdit(null); setPasting(false); setNotes({}); setIdx(S.songIdx);
    if (songName === null) return;
    let live = true;
    getNotes(songName).then((n) => live && setNotes(n), (e) => live && setErr(e.message));
    return () => { live = false; };
  }, [songName]);

  if (!song) return null;
  const sections = sectionsOf(song);
  const lead = Session.recording && Session.section && idx < Session.section.start;
  const sec = lead ? Session.section : sections.find((s) => idx >= s.start && idx <= s.end) || sections[0];
  const name = sec ? sec.name : "";
  const text = notes[name] || "";

  // Resolves true once written; the panel shows the plain-words reason otherwise.
  const save = (next) => {
    setErr("");
    const mine = songName, here = () => current.current === mine;
    return putNotes(mine, next).then(
      () => { if (here()) setNotes(next); return here(); },
      (e) => { if (here()) setErr(e.message); return false; });
  };
  const commit = () => {
    if (edit === null || cancelled.current) return;
    const next = { ...notes };
    if (edit.text.trim()) next[edit.name] = edit.text; else delete next[edit.name];
    setEdit(null);
    if (edit.text !== (notes[edit.name] || "")) save(next);
  };

  // A song with no notes at all keeps to one line; once any section has one,
  // the box holds its three lines for every section so nothing shifts mid-song.
  if (!Object.keys(notes).length && edit === null) {
    return (
      <section className="notes notes-none" aria-label="Section notes">
        <div className="notes-head">
          <span className="cal-lbl">Notes: none yet.</span>
          <button className="mini" onClick={() => setPasting((p) => !p)} aria-expanded={pasting}>
            {pasting ? "Close paste box" : "Paste notes"}
          </button>
        </div>
        {err && <div className="rec-status rec-err" role="alert">{err}</div>}
        {pasting && <PasteNotes notes={notes} names={[...new Set(sections.map((s) => s.name))]}
          onSave={(next) => save(next).then((ok) => ok && setPasting(false))} />}
      </section>
    );
  }

  return (
    <section className="notes" aria-label="Section notes">
      <div className="notes-head">
        <span className="cal-lbl">{edit ? `Editing: ${edit.name}` : `${lead ? "Coming up: " : ""}${name}`}</span>
        <button className="mini" onClick={() => setPasting((p) => !p)} aria-expanded={pasting}>
          {pasting ? "Close paste box" : "Paste notes"}
        </button>
      </div>
      <div className="notes-box">
        {edit !== null ? (
          <textarea className="notes-text notes-edit" autoFocus value={edit.text} aria-label={`Note for ${edit.name}`}
            onChange={(e) => setEdit({ ...edit, text: e.target.value })} onBlur={commit}
            onKeyDown={(e) => { if (e.key === "Escape") { cancelled.current = true; setEdit(null); } }} />
        ) : (
          <button className={"notes-text" + (text ? "" : " empty")} onClick={() => { cancelled.current = false; setEdit({ name, text }); }}
            title="Click to edit this note">
            {text || "No note for this section"}
          </button>
        )}
      </div>
      {err && <div className="rec-status rec-err" role="alert">{err}</div>}
      {pasting && <PasteNotes notes={notes} names={[...new Set(sections.map((s) => s.name))]}
        onSave={(next) => save(next).then((ok) => ok && setPasting(false))} />}
    </section>
  );
}

// A chunk's id is its heading and which repeat of it, so ticks set by hand
// survive typing in the box for as long as that chunk is still there.
function idsOf(chunks) {
  const seen = {};
  return chunks.map((c) => `${c.heading}#${(seen[c.heading] = (seen[c.heading] || 0) + 1)}`);
}

/* A pasted block split at [HEADING] lines. Every chunk is listed, matched or
   not, with every section as a tick box; the owner fixes the ticks, then saves.
   Replacing a note that is already there needs a yes first. */
function PasteNotes({ notes, names, onSave }) {
  const [raw, setRaw] = useState("");
  const [picks, setPicks] = useState({});      // chunk id -> ticked section names, once touched by hand
  const [confirm, setConfirm] = useState(null);  // names whose note would be replaced
  const chunks = parseNotes(raw), ids = idsOf(chunks);
  const ticked = (k) => picks[ids[k]] || matchSections(chunks[k].heading, names);
  const flip = (k, n) => {
    const cur = ticked(k);
    setPicks({ ...picks, [ids[k]]: cur.includes(n) ? cur.filter((x) => x !== n) : [...cur, n] });
    setConfirm(null);
  };
  const unsaved = chunks.filter((c, k) => !ticked(k).length).length;

  const next = { ...notes }, owner = {}, twice = [];
  chunks.forEach((c, k) => ticked(k).forEach((n) => {
    if (owner[n] !== undefined) twice.push(n);
    owner[n] = k; next[n] = c.body;
  }));
  const replaced = Object.keys(owner).filter((n) => notes[n] && notes[n] !== next[n]);
  const why = !chunks.length ? "Paste the notes in the box first"
    : !Object.keys(owner).length ? "Tick a section for at least one piece"
    : twice.length ? `${[...new Set(twice)].join(", ")} is ticked for two pieces of text: untick one`
    : "";

  return (
    <div className="notes-paste">
      <textarea className="notes-raw" value={raw} placeholder={"[CHORUS]\nheavier on the ride\n\n[BRIDGE]\n…"}
        aria-label="Pasted notes" onChange={(e) => {
          // Ticks of a chunk that is gone go with it: typed back later, it starts fresh.
          const live = new Set(idsOf(parseNotes(e.target.value)));
          setRaw(e.target.value); setConfirm(null);
          setPicks(Object.fromEntries(Object.entries(picks).filter(([id]) => live.has(id))));
        }} />
      {chunks.map((c, k) => (
        <div className="notes-chunk" key={k}>
          <div className="cal-lbl">{c.heading ? `[${c.heading}]` : "No heading"}{!ticked(k).length && " · not matched, tick a section"}</div>
          <div className="notes-body">{c.body || "(empty)"}</div>
          <div className="notes-picks">
            {names.map((n) => (
              <label key={n} className="rec-q">
                <input type="checkbox" checked={ticked(k).includes(n)} onChange={(e) => { flip(k, n); e.target.blur(); }} /> {n}
              </label>
            ))}
          </div>
        </div>
      ))}
      {confirm ? (
        <div className="rec-confirm">
          <span>Replace the notes already saved for {confirm.join(", ")}?</span>
          <button className="mini" onClick={() => onSave(next)}>Yes</button>
          <button className="mini" onClick={() => setConfirm(null)}>No</button>
        </div>
      ) : (
        <div className="rec-actions">
          <button className="mini" disabled={!!why} onClick={() => (replaced.length ? setConfirm(replaced) : onSave(next))}>Save</button>
          {why && <span className="rec-why">{why}</span>}
          {!why && unsaved > 0 && <span className="rec-why">{unsaved} piece{unsaved === 1 ? "" : "s"} won't be saved (no section ticked)</span>}
        </div>
      )}
    </div>
  );
}
