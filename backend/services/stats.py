"""Statistics across all tracked players (the /stats page)."""
import logging
import re
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Query
from sqlalchemy import func, or_
from sqlmodel import Session, col, select

from backend.services.auth import CurrentUser
from backend.engine.classify import CATEGORIES, CLASSIFY_VERSION, classify_game
from backend.db.session import SessionDep
from backend.db.models import STATUS_ANALYZED, STATUS_REFINING, Game, Player
from backend.engine.openings import opening_book
from backend.engine.tactics import DESCRIPTIONS, LABELS, MOTIFS

log = logging.getLogger("chess_review.stats")
router = APIRouter(prefix="/api", tags=["stats"])

FAMILY_WORDS = {"Opening", "Defense", "Defence", "Game", "Gambit", "Attack", "System"}
QUALITY = ["brilliant", "great", "best", "inaccuracy", "mistake", "miss", "blunder"]


# ---------- per-game move categories (stored once, used by the stats) ----------

def move_counts_for(pgn: str | None, analysis: list[dict] | None, depth: int | None = None) -> dict | None:
    """{"white": {category: n}, "black": {...}} - same categories as Game Review."""
    if not pgn or not analysis:
        return None
    book_plies: set[int] = set()
    if opening_book.loaded:
        try:
            book_plies = set(opening_book.match(pgn)["book_plies"])
        except Exception:
            log.exception("Opening match failed while counting moves")
    return classify_game(pgn, analysis, book_plies, depth)["counts"]


def fill_missing_counts(session: Session, games: list[Game]) -> None:
    """Games without counts, or counted with older classification rules, are (re)counted once."""
    changed = 0
    for g in games:
        if g.analysis and (g.move_counts or {}).get("v") != CLASSIFY_VERSION:
            g.move_counts = move_counts_for(g.pgn, g.analysis, g.analysis_depth)
            session.add(g)
            changed += 1
    if changed:
        session.commit()
        log.info("Stored move categories for %d older game(s)", changed)


# ---------- helpers ----------

def opening_family(name: str | None) -> str:
    if not name:
        return "Unknown opening"
    words = name.split(" ")
    for i, w in enumerate(words):
        if w in FAMILY_WORDS:
            return " ".join(words[: i + 1])
    return " ".join(words[:2])


def outcome(result: str | None, color: str) -> str | None:
    if result == "1/2-1/2":
        return "draw"
    if result in ("1-0", "0-1"):
        white_won = result == "1-0"
        return "win" if (color == "white") == white_won else "loss"
    return None


def wdl() -> dict:
    return {"games": 0, "wins": 0, "draws": 0, "losses": 0}


def add_result(bucket: dict, res: str | None) -> None:
    bucket["games"] += 1
    if res == "win":
        bucket["wins"] += 1
    elif res == "draw":
        bucket["draws"] += 1
    elif res == "loss":
        bucket["losses"] += 1


def score(bucket: dict) -> float | None:
    decided = bucket["wins"] + bucket["draws"] + bucket["losses"]
    return round(100 * (bucket["wins"] + 0.5 * bucket["draws"]) / decided, 1) if decided else None


def avg(values: list[float]) -> float | None:
    return round(sum(values) / len(values), 1) if values else None


def local(dt: datetime) -> datetime:
    """Server time zone (your PC) - used for 'game of the day'."""
    aware = dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)
    return aware.astimezone()


# ---------- the endpoint ----------

