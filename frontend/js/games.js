import { applyProfileColor, profileColor } from "./profile-colors.js";


const REFRESH_MS = 15000;        // nothing in progress
const BUSY_REFRESH_MS = 3000;    // something is being analyzed -> keep the bars moving
const QUICK_DEPTH = 12;
const DEEP_DEPTH = 18;
const BUSY_STATUSES = new Set(["pending", "downloaded", "analyzing", "refining"]);
const GROUP_KEY = "chess-review.groupBy";
const FILTER_KEY = "chess-review.hiddenFilters";

const DATE_FMT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric" });
const SHORT_DATE_FMT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const TIME_FMT = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const FAMILY_WORDS = new Set(["Opening", "Defense", "Defence", "Game", "Gambit", "Attack", "System"]);
// /p/{username} -> "username" (lowercase); "" on the old "/" page
const PROFILE = decodeURIComponent(location.pathname.match(/^\/p\/([^/]+)/)?.[1] ?? "").toLowerCase();
applyProfileColor(PROFILE);
let lastGames = [];
let lastSnapshot = "";
let refreshTimer = null;

// ---------- helpers ----------

function parseUtc(value) {
  if (!value) return null;
  const hasZone = /([zZ]|[+-]\d{2}:\d{2})$/.test(value);
  return new Date(hasZone ? value : value + "Z");
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

function capitalize(text) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function isToday(date) {
  return date !== null && DATE_FMT.format(date) === DATE_FMT.format(new Date());
}

function outcome(game) {
  if (!game.result || !game.player_color) return null;
  if (game.result === "1/2-1/2") return { label: "Draw", cls: "draw", short: "D" };
  const whiteWon = game.result === "1-0";
  const iWon = (game.player_color === "white") === whiteWon;
  return iWon
    ? { label: "Win", cls: "win", short: "W" }
    : { label: "Loss", cls: "loss", short: "L" };
}

// "Sicilian Defense Open Najdorf English Attack 6...e5" -> "Sicilian Defense"
function openingFamily(name) {
  if (!name) return "Unknown opening";
  const words = name.split(" ");
  const idx = words.findIndex((w) => FAMILY_WORDS.has(w));
  return idx >= 0 ? words.slice(0, idx + 1).join(" ") : words.slice(0, 2).join(" ");
}

function isBusy(game) {
  return BUSY_STATUSES.has(game.status);
}

// ---------- grouping ----------

const GROUPINGS = {
  date: {
    label: "Date",
    key: (g) => {
      const end = parseUtc(g.end_time);
      return end ? DATE_FMT.format(end) : "Just finished – waiting for data";
    },
  },
  opening:   { label: "Opening",           key: (g) => openingFamily(g.opening_name) },
  variation: { label: "Opening variation", key: (g) => g.opening_name ?? "Unknown opening" },
  timeClass: { label: "Game type",         key: (g) => capitalize(g.time_class ?? "unknown") },
  result:    { label: "Result",            key: (g) => outcome(g)?.label ?? "Unknown" },
  color:     { label: "My color",          key: (g) => (g.player_color ? `Played ${g.player_color}` : "Unknown") },
};

function currentGrouping() {
  const value = document.querySelector('#group-by input[name="group-by"]:checked')?.value;
  return GROUPINGS[value] ? value : "date";
}

function groupGames(games, groupingName) {
  const keyFn = GROUPINGS[groupingName].key;
  const groups = new Map();
  for (const game of games) {
    const key = keyFn(game);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(game);
  }
  return groups;
}

function groupStats(games) {
  const counts = { W: 0, D: 0, L: 0 };
  for (const g of games) {
    const o = outcome(g);
    if (o) counts[o.short]++;
  }
  const n = games.length;
  return `${n} game${n === 1 ? "" : "s"} · ${counts.W}W ${counts.D}D ${counts.L}L`;
}

// ---------- filtering ----------

const FILTERS = {
  timeClass: {
    label: "Game type",
    known: ["bullet", "blitz", "rapid", "daily"],
    valueOf: (g) => g.time_class ?? "unknown",
  },
  result: {
    label: "Result",
    known: ["win", "draw", "loss"],
    valueOf: (g) => outcome(g)?.label.toLowerCase() ?? "unknown",
  },
  color: {
    label: "My color",
    known: ["white", "black"],
    valueOf: (g) => g.player_color ?? "unknown",
  },
  analysis: {
    label: "My analysis",
    known: ["analyzed", "not analyzed"],
    valueOf: (g) => (g.has_variations ? "analyzed" : "not analyzed"),
  },
};

let hidden = Object.fromEntries(Object.keys(FILTERS).map((name) => [name, new Set()]));

function valuesFor(name) {
  const filter = FILTERS[name];
  const present = new Set(lastGames.map(filter.valueOf));
  const extra = [...present].filter((v) => !filter.known.includes(v));
  return [...filter.known, ...extra];
}

function passesFilters(game) {
  return Object.entries(FILTERS).every(([name, f]) => !hidden[name].has(f.valueOf(game)));
}

function anythingHidden() {
  return Object.values(hidden).some((set) => set.size > 0);
}

function renderFilters(visibleCount) {
  document.getElementById("filters").innerHTML = Object.entries(FILTERS)
    .map(([name, filter]) => {
      const counts = {};
      for (const g of lastGames) {
        const v = filter.valueOf(g);
        counts[v] = (counts[v] ?? 0) + 1;
      }

      const chips = valuesFor(name)
        .map((value) => {
          const on = !hidden[name].has(value);
          return `
            <button type="button" class="chip ${on ? "on" : "off"}"
                    data-filter="${name}" data-value="${escapeHtml(value)}" aria-pressed="${on}"
                    title="${on ? "Click to hide" : "Click to show"}">
              <span class="chip-label">${escapeHtml(capitalize(value))}</span> <span class="chip-count">${counts[value] ?? 0}</span>
            </button>`;
        })
        .join("");

      return `
        <div class="filter-row">
          <span class="filter-name">${filter.label}</span>
          <div class="chips">${chips}</div>
        </div>`;
    })
    .join("");

  document.getElementById("filter-summary").textContent =
    visibleCount === lastGames.length
      ? `Showing all ${lastGames.length} games`
      : `Showing ${visibleCount} of ${lastGames.length} games`;
  document.getElementById("reset-filters").hidden = !anythingHidden();
}

function onChipClick(event) {
  const chip = event.target.closest(".chip[data-filter]");
  if (!chip) return;
  const set = hidden[chip.dataset.filter];
  const value = chip.dataset.value;
  if (set.has(value)) set.delete(value);
  else set.add(value);
  saveState();
  render();
}

function resetFilters() {
  for (const set of Object.values(hidden)) set.clear();
  saveState();
  render();
}

// ---------- storage ----------

function loadState() {
  try {
    const group = localStorage.getItem(GROUP_KEY);
    if (group && GROUPINGS[group]) {
      const radio = document.querySelector(`#group-by input[value="${group}"]`);
      if (radio) radio.checked = true;
    }

    const saved = JSON.parse(localStorage.getItem(FILTER_KEY) ?? "{}");
    for (const name of Object.keys(FILTERS)) {
      if (Array.isArray(saved[name])) hidden[name] = new Set(saved[name]);
    }
  } catch { /* use defaults */ }
}

function saveState() {
  try {
    localStorage.setItem(GROUP_KEY, currentGrouping());
    const plain = Object.fromEntries(Object.entries(hidden).map(([k, set]) => [k, [...set]]));
    localStorage.setItem(FILTER_KEY, JSON.stringify(plain));
  } catch { /* ignore */ }
}
// ---------- rendering ----------

// orange bar = quick pass (d12), purple bordered bar = deep pass (d18)
function progressHtml(game) {
  const p = game.progress;
  const deep = p ? p.depth > QUICK_DEPTH : game.status === "refining" || game.analysis_depth != null;
  const kind = deep ? "deep" : "quick";

  if (p) {
    return `<span class="loader-wrap" title="Stockfish depth ${p.depth}: ${p.done}/${p.total} moves">
              <span class="loader ${kind}" style="--pct:${p.percent}%"></span>
              <span class="loader-label">d${p.depth} · ${p.percent}%</span>
            </span>`;
  }
  return `<span class="loader-wrap" title="Waiting in the analysis queue">
            <span class="loader ${kind} waiting"></span>
            <span class="loader-label">${deep ? "deep queued" : "queued"}</span>
          </span>`;
}

function accuracyText(game) {
  return game.accuracy !== null && game.accuracy !== undefined
    ? `${game.accuracy.toFixed(1)}% · d${game.analysis_depth}`
    : `Depth ${game.analysis_depth}`;
}

// returns HTML for the status column
function statusInfo(game) {
  switch (game.status) {
    case "analyzed":
      return { html: escapeHtml(accuracyText(game)), cls: "" };
    case "refining":   // quick analysis ready, deep pass waiting/running
      return {
         html: progressHtml(game), cls: "busy"
      };
    case "failed":
      return { html: "Analysis failed", cls: "error" };
    default:           // pending / downloaded / analyzing
      return { html: progressHtml(game), cls: "busy" };
  }
}

function playerHtml(name, rating, isMe) {
  const ratingHtml = rating ? ` <span class="rating">(${rating})</span>` : "";
  return `<span class="player${isMe ? " me" : ""}">${escapeHtml(name ?? "?")}${ratingHtml}</span>`;
}

function button(label, href, enabled, variant = "") {
  return enabled
    ? `<a class="btn ${variant}" href="${href}">${label}</a>`
    : `<span class="btn disabled">${label}</span>`;
}

function gameRow(game, showDate) {
  const end = parseUtc(game.end_time);
  const res = outcome(game);
  const status = statusInfo(game);
  // the quick pass is enough to start reviewing
  const hasAnalysis = game.analysis_depth !== null && game.analysis_depth !== undefined;
  const opening = game.opening_name
    ? `${game.eco ? game.eco + " · " : ""}${game.opening_name}`
    : "Unknown opening";

  return `
    <div class="game-row">
      <div class="game-when">
        <span class="game-time">${end ? TIME_FMT.format(end) : "--:--"}</span>
        ${showDate && end ? `<span class="game-date">${SHORT_DATE_FMT.format(end)}</span>` : ""}
        ${isToday(end) ? `<span class="badge new">NEW</span>` : ""}
      </div>
      <div class="game-info">
        <div class="players">
          ${playerHtml(game.white_username, game.white_rating, game.player_color === "white")}<span class="vs">–</span>${playerHtml(game.black_username, game.black_rating, game.player_color === "black")}
        </div>
        <div class="meta">
          ${res ? `<span class="badge ${res.cls}">${res.label}</span>` : ""}
          ${game.time_class ? `<span class="badge neutral">${escapeHtml(game.time_class)}</span>` : ""}
          ${game.has_saved_analysis ? `<span class="badge saved" title="You saved an analysis for this game">✎ analysis</span>` : ""}
          <span class="opening" title="${escapeHtml(opening)}">${escapeHtml(opening)}</span>
        </div>
      </div>
      <div class="game-status ${status.cls}">${status.html}</div>
            <div class="game-actions">
        ${game.status === "analyzed" && hasAnalysis && game.analysis_depth < DEEP_DEPTH
          ? `<button type="button" class="btn deep" data-deep="${escapeHtml(game.id)}"
                     title="Run the deep analysis (depth ${DEEP_DEPTH})">d${DEEP_DEPTH}</button>`
          : ""}
        ${game.status === "failed" && !hasAnalysis
          ? `<button type="button" class="btn retry" data-retry="${escapeHtml(game.id)}">↻ Retry</button>`
          : button("Game Review", `/review/${game.id}${PROFILE ? `?player=${encodeURIComponent(PROFILE)}` : ""}`, hasAnalysis)}
      </div>
    </div>`;
}

// Remember the filtered games for Game Review's "Previous game / Next game" buttons,
// so you can go through e.g. only your lost games one after another.
const REVIEW_LIST_KEY = "chess-review.reviewList";
function saveReviewList(games) {
  const label = Object.entries(FILTERS)
    .filter(([name]) => hidden[name].size > 0)
    .map(([name]) => valuesFor(name).filter((v) => !hidden[name].has(v)).map(capitalize).join("/"))
    .filter(Boolean)
    .join(" · ");
  const list = games
    .filter((g) => g.analysis_depth !== null && g.analysis_depth !== undefined && g.end_time)
    .sort((a, b) => parseUtc(a.end_time) - parseUtc(b.end_time))          // oldest first
    .map((g) => ({
      id: g.id,
      end_time: g.end_time,
      opponent: g.player_color === "white" ? g.black_username : g.player_color === "black" ? g.white_username : null,
      result: g.result,
      time_class: g.time_class,
      opening_name: g.opening_name,
    }));
  try {
    localStorage.setItem(REVIEW_LIST_KEY, JSON.stringify({
      profile: PROFILE, filtered: games.length < lastGames.length, label, games: list, saved_at: Date.now(),
    }));
  } catch { /* storage full or disabled - the buttons then use all games */ }
}

function render() {
  const container = document.getElementById("games");
  const games = lastGames.filter(passesFilters);
  renderFilters(games.length);
  saveReviewList(games);

  if (lastGames.length === 0) {
    container.innerHTML = '<p class="muted">No games yet – go play one!</p>';
    return;
  }
  if (games.length === 0) {
    container.innerHTML = '<p class="muted">No games match the filter.</p>';
    return;
  }

  const grouping = currentGrouping();
  const showDate = grouping !== "date";
  let html = "";
  for (const [key, groupList] of groupGames(games, grouping)) {
    html += `
      <section class="day">
        <h2>${escapeHtml(key)} <span class="group-stats">${groupStats(groupList)}</span></h2>
        ${groupList.map((g) => gameRow(g, showDate)).join("")}
      </section>`;
  }
  container.innerHTML = html;
}

// ---------- data + controls ----------

async function loadGames() {
  const updated = document.getElementById("last-updated");
  try {
    const response = await fetch(`/games${PROFILE ? `?player=${encodeURIComponent(PROFILE)}` : ""}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const games = await response.json();
    // games without data yet (just finished / queued) first, the rest keeps the newest-first order
    games.sort((a, b) => (a.end_time ? 1 : 0) - (b.end_time ? 1 : 0));
    lastGames = games;

    // re-render only when something changed, so the waiting animations don't restart every 3 s
    const snapshot = JSON.stringify(games);
    if (snapshot !== lastSnapshot) {
      lastSnapshot = snapshot;
      render();
    }
    updated.textContent = `Updated ${TIME_FMT.format(new Date())}`;
  } catch (err) {
    updated.textContent = `Update failed: ${err.message}`;
  } finally {
    scheduleRefresh();
  }
}

// poll fast while anything is queued/analyzing, slowly otherwise
function scheduleRefresh() {
  clearTimeout(refreshTimer);
  const delay = lastGames.some(isBusy) ? BUSY_REFRESH_MS : REFRESH_MS;
  refreshTimer = setTimeout(loadGames, delay);
}

async function onActionClick(event) {
  const btn = event.target.closest("[data-retry], [data-deep]");
  if (!btn) return;
  const id = btn.dataset.retry ?? btn.dataset.deep;
  const url = btn.dataset.retry
    ? `/games/${encodeURIComponent(id)}/retry`
    : `/games/${encodeURIComponent(id)}/reanalyze`;
  btn.disabled = true;
  btn.textContent = "Queued…";
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
  } catch (err) {
    btn.textContent = "Failed";
    console.error("[chess-review] action failed", err);
  }
  loadGames();
}

async function loadProfiles() {
  try {
    const response = await fetch("/players");
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const players = await response.json();
    const current = players.find((p) => p.username === PROFILE) ?? players.find((p) => p.is_owner);

    document.getElementById("profiles").innerHTML = players
        .map((p) => {
        const c = profileColor(p.username);
        return `
          <a class="profile-tab${p.username === current?.username ? " active" : ""}"
             style="--tab-color:${c.accent};--tab-border:${c.border}"
             href="/p/${encodeURIComponent(p.username)}">${escapeHtml(p.display_name)}</a>`;
      })
      .join("");

    if (current) {
      document.getElementById("page-title").textContent = "Games";   // the active player tab shows whose games
      document.title = `${current.display_name} – Chess Turtles`;
    }
  } catch (err) {
    console.error("[chess-review] players failed", err);
  }
}

function setupControls() {
  const group = document.getElementById("group-by");
  group.innerHTML = Object.entries(GROUPINGS)
    .map(([value, { label }], i) => `
      <label class="radio-pill">
        <input type="radio" name="group-by" value="${value}" ${i === 0 ? "checked" : ""}>
        <span>${label}</span>
      </label>`)
    .join("");

  loadState();

  group.addEventListener("change", () => {
    saveState();
    render();
  });

  document.getElementById("filters").addEventListener("click", onChipClick);
  document.getElementById("reset-filters").addEventListener("click", resetFilters);
  document.getElementById("games").addEventListener("click", onActionClick);}

setupControls();
loadProfiles().then(loadGames);