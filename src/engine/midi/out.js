/* ============================================================
   Kit out — plays the written part on the drum module itself
   (Web MIDI out, channel 10) instead of the stored samples.
   Chosen like any other kit; the click stays on the computer.
   The hi-hat is one pad whose sound depends on the pedal, so
   each hat note is sent with the pedal position (CC 4) first.
   ============================================================ */
import { Audio } from "../audio/engine.js";
import { emit } from "../state.js";

export const MODULE_KIT = "v51";
const NAME = /v51/i;
const NOTE_ON = 0x99, NOTE_OFF = 0x89, CC = 0xb9, PEDAL = 4;

// Pedal positions (0 = fully open, 127 = shut) and notes, as set by ear on the V51.
const HAT_NORMAL = 75, HAT_TIGHT = 105, HAT_OPEN = 23;
const NOTES = { kick: 36, snare: 38, rim: 37, tom1: 48, tom2: 45, floor: 43, crash: 49 };

// vel is the scheduler's loudness: about 0.3 ghost, 0.8 normal, 1.05 accent.
const level = (vel) => (vel < 0.45 ? "ghost" : vel > 0.95 ? "accent" : "normal");
const VEL = { ghost: 50, normal: 96, accent: 120 };

// The MIDI messages for one hit of a voice: [{ data, early }] in send order,
// `early` in ms ahead of the hit. Null for a voice the module does not play.
export function messagesFor(id, vel) {
  const lv = level(vel);
  if (id === "hat") {
    const tight = lv === "ghost";
    return [{ data: [CC, PEDAL, tight ? HAT_TIGHT : HAT_NORMAL], early: 3 },
            { data: [NOTE_ON, 46, tight ? 56 : lv === "accent" ? 110 : 90], early: 0 }];
  }
  if (id === "openhat") return [{ data: [CC, PEDAL, HAT_OPEN], early: 3 }, { data: [NOTE_ON, 26, 127], early: 0 }];
  if (id === "ride") return [{ data: [NOTE_ON, lv === "accent" ? 53 : 51, lv === "accent" ? 127 : lv === "ghost" ? 70 : 112], early: 0 }];
  if (id === "crash") return [{ data: [NOTE_ON, 49, lv === "ghost" ? 90 : 122], early: 0 }];
  const note = NOTES[id];
  return note ? [{ data: [NOTE_ON, note, VEL[lv]], early: 0 }] : null;
}

let access = null, port = null, wanted = false;

const findPort = () => (access ? Array.from(access.outputs.values()).find((o) => NAME.test(o.name) && o.state !== "disconnected") || null : null);

// AudioContext time → the performance-clock moment that audio is heard.
function hearAt(t) {
  const ctx = Audio.ctx;
  const ts = ctx && ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
  if (ts && ts.performanceTime && ts.contextTime != null) return ts.performanceTime + (t - ts.contextTime) * 1000;
  return performance.now() + (t - (ctx ? ctx.currentTime : 0)) * 1000;
}

async function open() {
  if (!navigator.requestMIDIAccess) return null;
  if (!access) {
    access = await navigator.requestMIDIAccess({ sysex: false });
    access.addEventListener("statechange", () => {
      const was = !!port; port = findPort();
      if (wanted && was !== !!port) emit("kitOut", { connected: !!port });
    });
  }
  port = findPort();
  return port;
}

export const KitOut = {
  get active() { return wanted && !!port; },
  get name() { return port ? port.name : null; },

  // "ready" the module is there | "ask" the browser has not been asked yet |
  // "absent" no module found | "unsupported" this browser has no MIDI.
  async status() {
    if (!navigator.requestMIDIAccess) return "unsupported";
    if (access) return findPort() ? "ready" : "absent";
    try {
      const p = await navigator.permissions.query({ name: "midi" });
      if (p.state !== "granted") return p.state === "denied" ? "absent" : "ask";
    } catch (e) { return "ask"; }
    try { return (await open()) ? "ready" : "absent"; } catch (e) { return "absent"; }
  },

  async connect() {
    try { await open(); } catch (e) { port = null; }
    wanted = !!port;
    return wanted;
  },

  disconnect() { wanted = false; },

  // Play one hit of a voice at AudioContext time t. False when the module has no such voice.
  send(id, t, vel) {
    const msgs = messagesFor(id, vel);
    if (!msgs || !port) return false;
    const at = Math.max(performance.now(), hearAt(t));
    try {
      for (const m of msgs) port.send(m.data, Math.max(performance.now(), at - m.early));
      port.send([NOTE_OFF, msgs[msgs.length - 1].data[1], 0], at + 60);
    } catch (e) { return false; }
    return true;
  },
};