@router.get("/stats")
def stats(
    user: CurrentUser,
    session: SessionDep,
    players: str | None = Query(default=None, description="comma-separated usernames; empty = all"),
    time_classes: str | None = Query(default=None, description="comma-separated, e.g. blitz,rapid"),
    days: int | None = Query(default=None, ge=1, le=3650, description="only the last N days"),
):
    tracked = session.exec(select(Player).where(Player.active == True)).all()  # noqa: E712
    names = {p.username: p.display_name for p in tracked}
    wanted = [u.strip().lower() for u in (players or "").split(",") if u.strip()] or list(names)
    wanted = [u for u in wanted if u in names]
    classes = [t.strip() for t in (time_classes or "").split(",") if t.strip()]

    query = select(Game).where(
        col(Game.pgn).is_not(None),
        or_(func.lower(Game.white_username).in_(wanted), func.lower(Game.black_username).in_(wanted)),
    )
    if classes:
        query = query.where(col(Game.time_class).in_(classes))
    all_time_query = query                                # streaks ignore the period filter
    if days:
        query = query.where(Game.end_time >= datetime.now(timezone.utc) - timedelta(days=days))
    games = session.exec(query.order_by(col(Game.end_time))).all()
    all_time_games = session.exec(all_time_query.order_by(col(Game.end_time))).all() if days else games
    fill_missing_counts(session, games)

    # one "row" per (game, tracked player in it) - a game between two of us counts for both
    rows = []
    for g in games:
        for color, username in (("white", g.white_username), ("black", g.black_username)):
            u = (username or "").lower()
            if u not in wanted or g.end_time is None:
                continue
            accuracy = g.white_accuracy if color == "white" else g.black_accuracy
            opponent = g.black_username if color == "white" else g.white_username
            rows.append({
                "game": g,
                "player": u,
                "color": color,
                "result": outcome(g.result, color),
                "accuracy": accuracy,
                "counts": (g.move_counts or {}).get(color),
                "first_error": (g.move_counts or {}).get("first_error"),
                "end_reason": end_reason(g.pgn),
                "final_eval": final_eval(g.analysis, color),
                "tactics": ((g.move_counts or {}).get("tactics") or {}).get(color),
                "rating": g.white_rating if color == "white" else g.black_rating,
                "opponent": opponent,
                "opponent_is_friend": (opponent or "").lower() in names,
                "when": local(g.end_time),
            })

    by_player: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        by_player[r["player"]].append(r)

    return {
        "players": [{"username": u, "display_name": names[u]} for u in wanted],
        "filters": {"time_classes": classes, "days": days},
        "overview": {u: overview(by_player[u]) for u in wanted},
        "accuracy_by_type": {u: accuracy_by_type(by_player[u]) for u in wanted},
        "move_quality": {u: move_quality(by_player[u]) for u in wanted},
        "rating_history": {u: rating_history(by_player[u]) for u in wanted},
        "openings": openings(rows),
        "streaks": {u: streaks(by_player[u]) for u in wanted},
        "streaks_by_type": longest_win_streaks(all_time_games, wanted),
        "time_losses": {"players": {u: time_stats(by_player[u]) for u in wanted}},
        "tactics": {"motifs": [{"key": k, "label": LABELS[k], "description": DESCRIPTIONS[k]} for k in MOTIFS],
                    **{u: tactic_totals(by_player[u]) for u in wanted}},
        "first_error": {u: {"all": first_error(by_player[u]), "by_type": per_type(by_player[u], first_error)}
                        for u in wanted},
        "game_of_the_day": game_of_the_day(rows, names),
    }


# ---------- sections ----------

def overview(rows: list[dict]) -> dict:
    total, white, black = wdl(), wdl(), wdl()
    for r in rows:
        add_result(total, r["result"])
        add_result(white if r["color"] == "white" else black, r["result"])
    accs = [r["accuracy"] for r in rows if r["accuracy"] is not None]
    latest: dict[str, int] = {}
    for r in rows:                                     # rows are in time order -> last one wins
        if r["rating"]:
            latest[r["game"].time_class or "unknown"] = r["rating"]
    return {
        **total,
        "score": score(total),
        "white": {**white, "score": score(white)},
        "black": {**black, "score": score(black)},
        "accuracy": avg(accs),
        "accuracy_in_wins": avg([r["accuracy"] for r in rows if r["result"] == "win" and r["accuracy"] is not None]),
        "accuracy_in_losses": avg([r["accuracy"] for r in rows if r["result"] == "loss" and r["accuracy"] is not None]),
        "analyzed": len(accs),
        "ratings": latest,
    }


def accuracy_by_type(rows: list[dict]) -> dict:
    values: dict[str, list[float]] = defaultdict(list)
    for r in rows:
        if r["accuracy"] is not None:
            values[r["game"].time_class or "unknown"].append(r["accuracy"])
    return {tc: {"accuracy": avg(v), "games": len(v)} for tc, v in values.items()}


def move_quality(rows: list[dict]) -> dict:
    counted = [r["counts"] for r in rows if r["counts"]]
    if not counted:
        return {"games": 0, "per_game": {c: None for c in QUALITY}, "totals": {c: 0 for c in QUALITY}}
    totals = {c: sum(cnt.get(c, 0) for cnt in counted) for c in CATEGORIES}
    return {
        "games": len(counted),
        "per_game": {c: round(totals[c] / len(counted), 2) for c in QUALITY},
        "totals": {c: totals[c] for c in QUALITY},
    }


def rating_history(rows: list[dict]) -> dict:
    history: dict[str, list] = defaultdict(list)
    for r in rows:
        if r["rating"]:
            history[r["game"].time_class or "unknown"].append([r["game"].end_time.isoformat(), r["rating"]])
    return history


