import { applyProfileColor, profileColor } from "./profile-colors.js";
import { enableTips } from "./tooltip.js";

enableTips();

const TYPES = ["bullet", "blitz", "rapid", "daily"];
const PERIODS = [
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: null, label: "All" },
];
const QUALITY = [
  { key: "brilliant", label: "Brilliant !!" },
  { key: "great", label: "Great !" },
  { key: "inaccuracy", label: "Inaccuracy ?!" },
  { key: "mistake", label: "Mistake ?" },
  { key: "miss", label: "Miss ✕" },
  { key: "blunder", label: "Blunder ??" },
];
const STATE_KEY = "chess-review.statsFilters";
const DATE_FMT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

const state = {
  players: [],              // [{username, display_name}]
  selected: new Set(),      // usernames
  types: new Set(),         // empty = all
  days: 30,
  data: null,
  ratingType: null,
  openingColor: "white",
  tacticKind: "played",
  timeType: "all",
  timeColors: new Set(["white", "black"]),   // both on = all games
  expanded: new Set(),      // opening families opened in the table
  charts: {},
};

// ---------- helpers ----------

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : "");
const name = (u) => state.players.find((p) => p.username === u)?.display_name ?? u;
const colorOf = (u) => profileColor(u).accent;
const fmt = (v, suffix = "") => (v === null || v === undefined ? "–" : `${v}${suffix}`);

function wdlText(b) {
  return b && b.games ? `${b.wins}–${b.draws}–${b.losses}` : "–";
}

async function api(url) {
  const response = await fetch(url);
  if (response.status === 401) {
    location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
    throw new Error("Not logged in");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail ?? `HTTP ${response.status}`);
  }
  return response.json();
}

function saveFilters() {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify({
      selected: [...state.selected], types: [...state.types], days: state.days,
    }));
  } catch { /* ignore */ }
}

function loadFilters() {
  try {
    const saved = JSON.parse(localStorage.getItem(STATE_KEY) ?? "null");
    if (!saved) return;
    if (Array.isArray(saved.selected)) state.selected = new Set(saved.selected);
    if (Array.isArray(saved.types)) state.types = new Set(saved.types);
    if ("days" in saved) state.days = saved.days;
  } catch { /* defaults */ }
}

// ---------- filters ----------

function renderFilters() {
  document.getElementById("f-players").innerHTML = state.players
    .map((p) => {
      const on = state.selected.has(p.username);
      const c = profileColor(p.username);
      return `<button type="button" class="chip player-chip ${on ? "on" : "off"}" data-player="${p.username}"
                style="--pc:${c.accent};--pcb:${c.border}">${escapeHtml(p.display_name)}</button>`;
    })
    .join("");

  document.getElementById("f-types").innerHTML = TYPES
    .map((t) => `<button type="button" class="chip ${state.types.size === 0 || state.types.has(t) ? "on" : "off"}" data-type="${t}">${cap(t)}</button>`)
    .join("");

  document.getElementById("f-days").innerHTML = PERIODS
    .map((p) => `<button type="button" class="chip ${state.days === p.days ? "on" : "off"}" data-days="${p.days ?? ""}">${p.label}</button>`)
    .join("");
}

function onFilterClick(event) {
  const chip = event.target.closest(".chip");
  if (!chip) return;
  if (chip.dataset.player) {
    const u = chip.dataset.player;
    if (state.selected.has(u)) {
      if (state.selected.size === 1) return;          // keep at least one player
      state.selected.delete(u);
    } else {
      state.selected.add(u);
    }
  } else if (chip.dataset.type) {
    const t = chip.dataset.type;
    if (state.types.size === 0) state.types = new Set(TYPES.filter((x) => x !== t));   // "all" -> all but this
    else if (state.types.has(t)) state.types.delete(t);
    else state.types.add(t);
    if (state.types.size === 0 || state.types.size === TYPES.length) state.types = new Set();
  } else if ("days" in chip.dataset) {
    state.days = chip.dataset.days ? Number(chip.dataset.days) : null;
  }
  saveFilters();
  renderFilters();
  load();
}

