import { Chessground } from "https://esm.sh/chessground@9";
import { Chess } from "https://esm.sh/chess.js@1";
import { applyProfileColor } from "./profile-colors.js";
import { enableTips } from "./tooltip.js";
import { playSound, soundEnabled, soundFor, toggleSound } from "./sounds.js?v=3";

enableTips();
const CATEGORIES = {
  brilliant:  { symbol: "!!", text: "Brilliant",  color: "#1baca6", bubble: "brilliant", dot: true },
  great:      { symbol: "!",  text: "Great",      color: "#5b9bd5", bubble: "great",     dot: true },
  best:       { symbol: "★",  text: "Best",       color: "#81b64c", bubble: "good" },
  excellent:  { symbol: "✓",  text: "Excellent",  color: "#81b64c", bubble: "good" },
  good:       { symbol: "✓",  text: "Good",       color: "#95b776", bubble: "good" },
  book:       { symbol: "",   text: "Book",       color: "#c9a26b", bubble: "good" },
  inaccuracy: { symbol: "?!", text: "Inaccuracy", color: "#e3c53b", bubble: "ok",        dot: true },
  mistake:    { symbol: "?",  text: "Mistake",    color: "#e58f2a", bubble: "orange",    dot: true },
  miss:       { symbol: "✕",  text: "Miss",       color: "#ff7769", bubble: "bad",       dot: true },
  blunder:    { symbol: "??", text: "Blunder",    color: "#e05a4f", bubble: "bad",       dot: true },
};
const TACTIC_LABELS = {
  fork: "Fork", pin: "Pin", skewer: "Skewer", discovered: "Discovered attack",
  double_check: "Double check", greek_gift: "Greek gift", desperado: "Desperado", hanging: "Free piece", mate: "Checkmate", back_rank: "Back-rank mate",
};
const TACTIC_DESCRIPTIONS = {
  fork: "The moved piece attacks 2+ targets: the king, more valuable pieces, or undefended pieces",
  pin: "A piece can't move without exposing a more valuable piece (or the king) behind it",
  skewer: "A king, queen or rook is attacked and has to move, exposing the piece behind it",
  discovered: "Moving a piece opens a line for another piece to attack",
  double_check: "Two pieces give check at once",
  greek_gift: "Bishop sacrifice on h7/h2 with check against the castled king",
  desperado: "A piece that is lost anyway grabs material before it is taken",
  hanging: "Taking a knight, bishop, rook or queen the opponent can't win back",
  mate: "Checkmate",
  back_rank: "Mate on the back rank with the king boxed in by its own pieces",
};
const CATEGORY_ORDER = ["brilliant", "great", "best", "excellent", "good", "book", "inaccuracy", "mistake", "miss", "blunder"];
const ERROR_CATEGORIES = new Set(["inaccuracy", "mistake", "miss", "blunder"]);
const LIST_SYMBOLS = new Set(["brilliant", "great", "inaccuracy", "mistake", "miss", "blunder"]);

const GRAPH_HEIGHT = 110;
const GRAPH_PAD = 4;
const BUBBLE_GOOD = 25;
const BUBBLE_OK = 100;
const BUBBLE_DELAY_MS = 300;   // wait this long on a position before asking the engine (fast ▶ ▶ ▶ asks nothing)

// Every shown position gets a number; requests that belong to it carry the number, so the
// server can skip them once you have moved on (instead of working through a long backlog).
const LIVE_CLIENT = Math.random().toString(36).slice(2);
let livePos = 0;
const liveHeaders = () => ({ "Content-Type": "application/json", "X-Live-Client": LIVE_CLIENT, "X-Live-Pos": String(livePos) });
const BOOK_MAX_PLY = 40;
const PREVIEW_MAX_PLIES = 40;
const BRANCH_MIN_SHARE = 0.2;
const BRANCH_MAX = 3;
const BRANCH_GRACE_PLIES = 4;
const PLAN_MOVES = 3;               // how many of the side-to-move's moves to show
const SPEED_KEY = "chess-review.previewSpeed";
const PLAN_KEY = "chess-review.showPlan";
const EVAL_KEY = "chess-review.liveEval";
const TOP_KEY = "chess-review.showTop";
const HIDE_VARS_KEY = "chess-review.hideVariations";
const TOP_MAX = 3;          // max candidate moves shown - raise to 4 or 5 any time
const DEEP_DEPTH = 18;
const TOP_MARGIN_CP = 50;   // show moves within 0.5 pawns of the best one
const TIME_FMT = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });

const gameId = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop());
const pageParams = new URLSearchParams(location.search);
const originId = pageParams.get("from");          // the game the user started from (if any)
const profile = pageParams.get("player");                       // whose point of view
const profileQuery = profile ? `?player=${encodeURIComponent(profile)}` : "";
applyProfileColor(profile);
const SHORT_DATE_FMT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });

// /study/{id} runs the same board code in "study mode" (chapters instead of a game)
const STUDY_ID = location.pathname.match(/^\/study\/(\d+)/)?.[1] ?? null;
// /playground: the same free board (study rules), not tied to a study until you save it as a chapter
const IS_PLAYGROUND = location.pathname.startsWith("/playground");
const IS_STUDY = STUDY_ID !== null || IS_PLAYGROUND;
// The game is a TREE of nodes. Main line ids: "m0" (start) … "mN". Variation ids: "v1", "v2", …
// node = { id, parent, children[], fen, move{san,from,to,uci}, review, best, evalCp, mainline, ply, comment }
const state = {
  hasSaved: false,
  data: null,
  opening: null,
  nodes: new Map(),
  mainline: [],
  current: "m0",
  nextVarId: 1,
  dirty: false,
  orientation: "white",
  ground: null,
  // arrows on the board (combined in renderShapes)
  baseShapes: [],      // best-move arrow
  planShapes: [],      // engine plan (purple, numbered)
  planMarkers: [],     // [{square, n}]
  ideaShapes: [],      // saved idea drawings (purple)
  hoverShape: null,    // blue arrow while hovering a bubble
  // bubbles
  selected: null,
  bubbleOrigin: null,
  bubbles: [],
  hovered: null,
  bubbleTimer: null,
  evalRequestId: 0,
  evalCache: new Map(),
  moveCats: new Map(),      // "fen|uci|prev" -> category of a move made on the board (studies, variations)
  catSeen: new WeakSet(),   // nodes already queued for a /classify-move request
  catPending: [],           // nodes waiting for it
  catRunning: false,
  bookCache: new Map(),
  // plan + ideas
  showPlan: false,
  liveEval: true,
  showTop: false,
  topMoves: [],            // [{uci, san, cp, mate, best}]
  topCache: new Map(),     // fen -> engine top moves
  topRequestId: 0,
  planCache: new Map(),   // fen → {pv, score}
  ideaCache: new Map(),   // fen → idea | null
  extrasRequestId: 0,
  ideaMode: false,
  ideaFen: null,
  ideaDirty: false,
  // comments
  editing: null,
  expanded: new Set(),
  collapsedLines: new Set(),   // variation lines whose sub-variations are folded away
  foldedSections: new Set(),   // chapter headings (lower case) whose variations are hidden in the list
  hideVariations: (() => { try { return localStorage.getItem("chess-review.hideVariations") === "1"; } catch { return false; } })(),
  // book preview
  preview: null,
  // study mode
  study: null,         // {id, name, can_edit, chapters: [...]}
  chapter: null,       // the open chapter (null = new, unsaved chapter)
  canEdit: true,
  setup: null,         // position editor: {tool, turn} while active
};

const node = (id) => state.nodes.get(id);

// ---------- helpers ----------

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text ?? "";
  return div.innerHTML;
}

function parseUtc(value) {
  if (!value) return null;
  return new Date(/([zZ]|[+-]\d{2}:\d{2})$/.test(value) ? value : value + "Z");
}

function formatEval(cp) {
  if (cp === null || cp === undefined) return "";
  const pawns = cp / 100;
  return (pawns > 0 ? "+" : "") + pawns.toFixed(2);
}

