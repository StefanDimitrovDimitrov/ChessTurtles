// The app's navigation: a bar on the left (computer) / tabs at the bottom (phone).
// Every page just includes <script type="module" src="/static/js/nav.js"></script>.
import { applyTheme, mountThemePickers } from "./theme.js?v=2";

applyTheme();
if (!document.querySelector('link[href*="theme.css"]')) {
  document.head.insertAdjacentHTML("beforeend", '<link rel="stylesheet" href="/static/css/theme.css?v=5">');
}

const ITEMS = [
  { key: "games", icon: "🐢", label: "Games", href: "/" },
  { key: "study", icon: "📚", label: "Study", href: "/studies" },
  { key: "stats", icon: "📊", label: "Stats", href: "/stats" },
  { key: "playground", icon: "🧩", label: "Playground", href: "/playground" },
  { key: "settings", icon: "⚙️", label: "Settings", href: "/settings" },
  { key: "about", icon: "ℹ️", label: "About", href: "/about" },
];

function activeKey(path) {
  if (path === "/" || path.startsWith("/p/") || path.startsWith("/review/")) return "games";
  if (path.startsWith("/studies") || path.startsWith("/study/")) return "study";
  if (path.startsWith("/stats")) return "stats";
  if (path.startsWith("/playground")) return "playground";
  if (path.startsWith("/settings")) return "settings";
  if (path.startsWith("/about")) return "about";
  return null;
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

function buildNav() {
  const active = activeKey(location.pathname);
  const nav = document.createElement("nav");
  nav.className = "app-nav";
  nav.setAttribute("aria-label", "Main");
  nav.innerHTML = `
    <a class="app-nav-brand" href="/" title="Chess Turtles">🐢 <span>Chess Turtles</span></a>
    <div class="app-nav-items">
      ${ITEMS.map((item) => `
        <a class="app-nav-item${item.key === active ? " active" : ""}" href="${item.href}"
           ${item.key === active ? 'aria-current="page"' : ""}>
          <span class="app-nav-icon" aria-hidden="true">${item.icon}</span>
          <span class="app-nav-label">${item.label}</span>
        </a>`).join("")}
    </div>
    <div class="app-nav-user" id="app-nav-user"></div>`;
  document.body.prepend(nav);
  document.body.classList.add("with-nav");
  return nav;
}

async function loadUser() {
  const box = document.getElementById("app-nav-user");
  try {
    const response = await fetch("/auth/me");
    if (response.status === 401) {
      location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
      return;
    }
    const me = await response.json();
    box.innerHTML = `
      <span class="app-nav-username" title="Logged in">${escapeHtml(me.username)}${me.is_admin ? " · admin" : ""}</span>
      <button type="button" class="app-nav-logout" id="app-nav-logout">Log out</button>`;
    document.getElementById("app-nav-logout").addEventListener("click", logout);
  } catch { /* offline - leave the box empty */ }
}

export async function logout() {
  await fetch("/auth/logout", { method: "POST" }).catch(() => {});
  location.href = "/login";
}

buildNav();
loadUser();
mountThemePickers();