def openings(rows: list[dict]) -> dict:
    """Per color: opening family -> totals, per player, and its variations."""
    out = {}
    for color in ("white", "black"):
        families: dict[str, dict] = {}
        for r in rows:
            if r["color"] != color:
                continue
            g = r["game"]
            fam_name = opening_family(g.opening_name)
            fam = families.setdefault(fam_name, {
                "name": fam_name, **wdl(), "acc": [], "players": {}, "variations": {},
            })
            add_result(fam, r["result"])
            if r["accuracy"] is not None:
                fam["acc"].append(r["accuracy"])
            p = fam["players"].setdefault(r["player"], {**wdl(), "acc": []})
            add_result(p, r["result"])
            if r["accuracy"] is not None:
                p["acc"].append(r["accuracy"])
            var_name = g.opening_name or fam_name
            v = fam["variations"].setdefault(var_name, {"name": var_name, "eco": g.eco, **wdl(), "acc": []})
            add_result(v, r["result"])
            if r["accuracy"] is not None:
                v["acc"].append(r["accuracy"])

        def finish(bucket: dict) -> dict:
            acc = bucket.pop("acc")
            bucket["accuracy"] = avg(acc)
            bucket["score"] = score(bucket)
            return bucket

        result = []
        for fam in families.values():
            fam["players"] = {u: finish(p) for u, p in fam["players"].items()}
            fam["variations"] = sorted((finish(v) for v in fam["variations"].values()),
                                       key=lambda v: v["games"], reverse=True)
            result.append(finish(fam))
        out[color] = sorted(result, key=lambda f: f["games"], reverse=True)
    return out


def streaks(rows: list[dict]) -> dict:
    best = {"win": 0, "loss": 0}
    current_type, current_len = None, 0
    for r in rows:                                     # time order
        res = r["result"]
        if res in ("win", "loss") and res == current_type:
            current_len += 1
        elif res in ("win", "loss"):
            current_type, current_len = res, 1
        else:                                          # a draw ends both streaks
            current_type, current_len = None, 0
        if current_type:
            best[current_type] = max(best[current_type], current_len)
    return {
        "longest_win": best["win"],
        "longest_loss": best["loss"],
        "current": {"type": current_type, "length": current_len} if current_type else None,
    }


def per_type(rows: list[dict], fn) -> dict:
    """Run a section function separately for each game type (rows keep their time order)."""
    groups: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        groups[r["game"].time_class or "unknown"].append(r)
    return {tc: fn(group) for tc, group in groups.items()}


def longest_win_streaks(games: list[Game], wanted: list[str]) -> dict:
    """All-time longest win streak per player and game type (games in time order)."""
    best: dict[str, dict[str, int]] = {u: {} for u in wanted}
    run: dict[tuple[str, str], int] = defaultdict(int)
    for g in games:
        tc = g.time_class or "unknown"
        for color, username in (("white", g.white_username), ("black", g.black_username)):
            u = (username or "").lower()
            if u not in best:
                continue
            key = (u, tc)
            run[key] = run[key] + 1 if outcome(g.result, color) == "win" else 0
            best[u][tc] = max(best[u].get(tc, 0), run[key])
    return best


def tactic_totals(rows: list[dict]) -> dict:
    """Motif counts per kind (played / missed / fallen for) over the analyzed games."""
    counted = [r["tactics"] for r in rows if r["tactics"] is not None]
    out = {"games": len(counted)}
    for kind in ("played", "missed", "fallen"):
        out[kind] = {m: sum(t[kind].get(m, 0) for t in counted) for m in MOTIFS}
    return out


# ---------- games decided by the clock ----------

TERMINATION_RE = re.compile(r'\[Termination "([^"]*)"\]')
CLEARLY = 100            # centipawns: +1.0 or more = "better", -1.0 or less = "worse"


def end_reason(pgn: str | None) -> str | None:
    """How the game ended, from chess.com's PGN header, e.g. "Stefan_Dimitrov won on time"."""
    m = TERMINATION_RE.search(pgn or "")
    if not m:
        return None
    text = m.group(1).lower()
    if "on time" in text or "timeout vs" in text:
        return "time"
    for word, reason in (("resignation", "resignation"), ("checkmate", "checkmate"), ("abandoned", "abandoned")):
        if word in text:
            return reason
    return "draw" if "drawn" in text else "other"


def final_eval(analysis: list[dict] | None, color: str) -> int | None:
    """Engine evaluation after the last move, from this player's point of view (centipawns)."""
    if not analysis:
        return None
    cp = analysis[-1].get("eval_after")
    return None if cp is None else (cp if color == "white" else -cp)