function moveName(ply, san) {
  const number = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${number}. ${san}` : `${number}... ${san}`;
}

function whiteShare(cp) {
  const winChance = 2 / (1 + Math.exp(-0.00368208 * cp)) - 1;
  return (1 + winChance) / 2;
}

function turnOf(fen) {
  return fen.split(" ")[1] === "w" ? "white" : "black";
}

function legalDests(fen) {
  const dests = new Map();
  for (const m of new Chess(fen).moves({ verbose: true })) {
    if (!dests.has(m.from)) dests.set(m.from, []);
    if (!dests.get(m.from).includes(m.to)) dests.get(m.from).push(m.to);
  }
  return dests;
}

function uciOf(m) {
  return m.from + m.to + (m.promotion ?? "");
}

function toMove(m) {
  return { san: m.san, from: m.from, to: m.to, uci: uciOf(m) };
}

function afterFen(fen, san) {
  const c = new Chess(fen);
  c.move(san);
  return c.fen();
}

function mainlineAncestor(id) {
  let n = node(id);
  while (!n.mainline) n = node(n.parent);
  return n;
}

function variationRoot(id) {
  let n = node(id);
  while (!node(n.parent).mainline) n = node(n.parent);
  return n.id;
}

function variationsAfter(id) {
  return node(id).children.filter((c) => !node(c).mainline);
}

function isBookMove(n) {
  return Boolean(state.opening && n.mainline && state.opening.bookSet.has(n.ply));
}

function currentFen() {
  return state.preview ? state.preview.fens[state.preview.index] : node(state.current).fen;
}

function markDirty() {
  state.dirty = true;
  document.getElementById("unsaved").hidden = false;
  document.getElementById("saved-note").hidden = true;
}

// ---------- tree building ----------

function addNode(n) {
  n.children = [];
  n.comment = n.comment ?? "";
  state.nodes.set(n.id, n);
  if (n.parent) node(n.parent).children.push(n.id);
  return n;
}

function bestMoveSquares(fenBefore, bestSan) {
  if (!bestSan) return null;
  try {
    const move = new Chess(fenBefore).move(bestSan);
    return { from: move.from, to: move.to, san: bestSan };
  } catch {
    return null;
  }
}

function buildMainline(pgn, analysis) {
  const game = new Chess();
  game.loadPgn(pgn);
  const history = game.history({ verbose: true });
  const replay = new Chess();
  const classified = state.data.classification?.moves ?? [];

  addNode({
    id: "m0", parent: null, fen: replay.fen(), move: null, review: null, best: null,
    evalCp: analysis[0]?.eval_before ?? 0, mainline: true, ply: 0,
  });
  state.mainline = ["m0"];

  history.forEach((m, i) => {
    const review = analysis[i] ? { ...analysis[i], ...(classified[i] ?? {}) } : null;  // + category, accuracy
    const best = bestMoveSquares(replay.fen(), review?.best_san);
    replay.move(m.san);
    const prev = node(`m${i}`);
    addNode({
      id: `m${i + 1}`, parent: prev.id, fen: replay.fen(), move: toMove(m), review, best,
      evalCp: review?.eval_after ?? prev.evalCp, mainline: true, ply: i + 1,
    });
    state.mainline.push(`m${i + 1}`);
  });
}
function addMove(parentId, from, to, render = true) {
  const parent = node(parentId);

  const candidates = new Chess(parent.fen)
    .moves({ verbose: true })
    .filter((m) => m.from === from && m.to === to);
  if (candidates.length === 0) return null;
  const m = candidates.find((c) => !c.promotion || c.promotion === "q");
  const move = toMove(m);

  const existing = parent.children.find((c) => node(c).move.uci === move.uci);
  if (existing) return existing;

  // in a study the line is yours: a move after the last main-line move extends the main line
  const extendsMain = IS_STUDY && parent.mainline && state.mainline[state.mainline.length - 1] === parentId;
  const cached = state.evalCache.get(`${parent.fen}|${move.uci}`);
  const n = addNode({
    id: extendsMain ? `m${state.mainline.length}` : `v${state.nextVarId++}`,
    parent: parentId,
    fen: afterFen(parent.fen, move.san),
    move,
    review: null,
    best: null,
    evalCp: cached ? cached.cp : null,
    mainline: extendsMain,
    ply: parent.ply + 1,
  });
  if (extendsMain) {
    state.mainline.push(n.id);
    scheduleOpeningRefresh();
  }
  if (n.evalCp === null && state.liveEval) ensureEval(n);
  markDirty();
  if (render) renderMoveList();
  return n.id;
}

function deleteFrom(id) {
  const n = node(id);
  if (!n || n.id === "m0") return;
  if (n.mainline && !IS_STUDY) return;           // a played game can't be changed
  if (n.mainline) {
    state.mainline = state.mainline.slice(0, state.mainline.indexOf(id));
    scheduleOpeningRefresh();
  }
  const parent = node(n.parent);
  parent.children = parent.children.filter((c) => c !== id);
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    stack.push(...node(cur).children);
    state.nodes.delete(cur);
    state.expanded.delete(cur);
    if (state.editing === cur) state.editing = null;
  }
  markDirty();
  renderMoveList();
  goTo(parent.id);
}

async function ensureEval(n) {
  const parent = node(n.parent);
  try {
    const results = await fetchEvals(parent.fen, [n.move.uci]);
    const value = results[n.move.uci];
    if (!value || !state.nodes.has(n.id)) return;
    n.evalCp = value.cp;
    if (state.current === n.id && !state.preview) {
      renderEvalBar(n.evalCp);
      renderVarActions(n);
    }
  } catch (err) {
    console.error("[chess-review] eval of variation move failed", err);
  }
}

// ---------- save / load analysis ----------

function serializeTree() {
  const variations = [];
  const comments = {};
  const visit = (id) => {
    const n = node(id);
    if (n.comment) comments[id] = n.comment;
    if (!n.mainline) variations.push({ id, parent: n.parent, uci: n.move.uci, evalCp: n.evalCp });
    n.children.forEach(visit);
  };
  visit("m0");
  const tree = { version: 1, variations, comments };
  if (IS_STUDY) tree.line = state.mainline.slice(1).map((id) => node(id).move.uci);
  return tree;
}

function applySavedTree(tree) {
  let maxId = 0;
  for (const v of tree.variations ?? []) {
    const parent = node(v.parent);
    if (!parent) continue;
    const m = new Chess(parent.fen).moves({ verbose: true }).find((c) => uciOf(c) === v.uci);
    if (!m) continue;
    addNode({
      id: v.id, parent: v.parent, fen: afterFen(parent.fen, m.san), move: toMove(m),
      review: null, best: null, evalCp: v.evalCp ?? null, mainline: false, ply: parent.ply + 1,
    });
    maxId = Math.max(maxId, Number(v.id.slice(1)) || 0);
  }
  state.nextVarId = maxId + 1;

  for (const [id, text] of Object.entries(tree.comments ?? {})) {
    if (state.nodes.has(id)) node(id).comment = text;
  }
}

function showSavedNote(text, isError = false) {
  const note = document.getElementById("saved-note");
  note.textContent = text;
  note.classList.toggle("error", isError);
  note.hidden = false;
}

async function save() {
  if (state.editing) commitEdit();
  flushIdea();
  if (IS_STUDY) return state.setup ? undefined : saveChapter();
  const button = document.getElementById("save-btn");
  button.disabled = true;
  try {
    const response = await fetch(`/games/${encodeURIComponent(gameId)}/saved-analysis`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tree: serializeTree() }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);

    state.dirty = false;
    state.hasSaved = true;
    document.getElementById("unsaved").hidden = true;
    showSavedNote(`✓ Saved ${TIME_FMT.format(new Date())}`);
  } catch (err) {
    showSavedNote(`Save failed: ${err.message}`, true);
  } finally {
    button.disabled = false;
  }
}

// ---------- comments ----------

function openEditor(id) {
  if (state.editing && state.editing !== id) commitEdit(false);
  state.editing = id;
  renderMoveList();
  const input = document.getElementById("comment-input");
  if (input) {
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

function commitEdit(render = true) {
  const input = document.getElementById("comment-input");
  const n = node(state.editing);
  if (input && n) {
    const text = input.value.trim();
    if (text !== n.comment) {
      n.comment = text;
      markDirty();
    }
  }
  state.editing = null;
  if (render) renderMoveList();
}

function cancelEdit() {
  state.editing = null;
  renderMoveList();
}

function deleteComment() {
  const n = node(state.editing);
  if (n && n.comment) {
    n.comment = "";
    markDirty();
  }
  state.editing = null;
  renderMoveList();
}

function editorRow(id) {
  const n = node(id);
  const name = moveName(n.ply, n.move.san);
  return `
    <tr class="comment-edit-row"><td colspan="3">
      <div class="comment-editor">
        <span class="comment-move">${escapeHtml(name)}</span>
        <textarea id="comment-input" rows="3" placeholder="Comment on ${escapeHtml(name)}…">${escapeHtml(n.comment)}</textarea>
        <div class="comment-actions">
          <button type="button" class="small-btn" data-comment-action="done">Done</button>
          <button type="button" class="small-btn danger" data-comment-action="delete">Delete</button>
          <span class="hint">Ctrl+Enter done · Esc cancel</span>
        </div>
      </div>
    </td></tr>`;
}

function commentBoxRow(id) {
  const n = node(id);
  const expanded = state.expanded.has(id) ? " expanded" : "";
  return `
    <tr class="comment-row"><td colspan="3">
      <div class="comment-box${expanded}" data-comment-toggle="${id}" title="Click to expand / collapse">
        <span class="comment-move">${escapeHtml(moveName(n.ply, n.move.san))}</span>${escapeHtml(n.comment)}
        <button type="button" class="comment-edit" data-comment-edit="${id}" title="Edit comment">✎</button>
      </div>
    </td></tr>`;
}

function mainCommentRows(ids) {
  return ids
    .filter(Boolean)
    .map((id) => (state.editing === id ? editorRow(id) : node(id).comment ? commentBoxRow(id) : ""))
    .join("");
}

// ---------- board shapes (arrows) ----------

// At a position where you already analysed more than one move: an arrow per branch,
// labelled v1 (main continuation, dark yellow), v2, v3 … (light yellow) like the move list.
function branchShapes(n) {
  if (!n || n.children.length < 2) return [];
  return n.children.map((id, i) => {
    const child = node(id);
    // the move's mark (!!, !, ?!, ?, ??) next to the label when it has one
    const cat = child.review?.category ?? child.liveCat;
    return {
      orig: child.move.from,
      dest: child.move.to,
      brush: i === 0 ? "branchMain" : "branchAlt",
      // the !! / ? badge on the arrow was removed - with several branches it got hard to read;
      // the marks stay in the Moves list and on the graph
      customSvg: { center: "label", html: branchLabelSvg(labelForIndex(i), i === 0, null) },
    };
  });
}

// the arrow's label drawn by hand (a 100 x 100 box = one square, centred on the arrow):
// the v1 / v2 circle, plus a small badge with the move's mark (!!, !, ?!, ?, ??) when it has one
function branchLabelSvg(text, isMain, category) {
  const fill = isMain ? "#9a7a06" : "#f2dc7a";
  const ink = isMain ? "#fff" : "#1f1e1b";
  let svg = `
    <circle cx="50" cy="50" r="21" fill="${fill}" stroke="#fff" stroke-width="2.5"/>
    <text x="50" y="57" text-anchor="middle" font-size="20" font-weight="700" font-family="sans-serif" fill="${ink}">${text}</text>`;
  if (category && LIST_SYMBOLS.has(category)) {
    const { symbol, color } = CATEGORIES[category];
    svg += `
    <circle cx="76" cy="27" r="15" fill="${color}" stroke="#fff" stroke-width="2.5"/>
    <text x="76" y="${symbol.length > 1 ? 32 : 33}" text-anchor="middle" font-size="${symbol.length > 1 ? 14 : 18}" font-weight="800" font-family="sans-serif" fill="#fff">${symbol}</text>`;
  }
  return svg;
}

// redraw the branch arrows of the shown position (e.g. when a move's mark arrives later)
function refreshBranchShapes() {
  if (state.preview || state.setup) return;
  state.baseShapes = state.baseShapes
    .filter((s) => s.brush !== "branchMain" && s.brush !== "branchAlt")
    .concat(branchShapes(node(state.current)));
  renderShapes();
}

function renderShapes() {
  if (!state.ground) return;
  const hover = state.hoverShape ? [state.hoverShape] : [];
  state.ground.setAutoShapes([...state.baseShapes, ...state.planShapes, ...state.ideaShapes, ...hover]);
}

function renderPlanMarkers() {
  const bySquare = new Map();
  for (const m of state.planMarkers) {
    if (!bySquare.has(m.square)) bySquare.set(m.square, []);
    bySquare.get(m.square).push(m.n);
  }
  document.getElementById("plan-markers").innerHTML = [...bySquare.entries()]
    .map(([square, ns]) => `
      <div class="bubble-sq" style="${squarePosition(square)}">
        <span class="plan-marker" title="Engine plan: move ${ns.join(" and ")}">${ns.join("·")}</span>
      </div>`)
    .join("");
}

function toIdeaShape(s, brush = "idea") {
  return s.dest ? { orig: s.orig, dest: s.dest, brush } : { orig: s.orig, brush };
}

// ---------- engine plan (A) ----------

async function getPlan(fen) {
  if (state.planCache.has(fen)) return state.planCache.get(fen);
  try {
    const response = await fetch("/plan", {
      method: "POST",
      headers: liveHeaders(),
      body: JSON.stringify({ fen }),
    });
    if (!response.ok) return null;
    const plan = await response.json();
    state.planCache.set(fen, plan);
    return plan;
  } catch {
    return null;
  }
}

// the side to move's moves are pv[0], pv[2], pv[4] (pv[1], pv[3] are the opponent's replies)
function planToShapes(pv) {
  const shapes = [];
  const markers = [];
  for (let i = 0; i < pv.length && markers.length < PLAN_MOVES; i += 2) {
    const uci = pv[i];
    const n = markers.length + 1;
    shapes.push({ orig: uci.slice(0, 2), dest: uci.slice(2, 4), brush: "plan" });
    markers.push({ square: uci.slice(2, 4), n });
  }
  return { shapes, markers };
}

function setPlanButton() {
  document.getElementById("nav-plan").classList.toggle("active", state.showPlan);
}

function togglePlan() {
  state.showPlan = !state.showPlan;
  try { localStorage.setItem(PLAN_KEY, state.showPlan ? "1" : "0"); } catch { /* ignore */ }
  setPlanButton();
  updatePositionExtras(currentFen(), { plan: state.showPlan && !state.preview?.playing });
}

// ---------- live engine on/off ----------

function setEvalButton() {
  document.getElementById("nav-eval").classList.toggle("active", state.liveEval);
}

function toggleLiveEval() {
  state.liveEval = !state.liveEval;
  try { localStorage.setItem(EVAL_KEY, state.liveEval ? "1" : "0"); } catch { /* ignore */ }
  setEvalButton();
  setTopButton();
  if (state.preview) return;
  state.ground.selectSquare(null);
  const n = node(state.current);
  if (state.liveEval && !n.mainline && n.evalCp === null) ensureEval(n);
  if (state.liveEval) classifyMissing();
  renderVarActions(n);
  renderGraph();
  restoreMoveBubbles();
}

// ---------- top engine moves (side to move) ----------

function setTopButton() {
  const btn = document.getElementById("nav-top");
  btn.disabled = false;               // with ⚡ Eval off, pressing Top turns the engine on too
  btn.classList.toggle("active", state.showTop && state.liveEval);
  btn.title = state.liveEval ? "Top engine moves for the side to move (T)" : "Top engine moves (turns ⚡ Eval on) (T)";
}

function toggleTop() {
  if (!state.liveEval) {
    // Top needs the live engine: switch it on and show the top moves in one tap
    state.showTop = true;
    try { localStorage.setItem(TOP_KEY, "1"); } catch { /* ignore */ }
    toggleLiveEval();
    return;
  }
  state.showTop = !state.showTop;
  try { localStorage.setItem(TOP_KEY, state.showTop ? "1" : "0"); } catch { /* ignore */ }
  setTopButton();
  if (!state.preview) restoreMoveBubbles();
}

function clearTopMoves(render = true) {
  state.topRequestId++;
  if (state.topMoves.length === 0) return;
  state.topMoves = [];
  if (render) renderBubbles();
}

async function getTopMoves(fen) {
  if (state.topCache.has(fen)) return state.topCache.get(fen);
  const response = await fetch("/top-moves", {
    method: "POST",
    headers: liveHeaders(),
    body: JSON.stringify({ fen }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const moves = (await response.json()).moves;
  state.topCache.set(fen, moves);
  return moves;
}

// keep moves close to the best one; compared in win % so +12 vs +9 counts as "equal"
function pickCandidates(fen, moves) {
  if (moves.length === 0) return [];
  const sign = turnOf(fen) === "white" ? 1 : -1;
  const win = (m) => whiteShare(m.cp * sign);
  const margin = whiteShare(TOP_MARGIN_CP) - 0.5;
  const best = win(moves[0]);
  return moves
    .filter((m, i) => i === 0 || best - win(m) <= margin)
    .slice(0, TOP_MAX)
    .map((m, i) => ({ ...m, best: i === 0 }));
}

async function showTopMoves(fen) {
  if (!state.showTop || !state.liveEval || state.preview) {
    clearTopMoves();
    return;
  }
  const requestId = ++state.topRequestId;
  let moves;
  try {
    moves = await getTopMoves(fen);
  } catch (err) {
    if (!String(err.message).includes("409")) console.error("[chess-review] top moves failed", err);
    return;
  }
  if (requestId !== state.topRequestId || state.preview || currentFen() !== fen) return;
  state.topMoves = pickCandidates(fen, moves);
  renderBubbles();
}

// outline arrow as a polygon in board units (8 x 8), drawn into the bubbles layer
function squareCenter(square) {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  const white = state.orientation === "white";
  return { x: (white ? file : 7 - file) + 0.5, y: (white ? 7 - rank : rank) + 0.5 };
}

function arrowPolygon(from, to) {
  const a = squareCenter(from);
  const b = squareCenter(to);
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;   // direction
  const nx = -uy, ny = ux;                                 // normal
  const W = 0.09, HW = 0.24, HL = 0.34, START = 0.22, END = 0.12;
  const s = { x: a.x + ux * START, y: a.y + uy * START };
  const tip = { x: b.x - ux * END, y: b.y - uy * END };
  const base = { x: tip.x - ux * HL, y: tip.y - uy * HL };
  const p = (pt, k) => `${(pt.x + nx * k).toFixed(3)},${(pt.y + ny * k).toFixed(3)}`;
  return [p(s, W), p(base, W), p(base, HW), p(tip, 0), p(base, -HW), p(base, -W), p(s, -W)].join(" ");
}

// the played move's bubble from the stored game analysis - no engine call
function storedMoveBubble(n) {
  const cat = n.review.category;
  const marks = cat ? [cat] : (isBookMove(n) ? ["book"] : []);
  return {
    square: n.move.to,
    text: formatForPlayer({ cp: n.review.eval_after, mate: null }),
    cls: `${cat ? CATEGORIES[cat].bubble : "good"} played`,
    marks,
  };
}

// ---------- position ideas (B) ----------

async function getIdea(fen) {
  if (state.ideaCache.has(fen)) return state.ideaCache.get(fen);
  try {
    const response = await fetch(`/ideas?fen=${encodeURIComponent(fen)}`);
    if (!response.ok) return null;
    const idea = (await response.json()).idea;
    state.ideaCache.set(fen, idea);
    return idea;
  } catch {
    return null;
  }
}

// tactic tags of a main-line move from the stored classification
function renderTacticStrip(n) {
  const el = document.getElementById("tactic-strip");
  const played = n?.mainline ? n.review?.tactics ?? [] : [];
  const missed = n?.mainline ? n.review?.missed ?? [] : [];
  if (!played.length && !missed.length) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  const tags = (list, cls) => list.map((t) => `<span class="tactic-tag ${cls}" data-tip="${escapeHtml(TACTIC_DESCRIPTIONS[t] ?? "")}">${TACTIC_LABELS[t] ?? t}</span>`).join("");
  el.hidden = false;
  el.innerHTML = played.length
    ? `<span class="tactic-head">⚔ ${escapeHtml(n.move.san)}</span>${tags(played, "played")}`
    : `<span class="tactic-head">Missed${n.best ? ` <b>${escapeHtml(n.best.san)}</b>` : ""}</span>${tags(missed, "missed")}`;
}

function renderIdeaStrip(idea) {
  const el = document.getElementById("idea-strip");
  if (!idea || !idea.text || state.ideaMode) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  el.hidden = false;
  el.innerHTML = `
    <span>💡</span>
    <span class="idea-text">${escapeHtml(idea.text)}</span>
    <button type="button" class="small-btn" data-idea="edit" title="Edit this idea">✏</button>`;
}

function setIdeaStatus(text) {
  document.getElementById("idea-status").textContent = text;
}

async function loadIdeaIntoEditor(fen) {
  state.ideaFen = fen;
  state.ideaDirty = false;
  state.ground.setShapes([]);
  const idea = await getIdea(fen);
  if (!state.ideaMode || state.ideaFen !== fen) return;
  document.getElementById("idea-text").value = idea?.text ?? "";
  // saved drawings become editable user shapes (brush "green" is drawn purple, see config)
  state.ground.setShapes((idea?.shapes ?? []).map((s) => toIdeaShape(s, "green")));
  state.ideaDirty = false;
  setIdeaStatus(idea ? "Editing the saved idea" : "No idea for this position yet");
}

async function saveIdea(fen = state.ideaFen) {
  if (!fen) return;
  const text = document.getElementById("idea-text").value;
  const shapes = state.ground.state.drawable.shapes.map((s) => ({ orig: s.orig, dest: s.dest ?? null }));
  try {
    const response = await fetch("/ideas", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ fen, text, shapes }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const idea = (await response.json()).idea;
    state.ideaCache.set(fen, idea);
    if (state.ideaFen === fen) {
      state.ideaDirty = false;
      setIdeaStatus(idea ? `✓ Saved ${TIME_FMT.format(new Date())}` : "Idea deleted");
    }
  } catch (err) {
    setIdeaStatus(`Save failed: ${err.message}`);
  }
}

// auto-save when leaving a position (or the editor) with unsaved edits
function flushIdea() {
  if (state.ideaMode && state.ideaDirty && state.ideaFen) saveIdea(state.ideaFen);
}

async function deleteIdea() {
  document.getElementById("idea-text").value = "";
  state.ground.setShapes([]);
  await saveIdea();
}

function setIdeaMode(on) {
  if (on === state.ideaMode) return;
  if (!on) flushIdea();
  state.ideaMode = on;
  document.getElementById("idea-editor").hidden = !on;
  document.getElementById("nav-idea").classList.toggle("active", on);
  if (on) {
    renderIdeaStrip(null);
    state.ideaShapes = [];
    renderShapes();
    loadIdeaIntoEditor(currentFen());
    document.getElementById("idea-text").focus();
  } else {
    state.ground.setShapes([]);
    state.ideaFen = null;
    updatePositionExtras(currentFen(), { plan: state.showPlan && !state.preview?.playing });
  }
}

// ---------- plan + idea for the shown position ----------

async function updatePositionExtras(fen, { plan = state.showPlan } = {}) {
  const requestId = ++state.extrasRequestId;
  state.planShapes = [];
  state.planMarkers = [];
  state.ideaShapes = [];
  renderShapes();
  renderPlanMarkers();
  renderIdeaStrip(null);
  if (state.ideaMode) loadIdeaIntoEditor(fen);

  const [planData, idea] = await Promise.all([plan ? getPlan(fen) : Promise.resolve(null), getIdea(fen)]);
  if (requestId !== state.extrasRequestId) return; // position changed meanwhile

  if (planData?.pv?.length) {
    const { shapes, markers } = planToShapes(planData.pv);
    state.planShapes = shapes;
    state.planMarkers = markers;
  }
  if (idea && !state.ideaMode) state.ideaShapes = (idea.shapes ?? []).map((s) => toIdeaShape(s));
  renderShapes();
  renderPlanMarkers();
  renderIdeaStrip(idea);
}

function clearPositionExtras() {
  state.extrasRequestId++;
  state.planShapes = [];
  state.planMarkers = [];
  state.ideaShapes = [];
  state.hoverShape = null;
  renderShapes();
  renderPlanMarkers();
  renderIdeaStrip(null);
}

// ---------- opening book data ----------

async function getBookMoves(fen) {
  const cached = state.bookCache.get(fen);
  if (cached) return cached;
  try {
    const response = await fetch(`/openings/explore?fen=${encodeURIComponent(fen)}`);
    if (!response.ok) return [];
    const moves = (await response.json()).moves;
    state.bookCache.set(fen, moves);
    return moves;
  } catch {
    return [];
  }
}

async function getBookUcis(fen, ply) {
  if (!state.opening || ply > BOOK_MAX_PLY) return new Set();
  return new Set((await getBookMoves(fen)).map((m) => m.uci));
}

async function loadOpening() {
  try {
    const response = IS_STUDY
      ? await fetch("/api/openings/match", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            start_fen: node("m0").fen,
            moves: state.mainline.slice(1).map((id) => node(id).move.uci),
          }),
        })
      : await fetch(`/games/${encodeURIComponent(gameId)}/opening`);
    if (!response.ok) {
      if (IS_STUDY) {
        state.opening = null;
        renderOpening();
      }
      return;
    }
    state.opening = await response.json();
    state.opening.bookSet = new Set(state.opening.book_plies);
  } catch {
    return;
  }
  renderOpening();
  renderMoveList();
}

function renderOpening() {
  const o = state.opening;
  const panel = document.getElementById("opening-panel");
  if (!o && !IS_STUDY) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;

  if (IS_STUDY) {
    // book lines start from the normal starting position only
    document.getElementById("preview-start").hidden = Boolean(state.preview) || !isStandardStart();
    const empty = state.mainline.length <= 1;
    if (empty || !o || !o.name) {
      document.getElementById("opening-eco").textContent = "";
      document.getElementById("opening-name").textContent =
        empty ? (isStandardStart() ? "Starting position" : "Custom position") : "No opening match";
      document.getElementById("opening-status").textContent = empty
        ? "Play moves on the board – the opening is detected automatically."
        : "This line is not in the opening book.";
      return;
    }
  }

  document.getElementById("opening-eco").textContent = o.eco ?? "";
  document.getElementById("opening-name").textContent = o.name ?? state.data?.opening_name ?? "Unknown opening";

  let html;
  if (o.book_ply === 0) {
    html = "Out of book from the first move";
  } else {
    const last = node(state.mainline[o.book_ply]);
    html = `In book until <b>${escapeHtml(moveName(o.book_ply, last.move.san))}</b>`;
    if (o.book_plies.length < o.book_ply) html += ' <span class="muted">(by transposition)</span>';
  }
  if (o.left_book) {
    html += ` · left theory at <b>${escapeHtml(moveName(o.left_book.ply, o.left_book.played))}</b>`;
  }
  document.getElementById("opening-status").innerHTML = html;
}

// ---------- book preview (autoplay) ----------

function previewSpeed() {
  return Number(document.getElementById("preview-speed").value) || 1000;
}

function significantBranches(options) {
  const top = options[0]?.lines ?? 0;
  return options
    .filter((o, i) => i === 0 || o.lines >= Math.max(2, top * BRANCH_MIN_SHARE))
    .slice(0, BRANCH_MAX);
}

function startPreview() {
  if (IS_STUDY && !isStandardStart()) return;
  stopPreview(false);
  const o = state.opening ?? {};
  const openingLine = o.opening_line ?? [];
  const bookPath = o.book_path ?? [];
  const prefix = openingLine.length > bookPath.length ? openingLine : bookPath;

  const chess = new Chess();
  const p = {
    moves: [],
    fens: [chess.fen()],
    index: 0,
    prefixLen: 0,
    noBranchUntil: 0,
    playing: true,
    timer: null,
    branches: null,
    ended: null,
  };
  for (const san of prefix) {
    try {
      const m = chess.move(san);
      p.moves.push({ san: m.san, from: m.from, to: m.to });
      p.fens.push(chess.fen());
    } catch {
      break;
    }
  }
  p.prefixLen = p.moves.length;
  p.noBranchUntil = p.prefixLen + BRANCH_GRACE_PLIES;
  state.preview = p;

  clearTimeout(state.bubbleTimer);
  state.evalRequestId++;
  state.selected = null;
  clearTopMoves(false);
  state.bubbles = [];
  renderBubbles();
  state.ground.selectSquare(null);

  document.getElementById("preview-start").hidden = true;
  document.getElementById("preview-controls").hidden = false;
  document.getElementById("preview-moves").hidden = false;

  showPreviewPosition();
  schedulePreview();
}

function stopPreview(restore = true) {
  const p = state.preview;
  if (!p) return;
  clearTimeout(p.timer);
  flushIdea();
  state.preview = null;

  document.getElementById("preview-start").hidden = false;
  document.getElementById("preview-controls").hidden = true;
  document.getElementById("preview-moves").hidden = true;
  document.getElementById("preview-moves").innerHTML = "";
  document.getElementById("preview-branches").innerHTML = "";
  document.getElementById("preview-phase").textContent = "";

  if (restore) goTo(state.current);
}

function schedulePreview() {
  const p = state.preview;
  if (!p) return;
  clearTimeout(p.timer);
  if (p.playing) p.timer = setTimeout(previewStep, previewSpeed());
  renderPreviewPanel();
}

function appendPreviewMove(san) {
  const p = state.preview;
  const chess = new Chess(p.fens[p.fens.length - 1]);
  const m = chess.move(san);
  p.moves.push({ san: m.san, from: m.from, to: m.to });
  p.fens.push(chess.fen());
}

// called whenever the preview stops moving: now it's worth asking the engine for a plan
function previewPaused() {
  const p = state.preview;
  if (p) updatePositionExtras(p.fens[p.index], { plan: state.showPlan });
}

async function previewStep() {
  const p = state.preview;
  if (!p || !p.playing) return;

  if (p.index < p.moves.length) {
    p.index++;
    showPreviewPosition();
    schedulePreview();
    return;
  }

  if (p.moves.length >= PREVIEW_MAX_PLIES) {
    endPreview("Preview limit reached.");
    return;
  }

  const options = await getBookMoves(p.fens[p.index]);
  if (state.preview !== p || !p.playing) return;
  if (options.length === 0) {
    endPreview("End of book theory for this line.");
    return;
  }

  const branches = significantBranches(options);
  if (p.index >= p.noBranchUntil && branches.length > 1) {
    p.playing = false;
    p.branches = branches;
    renderPreviewPanel();
    previewPaused();
    return;
  }

  appendPreviewMove(options[0].san);
  p.index++;
  showPreviewPosition();
  schedulePreview();
}

function endPreview(message) {
  const p = state.preview;
  p.playing = false;
  p.ended = message;
  renderPreviewPanel();
  previewPaused();
}

function chooseBranch(san) {
  const p = state.preview;
  p.moves.length = p.index;
  p.fens.length = p.index + 1;
  p.branches = null;
  p.ended = null;
  appendPreviewMove(san);
  p.index++;
  p.noBranchUntil = p.index + BRANCH_GRACE_PLIES;
  p.playing = true;
  showPreviewPosition();
  schedulePreview();
}

function togglePreview() {
  const p = state.preview;
  if (!p) return;
  if (p.branches) {
    chooseBranch(p.branches[0].san);
    return;
  }
  if (p.ended && p.index >= p.moves.length) return;
  p.playing = !p.playing;
  schedulePreview();
  if (!p.playing) previewPaused();
}

function previewGoto(index) {
  const p = state.preview;
  if (!p) return;
  p.playing = false;
  p.branches = null;
  p.ended = null;
  p.index = Math.max(0, Math.min(index, p.moves.length));
  showPreviewPosition();
  schedulePreview();
}

function keepPreview() {
  const p = state.preview;
  if (!p || p.moves.length === 0) return;
  let cur = "m0";
  let shownId = "m0";
  p.moves.forEach((m, i) => {
    const id = addMove(cur, m.from, m.to, false);
    if (!id) return;
    cur = id;
    if (i + 1 === p.index) shownId = id;
  });
  stopPreview(false);
  renderMoveList();
  goTo(p.index === 0 ? "m0" : shownId);
}

function showPreviewPosition() {
  const p = state.preview;
  const fen = p.fens[p.index];
  const last = p.moves[p.index - 1];
  flushIdea();
  state.ground.set({
    fen,
    turnColor: turnOf(fen),
    lastMove: last ? [last.from, last.to] : undefined,
    check: Boolean(last && /[+#]/.test(last.san)),
    movable: { color: undefined, dests: new Map() },
  });
  state.baseShapes = [];
  state.hoverShape = null;
  if (!state.ideaMode) state.ground.setShapes([]);
  // while playing: ideas only (cheap); the engine plan is fetched when the preview pauses
  updatePositionExtras(fen, { plan: state.showPlan && !p.playing });
  renderPreviewPanel();
}

function renderPreviewPanel() {
  const p = state.preview;
  if (!p) return;

  document.getElementById("preview-phase").textContent =
    p.index <= p.prefixLen ? "· playing the opening line" : "· theory beyond it";
  document.getElementById("preview-toggle").textContent = p.playing ? "⏸ Pause" : "▶ Play";

  document.getElementById("preview-moves").innerHTML = p.moves
    .map((m, i) => {
      const ply = i + 1;
      const prefix = ply % 2 === 1 ? `${Math.ceil(ply / 2)}. ` : i === 0 ? `${Math.ceil(ply / 2)}... ` : "";
      const cls = `${i < p.prefixLen ? " to-opening" : ""}${ply === p.index ? " current" : ""}`;
      return `<span class="pv-move${cls}" data-pv-index="${ply}">${prefix}${escapeHtml(m.san)}</span>`;
    })
    .join(" ");
  scrollWithin(document.getElementById("preview-moves"), document.querySelector(".pv-move.current"));  const branchesEl = document.getElementById("preview-branches");
  if (p.branches) {
    branchesEl.innerHTML =
      `<div class="pv-branch-title">Branch point – choose a continuation:</div>` +
      p.branches
        .map((b, i) => `
          <button type="button" class="pv-branch" data-pv-branch="${escapeHtml(b.san)}"
                  title="${escapeHtml(b.eco ? b.eco + " · " : "")}${escapeHtml(b.name ?? "")}">
            <span class="pv-san">${i + 1}: ${escapeHtml(moveName(p.index + 1, b.san))}</span>
            <span class="pv-name">${escapeHtml(b.name ?? "")}</span>
            <span class="pv-lines">${b.lines}</span>
          </button>`)
        .join("");
  } else if (p.ended) {
    branchesEl.innerHTML = `<div class="pv-end">${escapeHtml(p.ended)}</div>`;
  } else {
    branchesEl.innerHTML = "";
  }
}

// ---------- static parts ----------

function renderTitle() {
  if (IS_PLAYGROUND) {
    const o = state.opening;
    document.getElementById("game-title").textContent = o?.name ? `${o.eco ?? ""} ${o.name}`.trim() : "";
    document.title = "Playground – Chess Turtles";
    return;
  }
  if (IS_STUDY) {
    const title = [state.study?.name, state.chapter ? (state.chapter.title ?? state.chapter.name) : "New chapter (not saved)"].filter(Boolean).join(" · ");
    document.getElementById("game-title").textContent = title;
    document.title = `${title} – Study`;
    return;
  }
  const d = state.data;
  const parts = [d.result, d.time_class, d.opening_name].filter(Boolean);
  document.getElementById("game-title").textContent = parts.join(" · ");
  document.title = `${d.white_username} vs ${d.black_username} – Chess Turtles`;
}

function playerBar(color) {
  if (IS_STUDY) {
    return `<span class="piece-dot ${color}"></span><span class="name">${color === "white" ? "White" : "Black"}</span>`;
  }
  const d = state.data;
  const name = color === "white" ? d.white_username : d.black_username;
  const rating = color === "white" ? d.white_rating : d.black_rating;
  const you = color === d.player_color ? '<span class="you">you</span>' : "";
  return `
    <span class="piece-dot ${color}"></span>
    <span class="name">${escapeHtml(name)}</span>
    <span class="rating">(${rating ?? "?"})</span>
    ${you}`;
}

function renderPlayers() {
  const bottom = state.orientation;
  const top = bottom === "white" ? "black" : "white";
  document.getElementById("top-player").innerHTML = playerBar(top);
  document.getElementById("bottom-player").innerHTML = playerBar(bottom);
}

function sideStats(color) {
  const moves = state.data.analysis.filter((m) => m.color === color);
  const count = (label) => moves.filter((m) => m.label === label).length;
  const avg = moves.length ? Math.round(moves.reduce((sum, m) => sum + m.loss, 0) / moves.length) : 0;
  return { inaccuracy: count("inaccuracy"), mistake: count("mistake"), blunder: count("blunder"), avg };
}

const cap = (t) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : "");

// ---------- Played tactics (Game Review, left column) ----------

function renderTacticsPanel() {
  const panel = document.getElementById("tactics-panel");
  if (!panel || IS_STUDY) return;
  const c = state.data.classification;
  const per = c?.counts?.tactics;
  const moves = c?.moves ?? [];
  const me = state.data.player_color ?? "white";
  const sum = (color, kind) => Object.values(per?.[color]?.[kind] ?? {}).reduce((a, b) => a + b, 0);

  // the tactic moves of the game, in order
  const rows = [];
  moves.forEach((m, i) => {
    const n = node(`m${i + 1}`);
    if (!n) return;
    const color = n.ply % 2 === 1 ? "white" : "black";
    // the side that just made a mistake / miss / blunder "fell for" this tactic (same rule as the counts)
    const prevCat = i > 0 ? moves[i - 1]?.category : null;
    const fellFor = ["mistake", "miss", "blunder"].includes(prevCat) ? (color === "white" ? "black" : "white") : null;
    for (const t of m.tactics ?? []) rows.push({ id: n.id, ply: n.ply, san: n.move.san, color, kind: "played", motif: t, fellFor });
    for (const t of m.missed ?? []) rows.push({ id: n.id, ply: n.ply, san: n.move.san, color, kind: "missed", motif: t, best: n.best?.san });
  });
  if (!rows.length && !per) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  const name = (color) => escapeHtml((color === "white" ? state.data.white_username : state.data.black_username) ?? cap(color));
  const head = (color) => `<th class="${color === me ? "me-col" : ""}" title="${name(color)}"><span class="piece-dot ${color}"></span></th>`;
  const line = (label, kind, cls, hint) => `
    <tr title="${hint}"><td class="tac-kind ${cls}">${label}</td>
      ${["white", "black"].map((color) => `<td class="${color === me ? "me-col" : ""}">${sum(color, kind)}</td>`).join("")}</tr>`;

  document.getElementById("tactics-summary").innerHTML = `
    <table class="cat-table tac-table">
      <tr><th></th>${head("white")}${head("black")}</tr>
      ${line("⚔ Played", "played", "played", "Tactics carried out with a good move")}
      ${line("✕ Missed", "missed", "missed", "The engine's best move was a tactic, a worse move was played instead")}
      ${line("⚠ Fell for", "fallen", "fallen", "The opponent's tactic came right after this side's mistake")}
    </table>
    <div class="tac-list">
      ${rows.length
        ? rows.map((r) => `
          <button type="button" class="tac-row ${r.kind}" data-node="${r.id}" title="Go to this move">
            <span class="tac-icon">${r.kind === "played" ? "⚔" : "✕"}</span>
            <span class="tac-move">${escapeHtml(moveName(r.ply, r.san))}</span>
            <span class="tac-motif" data-tip="${escapeHtml(TACTIC_DESCRIPTIONS[r.motif] ?? "")}${r.kind === "missed" && r.best ? ` – better was ${escapeHtml(r.best)}` : ""}">${escapeHtml(TACTIC_LABELS[r.motif] ?? r.motif)}${r.kind === "missed" && r.best ? ` <span class="muted">(${escapeHtml(r.best)})</span>` : ""}</span>
            ${r.fellFor ? `<span class="tac-fell" title="${name(r.fellFor)} fell for it (after their mistake on the move before)">⚠</span>` : ""}
            <span class="piece-dot ${r.color}" title="${name(r.color)}"></span>
          </button>`).join("")
        : `<p class="muted tac-empty">No tactics in this game.</p>`}
    </div>
    ${rows.length ? `<div class="tac-legend muted">⚔ played · <span class="tac-x">✕</span> missed · <span class="tac-w">⚠</span> the other side fell for it · dot = who played the move</div>` : ""}`;
}

function renderSummary() {
  if (IS_STUDY) return;
  const c = state.data.classification;
  const me = state.data.player_color ?? "white";
  // always White on the left, Black on the right; "you" are marked with the accent border
  const sides = ["white", "black"].map((color) => ({
    color,
    name: (color === "white" ? state.data.white_username : state.data.black_username) ?? cap(color),
    me: color === me,
  }));

  const acc = (color) => {
    const v = c?.accuracy?.[color];
    return v === null || v === undefined ? "–" : v.toFixed(1);
  };
  const count = (color, cat) => c?.counts?.[color]?.[cat] ?? 0;

  const rows = CATEGORY_ORDER.map((cat) => {
    const total = count("white", cat) + count("black", cat);
    return `
      <tr class="${total === 0 ? "zero" : ""}">
        <td><span class="cat-icon ${cat}">${CATEGORIES[cat].symbol}</span>${CATEGORIES[cat].text}</td>
        ${sides.map((s) => `<td class="${s.me ? "me-col" : ""}">${count(s.color, cat)}</td>`).join("")}
      </tr>`;
  }).join("");

  document.getElementById("summary").innerHTML = `
    <div class="acc-row">
      ${sides.map((s) => `
      <div class="acc-box ${s.color}${s.me ? " me" : ""}" title="${escapeHtml(s.name)} (${s.color}${s.me ? ", you" : ""})">
        <div class="acc-num">${acc(s.color)}</div>
        <div class="acc-label"><span class="piece-dot ${s.color}"></span>${escapeHtml(s.name)}</div>
      </div>`).join("")}
    </div>
    <table class="cat-table">
      <tr>
        <th></th>
        ${sides.map((s) => `<th title="${escapeHtml(s.name)}"><span class="piece-dot ${s.color}"></span></th>`).join("")}
      </tr>
      ${rows}
    </table>
    <div class="summary-depth">
      Engine depth ${state.data.analysis_depth ?? "?"}
      ${(state.data.analysis_depth ?? 0) < DEEP_DEPTH && !BUSY_STATUSES.has(state.data.status)
        ? `<button type="button" class="small-btn deep-btn" id="deep-btn">Run deep analysis (d${DEEP_DEPTH})</button>`
        : ""}
    </div>`;}
// ---------- move list ----------
// ---------- better games in the same opening ----------

function outcomeOf(result, color) {
  if (!result || !color) return null;
  if (result === "1/2-1/2") return { label: "D", cls: "draw" };
  const whiteWon = result === "1-0";
  return (color === "white") === whiteWon ? { label: "W", cls: "win" } : { label: "L", cls: "loss" };
}

// ---------- Previous game / Next game (top bar, Game Review only) ----------

// the games list filtered on the Games page (if this game is in it): prev / next follow the filter
function filteredNeighbors() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem("chess-review.reviewList") ?? "null"); } catch { return null; }
  if (!saved || !saved.filtered || (saved.profile ?? "") !== (profile ?? "").toLowerCase()) return null;
  const i = saved.games.findIndex((g) => g.id === gameId);
  if (i < 0) return null;
  return { prev: saved.games[i - 1] ?? null, next: saved.games[i + 1] ?? null, label: saved.label, index: i, total: saved.games.length };
}

async function loadGameNav() {
  const nav = document.getElementById("game-nav");
  if (!nav || IS_STUDY) return;
  let data = filteredNeighbors();
  if (!data) {
    try {
      const response = await fetch(`/games/${encodeURIComponent(gameId)}/neighbors${profileQuery}`);
      if (!response.ok) return;
      data = await response.json();
    } catch {
      return;
    }
  }
  const link = (g, label, cls) => {
    if (!g) return `<span class="btn secondary game-nav-btn disabled" title="No ${cls === "prev" ? "earlier" : "later"} analysed game">${label}</span>`;
    const end = parseUtc(g.end_time);
    const when = end ? `${SHORT_DATE_FMT.format(end)} ${TIME_FMT.format(end)}` : "";
    const tip = [g.opponent ? `vs ${g.opponent}` : "", g.result, g.time_class, when, g.opening_name].filter(Boolean).join(" · ");
    return `<a class="btn secondary game-nav-btn ${cls}" href="/review/${encodeURIComponent(g.id)}${profileQuery}" title="${escapeHtml(tip)}">${label}</a>`;
  };
  const filter = data.label !== undefined
    ? `<span class="game-nav-filter" title="Previous / Next follow the filter you set on the Games page">⚑ ${escapeHtml(data.label || "filtered")} · ${data.index + 1}/${data.total}</span>`
    : "";
  nav.innerHTML = link(data.prev, "◀ Previous game", "prev") + filter + link(data.next, "Next game ▶", "next");
}

async function loadBetterGames() {
  if (IS_STUDY) return;
  const list = document.getElementById("better-games");
  const hint = document.getElementById("better-hint");
  let data;
  try {
    const response = await fetch(`/games/${encodeURIComponent(gameId)}/better-games${profileQuery}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    data = await response.json();
  } catch {
    list.innerHTML = '<div class="better-empty">Could not load.</div>';
    return;
  }

  const current = data.current_accuracy;
  hint.textContent = `same ${data.eco ?? "opening"} & color${current !== null ? `, above ${current.toFixed(1)}%` : ""}`;

  if (data.games.length === 0) {
    list.innerHTML = '<div class="better-empty">No better game in this opening yet – this is your best one!</div>';
    return;
  }

  const origin = originId ?? gameId;   // keep pointing at the game the user started from
  list.innerHTML = data.games
    .map((g) => {
      const o = outcomeOf(g.result, g.player_color);
      const end = parseUtc(g.end_time);
      return `
        <a class="better-game" href="/review/${encodeURIComponent(g.id)}?from=${encodeURIComponent(origin)}${profile ? `&player=${encodeURIComponent(profile)}` : ""}"
           title="${escapeHtml(g.opening_name ?? "")}">
          <span class="bg-acc">${g.accuracy.toFixed(1)}%</span>
          <span class="bg-info">
            <span class="bg-opp">vs ${escapeHtml(g.opponent ?? "?")} <span class="muted">(${g.opponent_rating ?? "?"})</span></span>
            <span class="bg-meta">
              ${o ? `<span class="badge ${o.cls}">${o.label}</span>` : ""}
              ${escapeHtml(g.time_class ?? "")}${end ? ` · ${SHORT_DATE_FMT.format(end)}` : ""}
            </span>
          </span>
        </a>`;
    })
    .join("");
}

