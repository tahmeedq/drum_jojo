import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { loadStore, store } from "./engine/core/store.js";
import { loadKit, loadCymbals, kitInfo, isSamplesReady } from "./engine/audio/voices.js";
import { emit, on } from "./engine/state.js";
import { KitOut, MODULE_KIT } from "./engine/midi/out.js";
import "./styles.css";

loadStore();

createRoot(document.getElementById("root")).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

const announce = () => emit("kit", { ready: isSamplesReady(), label: kitInfo().label, kit: kitInfo().kit });

// Decode the saved kit (fast), announce, then load the shared sampled
// cymbals and re-announce so the voice count + crash/ride/open-hat upgrade.
// With the drum module saved as the kit, the samples still load underneath
// (the fallback), and the module is picked up again only if the browser
// already has MIDI permission, so opening the page never raises a prompt.
const useModule = async () => { if (store.kit === MODULE_KIT && (await KitOut.status()) === "ready") await KitOut.connect(); };
on("kitOut", announce);   // module plugged in or pulled out

loadKit(store.kit || "acoustic")
  .then(useModule)
  .then(announce)
  .then(loadCymbals)
  .then(announce)
  .catch(() => emit("kit", { ready: false, label: "Synth kit" }));

// Dev-only hook so tests can inject MIDI hits without hardware.
if (import.meta.env.DEV) {
  Promise.all([import("./engine/midi/midi.js"), import("./engine/midi/recorder.js")])
    .then(([m, r]) => { window.__dojo = { MIDI: m.MIDI, Recorder: r.Recorder, takes: r.takes }; });
}