// ---------- data ----------

async function load() {
  const params = new URLSearchParams();
  params.set("players", [...state.selected].join(","));
  if (state.types.size) params.set("time_classes", [...state.types].join(","));
  if (state.days) params.set("days", String(state.days));
  const errorBox = document.getElementById("stats-error");
  try {
    state.data = await api(`/api/stats?${params}`);
    errorBox.hidden = true;
  } catch (err) {
    errorBox.textContent = `Could not load the stats: ${err.message}`;
    errorBox.hidden = false;
    return;
  }
  render();
  document.getElementById("updated").textContent = `Updated ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}

function selectedPlayers() {
  return state.data.players.map((p) => p.username);
}

// ---------- rendering ----------

function render() {
  renderGameOfTheDay();
  renderOverview();
  renderRating();
  renderAccuracy();
  renderQuality();
  renderTactics();
  renderTimeLosses();
  renderOpenings();
  renderStreaks();
  renderFirstError();
}

function renderGameOfTheDay() {
  const box = document.getElementById("gotd");
  const g = state.data.game_of_the_day;
  if (!g) {
    box.hidden = true;
    return;
  }
  const when = g.is_today ? "Today" : DATE_FMT.format(new Date(g.date));
  const result = { win: "won", draw: "drew", loss: "lost" }[g.result] ?? "played";
  box.hidden = false;
  box.style.setProperty("--pc", colorOf(g.player));
  box.innerHTML = `
    <div class="gotd-badge">🏆 Game of the day <span class="muted">· ${escapeHtml(when)}</span></div>
    <div class="gotd-main">
      <div class="gotd-text">
        <div class="gotd-title"><b>${escapeHtml(g.player_name)}</b> ${result} vs ${escapeHtml(g.opponent ?? "?")}
          <span class="muted">· ${escapeHtml(cap(g.time_class))} · ${g.color}</span></div>
        <div class="muted">${escapeHtml(g.opening_name ?? "")}</div>
        <div class="gotd-facts">
          <span class="fact brilliant">!! ${g.brilliant} brilliant</span>
          <span class="fact great">! ${g.great} great</span>
          <span class="fact acc">${g.accuracy}% accuracy</span>
          <span class="fact blunder">?? ${g.blunders} blunder${g.blunders === 1 ? "" : "s"}</span>
        </div>
        <div class="muted small-note">Most brilliant moves of the day, then the highest accuracy · ${g.candidates} game${g.candidates === 1 ? "" : "s"} that day</div>
      </div>
      <a class="btn" href="/review/${encodeURIComponent(g.game_id)}?player=${encodeURIComponent(g.player)}">Game Review</a>
    </div>`;
}

function renderOverview() {
  const users = selectedPlayers();
  const o = state.data.overview;
  const s = state.data.streaks;
  const allTypes = [...new Set(users.flatMap((u) => Object.keys(o[u].ratings)))]
    .sort((a, b) => TYPES.indexOf(a) - TYPES.indexOf(b));

  const scoreCell = (b) => (b && b.games
    ? `${wdlText(b)} <span class="muted">· ${fmt(b.score, "%")}</span>`
    : "–");
  const streakText = (st) => (st?.current
    ? `${st.current.length} ${st.current.type === "win" ? "win" : "loss"}${st.current.length === 1 ? "" : st.current.type === "win" ? "s" : "es"}`
    : "–");

  // [label, cell, value for the ★]
  const rows = [
    ["Games", (u) => o[u].games, (u) => o[u].games],
    ["W–D–L · score", (u) => scoreCell(o[u]), (u) => o[u].score],
    ["As White", (u) => scoreCell(o[u].white), (u) => o[u].white?.score],
    ["As Black", (u) => scoreCell(o[u].black), (u) => o[u].black?.score],
    ["Avg accuracy", (u) => fmt(o[u].accuracy, "%"), (u) => o[u].accuracy],
    ["Accuracy in wins", (u) => fmt(o[u].accuracy_in_wins, "%"), (u) => o[u].accuracy_in_wins],
    ["Accuracy in losses", (u) => fmt(o[u].accuracy_in_losses, "%"), (u) => o[u].accuracy_in_losses],
    ...allTypes.map((t) => [`Rating ${cap(t)}`, (u) => fmt(o[u].ratings[t]), (u) => o[u].ratings[t]]),
    ["Longest win streak", (u) => fmt(s[u].longest_win || null), (u) => s[u].longest_win],
    ["Longest losing streak", (u) => fmt(s[u].longest_loss || null), (u) => s[u].longest_loss],
    ["Current streak", (u) => streakText(s[u])],
  ];

  document.getElementById("overview").innerHTML = `
    <thead><tr><th></th>${users.map((u) => `<th style="color:${colorOf(u)}">${escapeHtml(name(u))}</th>`).join("")}</tr></thead>
    <tbody>
      ${rows.map(([label, fn, valueOf]) => {
        const star = valueOf ? starFor(valueOf) : () => "";
        return `<tr><td class="row-label">${label}</td>${users.map((u) => `<td>${fn(u)}${star(u)}</td>`).join("")}</tr>`;
      }).join("")}
    </tbody>`;
}

// ---------- charts ----------

function chart(id, config) {
  state.charts[id]?.destroy();
  if (!window.Chart) return;
  state.charts[id] = new window.Chart(document.getElementById(id), config);
}

function baseOptions(extra = {}) {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "nearest", intersect: false },
    plugins: { legend: { labels: { boxWidth: 12 } } },
    ...extra,
  };
}

function renderRating() {
  const users = selectedPlayers();
  const history = state.data.rating_history;
  const types = TYPES.filter((t) => users.some((u) => history[u]?.[t]?.length));
  if (!types.includes(state.ratingType)) {
    // default: the game type with the most rated games
    state.ratingType = types.sort((a, b) =>
      users.reduce((n, u) => n + (history[u]?.[b]?.length ?? 0), 0) -
      users.reduce((n, u) => n + (history[u]?.[a]?.length ?? 0), 0))[0] ?? null;
  }
  document.getElementById("rating-types").innerHTML = TYPES.filter((t) => users.some((u) => history[u]?.[t]?.length))
    .map((t) => `<button type="button" class="chip ${t === state.ratingType ? "on" : "off"}" data-rating-type="${t}">${cap(t)}</button>`)
    .join("");

  chart("chart-rating", {
    type: "line",
    data: {
      datasets: users
        .filter((u) => history[u]?.[state.ratingType]?.length)
        .map((u) => ({
          label: name(u),
          data: history[u][state.ratingType].map(([t, r]) => ({ x: new Date(t).getTime(), y: r })),
          borderColor: colorOf(u),
          backgroundColor: colorOf(u),
          pointRadius: 0,
          pointHitRadius: 6,
          borderWidth: 2,
          tension: 0.2,
        })),
    },
    options: baseOptions({
      scales: {
        x: {
          type: "linear",
          ticks: { callback: (v) => DATE_FMT.format(new Date(v)), maxTicksLimit: 6 },
        },
      },
      plugins: {
        legend: { labels: { boxWidth: 12 } },
        tooltip: { callbacks: { title: (items) => DATE_FMT.format(new Date(items[0].parsed.x)) } },
      },
    }),
  });
}

function renderAccuracy() {
  const users = selectedPlayers();
  const acc = state.data.accuracy_by_type;
  const types = TYPES.filter((t) => users.some((u) => acc[u]?.[t]));
  chart("chart-accuracy", {
    type: "bar",
    data: {
      labels: types.map(cap),
      datasets: users.map((u) => ({
        label: name(u),
        data: types.map((t) => acc[u]?.[t]?.accuracy ?? null),
        backgroundColor: colorOf(u),
        borderRadius: 4,
      })),
    },
    options: baseOptions({
      scales: { y: { suggestedMin: 50, suggestedMax: 100, ticks: { callback: (v) => `${v}%` } } },
      plugins: {
        legend: { labels: { boxWidth: 12 } },
        tooltip: {
          callbacks: {
            label: (item) => {
              const u = users[item.datasetIndex];
              const t = types[item.dataIndex];
              return `${name(u)}: ${item.formattedValue}% (${acc[u]?.[t]?.games ?? 0} games)`;
            },
          },
        },
      },
    }),
  });
}

function renderQuality() {
  const users = selectedPlayers();
  const q = state.data.move_quality;
  chart("chart-quality", {
    type: "bar",
    data: {
      labels: QUALITY.map((c) => c.label),
      datasets: users.map((u) => ({
        label: name(u),
        data: QUALITY.map((c) => q[u].per_game[c.key]),
        backgroundColor: colorOf(u),
        borderRadius: 4,
      })),
    },
    options: baseOptions(),
  });

  document.getElementById("quality").innerHTML = `
    <thead><tr><th>per game</th>${users.map((u) => `<th style="color:${colorOf(u)}">${escapeHtml(name(u))}</th>`).join("")}</tr></thead>
    <tbody>
      ${QUALITY.map((c) => {
        const star = starFor((u) => q[u].per_game[c.key]);
        return `
        <tr><td class="row-label cat-${c.key}">${c.label}</td>
          ${users.map((u) => `<td>${fmt(q[u].per_game[c.key])} <span class="muted">(${q[u].totals[c.key] ?? 0})</span>${star(u)}</td>`).join("")}
        </tr>`;
      }).join("")}
      <tr><td class="row-label muted">analyzed games</td>${users.map((u) => `<td class="muted">${q[u].games}</td>`).join("")}</tr>
    </tbody>`;
}

const TACTIC_KINDS = [
  { key: "played", label: "Played", note: "Tactics the player executed with a good move." },
  { key: "missed", label: "Missed", note: "The engine's best move was this tactic, but the player made a mistake or blunder instead." },
  { key: "fallen", label: "Fell for", note: "The opponent executed this tactic right after the player's mistake or blunder." },
];

function renderTactics() {
  const users = selectedPlayers();
  const t = { ...state.data.tactics };
  t.motifs = t.motifs.filter((m) => m.key !== "back_rank");   // not shown (too rare)
  const kind = TACTIC_KINDS.find((k) => k.key === state.tacticKind);
  document.getElementById("tactic-kind").innerHTML = TACTIC_KINDS
    .map((k) => `<button type="button" class="chip ${k.key === kind.key ? "on" : "off"}" data-tactic-kind="${k.key}">${k.label}</button>`)
    .join("");
  document.getElementById("tactic-note").textContent = kind.note;

  const perGame = (u, m) => (t[u].games ? Math.round((100 * t[u][kind.key][m]) / t[u].games) / 100 : null);
  chart("chart-tactics", {
    type: "bar",
    data: {
      labels: t.motifs.map((m) => m.label),
      datasets: users.map((u) => ({
        label: name(u),
        data: t.motifs.map((m) => perGame(u, m.key)),
        backgroundColor: colorOf(u),
        borderRadius: 4,
      })),
    },
    options: baseOptions({
      plugins: {
        legend: { labels: { boxWidth: 12 } },
        tooltip: {
          callbacks: {
            label: (item) => {
              const u = users[item.datasetIndex];
              const m = t.motifs[item.dataIndex].key;
              return `${name(u)}: ${item.formattedValue} per game (${t[u][kind.key][m]} total)`;
            },
            footer: (items) => t.motifs[items[0].dataIndex].description,
          },
          yAlign: "top",
        },
      },
    }),
  });

  const total = (u) => t.motifs.reduce((n, m) => n + t[u][kind.key][m.key], 0);
  document.getElementById("tactics").innerHTML = `
    <thead><tr><th>per game</th>${users.map((u) => `<th style="color:${colorOf(u)}">${escapeHtml(name(u))}</th>`).join("")}</tr></thead>
    <tbody>
      ${t.motifs.map((m) => {
        const star = starFor((u) => perGame(u, m.key));
        return `
        <tr><td class="row-label"><span class="has-tip" data-tip="${escapeHtml(m.description)}">${m.label}</span></td>
          ${users.map((u) => `<td>${fmt(perGame(u, m.key))} <span class="muted">(${t[u][kind.key][m.key]})</span>${star(u)}</td>`).join("")}
        </tr>`;
      }).join("")}
    </tbody>`;
}

// ---------- lost on time ----------

function renderTimeLosses() {
  const p = state.data.time_losses.players;
  const users = selectedPlayers();
  const views = (u) => p[u]?.views ?? {};
  const types = TYPES.filter((t) => users.some((u) => views(u)[`${t}|all`]?.games));
  if (state.timeType !== "all" && !types.includes(state.timeType)) state.timeType = "all";
  const chip = (attr, key, label, on) => `<button type="button" class="chip ${on ? "on" : "off"}" ${attr}="${key}">${label}</button>`;
  document.getElementById("time-type").innerHTML =
    [["all", "All"], ...types.map((t) => [t, cap(t)])].map(([k, l]) => chip("data-time-type", k, l, state.timeType === k)).join("") +
    `<span class="chip-sep"></span>` +
    [["white", "As White"], ["black", "As Black"]].map(([k, l]) => chip("data-time-color", k, l, state.timeColors.has(k))).join("");

  const colorKey = state.timeColors.size === 1 ? [...state.timeColors][0] : "all";
  const pick = (u) => views(u)[`${state.timeType}|${colorKey}`];
  const pct = (part, whole) => (whole ? Math.round((100 * part) / whole) : null);

  // each row: the number to compare (the % when there is one) and what to show
  const main = (count, percent, of) => ({
    value: (u) => { const b = pick(u); return b ? (b[percent] ?? b[count]) : null; },
    html: (u) => { const b = pick(u); return b ? `<b>${b[count]}</b> <span class="muted">${b[percent] !== null ? `(${b[percent]}% of ${of})` : ""}</span>` : "–"; },
  });
  const sub = (kind, bucket, total, cls = "") => ({
    value: (u) => { const b = pick(u); return b ? (pct(b[kind][bucket], b[total]) ?? null) : null; },
    html: (u) => {
      const b = pick(u);
      if (!b) return "–";
      const share = pct(b[kind][bucket], b[total]);
      return `<span class="${cls}">${b[kind][bucket]}</span>${share !== null ? ` <span class="muted">(${share}%)</span>` : ""}`;
    },
  });
  const anyUnknown = (kind) => users.some((u) => pick(u)?.[kind]?.unknown);
  const rows = [
    { label: "<b>Lost on time</b>", cls: "type-first", ...main("lost_on_time", "lost_pct_of_losses", "losses") },
    { label: `… while winning <span class="muted">(+1.0 or more)</span>`, cls: "sub", ...sub("lost_from", "better", "lost_on_time", "time-painful-n") },
    { label: "… about equal", cls: "sub", ...sub("lost_from", "equal", "lost_on_time") },
    { label: `… while losing <span class="muted">(−1.0 or less)</span>`, cls: "sub", ...sub("lost_from", "worse", "lost_on_time") },
    ...(anyUnknown("lost_from") ? [{ label: "… not analysed", cls: "sub", ...sub("lost_from", "unknown", "lost_on_time", "muted"), noStar: true }] : []),
    { label: "<b>Won on time</b>", cls: "type-first", ...main("won_on_time", "won_pct_of_wins", "wins") },
    { label: "… while winning", cls: "sub", ...sub("won_from", "better", "won_on_time") },
    { label: "… about equal", cls: "sub", ...sub("won_from", "equal", "won_on_time") },
    { label: "… while losing", cls: "sub", ...sub("won_from", "worse", "won_on_time", "time-lucky") },
    ...(anyUnknown("won_from") ? [{ label: "… not analysed", cls: "sub", ...sub("won_from", "unknown", "won_on_time", "muted"), noStar: true }] : []),
  ];

  // ★ for the highest value in a row (every player on equal top gets one)
  playerTable("time-losses", "", rows.map((r) => [r.label, r.html, r.cls, r.noStar ? undefined : r.value]));
}

function renderOpenings() {
  document.getElementById("opening-color").innerHTML = ["white", "black"]
    .map((c) => `<button type="button" class="chip ${state.openingColor === c ? "on" : "off"}" data-opening-color="${c}">As ${cap(c)}</button>`)
    .join("");

  const families = state.data.openings[state.openingColor];
  const users = selectedPlayers();
  const scoreBar = (s) => (s === null || s === undefined ? "–"
    : `<span class="score-bar"><span style="width:${s}%"></span></span> ${s}%`);

  const rows = families.map((f) => {
    const open = state.expanded.has(f.name);
    const head = `
      <tr class="family-row${open ? " open" : ""}" data-family="${escapeHtml(f.name)}">
        <td class="row-label"><span class="caret">${open ? "▾" : "▸"}</span> ${escapeHtml(f.name)}</td>
        <td>${f.games}</td>
        <td>${wdlText(f)}</td>
        <td>${scoreBar(f.score)}</td>
        <td>${fmt(f.accuracy, "%")}</td>
      </tr>`;
    if (!open) return head;
    const perPlayer = users
      .filter((u) => f.players[u])
      .map((u) => {
        const p = f.players[u];
        return `<tr class="sub-row player-sub">
          <td class="row-label"><span class="dot" style="background:${colorOf(u)}"></span>${escapeHtml(name(u))}</td>
          <td>${p.games}</td><td>${wdlText(p)}</td><td>${scoreBar(p.score)}</td><td>${fmt(p.accuracy, "%")}</td></tr>`;
      }).join("");
    const variations = f.variations.length > 1 || (f.variations[0] && f.variations[0].name !== f.name)
      ? f.variations.map((v) => `<tr class="sub-row">
          <td class="row-label variation">${v.eco ? `<span class="muted">${escapeHtml(v.eco)}</span> ` : ""}${escapeHtml(v.name)}</td>
          <td>${v.games}</td><td>${wdlText(v)}</td><td>${scoreBar(v.score)}</td><td>${fmt(v.accuracy, "%")}</td></tr>`).join("")
      : "";
    return head + perPlayer + variations;
  }).join("");

  document.getElementById("openings").innerHTML = `
    <thead><tr><th>Opening</th><th>Games</th><th>W–D–L</th><th>Score</th><th>Accuracy</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="5" class="muted">No games in this selection.</td></tr>`}</tbody>`;
}