function setupReturnLink() {
  if (IS_STUDY) return;
  const back = document.querySelector('a[href="/"]');
  if (back && profile) back.href = `/p/${encodeURIComponent(profile)}`;

  const link = document.getElementById("return-link");
  if (originId && originId !== gameId) {
    link.href = `/review/${encodeURIComponent(originId)}${profileQuery}`;
    link.hidden = false;
  }
}

function symbolHtml(n) {
  const cat = n.review?.category ?? n.liveCat;
  return cat && LIST_SYMBOLS.has(cat) ? `<span class="sym ${cat}">${CATEGORIES[cat].symbol}</span>` : "";
}

function addCommentButton(id) {
  return `<button type="button" class="add-comment" data-comment-edit="${id}" title="Add / edit comment">+</button>`;
}

// tiny ⚔ next to a game move that played (green) or missed (red) a tactic
function tacticMarkHtml(n) {
  const played = n.review?.tactics ?? [];
  const missed = n.review?.missed ?? [];
  if (played.length) {
    return `<span class="tac-mark played" title="Tactic: ${escapeHtml(played.map((t) => TACTIC_LABELS[t] ?? t).join(", "))}">⚔</span>`;
  }
  if (missed.length) {
    return `<span class="tac-mark missed" title="Missed: ${escapeHtml(missed.map((t) => TACTIC_LABELS[t] ?? t).join(", "))}">⚔</span>`;
  }
  return "";
}