def eval_bucket(cp: int | None) -> str:
    if cp is None:
        return "unknown"
    return "better" if cp >= CLEARLY else "worse" if cp <= -CLEARLY else "equal"


def time_stats(rows: list[dict]) -> dict:
    lost = [r for r in rows if r["result"] == "loss" and r["end_reason"] == "time"]
    won = [r for r in rows if r["result"] == "win" and r["end_reason"] == "time"]
    losses = sum(1 for r in rows if r["result"] == "loss")
    buckets = lambda group: {b: sum(1 for r in group if eval_bucket(r["final_eval"]) == b)
                             for b in ("better", "equal", "worse", "unknown")}
    def summary(group: list[dict]) -> dict:
        lost_n = sum(1 for r in group if r["result"] == "loss" and r["end_reason"] == "time")
        won_n = sum(1 for r in group if r["result"] == "win" and r["end_reason"] == "time")
        loss_n = sum(1 for r in group if r["result"] == "loss")
        win_n = sum(1 for r in group if r["result"] == "win")
        return {
            "games": len(group), "losses": loss_n, "wins": win_n,
            "lost_on_time": lost_n, "lost_pct_of_losses": round(100 * lost_n / loss_n, 1) if loss_n else None,
            "won_on_time": won_n, "won_pct_of_wins": round(100 * won_n / win_n, 1) if win_n else None,
            # the position when the flag fell, from the player's side
            "lost_from": buckets([r for r in group if r["result"] == "loss" and r["end_reason"] == "time"]),
            "won_from": buckets([r for r in group if r["result"] == "win" and r["end_reason"] == "time"]),
        }

    # every combination of the panel's quick filters: "<time class or all>|<color or all>"
    groups: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        tc = r["game"].time_class or "unknown"
        for key in (f"all|all", f"{tc}|all", f"all|{r['color']}", f"{tc}|{r['color']}"):
            groups[key].append(r)
    return {**summary(rows), "views": {key: summary(group) for key, group in groups.items()}}


def painful_time_losses(rows: list[dict], names: dict[str, str], limit: int = 8) -> list[dict]:
    """Games lost on time while clearly better - the most painful first."""
    lost = [r for r in rows if r["result"] == "loss" and r["end_reason"] == "time"
            and r["final_eval"] is not None and r["final_eval"] >= CLEARLY]
    lost.sort(key=lambda r: r["final_eval"], reverse=True)
    return [{
        "game_id": r["game"].id,
        "player": r["player"],
        "player_name": names.get(r["player"], r["player"]),
        "opponent": r["opponent"],
        "eval": r["final_eval"],
        "time_class": r["game"].time_class,
        "end_time": r["game"].end_time,
    } for r in lost[:limit]]


def first_error(rows: list[dict]) -> dict:
    """Of the analyzed games where somebody made a mistake / miss / blunder,
    how often was the tracked player the first one to go wrong."""
    analyzed = [r for r in rows if r["counts"] is not None]
    decided = [r for r in analyzed if r["first_error"] is not None]
    first = sum(1 for r in decided if r["first_error"] == r["color"])
    return {
        "games": len(decided),                       # games where somebody erred
        "first": first,                              # ...and it was this player first
        "pct": round(100 * first / len(decided), 1) if decided else None,
        "clean": len(analyzed) - len(decided),       # nobody made a mistake at all
    }


def game_of_the_day(rows: list[dict], names: dict[str, str]) -> dict | None:
    """Latest day with analyzed games: most brilliant moves, then the player's accuracy."""
    analyzed = [r for r in rows if r["accuracy"] is not None and r["counts"] is not None
                and r["game"].status in (STATUS_ANALYZED, STATUS_REFINING)]
    if not analyzed:
        return None
    day = max(r["when"].date() for r in analyzed)
    candidates = [r for r in analyzed if r["when"].date() == day]
    best = max(candidates, key=lambda r: (r["counts"].get("brilliant", 0), r["accuracy"]))
    g = best["game"]
    return {
        "date": day.isoformat(),
        "is_today": day == datetime.now().astimezone().date(),
        "game_id": g.id,
        "player": best["player"],
        "player_name": names.get(best["player"], best["player"]),
        "color": best["color"],
        "opponent": best["opponent"],
        "result": best["result"],
        "accuracy": best["accuracy"],
        "brilliant": best["counts"].get("brilliant", 0),
        "great": best["counts"].get("great", 0),
        "blunders": best["counts"].get("blunder", 0),
        "time_class": g.time_class,
        "opening_name": g.opening_name,
        "candidates": len(candidates),
    }