// ---------- streaks & first mistake (tables: game types as rows, players as columns) ----------

function typesIn(perPlayer) {
  const users = selectedPlayers();
  return TYPES.filter((t) => users.some((u) => perPlayer[u]?.[t]));
}

// ★ for the highest value of a row among the selected players (all players on equal top get one).
// valueOf(u) -> the number to compare (the % where there is one), or null.
function starFor(valueOf) {
  const users = selectedPlayers();
  const values = users.map(valueOf).filter((v) => typeof v === "number" && !Number.isNaN(v));
  const top = values.length ? Math.max(...values) : null;
  return (u) => (users.length > 1 && top !== null && top > 0 && valueOf(u) === top
    ? ` <span class="top-star" title="Highest of the selected players">★</span>` : "");
}

function playerTable(id, firstHeader, rows) {
  const users = selectedPlayers();
  document.getElementById(id).innerHTML = `
    <thead><tr><th>${firstHeader}</th>${users.map((u) => `<th style="color:${colorOf(u)}">${escapeHtml(name(u))}</th>`).join("")}</tr></thead>
    <tbody>
      ${rows.length
        ? rows.map(([label, fn, cls = "", valueOf]) => {
            const star = valueOf ? starFor(valueOf) : () => "";
            return `<tr class="${cls}"><td class="row-label">${label}</td>${users.map((u) => `<td>${fn(u)}${star(u)}</td>`).join("")}</tr>`;
          }).join("")
        : `<tr><td colspan="${users.length + 1}" class="muted">No games in this selection.</td></tr>`}
    </tbody>`;
}