function mainCell(id) {
  const n = node(id);
  const cls = isBookMove(n) ? "move book" : "move";
  const title = isBookMove(n) ? ' title="Book move"' : "";
  return `<td class="${cls}" data-node="${id}"${title}>${escapeHtml(n.move.san)}${symbolHtml(n)}${tacticMarkHtml(n)}${addCommentButton(id)}</td>`;
}

function moveSpan(n, forceNumber) {
  const number = Math.ceil(n.ply / 2);
  const isWhiteMove = n.ply % 2 === 1;
  const prefix = isWhiteMove ? `${number}. ` : forceNumber ? `${number}... ` : "";
  const comment = n.comment
    ? ` <span class="var-comment" data-comment-edit="${n.id}" title="Click to edit">{${escapeHtml(n.comment)}}</span>`
    : "";
  return `<span class="var-move" data-node="${n.id}">${prefix}${escapeHtml(n.move.san)}${symbolHtml(n)}${addCommentButton(n.id)}</span>${comment}`;
}

// "v1" = the main continuation at a branch point, "v2", "v3" … = the other variations
// (same labels as the board arrows; "v" isn't a file, so a label can't be mistaken for a square)
function labelForIndex(i) {
  return `v${i + 1}`;
}

function branchLabel(id) {
  const n = node(id);
  return labelForIndex(node(n.parent).children.indexOf(id));
}

// A variation is a smaller box inside the move list, with the same rows as the main line:
// one row per move number, White left, Black right. A variation inside a variation is a box
// inside that box, right after the row it branches from. The label (v2, v3 …) is on its first move.
function varCell(id, isStart, toggleHtml = "") {
  if (!id) return "<td></td>";
  const n = node(id);
  const lbl = branchLabel(id);
  const label = isStart
    ? `<span class="var-label${lbl === "v1" ? " main" : ""}" title="Variation ${lbl} – the same label as the arrow on the board">${lbl}</span>`
      + (canDeleteMoves() ? `<button type="button" class="var-delete" data-var-delete="${id}" title="Delete variation ${lbl}">✕</button>` : "")
    : "";
  return `<td class="move vmove" data-node="${id}">${toggleHtml}${label}${escapeHtml(n.move.san)}${symbolHtml(n)}${addCommentButton(id)}</td>`;
}

// variations can be deleted in your own studies, the playground and Game Review (not in a friend's study)
function canDeleteMoves() {
  return IS_STUDY ? Boolean(state.canEdit) : true;
}

function countMoves(id) {
  let count = 0;
  const stack = [id];
  while (stack.length) {
    const cur = stack.pop();
    count += 1;
    stack.push(...node(cur).children);
  }
  return count;
}

function confirmDeleteVariation(id) {
  const n = node(id);
  const moves = countMoves(id);
  const text = `Delete variation ${branchLabel(id)} (${moveName(n.ply, n.move.san)}${moves > 1 ? ` and ${moves - 1} more move${moves > 2 ? "s" : ""}` : ""})?`;
  if (confirm(text)) deleteFrom(id);
}

function varBox(startId, depth) {
  const line = [];
  for (let cur = startId; cur; cur = node(cur).children[0]) line.push(cur);
  // branches that start inside this line (the line's own siblings are shown by the caller)
  const subsOf = (id) => (id === startId ? [] : node(node(id).parent).children.filter((c) => c !== id));
  const subCount = line.reduce((n, id) => n + subsOf(id).length, 0);
  const collapsed = state.collapsedLines.has(startId);
  const toggle = subCount
    ? `<button type="button" class="var-toggle" data-var-toggle="${startId}" title="${collapsed ? "Show" : "Hide"} the ${subCount} variation${subCount === 1 ? "" : "s"} inside this one">${collapsed ? "▸" : "▾"}</button>`
    : "";

  const rows = [];
  let i = 0;
  while (i < line.length) {
    const first = node(line[i]);
    const number = Math.ceil(first.ply / 2);
    const whiteId = first.ply % 2 === 1 ? line[i] : null;
    const blackId = whiteId ? (line[i + 1] ?? null) : line[i];
    const ids = [whiteId, blackId].filter(Boolean);
    const hidden = ids[0] === startId && collapsed && subCount ? ` <span class="var-hidden">+${subCount}</span>` : "";
    rows.push(`
      <tr>
        <td class="num">${number}.</td>
        ${whiteId ? varCell(whiteId, whiteId === startId, whiteId === startId ? toggle : "") : '<td class="move empty">…</td>'}
        ${blackId ? varCell(blackId, blackId === startId, blackId === startId ? toggle : "").replace(/<\/td>$/, `${hidden}</td>`) : "<td></td>"}
      </tr>`);
    rows.push(mainCommentRows(ids));
    if (!collapsed) {
      const subs = ids.flatMap(subsOf);
      if (subs.length) rows.push(`<tr class="vsub"><td colspan="3">${subs.map((id) => varBox(id, depth + 1)).join("")}</td></tr>`);
    }
    i += ids.length;
  }
  return `<div class="vbox d${Math.min(depth, 3)}"><table class="vtable">${rows.join("")}</table></div>`;
}

function variationRows(mainId) {
  if (state.hideVariations) return "";
  const boxes = variationsAfter(mainId).map((v) => varBox(v, 0)).join("");
  return boxes ? `<tr class="var-row"><td colspan="3">${boxes}</td></tr>` : "";
}

// "Hide variations" button in the Moves panel title: only the main line stays
function renderVariationsButton() {
  const title = document.querySelector(".moves-panel .panel-title");
  if (!title) return;
  let button = document.getElementById("vars-btn");
  if (!button) {
    title.insertAdjacentHTML("beforeend", '<button type="button" id="vars-btn" class="vars-btn"></button>');
    button = document.getElementById("vars-btn");
    button.addEventListener("click", () => {
      state.hideVariations = !state.hideVariations;
      try { localStorage.setItem(HIDE_VARS_KEY, state.hideVariations ? "1" : "0"); } catch { /* ignore */ }
      renderMoveList();
    });
  }
  const count = [...state.nodes.values()].filter((n) => n.move && !n.mainline && node(n.parent).mainline).length;
  button.hidden = count === 0;
  button.textContent = state.hideVariations ? `▸ Show variations (${count})` : "▾ Hide variations";
}

function renderMoveList() {
  const ml = state.mainline;
  const rows = [];
  let i = 1;
  while (i < ml.length) {
    const first = node(ml[i]);
    const number = Math.ceil(first.ply / 2);
    if (first.ply % 2 === 0) {
      // the row starts with a black move (a study from a black-to-move position)
      rows.push(`<tr><td class="num">${number}.</td><td class="move empty">…</td>${mainCell(ml[i])}</tr>`);
      rows.push(mainCommentRows([ml[i]]));
      rows.push(variationRows(ml[i - 1]));
      i += 1;
      continue;
    }
    const black = i + 1 < ml.length ? mainCell(ml[i + 1]) : "<td></td>";
    rows.push(`<tr><td class="num">${number}.</td>${mainCell(ml[i])}${black}</tr>`);
    rows.push(mainCommentRows([ml[i], ml[i + 1]]));
    rows.push(variationRows(ml[i - 1]));
    if (i + 1 < ml.length) rows.push(variationRows(ml[i]));
    i += 2;
  }
  rows.push(variationRows(ml[ml.length - 1]));
  document.getElementById("moves").innerHTML = rows.join("");
  fitMovesHeight();
  renderVariationsButton();
  highlightCurrentMove();
  classifyMissing();
}

// Computer screens: the Moves list ends exactly at the bottom of the board and scrolls inside.
// (Phones keep the normal flowing layout.)
function fitMovesHeight() {
  const scroll = document.querySelector(".moves-scroll");
  const board = document.querySelector(".board-wrap");
  if (!scroll || !board) return;
  if (window.innerWidth <= 900) {
    scroll.style.maxHeight = "";
    return;
  }
  const bottom = board.getBoundingClientRect().bottom;
  const top = scroll.getBoundingClientRect().top;
  const panel = scroll.closest(".panel");
  const below = panel ? panel.getBoundingClientRect().bottom - scroll.getBoundingClientRect().bottom : 8;
  scroll.style.maxHeight = `${Math.max(160, Math.floor(bottom - top - Math.max(0, below)))}px`;
}

if (window.ResizeObserver) {
  const watch = () => {
    const board = document.querySelector(".board-wrap");
    if (board) new ResizeObserver(() => fitMovesHeight()).observe(board);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", watch);
  else watch();
}
window.addEventListener("resize", () => fitMovesHeight());

// ---------- move symbols (!!, !, ?!, ?, ??) for moves made on the board ----------
// Game moves come classified from the stored analysis; study moves and variations are
// classified here, one at a time, with the live engine (only while ⚡ Eval is on).

function catKey(n) {
  const parent = node(n.parent);
  return `${parent.fen}|${n.move.uci}|${parent.move?.uci ?? ""}`;
}

function classifyMissing() {
  if (!state.liveEval) return;
  for (const n of state.nodes.values()) {
    if (!n.move || n.review?.category || n.liveCat !== undefined || state.catSeen.has(n)) continue;
    const known = state.moveCats.get(catKey(n));
    if (known !== undefined) { n.liveCat = known; continue; }
    state.catSeen.add(n);
    state.catPending.push(n);
  }
  runClassifyQueue();
}

async function runClassifyQueue() {
  if (state.catRunning) return;
  state.catRunning = true;
  try {
    while (state.liveEval && state.catPending.length) {
      const n = state.catPending.shift();
      const id = n.id;
      if (state.nodes.get(id) !== n || n.liveCat !== undefined) continue;   // deleted meanwhile
      const parent = node(n.parent);
      const key = catKey(n);
      let category = state.moveCats.get(key);
      if (category === undefined) {
        try {
          const response = await fetch("/classify-move", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fen: parent.fen, move: n.move.uci, prev_move: parent.move?.uci ?? null }),
          });
          category = response.ok ? (await response.json()).category ?? null : null;
        } catch {
          category = null;
        }
        state.moveCats.set(key, category);
      }
      if (state.nodes.get(id) === n) {
        n.liveCat = category;
        if (n.parent === state.current) refreshBranchShapes();
        if (IS_STUDY) requestAnimationFrame(renderGraph);
        const el = document.querySelector(`#moves [data-node="${id}"]`);
        if (el && category && LIST_SYMBOLS.has(category) && !el.querySelector(".sym")) {
          el.querySelector(".add-comment")?.insertAdjacentHTML("beforebegin", symbolHtml(n));
        }
      }
    }
  } finally {
    state.catRunning = false;
  }
}

// scroll `el` into view inside its own scroll box only - never move the page itself
// (on phones the move list is below the board; scrollIntoView would drag the page down)
function scrollWithin(box, el) {
  if (!box || !el) return;
  const boxRect = box.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  if (elRect.top < boxRect.top) {
    box.scrollTop -= boxRect.top - elRect.top + 8;
  } else if (elRect.bottom > boxRect.bottom) {
    box.scrollTop += elRect.bottom - boxRect.bottom + 8;
  }
}

function highlightCurrentMove() {
  document.querySelectorAll(".tac-row.current").forEach((el) => el.classList.remove("current"));
  document.querySelectorAll(`.tac-row[data-node="${state.current}"]`).forEach((el) => el.classList.add("current"));
  document.querySelectorAll("#moves [data-node].current").forEach((el) => el.classList.remove("current"));
  const el = document.querySelector(`#moves [data-node="${state.current}"]`);
  if (el) {
    el.classList.add("current");
    scrollWithin(el.closest(".moves-scroll"), el);
  }
}

// ---------- per-node parts ----------

function renderVarActions(n) {
  const bar = document.getElementById("var-actions");
  const show = !n.mainline || (IS_STUDY && n.id !== "m0");
  bar.hidden = !show;
  if (!show) return;
  bar.querySelector(".var-tag").textContent = n.mainline ? "main line" : "variation";
  bar.querySelector('[data-action="back"]').hidden = n.mainline;
  document.getElementById("var-eval").textContent =
    n.evalCp === null ? (state.liveEval ? "Evaluating…" : "Engine off") : `Eval ${formatEval(n.evalCp)}`;
}

function renderEvalBar(cp) {
  const whiteAtBottom = state.orientation === "white";
  const whiteBetter = cp >= 0;

  document.getElementById("eval-bar").classList.toggle("flipped", !whiteAtBottom);
  document.getElementById("eval-white").style.height = `${(whiteShare(cp) * 100).toFixed(1)}%`;

  const text = document.getElementById("eval-text");
  text.textContent = (cp > 0 ? "+" : "") + (cp / 100).toFixed(1);   // + White better, - Black better
  text.classList.toggle("at-bottom", whiteAtBottom === whiteBetter);
  text.classList.toggle("on-white", whiteBetter);
}

// ---------- graph (main line only) ----------

function graphX(ply, width, count = state.mainline.length) {
  const n = Math.max(1, count - 1);
  return GRAPH_PAD + (ply * (width - 2 * GRAPH_PAD)) / n;
}

// The line the graph shows. Game Review: the game. Study / Playground: from the start through
// the shown move to the end of its line - so it follows whatever variation you are in.
function graphLine() {
  if (!IS_STUDY) return state.mainline;
  const ids = [];
  for (let id = state.current; id; id = node(id).parent) ids.unshift(id);
  for (let n = node(state.current); n.children.length; n = node(n.children[0])) ids.push(n.children[0]);
  return ids;
}

// study graph: evaluate the moves of the shown line one by one with the live engine
const graphEvalAsked = new WeakSet();
let graphEvalRunning = false;
async function fillLineEvals(ids) {
  if (!state.liveEval) return;
  for (const id of ids) {
    const n = node(id);
    if (n?.move && n.evalCp === null && !graphEvalAsked.has(n)) {
      graphEvalAsked.add(n);
      (state.graphEvalQueue ??= []).push(n);
    }
  }
  if (graphEvalRunning) return;
  graphEvalRunning = true;
  try {
    while (state.liveEval && state.graphEvalQueue?.length) {
      const n = state.graphEvalQueue.shift();
      if (state.nodes.get(n.id) !== n || n.evalCp !== null) continue;
      await ensureEval(n);
      requestAnimationFrame(renderGraph);
    }
  } finally {
    graphEvalRunning = false;
  }
}

