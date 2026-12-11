// Board sounds: move / capture / check / castle.
// By default they are synthesised here (Web Audio) - no sound files needed.
// To use your own sounds, put files named move.mp3, capture.mp3, check.mp3, castle.mp3
// into server/static/sounds/ - any file that exists there is used instead of the built-in sound.

const SOUND_KEY = "chess-review.sound";
const STYLE_KEY = "chess-review.soundStyle";
const VOLUME_KEY = "chess-review.soundVolume";

// sound styles: body = low tones (Hz, level, decay s), knock = the short noise on top
export const STYLES = {
  wood:  { label: "Wood (default)", body: [[150, 0.9, 0.16], [310, 0.35, 0.09]], knock: { level: 0.22, filter: "lowpass", freq: 900 } },
  soft:  { label: "Soft",           body: [[120, 0.8, 0.12], [240, 0.25, 0.07]], knock: { level: 0.07, filter: "lowpass", freq: 600 } },
  deep:  { label: "Deep",           body: [[95, 1.0, 0.2], [200, 0.3, 0.12]],    knock: { level: 0.15, filter: "lowpass", freq: 700 } },
  crisp: { label: "Crisp click",    body: [[190, 0.5, 0.11]],                    knock: { level: 0.6, filter: "bandpass", freq: 1700 } },
};
const read = (key, fallback) => { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } };
const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* ignore */ } };
let style = STYLES[read(STYLE_KEY, "wood")] ? read(STYLE_KEY, "wood") : "wood";
let volume = Math.min(100, Math.max(0, Number(read(VOLUME_KEY, "70")) || 0));   // 0 … 100
const KINDS = ["move", "capture", "check", "castle"];
let ctx = null;
const custom = {};                 // kind -> HTMLAudioElement (only for files that exist)
let enabled = (() => { try { return localStorage.getItem(SOUND_KEY) !== "0"; } catch { return true; } })();

// look for custom files once (a missing file just means: use the built-in sound)
for (const kind of KINDS) {
  const url = `/static/sounds/${kind}.mp3`;
  fetch(url, { method: "HEAD" })
    .then((r) => { if (r.ok) custom[kind] = new Audio(url); })
    .catch(() => {});
}

function audio() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)();
  if (ctx.state === "suspended") ctx.resume();
  return ctx;
}

// one "piece on the board" sound in the chosen style
function tock(at, { pitch = 1, volume: level = 0.6 } = {}) {
  const a = audio();
  const preset = STYLES[style];
  const out = a.createGain();
  out.gain.value = level * (volume / 70);           // 70 % = the normal loudness
  out.connect(a.destination);

  // the body: low sines, soft attack, short decay
  for (const [freq, amount, decay] of preset.body) {
    const osc = a.createOscillator();
    osc.type = "sine";
    osc.frequency.setValueAtTime(freq * pitch, at);
    osc.frequency.exponentialRampToValueAtTime(freq * pitch * 0.55, at + decay);
    const g = a.createGain();
    g.gain.setValueAtTime(0.0001, at);
    g.gain.exponentialRampToValueAtTime(amount, at + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, at + decay);
    osc.connect(g).connect(out);
    osc.start(at);
    osc.stop(at + decay + 0.02);
  }

  // the knock: filtered noise, how loud and how bright depends on the style
  const length = Math.floor(a.sampleRate * 0.035);
  const buffer = a.createBuffer(1, length, a.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3);
  const noise = a.createBufferSource();
  noise.buffer = buffer;
  const filter = a.createBiquadFilter();
  filter.type = preset.knock.filter;
  filter.frequency.value = preset.knock.freq * pitch;
  filter.Q.value = preset.knock.filter === "bandpass" ? 2.5 : 0.7;
  const ng = a.createGain();
  ng.gain.value = preset.knock.level;
  noise.connect(filter).connect(ng).connect(out);
  noise.start(at);
}

function chime(at) {
  const a = audio();
  for (const [freq, delay] of [[880, 0], [1320, 0.07]]) {
    const osc = a.createOscillator();
    osc.type = "triangle";
    osc.frequency.value = freq;
    const gain = a.createGain();
    gain.gain.setValueAtTime(0.0001, at + delay);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.12 * (volume / 70)), at + delay + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + delay + 0.25);
    osc.connect(gain).connect(a.destination);
    osc.start(at + delay);
    osc.stop(at + delay + 0.3);
  }
}

const BUILT_IN = {
  move: (t) => tock(t),
  capture: (t) => { tock(t, { pitch: 0.85, volume: 0.8 }); tock(t + 0.06, { pitch: 1.05, volume: 0.45 }); },
  castle: (t) => { tock(t, { volume: 0.55 }); tock(t + 0.12, { pitch: 1.08, volume: 0.55 }); },
  check: (t) => { tock(t); chime(t + 0.02); },
};

// which sound fits a move, from its SAN (e.g. "Nxe5+", "O-O")
export function soundFor(san) {
  if (!san) return "move";
  if (/[+#]/.test(san)) return "check";
  if (san.includes("x")) return "capture";
  if (san.startsWith("O-O")) return "castle";
  return "move";
}

export function playSound(kind) {
  if (!enabled) return;
  try {
    if (volume === 0) return;
    if (custom[kind]) {
      const el = custom[kind].cloneNode();
      el.volume = Math.min(1, volume / 100);
      el.play().catch(() => {});
      return;
    }
    BUILT_IN[kind]?.(audio().currentTime + 0.005);
  } catch { /* no audio available - stay silent */ }
}

export function soundEnabled() {
  return enabled;
}

export function toggleSound() {
  enabled = !enabled;
  try { localStorage.setItem(SOUND_KEY, enabled ? "1" : "0"); } catch { /* ignore */ }
  if (enabled) playSound("move");
  return enabled;
}

export function soundSettings() {
  return { enabled, style, volume };
}

export function setSoundEnabled(on) {
  enabled = Boolean(on);
  write(SOUND_KEY, enabled ? "1" : "0");
}

export function setSoundStyle(name) {
  if (STYLES[name]) {
    style = name;
    write(STYLE_KEY, name);
  }
}

export function setSoundVolume(value) {
  volume = Math.min(100, Math.max(0, Number(value) || 0));
  write(VOLUME_KEY, String(volume));
}

// for the Settings page: play a sound even while sounds are switched off on the board
export function previewSound(kind) {
  const was = enabled;
  enabled = true;
  playSound(kind);
  enabled = was;
}
