import { applyProfileColor } from "./profile-colors.js";

const VISIBILITY = {
  private: { icon: "🔒", label: "Private", hint: "only you" },
  friends: { icon: "👥", label: "Friends", hint: "all logged-in players" },
  public:  { icon: "🌐", label: "Public",  hint: "anyone with the link" },
};
// repertoire category: the study board opens from this side
const SIDES = {
  white: { icon: "♔", label: "White" },
  black: { icon: "♚", label: "Black" },
  "": { icon: "—", label: "No side" },
};
const DATE_FMT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

function parseUtc(value) {
  if (!value) return null;
  return new Date(/([zZ]|[+-]\d{2}:\d{2})$/.test(value) ? value : value + "Z");
}

// small fetch wrapper: JSON in/out, login redirect, readable errors
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
  });
  if (response.status === 401) {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    throw new Error("Not logged in");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail ?? `HTTP ${response.status}`);
  }
  return response.status === 204 ? null : response.json();
}

// ---------- rendering ----------

function visibilitySelect(study) {
  return `
    <select class="vis-select" data-action="visibility" data-id="${study.id}" title="Who can see this study">
      ${Object.entries(VISIBILITY)
        .map(([value, v]) => `<option value="${value}" ${value === study.visibility ? "selected" : ""}>${v.icon} ${v.label}</option>`)
        .join("")}
    </select>`;
}

function sideSelect(study) {
  return `
    <select class="vis-select" data-action="side" data-id="${study.id}" title="White or Black repertoire – the board opens from that side">
      ${Object.entries(SIDES)
        .map(([value, s]) => `<option value="${value}" ${value === (study.side ?? "") ? "selected" : ""}>${s.icon} ${s.label}</option>`)
        .join("")}
    </select>`;
}

function studyCard(study) {
  const v = VISIBILITY[study.visibility] ?? VISIBILITY.private;
  const updated = parseUtc(study.updated_at);
  const chapters = `${study.chapter_count} chapter${study.chapter_count === 1 ? "" : "s"}`;
  return `
    <div class="study-card side-${study.side ?? "none"}">
      <a class="study-name" href="/study/${study.id}">${escapeHtml(study.name)}</a>
      <div class="study-meta">
        ${chapters}${updated ? ` · updated ${DATE_FMT.format(updated)}` : ""}
        ${study.can_edit ? "" : ` · by <b>${escapeHtml(study.owner ?? "?")}</b>`}
      </div>
      <div class="study-actions">
        ${study.can_edit
          ? `${sideSelect(study)}
             ${visibilitySelect(study)}
             <button type="button" class="link-btn" data-action="rename" data-id="${study.id}"
                     data-name="${escapeHtml(study.name)}">Rename</button>
             <button type="button" class="link-btn danger" data-action="delete" data-id="${study.id}"
                     data-name="${escapeHtml(study.name)}">Delete</button>`
          : `<span class="vis-badge">${(SIDES[study.side ?? ""]).icon} ${(SIDES[study.side ?? ""]).label}</span>
             <span class="vis-badge" title="${v.hint}">${v.icon} ${v.label}</span>`}
      </div>
    </div>`;
}

// grouped: White repertoire, Black repertoire, then the rest
function renderList(elementId, studies, emptyText) {
  const el = document.getElementById(elementId);
  if (!studies.length) {
    el.innerHTML = `<p class="muted">${emptyText}</p>`;
    return;
  }
  el.innerHTML = ["white", "black", ""]
    .map((side) => {
      const group = studies.filter((s) => (s.side ?? "") === side);
      if (!group.length) return "";
      const title = side ? `${SIDES[side].icon} ${SIDES[side].label}` : "Other";
      return `<h3 class="side-title">${title} <span class="muted">${group.length}</span></h3>
              <div class="study-grid">${group.map(studyCard).join("")}</div>`;
    })
    .join("");
}

async function loadStudies() {
  try {
    const data = await api("/api/studies");
    renderList("my-studies", data.mine, "No studies yet – create your first one above.");
    renderList("shared-studies", data.shared, "Nothing shared by your friends yet.");
  } catch (err) {
    document.getElementById("my-studies").innerHTML = `<p class="error">Could not load studies: ${escapeHtml(err.message)}</p>`;
  }
}

// ---------- actions ----------

async function createStudy(event) {
  event.preventDefault();
  const form = event.target;
  const error = document.getElementById("form-error");
  error.textContent = "";
  try {
    await api("/api/studies", {
      method: "POST",
      body: JSON.stringify({ name: form.name.value.trim(), visibility: form.visibility.value, side: form.side.value || null }),
    });
    form.reset();
    loadStudies();
  } catch (err) {
    error.textContent = err.message;
  }
}

async function onListClick(event) {
  const btn = event.target.closest("button[data-action]");
  if (!btn) return;
  const id = btn.dataset.id;
  try {
    if (btn.dataset.action === "rename") {
      const name = prompt("New name:", btn.dataset.name);
      if (!name || !name.trim()) return;
      await api(`/api/studies/${id}`, { method: "PATCH", body: JSON.stringify({ name: name.trim() }) });
    }
    if (btn.dataset.action === "delete") {
      if (!confirm(`Delete the study "${btn.dataset.name}" with all its chapters?\nThe games themselves are not deleted.`)) return;
      await api(`/api/studies/${id}`, { method: "DELETE" });
    }
    loadStudies();
  } catch (err) {
    alert(err.message);
  }
}

async function onListChange(event) {
  const select = event.target.closest("select[data-action='visibility'], select[data-action='side']");
  if (!select) return;
  try {
    await api(`/api/studies/${select.dataset.id}`, {
      method: "PATCH",
      body: JSON.stringify({ [select.dataset.action]: select.value }),
    });
    if (select.dataset.action === "side") loadStudies();     // the card moves to its new group
  } catch (err) {
    alert(err.message);
  }
  loadStudies();
}

async function loadMe() {
  try {
    const me = await api("/auth/me");
    applyProfileColor(me.player_username);
  } catch { /* api() already redirects to login on 401 */ }
}

// ---------- start ----------

document.getElementById("new-study").addEventListener("submit", createStudy);
for (const id of ["my-studies", "shared-studies"]) {
  document.getElementById(id).addEventListener("click", onListClick);
  document.getElementById(id).addEventListener("change", onListChange);
}
loadMe();
loadStudies();