function renderStudyGraph() {
  const box = document.getElementById("graph");
  if (!box) return;
  const ids = graphLine();
  state.graphIds = ids;
  fillLineEvals(ids);
  const W = box.clientWidth || 332;
  const H = GRAPH_HEIGHT;
  const y = (cp) => H * (1 - whiteShare(cp));
  const line = ids.map(node);
  // unknown evaluations (not evaluated yet) carry the previous value, so the line stays continuous
  let last = line[0].evalCp ?? line.find((n) => n.evalCp !== null)?.evalCp ?? 0;
  const values = line.map((n) => (last = n.evalCp ?? last));
  const pending = line.filter((n) => n.move && n.evalCp === null).length;
  const count = line.length;
  const points = values.map((cp, i) => `${graphX(i, W, count).toFixed(1)},${y(cp).toFixed(1)}`);
  const area = `M ${graphX(0, W, count)},${H} L ${points.join(" L ")} L ${graphX(count - 1, W, count)},${H} Z`;
  const dots = line
    .map((n, i) => {
      const cat = n.review?.category ?? n.liveCat;
      if (!n.move || !cat || !CATEGORIES[cat]?.dot) return "";
      const color = CATEGORIES[cat].color;
      return `<circle cx="${graphX(i, W, count).toFixed(1)}" cy="${y(values[i]).toFixed(1)}" r="4" fill="${color}" stroke="#1f1e1b" stroke-width="1">
                <title>${escapeHtml(moveName(n.ply, n.move.san))} – ${CATEGORIES[cat].text}</title></circle>`;
    })
    .join("");
  const cursorX = graphX(Math.max(0, ids.indexOf(state.current)), W, count).toFixed(1);
  box.innerHTML = `
    <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evaluation graph of the shown line">
      <rect width="${W}" height="${H}" fill="#3a3935"/>
      <path d="${area}" fill="#e8e6e1"/>
      <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#9a978f" stroke-width="1" stroke-dasharray="3 3"/>
      <line x1="${cursorX}" x2="${cursorX}" y1="0" y2="${H}" stroke="#81b64c" stroke-width="2"/>
      ${dots}
    </svg>`;
  const note = document.getElementById("graph-note");
  if (note) {
    note.textContent = !state.liveEval
      ? "Turn on ⚡ Eval to fill the graph"
      : pending ? `evaluating ${pending} move${pending === 1 ? "" : "s"}…` : `${node(ids[ids.length - 1]).mainline ? "main line" : "variation"} · ${count - 1} moves`;
  }
}

function renderGraph() {
  if (IS_STUDY) return renderStudyGraph();   // live evaluations of the line you are looking at
  const box = document.getElementById("graph");
  const W = box.clientWidth || 332;
  const H = GRAPH_HEIGHT;
  const y = (cp) => H * (1 - whiteShare(cp));
  const ml = state.mainline.map(node);
  const last = ml.length - 1;
  const me = state.data.player_color;

  const points = ml.map((n, i) => `${graphX(i, W).toFixed(1)},${y(n.evalCp).toFixed(1)}`);
  const area = `M ${graphX(0, W)},${H} L ${points.join(" L ")} L ${graphX(last, W)},${H} Z`;

  const dots = ml
    .map((n, i) => {
      const cat = n.review?.category;
      if (!cat || !CATEGORIES[cat].dot) return "";
      const mine = n.review.color === me;
      const color = CATEGORIES[cat].color;
      return `
        <circle cx="${graphX(i, W).toFixed(1)}" cy="${y(n.evalCp).toFixed(1)}" r="${mine ? 4.5 : 3.5}"
                fill="${mine ? color : "none"}" stroke="${mine ? "#1f1e1b" : color}"
                stroke-width="${mine ? 1 : 1.5}">
          <title>${escapeHtml(moveName(i, n.move.san))} – ${CATEGORIES[cat].text}</title>
        </circle>`;
    })
    .join("");

  const cursorX = graphX(mainlineAncestor(state.current).ply, W).toFixed(1);

  box.innerHTML = `
    <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Evaluation graph">
      <rect width="${W}" height="${H}" fill="#3a3935"/>
      <path d="${area}" fill="#e8e6e1"/>
      <line x1="0" x2="${W}" y1="${H / 2}" y2="${H / 2}" stroke="#9a978f" stroke-width="1" stroke-dasharray="3 3"/>
      <line x1="${cursorX}" x2="${cursorX}" y1="0" y2="${H}" stroke="#81b64c" stroke-width="2"/>
      ${dots}
    </svg>`;
}
function mainlineIdFromGraphEvent(event) {
  const ids = IS_STUDY ? (state.graphIds ?? state.mainline) : state.mainline;
  const rect = document.getElementById("graph").getBoundingClientRect();
  const n = Math.max(1, ids.length - 1);
  const ratio = (event.clientX - rect.left - GRAPH_PAD) / (rect.width - 2 * GRAPH_PAD);
  const ply = Math.max(0, Math.min(n, Math.round(ratio * n)));
  return ids[ply];
}

// ---------- bubbles ----------

function squarePosition(square) {
  const file = square.charCodeAt(0) - 97;
  const rank = Number(square[1]) - 1;
  const white = state.orientation === "white";
  const col = white ? file : 7 - file;
  const row = white ? 7 - rank : rank;
  return `left:${col * 12.5}%;top:${row * 12.5}%`;
}

function renderBubbles() {
  const occupied = new Set(state.bubbles.map((b) => b.square));

  const normal = state.bubbles
    .map((b) => {
      // no !! / ? / book badges on the board any more (hard to read with several bubbles);
      // the marks are in the Moves list and on the graph
      const marks = "";
      return `
        <div class="bubble-sq" style="${squarePosition(b.square)}">
          ${marks ? `<span class="marks">${marks}</span>` : ""}
          <span class="bubble ${b.cls}">${escapeHtml(b.text)}</span>
        </div>`;
    })
    .join("");

  const arrows = state.topMoves.length
    ? `<svg class="top-arrows" viewBox="0 0 8 8" preserveAspectRatio="none">
         ${state.topMoves
           .map((m) => `<polygon class="top-arrow${m.best ? " best" : ""}" points="${arrowPolygon(m.uci.slice(0, 2), m.uci.slice(2, 4))}"/>`)
           .join("")}
       </svg>`
    : "";

  // several top moves can land on the same square (e.g. Rfe8 and Rce8): stack their bubbles
  // under each other (best first) and say where each piece comes from, so they don't overlap
  const bySquare = new Map();
  for (const m of state.topMoves) {
    const square = m.uci.slice(2, 4);
    if (!bySquare.has(square)) bySquare.set(square, []);
    bySquare.get(square).push(m);
  }
  const top = [...bySquare.entries()]
    .map(([square, moves]) => {
      const bubbles = moves
        .map((m, i) => {
          const from = moves.length > 1 ? `${m.uci.slice(0, 2)} ` : "";
          return `<span class="bubble top${m.best ? " best" : ""}" style="--stack:${i}" title="Top move ${escapeHtml(m.san)}">${m.best ? "★ " : ""}${from}${escapeHtml(formatForPlayer(m))}</span>`;
        })
        .join("");
      return `
        <div class="bubble-sq top-sq${occupied.has(square) ? " shifted" : ""}" style="${squarePosition(square)}">${bubbles}</div>`;
    })
    .join("");

  document.getElementById("bubbles").innerHTML = arrows + normal + top;
}
// Standard chess notation, the same for everybody:
// "+" = White is better, "-" = Black is better (whichever side you play or view from).
function formatForPlayer(result) {
  if (result.mate !== null && result.mate !== undefined) {
    return result.mate > 0 ? `M${result.mate}` : `-M${Math.abs(result.mate)}`;
  }
  const pawns = result.cp / 100;
  return (pawns > 0 ? "+" : "") + pawns.toFixed(1);
}

function qualityClass(loss) {
  return loss <= BUBBLE_GOOD ? "good" : loss <= BUBBLE_OK ? "ok" : "bad";
}

