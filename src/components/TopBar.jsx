import { useEffect, useRef, useState } from "react";
import { S, on } from "../engine/state.js";
import { store } from "../engine/core/store.js";
import { isSamplesReady, kitInfo } from "../engine/audio/voices.js";
import { KITS } from "../engine/data/kits.js";
import { KitOut, MODULE_KIT } from "../engine/midi/out.js";
import { selectSection, setKit as applyKit } from "../engine/controller.js";
import { useRenderOn } from "../hooks/useBus.js";

const SECTIONS = [
  { id: "course", label: "Course" },
  { id: "groove", label: "Grooves" },
  { id: "rudiment", label: "Rudiments" },
  { id: "fill", label: "Fills" },
  { id: "song", label: "Song Mode" },
  { id: "create", label: "Create", accent: true },
];

const fmtTime = (s) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${Math.floor(s)}s`;
};

export default function TopBar({ leftOpen, rightOpen, onToggleLeft, onToggleRight, onOpenDashboard } = {}) {
  useRenderOn(["view", "transport"]);   // refresh nav + practice-time chip
  const [kit, setKit] = useState({ ready: false, label: "Loading kit…" });
  useEffect(() => {
    const off = on("kit", setKit);
    // Catch the case where samples finished decoding before we subscribed.
    if (isSamplesReady()) { const i = kitInfo(); setKit({ ready: i.sampled > 0, label: i.label }); }
    return off;
  }, []);

  const st = store.stats;

  return (
    <header className="topbar">
      {/* Library drawer toggle — only visible on narrow viewports (CSS-gated). */}
      <button
        className="hbtn icon nav-toggle"
        onClick={onToggleLeft}
        title={leftOpen ? "Hide library" : "Show library"}
        aria-label="Toggle library"
      >☰</button>

      <div className="brand">
        <div className="logo">🥁</div>
        <div>
          <h1>Drum <span>Dojo</span></h1>
          <div className="tag">Play like a pro — on your own kit.</div>
        </div>
      </div>

      <nav className="nav">
        {SECTIONS.map(s => (
          <button
            key={s.id}
            className={(S.sec === s.id ? "active " : "") + (s.accent ? "accentnav" : "")}
            onClick={() => selectSection(s.id)}
          >{s.label}</button>
        ))}
      </nav>

      <div className="topstats">
        <div className="stat-chip" title="Daily practice streak">
          <span className="ico">🔥</span>
          <b>{st.streak || 0}</b><small>day{st.streak === 1 ? "" : "s"}</small>
        </div>
        <div className="stat-chip" title="Lifetime practice time">
          <span className="ico">⏱</span>
          <b>{fmtTime(st.totalSeconds || 0)}</b>
        </div>

        {/* Progress dashboard launcher. */}
        <button className="hbtn progress-btn" onClick={onOpenDashboard} title="Progress dashboard">
          <span className="hbtn-ico">📊</span><span className="progress-lbl">Progress</span>
        </button>

        <KitPicker kit={kit} />

        {/* Inspector drawer toggle — only visible on narrow viewports (CSS-gated). */}
        <button
          className="hbtn icon inspect-toggle"
          onClick={onToggleRight}
          title={rightOpen ? "Hide inspector" : "Show inspector"}
          aria-label="Toggle inspector"
        >🎛️</button>
      </div>
    </header>
  );
}

function KitPicker({ kit }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);   // fixed-position coords for the menu
  const ref = useRef(null);
  const btnRef = useRef(null);
  const curId = kit.kit || store.kit || "acoustic";

  // The header has overflow (for horizontal scroll on narrow screens), which
  // would clip an absolutely-positioned dropdown. So the menu is position:fixed
  // and anchored to the trigger button's viewport rect, right-aligned to it.
  const toggle = () => setOpen((o) => {
    const next = !o;
    if (next && btnRef.current) {
      const r = btnRef.current.getBoundingClientRect();
      setPos({ top: Math.round(r.bottom + 8), right: Math.round(Math.max(8, window.innerWidth - r.right)) });
    }
    return next;
  });

  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const choose = (id) => { setOpen(false); if (id !== curId) applyKit(id); };

  // The drum module as a kit: offered when the browser can reach it.
  const [mod, setMod] = useState("ask");
  useEffect(() => { if (open) KitOut.status().then(setMod); }, [open]);
  const modOff = mod === "absent" || mod === "unsupported";

  return (
    <div className="kitpicker" ref={ref}>
      <button ref={btnRef} className="kitpick" title="Change kit" onClick={toggle}>
        <span className={"dot" + (kit.ready ? " ready" : "")} />
        <span className="kitlabel">{kit.label}</span>
        <span className="caret">▾</span>
      </button>
      {open && (
        <div className="kitmenu" style={pos ? { top: pos.top, right: pos.right } : undefined}>
          <div className="kitmenu-title">Drum kit</div>
          {KITS.map(k => (
            <button key={k.id} className={"kitopt" + (k.id === curId ? " active" : "")} onClick={() => choose(k.id)}>
              <span className="kitopt-name">{k.label}</span>
              <span className="kitopt-char">{k.char}</span>
            </button>
          ))}
          <button className={"kitopt" + (curId === MODULE_KIT ? " active" : "")} disabled={modOff} onClick={() => choose(MODULE_KIT)}>
            <span className="kitopt-name">V51 (your kit)</span>
            <span className="kitopt-char">{mod === "unsupported" ? "This browser has no MIDI" : mod === "absent" ? "Not connected" : "Plays the part on your module"}</span>
          </button>
        </div>
      )}
    </div>
  );
}
