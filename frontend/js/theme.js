// Background colour themes. Saved in this browser; nav.js applies it on every page.
const THEME_KEY = "chess-review.theme";

export const THEMES = {
  black:  { label: "Black",  swatch: "#1f1e1b" },
  light:  { label: "Light",  swatch: "#e9e6df" },
  purple: { label: "Purple", swatch: "#2e2840" },
  orange: { label: "Orange", swatch: "#8a4f16" },
  red:    { label: "Red",    swatch: "#8a1f1f" },
  blue:   { label: "Blue",   swatch: "#1f2c3b" },
};

export function currentTheme() {
  try {
    const t = localStorage.getItem(THEME_KEY);
    return THEMES[t] ? t : "black";
  } catch {
    return "black";
  }
}

export function applyTheme(name = currentTheme()) {
  document.documentElement.dataset.theme = THEMES[name] ? name : "black";
}

export function setTheme(name) {
  if (!THEMES[name]) return;
  try { localStorage.setItem(THEME_KEY, name); } catch { /* ignore */ }
  applyTheme(name);
  document.querySelectorAll(".theme-swatch").forEach((b) => b.classList.toggle("active", b.dataset.theme === name));
}

// a row of coloured dots; put it anywhere with data-theme-picker
export function themePickerHtml() {
  const active = currentTheme();
  return Object.entries(THEMES)
    .map(([key, t]) => `<button type="button" class="theme-swatch${key === active ? " active" : ""}" data-theme="${key}"
       title="${t.label} background" style="--swatch:${t.swatch}"></button>`)
    .join("");
}

export function mountThemePickers() {
  document.querySelectorAll("[data-theme-picker]").forEach((el) => {
    el.innerHTML = themePickerHtml();
    el.addEventListener("click", (event) => {
      const b = event.target.closest(".theme-swatch");
      if (b) setTheme(b.dataset.theme);
    });
  });
}