async function fetchEvals(fen, ucis, live = false) {
  const missing = ucis.filter((u) => !state.evalCache.has(`${fen}|${u}`));
  if (missing.length) {
    const response = await fetch("/evaluate", {
      method: "POST",
      headers: live ? liveHeaders() : { "Content-Type": "application/json" },
      body: JSON.stringify({ fen, moves: missing }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    for (const [uci, value] of Object.entries(data.results)) {
      state.evalCache.set(`${fen}|${uci}`, value);
    }
  }
  return Object.fromEntries(ucis.map((u) => [u, state.evalCache.get(`${fen}|${u}`)]));
}

async function loadBubbles(fen, ply, square, played) {
  const moves = new Chess(fen).moves({ square, verbose: true });
  const requestId = ++state.evalRequestId;
  if (moves.length === 0) {
    state.bubbles = [];
    renderBubbles();
    return;
  }

  state.bubbles = [...new Set(moves.map((m) => m.to))].map((to) => ({ square: to, text: "…", cls: "loading" }));
  renderBubbles();

  let results;
  let bookUcis;
  try {
    [results, bookUcis] = await Promise.all([fetchEvals(fen, moves.map(uciOf), true), getBookUcis(fen, ply)]);
  } catch (err) {
    if (!String(err.message).includes("409")) console.error("[chess-review] evaluate failed", err);
    if (requestId === state.evalRequestId) {
      state.bubbles = [];
      renderBubbles();
    }
    return;
  }
  if (requestId !== state.evalRequestId || state.preview) return;

  const moverSign = turnOf(fen) === "white" ? 1 : -1;
  const perSquare = new Map();
  const bookSquares = new Set();
  for (const m of moves) {
    if (bookUcis.has(uciOf(m))) bookSquares.add(m.to);
    const r = results[uciOf(m)];
    if (!r) continue;
    const moverCp = r.cp * moverSign;
    const current = perSquare.get(m.to);
    if (!current || moverCp > current.moverCp) perSquare.set(m.to, { result: r, moverCp });
  }
  if (perSquare.size === 0) return;

  let bestMoverCp = Math.max(...[...perSquare.values()].map((v) => v.moverCp));
  if (played?.review) bestMoverCp = Math.max(bestMoverCp, played.review.eval_before * moverSign);

  state.bubbles = [...perSquare.entries()].map(([to, { result, moverCp }]) => {
    const loss = bestMoverCp - moverCp;
    const isPlayed = played && to === played.to;

    if (isPlayed) {
      const cat = played.review?.category;
      const marks = cat ? [cat] : (played.isBook ? ["book"] : []);
      const text = played.review
        ? formatForPlayer({ cp: played.review.eval_after, mate: null })
        : formatForPlayer(result);
      const cls = cat ? CATEGORIES[cat].bubble : qualityClass(loss);
      return { square: to, text, cls: `${cls} played`, marks };
    }
    const marks = bookSquares.has(to) ? ["book"] : [];
    return { square: to, text: formatForPlayer(result), cls: `${qualityClass(loss)}${loss <= 0 ? " best" : ""}`, marks };
  });
  if (played && state.showTop) state.bubbles = state.bubbles.filter((b) => b.square === played.to);
  renderBubbles();
}

function showMoveBubbles(n) {
  if (state.preview) return;
  state.selected = null;
  state.hovered = null;
  if (!n.move) {
    state.bubbleOrigin = null;
    state.bubbles = [];
    state.evalRequestId++;
    renderBubbles();
    return;
  }
  if (!state.liveEval || (state.showTop && n.mainline && n.review)) {
    state.evalRequestId++;
    state.bubbles = n.mainline && n.review ? [storedMoveBubble(n)] : [];
    renderBubbles();
    return;
  }
  state.bubbleOrigin = n.move.from;
  const parent = node(n.parent);
  loadBubbles(parent.fen, parent.ply, n.move.from, {
    to: n.move.to,
    review: n.mainline ? n.review : null,
    isBook: isBookMove(n),
  });
}

function restoreMoveBubbles() {
  if (state.preview) return;
  clearTimeout(state.bubbleTimer);
  state.hoverShape = null;
  renderShapes();
  showMoveBubbles(node(state.current));
  showTopMoves(node(state.current).fen);
}

function onSelect(square) {
  if (state.setup) return onSetupSquare(square);
  if (state.preview || !state.liveEval) return;
  clearTopMoves(false);
  clearTimeout(state.bubbleTimer);
  const current = node(state.current);
  if (new Chess(current.fen).moves({ square, verbose: true }).length === 0) {
    restoreMoveBubbles();
    return;
  }
  state.selected = square;
  state.bubbleOrigin = square;
  state.hovered = null;
  loadBubbles(current.fen, current.ply, square, null);
}

function onBoardMouseMove(event) {
  if (state.preview || !state.selected || state.bubbles.length === 0) return;
  const square = state.ground.getKeyAtDomPos([event.clientX, event.clientY]);
  const target = state.bubbles.some((b) => b.square === square) ? square : null;
  if (target === state.hovered) return;
  state.hovered = target;
  state.hoverShape = null;   // (blue hover arrow removed on request)
  renderShapes();
}

function onPieceDropped(from, to) {
  if (state.setup) return updateSetupFen();
  if (state.preview) return;
  const id = addMove(state.current, from, to);
  goTo(id ?? state.current);
}

// ---------- navigation ----------

function goTo(id) {
  if (!state.nodes.has(id)) return;
  if (state.hideVariations && !node(id).mainline) {
    state.hideVariations = false;
    try { localStorage.setItem(HIDE_VARS_KEY, "0"); } catch { /* ignore */ }
    renderMoveList();
  }
  if (state.preview) stopPreview(false);
  flushIdea();
  const stepForward = node(id).parent === state.current;      // one move ahead (played, ▶, →)
  if (id !== state.current) livePos += 1;
  state.current = id;
  if (stepForward && node(id).move) playSound(soundFor(node(id).move.san));
  const n = node(id);

  state.baseShapes = [];
  if (ERROR_CATEGORIES.has(n.review?.category) && n.best && n.best.san !== n.move.san) {
    // (green best-move arrow removed on request - Top moves show the better moves)
  }
  state.baseShapes.push(...branchShapes(n));

  const turn = turnOf(n.fen);
  state.ground.set({
    fen: n.fen,
    turnColor: turn,
    lastMove: n.move ? [n.move.from, n.move.to] : undefined,
    check: Boolean(n.move && /[+#]/.test(n.move.san)),
    movable: { color: turn, dests: legalDests(n.fen) },
  });
  state.ground.selectSquare(null);
  state.ground.setShapes([]);   // clear free-hand drawings from the previous position
  clearPositionExtras();

  clearTimeout(state.bubbleTimer);
  state.evalRequestId++;
  state.selected = null;
  state.hovered = null;
  clearTopMoves(false);
  state.bubbles = [];
  renderBubbles();
  // bubbles, plan and idea load once the user stops on this move
  state.bubbleTimer = setTimeout(() => {
    showMoveBubbles(n);
    showTopMoves(n.fen);
    updatePositionExtras(n.fen);
  }, BUBBLE_DELAY_MS);

  if (n.move && n.evalCp === null && state.liveEval && (IS_STUDY || !n.mainline)) ensureEval(n);

  highlightCurrentMove();
  renderTacticStrip(n);
  renderVarActions(n);
  renderEvalBar(n.evalCp ?? node(n.parent)?.evalCp ?? 0);
  renderGraph();
}

const goPrev = () => { const p = node(state.current).parent; if (p) goTo(p); };
function nextInLine(n) {
  // stay on the main line when there is one (variations may have been added first)
  return n.children.find((c) => node(c).mainline) ?? n.children[0];
}
const goNext = () => { const c = nextInLine(node(state.current)); if (c) goTo(c); };
const goStart = () => goTo("m0");
function goEndOfLine() {
  let n = node(state.current);
  while (n.children.length) n = node(nextInLine(n));
  goTo(n.id);
}

function flip() {
  state.orientation = state.orientation === "white" ? "black" : "white";
  state.ground.set({ orientation: state.orientation });
  renderPlayers();
  const n = node(state.current);
  renderEvalBar(n.evalCp ?? node(n.parent)?.evalCp ?? 0);
  renderBubbles();
  renderPlanMarkers();
  if (IS_STUDY && !state.preview && !state.setup) restoreMoveBubbles();   // bubble numbers follow the board side
}

function setupControls() {
  document.getElementById("nav-first").addEventListener("click", () => (state.preview ? previewGoto(0) : goStart()));
  document.getElementById("nav-prev").addEventListener("click", () => (state.preview ? previewGoto(state.preview.index - 1) : goPrev()));
  document.getElementById("nav-next").addEventListener("click", () => (state.preview ? previewGoto(state.preview.index + 1) : goNext()));
  document.getElementById("nav-last").addEventListener("click", () => (state.preview ? previewGoto(state.preview.moves.length) : goEndOfLine()));
  document.getElementById("nav-flip").addEventListener("click", flip);
  const soundButton = document.getElementById("nav-sound");
  if (soundButton) {
    const show = () => {
      soundButton.textContent = soundEnabled() ? "🔊" : "🔇";
      soundButton.title = soundEnabled() ? "Sounds on – click to mute (M)" : "Sounds off – click to turn on (M)";
    };
    show();
    soundButton.addEventListener("click", () => { toggleSound(); show(); });
    document.addEventListener("keydown", (event) => {
      if (event.key.toLowerCase() === "m" && !event.ctrlKey && !event.metaKey && !event.target.matches("input, textarea, select")) {
        toggleSound();
        show();
      }
    });
  }
  document.getElementById("nav-plan").addEventListener("click", togglePlan);
  document.getElementById("nav-eval").addEventListener("click", toggleLiveEval);
  document.getElementById("nav-idea").addEventListener("click", () => setIdeaMode(!state.ideaMode));
  document.getElementById("save-btn").addEventListener("click", save);
  document.getElementById("nav-top").addEventListener("click", toggleTop);
  // idea editor + strip
  document.getElementById("idea-editor").addEventListener("click", (event) => {
    const action = event.target.closest("[data-idea]")?.dataset.idea;
    if (action === "save") saveIdea();
    if (action === "delete") deleteIdea();
    if (action === "close") setIdeaMode(false);
  });
  document.getElementById("idea-text").addEventListener("input", () => {
    state.ideaDirty = true;
    setIdeaStatus("Unsaved changes");
  });
  document.getElementById("idea-strip").addEventListener("click", (event) => {
    if (event.target.closest('[data-idea="edit"]')) setIdeaMode(true);
  });

  // move list: navigation + comments
  const moves = document.getElementById("moves");
  moves.addEventListener("click", (event) => {
    const edit = event.target.closest("[data-comment-edit]");
    if (edit) {
      openEditor(edit.dataset.commentEdit);
      return;
    }
    const action = event.target.closest("[data-comment-action]");
    if (action) {
      if (action.dataset.commentAction === "done") commitEdit();
      else deleteComment();
      return;
    }
    const del = event.target.closest("[data-var-delete]");
    if (del) {
      confirmDeleteVariation(del.dataset.varDelete);
      return;
    }
    const fold = event.target.closest("[data-var-toggle]");
    if (fold) {
      const id = fold.dataset.varToggle;
      if (state.collapsedLines.has(id)) state.collapsedLines.delete(id);
      else state.collapsedLines.add(id);
      renderMoveList();
      return;
    }
    const toggle = event.target.closest("[data-comment-toggle]");
    if (toggle) {
      const id = toggle.dataset.commentToggle;
      if (state.expanded.has(id)) state.expanded.delete(id);
      else state.expanded.add(id);
      toggle.classList.toggle("expanded");
      return;
    }
    if (event.target.closest(".comment-editor")) return;
    const el = event.target.closest("[data-node]");
    if (el) goTo(el.dataset.node);
  });
  moves.addEventListener("keydown", (event) => {
    if (event.target.id !== "comment-input") return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      commitEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      cancelEdit();
    }
  });

  document.getElementById("tactics-summary")?.addEventListener("click", (event) => {
    const row = event.target.closest(".tac-row[data-node]");
    if (row) goTo(row.dataset.node);
  });

  document.getElementById("summary")?.addEventListener("click", async (event) => {
    const btn = event.target.closest("#deep-btn");
    if (!btn) return;
    btn.disabled = true;
    btn.textContent = "Queued…";
    try {
      const response = await fetch(`/games/${encodeURIComponent(gameId)}/reanalyze`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      state.data.status = "downloaded";   // hides the button on the next render
      pollProgress();                     // purple bar in the top bar, then in-place update
    } catch (err) {
      btn.disabled = false;
      btn.textContent = `Failed – retry (d${DEEP_DEPTH})`;
      console.error("[chess-review] deep analysis request failed", err);
    }
  });

  document.getElementById("var-actions").addEventListener("click", (event) => {
    const action = event.target.closest("[data-action]")?.dataset.action;
    if (action === "back") goTo(mainlineAncestor(state.current).id);
    if (action === "delete") deleteFrom(state.current);
  });

  // opening box: book preview controls
  document.getElementById("opening-panel").addEventListener("click", (event) => {
    const control = event.target.closest("[data-preview]")?.dataset.preview;
    if (control === "start") return startPreview();
    if (control === "toggle") return togglePreview();
    if (control === "stop") return stopPreview();
    if (control === "keep") return keepPreview();
    const branch = event.target.closest("[data-pv-branch]");
    if (branch) return chooseBranch(branch.dataset.pvBranch);
    const move = event.target.closest("[data-pv-index]");
    if (move) previewGoto(Number(move.dataset.pvIndex));
  });

  const speed = document.getElementById("preview-speed");
  try {
    const saved = localStorage.getItem(SPEED_KEY);
    if (saved && [...speed.options].some((o) => o.value === saved)) speed.value = saved;
  } catch { /* ignore */ }
  speed.addEventListener("change", () => {
    try { localStorage.setItem(SPEED_KEY, speed.value); } catch { /* ignore */ }
    schedulePreview();
  });

  const graph = document.getElementById("graph");
  if (graph) {
    graph.addEventListener("mousedown", (event) => goTo(mainlineIdFromGraphEvent(event)));
    graph.addEventListener("mousemove", (event) => {
      if (event.buttons === 1) goTo(mainlineIdFromGraphEvent(event));
    });
  }

  const board = document.getElementById("board");
  board.addEventListener("mousemove", onBoardMouseMove);
  board.addEventListener("mouseup", () => {
    setTimeout(() => {
      if (!state.ground.state.selected && state.selected) restoreMoveBubbles();
    }, 0);
  });

  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      save();
      return;
    }
    if (event.target.matches("input, textarea, select")) return;
    if (state.setup) {
      if (event.key === "Escape") exitSetup();
      return;
    }

    const p = state.preview;
    const common = {
      f: flip,
      p: togglePlan,
      i: () => setIdeaMode(!state.ideaMode),
      e: toggleLiveEval,
      t: toggleTop,
    };
    const actions = p
      ? {
          ...common,
          ArrowLeft: () => previewGoto(p.index - 1),
          ArrowRight: () => previewGoto(p.index + 1),
          Home: () => previewGoto(0),
          End: () => previewGoto(p.moves.length),
          " ": togglePreview,
          Escape: () => (state.ideaMode ? setIdeaMode(false) : stopPreview()),
        }
      : {
          ...common,
          ArrowLeft: goPrev,
          ArrowRight: goNext,
          Home: goStart,
          End: goEndOfLine,
          // Delete key: cut from the shown move on (also the main line in your own study)
          Delete: () => {
            const n = node(state.current);
            if (!n.move || !canDeleteMoves() || (n.mainline && !IS_STUDY)) return;
            if (confirm(`Delete ${moveName(n.ply, n.move.san)} and every move after it?`)) deleteFrom(n.id);
          },
          Escape: () => {
            if (state.ideaMode) return setIdeaMode(false);
            state.ground.selectSquare(null);
            restoreMoveBubbles();
          },
        };
    const action = actions[event.key];
    if (action) {
      event.preventDefault();
      action();
    }
  });

  window.addEventListener("beforeunload", (event) => {
    flushIdea();
    if (state.dirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  });



  window.addEventListener("resize", () => {
    state.ground.redrawAll();
    renderGraph();
  });
}

// ---------- add to study (Game Review) ----------

const LAST_STUDY_KEY = "chess-review.lastStudy";
let dialogStudies = [];   // my studies, for the dialog

function sdEl(id) {
  return document.getElementById(id);
}

function setSdStatus(html, isError = false) {
  const el = sdEl("sd-status");
  el.innerHTML = html;
  el.classList.toggle("error", isError);
}

function renderAlreadyIn(rows) {
  sdEl("sd-already").innerHTML = rows.length
    ? "Already in: " + rows
        .map((r) => `<a href="/study/${r.study_id}?chapter=${r.chapter_id}">${escapeHtml(r.study)} › ${escapeHtml(r.chapter)}</a>`)
        .join(", ")
    : "";
}

function suggestedChapterName() {
  return state.opening?.name ?? state.data?.opening_name ?? "";
}

function fillStudySelect() {
  const select = sdEl("sd-study");
  select.innerHTML =
    dialogStudies.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("") +
    `<option value="new">＋ New study…</option>`;
  let last = null;
  try { last = localStorage.getItem(LAST_STUDY_KEY); } catch { /* ignore */ }
  if (last && dialogStudies.some((s) => String(s.id) === last)) select.value = last;
  if (dialogStudies.length === 0) select.value = "new";
  sdEl("sd-study-name").hidden = select.value !== "new";
}

let dialogChapters = [];

function showNewChapterFields(show) {
  sdEl("sd-chapter-name").hidden = !show;
  sdEl("sd-variation-name").hidden = !show;
}

async function fillChapterSelect() {
  const studyId = sdEl("sd-study").value;
  const select = sdEl("sd-chapter");
  let chapters = [];
  if (studyId !== "new") chapters = (await api(`/api/studies/${studyId}`)).chapters;
  dialogChapters = chapters;
  select.innerHTML =
    chapters.map((c) => `<option value="${c.id}">${escapeHtml(c.title ?? c.name)}</option>`).join("") +
    `<option value="new">＋ New chapter…</option>`;
  if (chapters.length === 0) select.value = "new";
  showNewChapterFields(select.value === "new");
  sdEl("sd-headings").innerHTML = chapterHeadings(chapters).map((h) => `<option value="${escapeHtml(h)}"></option>`).join("");
  if (!sdEl("sd-chapter-name").value && !sdEl("sd-variation-name").value) {
    const suggestion = splitOpeningName(suggestedChapterName());
    sdEl("sd-chapter-name").value = suggestion.section;
    sdEl("sd-variation-name").value = suggestion.name;
  }
}

async function openStudyDialog() {
  setSdStatus("");
  sdEl("sd-study-name").value = "";
  sdEl("sd-chapter-name").value = "";
  sdEl("sd-variation-name").value = "";
  try {
    const [studies, already] = await Promise.all([
      api("/api/studies"),
      api(`/api/games/${encodeURIComponent(gameId)}/chapters`),
    ]);
    dialogStudies = studies.mine;
    renderAlreadyIn(already);
    fillStudySelect();
    await fillChapterSelect();
  } catch (err) {
    setSdStatus(escapeHtml(err.message), true);
  }
  sdEl("study-dialog").showModal();
}

async function resolveStudyId() {
  const select = sdEl("sd-study");
  if (select.value !== "new") return Number(select.value);
  const name = sdEl("sd-study-name").value.trim();
  if (!name) throw new Error("Enter a name for the new study.");
  const study = await api("/api/studies", { method: "POST", body: JSON.stringify({ name }) });
  dialogStudies.unshift(study);
  return study.id;
}

// the new chapter's Chapter + Variation fields → { section, name } (checked for duplicates)
function newChapterName() {
  if (!sdEl("sd-chapter-name").value.trim()) throw new Error("Enter a name for the new chapter.");
  const payload = chapterPayload(sdEl("sd-chapter-name").value, sdEl("sd-variation-name").value);
  if (sdEl("sd-study").value !== "new" && duplicateOf(dialogChapters, payload)) {
    throw new Error(`"${payload.section ? `${payload.section} › ` : ""}${payload.name}" already exists in this study.`);
  }
  return payload;
}

// the moves from the start to the shown position (through a variation if you are in one),
// with their comments, as a chapter tree
function treeUpToCurrent() {
  const ids = [];
  for (let id = state.current; id; id = node(id).parent) ids.unshift(id);
  const line = ids.slice(1).map((id) => node(id).move.uci);
  const comments = {};
  ids.forEach((id, i) => {
    if (node(id).comment) comments[`m${i}`] = node(id).comment;
  });
  return { version: 1, line, variations: [], comments };
}

async function onStudyDialogClick(event) {
  const action = event.target.closest("[data-sd]")?.dataset.sd;
  if (!action) return;
  if (action === "close") {
    sdEl("study-dialog").close();
    return;
  }
  const buttons = sdEl("study-dialog").querySelectorAll("button");
  buttons.forEach((b) => (b.disabled = true));
  try {
    if (state.editing) commitEdit();
    let chapterId;
    let studyId;

    if (action === "attach") {
      const chapterChoice = sdEl("sd-chapter").value;
      const newChapter = sdEl("sd-study").value === "new" || chapterChoice === "new";
      const chapterName = newChapter ? newChapterName() : null;
      studyId = await resolveStudyId();
      if (newChapter) {
        const chapter = await api(`/api/studies/${studyId}/chapters`, {
          method: "POST",
          body: JSON.stringify(chapterName),
        });
        chapterId = chapter.id;
      } else {
        chapterId = Number(chapterChoice);
      }
    } else {   // "line": new chapter from the moves up to the current position
      const chapterName = newChapterName();
      studyId = await resolveStudyId();
      const chapter = await api(`/api/studies/${studyId}/chapters`, {
        method: "POST",
        body: JSON.stringify({ ...chapterName, start_fen: node("m0").fen, tree: treeUpToCurrent() }),
      });
      chapterId = chapter.id;
    }

    // in both cases the game itself is attached to the chapter
    await api(`/api/chapters/${chapterId}/games`, {
      method: "POST",
      body: JSON.stringify({ game_id: gameId }),
    });

    try { localStorage.setItem(LAST_STUDY_KEY, String(studyId)); } catch { /* ignore */ }
    setSdStatus(`✓ Done – <a href="/study/${studyId}?chapter=${chapterId}">open the chapter</a>`);
    renderAlreadyIn(await api(`/api/games/${encodeURIComponent(gameId)}/chapters`));
    dialogStudies = (await api("/api/studies")).mine;
    const keep = String(studyId);
    fillStudySelect();
    sdEl("sd-study").value = keep;
    sdEl("sd-study-name").hidden = true;
    sdEl("sd-chapter-name").value = "";
    sdEl("sd-variation-name").value = "";
    await fillChapterSelect();
  } catch (err) {
    setSdStatus(escapeHtml(err.message), true);
  } finally {
    buttons.forEach((b) => (b.disabled = false));
  }
}

function setupStudyDialog() {
  const button = document.getElementById("add-study-btn");
  if (!button || IS_STUDY) return;
  button.addEventListener("click", openStudyDialog);
  sdEl("study-dialog").addEventListener("click", onStudyDialogClick);
  sdEl("sd-study").addEventListener("change", async () => {
    sdEl("sd-study-name").hidden = sdEl("sd-study").value !== "new";
    try {
      await fillChapterSelect();
    } catch (err) {
      setSdStatus(escapeHtml(err.message), true);
    }
  });
  sdEl("sd-chapter").addEventListener("change", () => showNewChapterFields(sdEl("sd-chapter").value === "new"));
}

// ---------- position editor (study mode) ----------

const PALETTE_ROLES = ["king", "queen", "rook", "bishop", "knight", "pawn"];
const START_BOARD = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";
const EMPTY_BOARD = "8/8/8/8/8/8/8/8";
let lastTouchAt = 0;

function castlingFor(pieces) {
  const is = (sq, role, color) => {
    const p = pieces.get(sq);
    return Boolean(p && p.role === role && p.color === color);
  };
  let rights = "";
  if (is("e1", "king", "white")) {
    if (is("h1", "rook", "white")) rights += "K";
    if (is("a1", "rook", "white")) rights += "Q";
  }
  if (is("e8", "king", "black")) {
    if (is("h8", "rook", "black")) rights += "k";
    if (is("a8", "rook", "black")) rights += "q";
  }
  return rights || "-";
}

function setupFen() {
  const turn = state.setup.turn === "white" ? "w" : "b";
  return `${state.ground.getFen()} ${turn} ${castlingFor(state.ground.state.pieces)} - 0 1`;
}

// null = legal, otherwise a message for the user
function validateSetup(fen) {
  const pieces = [...state.ground.state.pieces.entries()];
  const kings = (color) => pieces.filter(([, p]) => p.role === "king" && p.color === color).length;
  if (kings("white") !== 1) return "White needs exactly one king.";
  if (kings("black") !== 1) return "Black needs exactly one king.";
  if (pieces.some(([sq, p]) => p.role === "pawn" && (sq[1] === "1" || sq[1] === "8"))) {
    return "Pawns can't stand on the 1st or 8th rank.";
  }
  try {
    new Chess(fen);
  } catch (err) {
    return `Illegal position: ${err.message}`;
  }
  // the side that is NOT to move must not be in check
  const parts = fen.split(" ");
  parts[1] = parts[1] === "w" ? "b" : "w";
  try {
    if (new Chess(parts.join(" ")).inCheck()) {
      const waiting = parts[1] === "w" ? "White" : "Black";
      return `${waiting} is in check, so it must be ${waiting} to move.`;
    }
  } catch { /* fine */ }
  return null;
}

function setupError(text) {
  document.getElementById("setup-error").textContent = text ?? "";
}

function updateSetupFen() {
  if (!state.setup) return;
  document.getElementById("setup-fen").value = setupFen();
  setupError("");
}

function renderPalette() {
  const tool = state.setup?.tool;
  const isTool = (color, role) => tool && tool !== "erase" && tool.color === color && tool.role === role;
  const cell = (color, role) => `
    <button type="button" class="palette-cell${isTool(color, role) ? " active" : ""}"
            data-color="${color}" data-role="${role}" title="${color} ${role}">
      <span class="pp ${role} ${color}"></span>
    </button>`;
  document.getElementById("setup-palette").innerHTML =
    ["white", "black"].map((c) => `<div class="palette-row">${PALETTE_ROLES.map((r) => cell(c, r)).join("")}</div>`).join("") +
    `<div class="palette-row">
       <button type="button" class="palette-cell${!tool ? " active" : ""}" data-tool="move" title="Move pieces (drag them; drag off the board to remove)">✋</button>
       <button type="button" class="palette-cell${tool === "erase" ? " active" : ""}" data-tool="erase" title="Eraser: tap a piece to remove it">🗑</button>
     </div>`;
}

function renderSetupPanel() {
  renderPalette();
  document.querySelectorAll("[data-setup-turn]").forEach((b) =>
    b.classList.toggle("active", b.dataset.setupTurn === state.setup.turn));
  updateSetupFen();
}

function enterSetup() {
  if (!IS_STUDY || !state.canEdit || state.setup) return;
  if (state.preview) stopPreview(false);
  if (state.ideaMode) setIdeaMode(false);
  if (state.editing) commitEdit();

  // pause everything engine-related while editing
  clearTimeout(state.bubbleTimer);
  state.evalRequestId++;
  state.selected = null;
  state.bubbles = [];
  clearTopMoves(false);
  renderBubbles();
  clearPositionExtras();
  state.baseShapes = [];
  renderShapes();

  const fen = node(state.current).fen;
  state.setup = { tool: null, turn: turnOf(fen) };
  state.ground.set({
    fen,
    lastMove: undefined,
    check: false,
    movable: { free: true, color: "both", showDests: false },
    draggable: { deleteOnDropOff: true },
  });
  state.ground.selectSquare(null);
  document.body.classList.add("setup-mode");
  document.getElementById("setup-panel").hidden = false;
  renderSetupPanel();
}

function exitSetup(restore = true) {
  if (!state.setup) return;
  state.setup = null;
  state.ground.set({ movable: { free: false }, draggable: { deleteOnDropOff: false } });
  document.body.classList.remove("setup-mode");
  document.getElementById("setup-panel").hidden = true;
  setupError("");
  if (restore) goTo(state.current);
}

// a tap on the board while a palette piece / the eraser is selected
function onSetupSquare(key) {
  const tool = state.setup.tool;
  if (!tool) {
    setTimeout(updateSetupFen, 0);     // normal drag / move - just refresh the FEN afterwards
    return;
  }
  const current = state.ground.state.pieces.get(key);
  let piece;
  if (tool === "erase") piece = undefined;
  else if (current && current.role === tool.role && current.color === tool.color) piece = undefined;  // tap again = remove
  else piece = { role: tool.role, color: tool.color };
  state.ground.setPieces(new Map([[key, piece]]));
  state.ground.selectSquare(null);
  updateSetupFen();
}

function loadSetupBoard(board, turn) {
  state.ground.set({ fen: board, lastMove: undefined, check: false });
  if (turn) state.setup.turn = turn;
  renderSetupPanel();
}

function loadFenFromField() {
  const text = document.getElementById("setup-fen").value.trim();
  const [board, turn] = text.split(/\s+/);
  if (!board || board.split("/").length !== 8) {
    setupError("That doesn't look like a FEN (it needs 8 ranks separated by /).");
    return;
  }
  loadSetupBoard(board, turn === "b" ? "black" : "white");
}

async function finishSetup() {
  const fen = setupFen();
  const error = validateSetup(fen);
  if (error) {
    setupError(error);
    return;
  }
  const hasContent = state.nodes.size > 1;   // any move or variation in the chapter
  try {
    if (!state.chapter) {
      // a new board that isn't a chapter yet: just start from here (Save asks for a name)
      exitSetup(false);
      resetTree();
      buildChapterLine(fen, []);
      showTree();
      markDirty();
      return;
    }
    if (!hasContent) {
      // empty chapter: this position becomes its start
      const chapter = await api(`/api/chapters/${state.chapter.id}`, {
        method: "PUT",
        body: JSON.stringify({ start_fen: fen, tree: { version: 1, line: [], variations: [], comments: {} } }),
      });
      exitSetup(false);
      markClean();
      await loadChapter(chapter.id);
      showSavedNote("✓ Start position saved");
      refreshStudy();
      return;
    }
    // the chapter already has moves: keep them, start a new chapter instead
    if (!confirm("This chapter already has moves.\nCreate a NEW chapter that starts from this position?")) return;
    const name = prompt("Name of the new chapter:");
    if (!name || !name.trim()) return;
    const chapter = await api(`/api/studies/${STUDY_ID}/chapters`, {
      method: "POST",
      body: JSON.stringify({ name: name.trim(), start_fen: fen }),
    });
    exitSetup(false);
    await refreshStudy();
    if (!(await loadChapter(chapter.id))) goTo(state.current);   // user kept unsaved changes
  } catch (err) {
    setupError(err.message);
  }
}

function onSetupPanelClick(event) {
  const cell = event.target.closest(".palette-cell");
  if (cell) {
    if (cell.dataset.tool === "move") state.setup.tool = null;
    else if (cell.dataset.tool === "erase") state.setup.tool = "erase";
    else state.setup.tool = { role: cell.dataset.role, color: cell.dataset.color };
    renderPalette();
    return;
  }
  const turn = event.target.closest("[data-setup-turn]")?.dataset.setupTurn;
  if (turn) {
    state.setup.turn = turn;
    renderSetupPanel();
    return;
  }
  const action = event.target.closest("[data-setup]")?.dataset.setup;
  if (action === "start") loadSetupBoard(START_BOARD, "white");
  if (action === "clear") loadSetupBoard(EMPTY_BOARD, null);
  if (action === "flip") flip();
  if (action === "load-fen") loadFenFromField();
  if (action === "done") finishSetup();
  if (action === "cancel") exitSetup();
}

// PC: drag a piece straight from the palette onto the board
function onPaletteMouseDown(event) {
  if (Date.now() - lastTouchAt < 800 || event.button !== 0) return;   // ignore mouse events made up after a tap
  const cell = event.target.closest(".palette-cell[data-role]");
  if (!cell || !state.setup) return;
  state.ground.dragNewPiece({ role: cell.dataset.role, color: cell.dataset.color }, event, true);
}

function setupPositionEditor() {
  const panel = document.getElementById("setup-panel");
  const button = document.getElementById("setup-btn");
  if (!panel || !button) return;
  button.addEventListener("click", enterSetup);
  panel.addEventListener("click", onSetupPanelClick);
  panel.addEventListener("touchstart", () => { lastTouchAt = Date.now(); }, { passive: true });
  document.getElementById("setup-palette").addEventListener("mousedown", onPaletteMouseDown);
  document.getElementById("setup-fen").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      loadFenFromField();
    }
  });
  // drops, drag-offs and new pieces all end on the board: refresh the FEN afterwards
  const board = document.getElementById("board");
  for (const type of ["mouseup", "touchend"]) {
    board.addEventListener(type, () => { if (state.setup) setTimeout(updateSetupFen, 0); });
  }
}