function renderStreaks() {
  const s = state.data.streaks_by_type;
  const rows = typesIn(s).map((t) => [
    cap(t), (u) => (s[u]?.[t] ? `<span class="streak-win">${s[u][t]} W</span>` : "–"), "", (u) => s[u]?.[t] ?? null,
  ]);
  playerTable("streaks", "game type", rows);
}

function renderFirstError() {
  const f = state.data.first_error;
  const cell = (b) => (b && b.games
    ? `${fmt(b.pct, "%")} <span class="muted">(${b.first}/${b.games})</span>`
    : "–");
  const rows = [
    ["<b>All games</b>", (u) => cell(f[u].all), "", (u) => f[u].all?.pct ?? null],
    ...TYPES.filter((t) => selectedPlayers().some((u) => f[u].by_type[t]?.games))
      .map((t) => [cap(t), (u) => cell(f[u].by_type[t]), "", (u) => f[u].by_type[t]?.pct ?? null]),
    ["no mistakes by anyone", (u) => `<span class="muted">${f[u].all.clean}</span>`, "sub"],
  ];
  playerTable("first-error", "made it first", rows);
}

// ---------- start ----------

function onPageClick(event) {
  const ratingType = event.target.closest("[data-rating-type]")?.dataset.ratingType;
  if (ratingType) { state.ratingType = ratingType; renderRating(); return; }
  const openingColor = event.target.closest("[data-opening-color]")?.dataset.openingColor;
  if (openingColor) { state.openingColor = openingColor; state.expanded.clear(); renderOpenings(); return; }
  const timeType = event.target.closest("[data-time-type]")?.dataset.timeType;
  if (timeType) { state.timeType = timeType; renderTimeLosses(); return; }
  const timeColor = event.target.closest("[data-time-color]")?.dataset.timeColor;
  if (timeColor) {
    // both can be on (= all games); switching off the last one is not possible
    if (state.timeColors.has(timeColor)) { if (state.timeColors.size > 1) state.timeColors.delete(timeColor); }
    else state.timeColors.add(timeColor);
    renderTimeLosses();
    return;
  }
  const kind = event.target.closest("[data-tactic-kind]")?.dataset.tacticKind;
  if (kind) { state.tacticKind = kind; renderTactics(); return; }
  const family = event.target.closest("[data-family]")?.dataset.family;
  if (family) {
    if (state.expanded.has(family)) state.expanded.delete(family);
    else state.expanded.add(family);
    renderOpenings();
  }
}

async function init() {
  if (window.Chart) {
    window.Chart.defaults.color = "#bbb";
    window.Chart.defaults.borderColor = "#3a3935";
    window.Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  }
  try {
    const [me, players] = await Promise.all([api("/auth/me"), api("/players")]);
    applyProfileColor(me.player_username);
    state.players = players;
  } catch (err) {
    const box = document.getElementById("stats-error");
    box.textContent = `Could not load: ${err.message}`;
    box.hidden = false;
    return;
  }
  loadFilters();
  const known = new Set(state.players.map((p) => p.username));
  state.selected = new Set([...state.selected].filter((u) => known.has(u)));
  if (state.selected.size === 0) state.selected = new Set(known);   // default: everybody

  renderFilters();
  document.querySelector(".stats-filters").addEventListener("click", onFilterClick);
  document.querySelector(".stats-page").addEventListener("click", onPageClick);
  load();
}

init();
