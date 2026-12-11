// One accent color per tracked player (lowercase chess.com username).
export const PROFILE_COLORS = {
  stefan_dimitrov: { accent: "#6b5fb5", border: "#8a7fd0" },   // purple
  elek4444:        { accent: "#d9822b", border: "#f0a35a" },   // orange
  mishush:         { accent: "#c94a4a", border: "#e07575" },   // red
  radulable:       { accent: "#3d7cc9", border: "#6aa0e0" },   // blue
};

const DEFAULT = PROFILE_COLORS.stefan_dimitrov;

export function profileColor(username) {
  return PROFILE_COLORS[(username ?? "").toLowerCase()] ?? DEFAULT;
}

// sets --accent / --accent-border for the whole page
export function applyProfileColor(username) {
  const c = profileColor(username);
  document.documentElement.style.setProperty("--accent", c.accent);
  document.documentElement.style.setProperty("--accent-border", c.border);
}