// ---------- study mode ----------

// JSON fetch helper: login redirect + readable errors
async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
  });
  if (response.status === 401) {
    location.href = `/login?next=${encodeURIComponent(location.pathname + location.search)}`;
    throw new Error("Not logged in");
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    throw new Error(body.detail ?? `HTTP ${response.status}`);
  }
  return response.status === 204 ? null : response.json();
}

function isStandardStart() {
  return node("m0")?.fen === new Chess().fen();
}

let openingTimer = null;
function scheduleOpeningRefresh() {
  // the line changed: re-detect the opening once the user pauses
  clearTimeout(openingTimer);
  openingTimer = setTimeout(loadOpening, 400);
}

function markClean() {
  state.dirty = false;
  document.getElementById("unsaved").hidden = true;
}

function resetTree() {
  if (state.preview) stopPreview(false);
  if (state.ideaMode) setIdeaMode(false);
  state.nodes = new Map();
  state.mainline = [];
  state.current = "m0";
  state.nextVarId = 1;
  state.editing = null;
  state.expanded = new Set();
  state.opening = null;
  markClean();
  document.getElementById("saved-note").hidden = true;
}

// main line of a chapter: start position + list of UCI moves
function buildChapterLine(startFen, line) {
  const replay = new Chess(startFen);
  addNode({
    id: "m0", parent: null, fen: replay.fen(), move: null, review: null, best: null,
    evalCp: null, mainline: true, ply: replay.turn() === "b" ? 1 : 0,   // so 1... e5 is numbered right
  });
  state.mainline = ["m0"];
  for (const uci of line) {
    const m = replay.moves({ verbose: true }).find((c) => uciOf(c) === uci);
    if (!m) break;
    replay.move(m.san);
    const prev = node(state.mainline[state.mainline.length - 1]);
    const id = `m${state.mainline.length}`;
    addNode({
      id, parent: prev.id, fen: replay.fen(), move: toMove(m), review: null, best: null,
      evalCp: null, mainline: true, ply: prev.ply + 1,
    });
    state.mainline.push(id);
  }
}

function showTree() {
  renderTitle();
  renderPlayers();
  renderMoveList();
  renderChapterList();
  renderChapterGames();
  goTo("m0");
  loadOpening();
}

async function loadChapter(chapterId) {
  if (state.setup) exitSetup(false);
  if (state.dirty && !confirm("Discard the unsaved changes in this chapter?")) return false;
  let chapter;
  try {
    chapter = await api(`/api/chapters/${chapterId}`);
  } catch (err) {
    alert(`Could not open the chapter: ${err.message}`);
    return false;
  }
  resetTree();
  state.chapter = chapter;
  buildChapterLine(chapter.start_fen, chapter.tree?.line ?? []);
  applySavedTree(chapter.tree ?? {});
  history.replaceState(null, "", `/study/${STUDY_ID}?chapter=${chapter.id}`);
  showTree();
  return true;
}

// a fresh board that is not a chapter yet (Save asks for a name)
function startEmpty() {
  resetTree();
  state.chapter = null;
  buildChapterLine(new Chess().fen(), []);
  if (!IS_PLAYGROUND) history.replaceState(null, "", `/study/${STUDY_ID}`);
  showTree();
}

async function refreshStudy() {
  state.study = await api(`/api/studies/${STUDY_ID}`);
  state.canEdit = state.study.can_edit;
  renderChapterList();
}

// ---------- chapter names: "Chapter › Variation" ----------

// "Anglo-Scandinavian Defense, Malvinas Variation" → chapter + variation (split at the first ", ")
function splitOpeningName(full) {
  const text = (full ?? "").trim();
  const i = text.indexOf(", ");
  return i > 0 ? { section: text.slice(0, i), name: text.slice(i + 2) } : { section: text, name: "" };
}

// the dialog fields → what the API stores: no variation = a chapter on its own
function chapterPayload(chapterText, variationText) {
  const chapter = chapterText.trim();
  const variation = variationText.trim();
  return variation ? { section: chapter, name: variation } : { section: null, name: chapter };
}

function chapterHeadings(chapters) {
  return [...new Set((chapters ?? []).map((c) => c.section ?? c.name))].sort((a, b) => a.localeCompare(b));
}

function duplicateOf(chapters, payload, exceptId = null) {
  const key = (c) => `${(c.section ?? "").toLowerCase()}|${c.name.toLowerCase()}`;
  return (chapters ?? []).find((c) => c.id !== exceptId && key(c) === key(payload));
}

function chapterDialog() {
  let dialog = document.getElementById("chapter-dialog");
  if (dialog) return dialog;
  document.body.insertAdjacentHTML("beforeend", `
    <dialog id="chapter-dialog" class="study-dialog">
      <form method="dialog" class="sd-body" id="cd-form">
        <h3 id="cd-title">New chapter</h3>
        <label class="sd-field">Chapter
          <input id="cd-section" class="sd-input" list="cd-headings" maxlength="120" autocomplete="off"
                 placeholder="e.g. Anglo-Scandinavian Defense">
        </label>
        <datalist id="cd-headings"></datalist>
        <label class="sd-field">Variation <span class="muted">(optional)</span>
          <input id="cd-name" class="sd-input" maxlength="120" autocomplete="off" placeholder="e.g. Malvinas Variation">
        </label>
        <div class="cd-hint muted">Variations with the same chapter are listed together under it.</div>
        <div id="cd-status" class="sd-status error"></div>
        <div class="sd-actions">
          <button type="submit" class="btn" id="cd-ok" value="ok">Create</button>
          <button type="button" class="small-btn" id="cd-cancel">Cancel</button>
        </div>
      </form>
    </dialog>`);
  return document.getElementById("chapter-dialog");
}

// asks for Chapter + Variation; resolves { section, name } or null (cancelled)
function askChapterNames({ title, okText, section = "", name = "", chapters = [], exceptId = null }) {
  const dialog = chapterDialog();
  const $ = (id) => document.getElementById(id);
  $("cd-title").textContent = title;
  $("cd-ok").textContent = okText;
  $("cd-section").value = section;
  $("cd-name").value = name;
  $("cd-status").textContent = "";
  $("cd-headings").innerHTML = chapterHeadings(chapters).map((h) => `<option value="${escapeHtml(h)}"></option>`).join("");
  dialog.showModal();
  $("cd-section").focus();
  return new Promise((resolve) => {
    const finish = (value) => {
      $("cd-form").removeEventListener("submit", onSubmit);
      $("cd-cancel").removeEventListener("click", onCancel);
      dialog.removeEventListener("cancel", onCancel);
      dialog.close();
      resolve(value);
    };
    const onSubmit = (event) => {
      event.preventDefault();
      if (!$("cd-section").value.trim()) {
        $("cd-status").textContent = "Enter a chapter name.";
        return;
      }
      const payload = chapterPayload($("cd-section").value, $("cd-name").value);
      if (duplicateOf(chapters, payload, exceptId)) {
        $("cd-status").textContent = payload.section
          ? `"${payload.name}" already exists in "${payload.section}" – choose another name.`
          : `"${payload.name}" already exists – add a variation name or choose another name.`;
        return;
      }
      finish(payload);
    };
    const onCancel = (event) => {
      event?.preventDefault?.();
      finish(null);
    };
    $("cd-form").addEventListener("submit", onSubmit);
    $("cd-cancel").addEventListener("click", onCancel);
    dialog.addEventListener("cancel", onCancel);
  });
}

// ---------- chapter list: headings with their variations, alphabetical ----------

function chapterItemHtml(c, label, extraClass = "", afterText = "") {
  return `
    <div class="chapter-item${extraClass}${c.id === state.chapter?.id ? " active" : ""}" data-chapter="${c.id}" title="${escapeHtml(c.title ?? c.name)}">
      <div class="chapter-text">
        <span class="chapter-name">${escapeHtml(label)}</span>
        <span class="chapter-meta">${c.moves} move${c.moves === 1 ? "" : "s"}${c.game_count ? ` · ${c.game_count} game${c.game_count === 1 ? "" : "s"}` : ""}</span>
      </div>
      ${afterText}
      ${state.canEdit
        ? `<span class="chapter-tools">
             <button type="button" class="icon-btn" data-chapter-rename="${c.id}" title="Rename">✎</button>
             <button type="button" class="icon-btn danger" data-chapter-delete="${c.id}" title="Delete">✕</button>
           </span>`
        : ""}
    </div>`;
}

function chapterGroups(chapters) {
  const groups = [];
  const byKey = new Map();
  for (const c of chapters) {                       // the server sends them sorted
    const title = c.section ?? c.name;
    const key = title.toLowerCase();
    let g = byKey.get(key);
    if (!g) {
      g = { title, head: null, items: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    if (c.section == null) g.head = c;
    else g.items.push(c);
  }
  return groups;
}

function renderChapterList() {
  const list = document.getElementById("chapter-list");
  if (!list) return;
  const chapters = state.study?.chapters ?? [];
  list.innerHTML = chapters.length
    ? chapterGroups(chapters)
        .map((g) => {
          if (!g.items.length) return chapterItemHtml(g.head, g.title);
          const folded = state.foldedSections.has(g.title.toLowerCase());
          const hasActive = g.items.some((c) => c.id === state.chapter?.id);
          const toggle = `<button type="button" class="section-toggle" data-section-toggle="${escapeHtml(g.title)}"
                            title="${folded ? "Show" : "Hide"} the variations">${folded ? "▸" : "▾"}</button>`;
          const rename = state.canEdit
            ? `<button type="button" class="icon-btn" data-section-rename="${escapeHtml(g.title)}" title="Rename the chapter (all its variations move along)">✎</button>`
            : "";
          const head = g.head
            ? chapterItemHtml(g.head, g.title, " section-head", `<span class="section-count">${g.items.length}</span>${toggle}`)
            : `<div class="section-title${hasActive && folded ? " has-active" : ""}">
                 <span class="chapter-name">${escapeHtml(g.title)}</span>
                 ${state.canEdit ? `<span class="chapter-tools section-tools">${rename}</span>` : ""}
                 <span class="section-count">${g.items.length}</span>${toggle}
               </div>`;
          const items = folded ? "" : g.items.map((c) => chapterItemHtml(c, c.name, " sub")).join("");
          return `<div class="chapter-section">${head}${items}</div>`;
        })
        .join("")
    : `<p class="muted">No chapters yet.</p>`;
  document.getElementById("new-chapter").hidden = !state.canEdit;
  const setupButton = document.getElementById("setup-btn");
  if (setupButton) setupButton.hidden = !state.canEdit;
  const owner = document.getElementById("study-owner");
  if (owner) owner.textContent = state.study && !state.study.can_edit ? `by ${state.study.owner} · read-only` : "";
}

function renderChapterGames() {
  const box = document.getElementById("chapter-games");
  if (!box) return;
  const games = state.chapter?.games ?? [];
  box.innerHTML = games.length
    ? games
        .map((g) => {
          const end = parseUtc(g.end_time);
          return `
            <div class="chapter-game">
              <a class="cg-link" href="/review/${encodeURIComponent(g.id)}" title="${escapeHtml(g.opening_name ?? "")}">
                <span class="cg-players">${escapeHtml(g.white_username ?? "?")} – ${escapeHtml(g.black_username ?? "?")}</span>
                <span class="cg-meta">${escapeHtml(g.result ?? "")} · ${escapeHtml(g.time_class ?? "")}${end ? ` · ${SHORT_DATE_FMT.format(end)}` : ""}</span>
              </a>
              ${state.canEdit ? `<button type="button" class="icon-btn danger" data-detach="${escapeHtml(g.id)}" title="Remove from this chapter">✕</button>` : ""}
            </div>`;
        })
        .join("")
    : `<p class="muted">${state.chapter ? 'No games yet – use "Add to study" in Game Review.' : "Save the chapter first."}</p>`;
}

async function saveChapter() {
  if (IS_PLAYGROUND) return openPlaygroundDialog();
  if (!state.canEdit) return;
  if (!state.chapter) return saveAsChapter();
  const button = document.getElementById("save-btn");
  button.disabled = true;
  try {
    state.chapter = await api(`/api/chapters/${state.chapter.id}`, {
      method: "PUT",
      body: JSON.stringify({ tree: serializeTree() }),
    });
    markClean();
    showSavedNote(`✓ Saved ${TIME_FMT.format(new Date())}`);
    refreshStudy();
  } catch (err) {
    showSavedNote(`Save failed: ${err.message}`, true);
  } finally {
    button.disabled = false;
  }
}

// the current board (start position + line + variations + comments) as a NEW chapter
async function saveAsChapter() {
  if (!state.canEdit) return;
  if (state.editing) commitEdit();
  const names = await askChapterNames({
    title: "Save as a new chapter", okText: "Save", ...splitOpeningName(state.opening?.name), chapters: state.study?.chapters,
  });
  if (!names) return;
  try {
    const chapter = await api(`/api/studies/${STUDY_ID}/chapters`, {
      method: "POST",
      body: JSON.stringify({ ...names, start_fen: node("m0").fen, tree: serializeTree() }),
    });
    markClean();
    await refreshStudy();
    await loadChapter(chapter.id);
    showSavedNote(`✓ Saved as "${chapter.title ?? chapter.name}"`);
  } catch (err) {
    showSavedNote(`Save failed: ${err.message}`, true);
  }
}

async function onChapterListClick(event) {
  const rename = event.target.closest("[data-chapter-rename]");
  const remove = event.target.closest("[data-chapter-delete]");
  const fold = event.target.closest("[data-section-toggle]");
  const renameSection = event.target.closest("[data-section-rename]");
  try {
    if (fold) {
      const key = fold.dataset.sectionToggle.toLowerCase();
      if (state.foldedSections.has(key)) state.foldedSections.delete(key);
      else state.foldedSections.add(key);
      renderChapterList();
      return;
    }
    if (renameSection) {
      const old = renameSection.dataset.sectionRename;
      const name = prompt("New name of the chapter (its variations move along):", old);
      if (!name || !name.trim() || name.trim() === old) return;
      state.study = await api(`/api/studies/${STUDY_ID}/rename-section`, {
        method: "POST",
        body: JSON.stringify({ old, new: name.trim() }),
      });
      if (state.chapter) {
        const fresh = state.study.chapters.find((c) => c.id === state.chapter.id);
        if (fresh) Object.assign(state.chapter, { name: fresh.name, section: fresh.section, title: fresh.title });
        renderTitle();
      }
      renderChapterList();
      return;
    }
    if (rename) {
      const id = Number(rename.dataset.chapterRename);
      const current = state.study.chapters.find((c) => c.id === id);
      const names = await askChapterNames({
        title: "Rename", okText: "Rename",
        section: current?.section ?? current?.name ?? "", name: current?.section ? current.name : "",
        chapters: state.study.chapters, exceptId: id,
      });
      if (!names) return;
      const updated = await api(`/api/chapters/${id}`, {
        method: "PUT",
        body: JSON.stringify({ name: names.name, section: names.section ?? "" }),
      });
      if (state.chapter?.id === id) {
        Object.assign(state.chapter, { name: updated.name, section: updated.section, title: updated.title });
        renderTitle();
      }
      await refreshStudy();
      return;
    }
    if (remove) {
      const id = Number(remove.dataset.chapterDelete);
      const current = state.study.chapters.find((c) => c.id === id);
      if (!confirm(`Delete "${current?.title ?? current?.name}"?\nAttached games are not deleted.`)) return;
      await api(`/api/chapters/${id}`, { method: "DELETE" });
      await refreshStudy();
      if (state.chapter?.id === id) {
        markClean();
        const next = state.study.chapters[0];
        if (next) await loadChapter(next.id);
        else startEmpty();
      }
      return;
    }
    const item = event.target.closest("[data-chapter]");
    if (item && Number(item.dataset.chapter) !== state.chapter?.id) await loadChapter(Number(item.dataset.chapter));
  } catch (err) {
    alert(err.message);
  }
}

async function onNewChapter() {
  if (state.dirty && !confirm("Discard the unsaved changes in this chapter?")) return;
  // start the chapter field with the heading you are in, so a new variation lands under it
  const names = await askChapterNames({
    title: "New chapter", okText: "Create",
    section: state.chapter ? (state.chapter.section ?? state.chapter.name) : "",
    chapters: state.study?.chapters,
  });
  if (!names) return;
  try {
    const chapter = await api(`/api/studies/${STUDY_ID}/chapters`, {
      method: "POST",
      body: JSON.stringify(names),
    });
    markClean();
    await refreshStudy();
    await loadChapter(chapter.id);
  } catch (err) {
    alert(err.message);
  }
}

async function onChapterGamesClick(event) {
  const btn = event.target.closest("[data-detach]");
  if (!btn || !state.chapter) return;
  try {
    await api(`/api/chapters/${state.chapter.id}/games/${encodeURIComponent(btn.dataset.detach)}`, { method: "DELETE" });
    state.chapter.games = state.chapter.games.filter((g) => g.id !== btn.dataset.detach);
    renderChapterGames();
    refreshStudy();
  } catch (err) {
    alert(err.message);
  }
}

function setupStudyControls() {
  document.getElementById("chapter-list").addEventListener("click", onChapterListClick);
  document.getElementById("new-chapter").addEventListener("click", onNewChapter);
  document.getElementById("chapter-games").addEventListener("click", onChapterGamesClick);
  document.getElementById("save-as-btn").addEventListener("click", saveAsChapter);
}

async function initStudy() {
  let me;
  try {
    [me] = await Promise.all([api("/auth/me"), refreshStudy()]);
  } catch (err) {
    document.getElementById("review").innerHTML = `<div class="error-box">Could not load the study: ${escapeHtml(err.message)}</div>`;
    return;
  }
  applyProfileColor(me.player_username);
  loadSettings();
  state.orientation = state.study.side === "black" ? "black" : "white";   // Black repertoire: Black at the bottom
  createBoard();

  // read-only for friends' studies: you can still explore, but not save
  document.getElementById("save-btn").hidden = !state.canEdit;
  document.getElementById("save-as-btn").hidden = !state.canEdit;

  setPlanButton();
  setEvalButton();
  setTopButton();
  setupControls();
  setupStudyControls();
  setupPositionEditor();

  const wanted = Number(pageParams.get("chapter"));
  const first = state.study.chapters.find((c) => c.id === wanted) ?? state.study.chapters[0];
  if (first) await loadChapter(first.id);
  else startEmpty();
}

// ---------- playground ----------

let pgStudies = [];
const pgEl = (id) => document.getElementById(id);

function setPgStatus(html, isError = false) {
  const el = pgEl("pg-status");
  el.innerHTML = html;
  el.classList.toggle("error", isError);
}

function fillPgStudySelect() {
  const select = pgEl("pg-study");
  select.innerHTML =
    pgStudies.map((s) => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join("") +
    `<option value="new">＋ New study…</option>`;
  let last = null;
  try { last = localStorage.getItem(LAST_STUDY_KEY); } catch { /* ignore */ }
  if (last && pgStudies.some((s) => String(s.id) === last)) select.value = last;
  if (pgStudies.length === 0) select.value = "new";
  pgEl("pg-study-name").hidden = select.value !== "new";
  loadPgChapters();
}

let pgChapters = [];

// the chosen study's chapters: headings for the Chapter field, and the duplicate check
async function loadPgChapters() {
  const studyId = pgEl("pg-study").value;
  pgChapters = studyId === "new" ? [] : (await api(`/api/studies/${studyId}`).catch(() => ({ chapters: [] }))).chapters;
  pgEl("pg-headings").innerHTML = chapterHeadings(pgChapters).map((h) => `<option value="${escapeHtml(h)}"></option>`).join("");
}

async function openPlaygroundDialog() {
  if (state.setup) {
    showSavedNote("Press ✓ Done in the position editor first.", true);
    return;
  }
  if (state.editing) commitEdit();
  setPgStatus("");
  pgEl("pg-study-name").value = "";
  const suggestion = splitOpeningName(state.opening?.name);
  pgEl("pg-chapter-name").value = suggestion.section;
  pgEl("pg-variation-name").value = suggestion.name;
  try {
    pgStudies = (await api("/api/studies")).mine;
  } catch (err) {
    setPgStatus(escapeHtml(err.message), true);
  }
  fillPgStudySelect();
  pgEl("pg-dialog").showModal();
  pgEl("pg-chapter-name").focus();
}

async function onPlaygroundDialogClick(event) {
  const action = event.target.closest("[data-pg]")?.dataset.pg;
  if (action === "close") {
    pgEl("pg-dialog").close();
    return;
  }
  if (action !== "save") return;
  const button = event.target.closest("button");
  button.disabled = true;
  try {
    if (!pgEl("pg-chapter-name").value.trim()) throw new Error("Enter a name for the chapter.");
    const names = chapterPayload(pgEl("pg-chapter-name").value, pgEl("pg-variation-name").value);
    if (pgEl("pg-study").value !== "new" && duplicateOf(pgChapters, names)) {
      throw new Error(`"${names.section ? `${names.section} › ` : ""}${names.name}" already exists in this study.`);
    }
    let studyId = pgEl("pg-study").value;
    if (studyId === "new") {
      const studyName = pgEl("pg-study-name").value.trim();
      if (!studyName) throw new Error("Enter a name for the new study.");
      studyId = (await api("/api/studies", { method: "POST", body: JSON.stringify({ name: studyName }) })).id;
    }
    // the whole board: start position, main line, variations and comments
    const chapter = await api(`/api/studies/${studyId}/chapters`, {
      method: "POST",
      body: JSON.stringify({ ...names, start_fen: node("m0").fen, tree: serializeTree() }),
    });
    try { localStorage.setItem(LAST_STUDY_KEY, String(studyId)); } catch { /* ignore */ }
    markClean();
    setPgStatus(`✓ Saved – <a href="/study/${studyId}?chapter=${chapter.id}">open the chapter</a>`);
    showSavedNote(`✓ Saved as "${chapter.title ?? chapter.name}"`);
    pgStudies = (await api("/api/studies")).mine;
    fillPgStudySelect();
    pgEl("pg-study").value = String(studyId);
    pgEl("pg-study-name").hidden = true;
  } catch (err) {
    setPgStatus(escapeHtml(err.message), true);
  } finally {
    button.disabled = false;
  }
}

function newPlaygroundBoard() {
  if (state.dirty && !confirm("Start a new board? The current one is not saved.")) return;
  if (state.setup) exitSetup(false);
  startEmpty();
}

async function initPlayground() {
  let me;
  try {
    me = await api("/auth/me");
  } catch (err) {
    document.getElementById("review").innerHTML = `<div class="error-box">Could not load: ${escapeHtml(err.message)}</div>`;
    return;
  }
  applyProfileColor(me.player_username);
  loadSettings();
  state.canEdit = true;
  state.orientation = "white";
  createBoard();
  setPlanButton();
  setEvalButton();
  setTopButton();
  setupControls();
  setupPositionEditor();
  pgEl("pg-dialog").addEventListener("click", onPlaygroundDialogClick);
  pgEl("pg-study").addEventListener("change", () => {
    pgEl("pg-study-name").hidden = pgEl("pg-study").value !== "new";
    loadPgChapters();
  });
  pgEl("new-board-btn").addEventListener("click", newPlaygroundBoard);
  startEmpty();
  enterSetup();                       // the playground opens with the position editor
}

// ---------- start ----------
// ---------- deep analysis: live progress + in-place update ----------

const PROGRESS_POLL_MS = 3000;
const BUSY_STATUSES = new Set(["pending", "downloaded", "analyzing", "refining"]);
let progressTimer = null;

function progressElement() {
  let el = document.getElementById("deep-progress");
  if (!el) {
    el = document.createElement("div");
    el.id = "deep-progress";
    el.className = "deep-progress";
    el.hidden = true;
    el.innerHTML = '<span class="loader deep"></span><span class="loader-label"></span>';
    document.getElementById("game-title").insertAdjacentElement("afterend", el);
  }
  return el;
}

// update the bar in place (no innerHTML) so the animation/transition keeps running
function renderProgress(info) {
  const el = progressElement();
  if (!info || !BUSY_STATUSES.has(info.status)) {
    el.hidden = true;
    return;
  }
  const p = info.progress;
  el.hidden = false;
  el.classList.remove("done");
  el.title = p ? `Stockfish depth ${p.depth}: ${p.done}/${p.total} moves` : "Waiting in the analysis queue";
  const bar = el.querySelector(".loader");
  bar.classList.toggle("waiting", !p);
  bar.style.setProperty("--pct", `${p ? p.percent : 0}%`);
  el.querySelector(".loader-label").textContent = p
    ? `Deep analysis d${p.depth} · ${p.percent}%`
    : "Deep analysis queued…";
}

function showProgressDone(depth) {
  const el = progressElement();
  el.hidden = false;
  el.classList.add("done");
  el.title = "";
  const bar = el.querySelector(".loader");
  bar.classList.remove("waiting");
  bar.style.setProperty("--pct", "100%");
  el.querySelector(".loader-label").textContent = `✓ Updated to depth ${depth}`;
  setTimeout(() => { if (el.classList.contains("done")) el.hidden = true; }, 5000);
}

// replace the engine data of the main line; variations and comments stay untouched
function applyNewAnalysis(data) {
  state.data = data;
  const analysis = data.analysis ?? [];
  const classified = data.classification?.moves ?? [];
  node("m0").evalCp = analysis[0]?.eval_before ?? 0;
  for (let i = 1; i < state.mainline.length; i++) {
    const n = node(state.mainline[i]);
    const parent = node(state.mainline[i - 1]);
    const review = analysis[i - 1] ? { ...analysis[i - 1], ...(classified[i - 1] ?? {}) } : null;
    n.review = review;
    n.best = bestMoveSquares(parent.fen, review?.best_san);
    n.evalCp = review?.eval_after ?? parent.evalCp;
  }
}

async function reloadAnalysis() {
  try {
    const response = await fetch(`/games/${encodeURIComponent(gameId)}/review${profileQuery}`);
    if (!response.ok) return false;
    applyNewAnalysis(await response.json());
  } catch {
    return false;
  }
  renderTitle();
  renderSummary();
  renderTacticsPanel();
  renderMoveList();
  if (state.preview) renderGraph();   // don't interrupt a running book preview
  else goTo(state.current);           // same move, fresh bubbles / best-move arrow / eval bar
  loadBetterGames();                  // accuracy changed -> list may change
  return true;
}

async function pollProgress() {
  if (IS_STUDY) return;
  clearTimeout(progressTimer);
  const again = (ms = PROGRESS_POLL_MS) => { progressTimer = setTimeout(pollProgress, ms); };

  let info;
  try {
    const response = await fetch(`/games/${encodeURIComponent(gameId)}/progress`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    info = await response.json();
  } catch {
    return again(PROGRESS_POLL_MS * 3);
  }

  const busy = BUSY_STATUSES.has(info.status);
  if (info.analysis_depth !== state.data.analysis_depth) {
    if (state.editing) {            // don't wipe a comment being typed - try again shortly
      renderProgress(info);
      return again();
    }
    if (!(await reloadAnalysis())) return again();
    if (!busy) return showProgressDone(info.analysis_depth);
  }

  renderProgress(info);
  if (busy) again();
}


function loadSettings() {
  try { state.showPlan = localStorage.getItem(PLAN_KEY) === "1"; } catch { /* ignore */ }
  try { state.liveEval = localStorage.getItem(EVAL_KEY) !== "0"; } catch { /* ignore */ }
  try { state.showTop = localStorage.getItem(TOP_KEY) === "1"; } catch { /* ignore */ }
}

function createBoard() {
  state.ground = Chessground(document.getElementById("board"), {
    orientation: state.orientation,
    coordinates: true,
    animation: { enabled: true, duration: 200 },
    movable: {
      free: false,
      showDests: false,
      events: {
        after: onPieceDropped,
        afterNewPiece: () => updateSetupFen(),    // piece dragged in from the setup palette
      },
    },
    premovable: { enabled: false },
    draggable: { enabled: true, showGhost: true },
    events: { select: onSelect },
    drawable: {
      enabled: true,
      eraseOnClick: false,          // clicking pieces must not erase an idea drawing
      onChange: () => {
        if (state.ideaMode) {
          state.ideaDirty = true;
          setIdeaStatus("Unsaved changes");
        }
      },
      brushes: {
        // right-click drawings use brush "green" → we draw them purple (idea colour)
        green: { key: "g", color: "#9b59b6", opacity: 1, lineWidth: 10 },
        best: { key: "bst", color: "#15781B", opacity: 1, lineWidth: 10 },
        plan: { key: "pln", color: "#9b59b6", opacity: 0.55, lineWidth: 9 },
        idea: { key: "ida", color: "#8e44ad", opacity: 0.95, lineWidth: 11 },
        branchMain: { key: "brm", color: "#b8930c", opacity: 0.85, lineWidth: 8 },
        branchAlt: { key: "bra", color: "#f2dc7a", opacity: 0.85, lineWidth: 8 },
      },
    },
  });
}

async function init() {
  if (IS_PLAYGROUND) return initPlayground();
  if (IS_STUDY) return initStudy();
  const base = `/games/${encodeURIComponent(gameId)}`;
  let saved = null;
  try {
    const [reviewResponse, savedResponse] = await Promise.all([
      fetch(`${base}/review${profileQuery}`),
      fetch(`${base}/saved-analysis`),
    ]);
    if (!reviewResponse.ok) {
      throw new Error(reviewResponse.status === 404 ? "Analysis not available yet." : `HTTP ${reviewResponse.status}`);
    }
    state.data = await reviewResponse.json();
    if (savedResponse.ok) {
      const body = await savedResponse.json();
      saved = body.tree ? body : null;
    }
  } catch (err) {
    document.getElementById("review").innerHTML = `<div class="error-box">Could not load game: ${escapeHtml(err.message)}</div>`;
    return;
  }

  loadSettings();
  state.hasSaved = saved !== null;
  buildMainline(state.data.pgn, state.data.analysis);
  if (saved) applySavedTree(saved.tree);
  state.orientation = state.data.player_color ?? "white";

  createBoard();

  setPlanButton();
  setEvalButton();
  setTopButton();
  renderTitle();
  renderPlayers();
  renderSummary();
  renderTacticsPanel();
  renderMoveList();
  setupControls();
  setupStudyDialog();
  goTo("m0");


  if (saved) {
    const when = parseUtc(saved.updated_at);
    showSavedNote(`Saved analysis loaded (${when.toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })})`);
  }

  loadOpening();
  pollProgress();          // deep-analysis progress - needs state.data, so only after init
}
loadBetterGames();
loadGameNav();
setupReturnLink();
init();