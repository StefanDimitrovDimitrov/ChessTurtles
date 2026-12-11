import logging
import threading
import time
from dataclasses import asdict
from datetime import datetime, timedelta, timezone

import chess
import httpx
from sqlmodel import Session
from backend.services.players import active_usernames, as_utc
from backend.jobs import progress
from backend.engine.analyzer import THRESHOLDS, analyze_pgn
from backend.services.app_settings import get_or_create_settings
from backend.jobs.chesscom_downloader import find_game, opening_name, read_pgn_headers
from backend.engine.classify import side_accuracy
from backend.services.stats import move_counts_for
from backend.config import CHESS_USERNAME, QUICK_DEPTH
from backend.services.players import active_usernames
from backend.db.session import engine
from backend.db.models import (
    STATUS_ANALYZED, STATUS_ANALYZING, STATUS_FAILED, STATUS_REFINING, Game,
)
from backend.config import CHESS_USERNAME, QUICK_DEPTH, QUICK_ONLY_TIME_CLASSES, RECENT_HOURS
log = logging.getLogger("chess_review.pipeline")
DOWNLOAD_ATTEMPTS = 2           # quick tries inside one worker turn (the worker must not wait long)
DOWNLOAD_RETRY_SECONDS = 3
# chess.com's public archive shows a finished game only after a few minutes.
# Until then the game stays queued and is tried again every ARCHIVE_RETRY_SECONDS;
# only a game still missing after ARCHIVE_WAIT_SECONDS is treated as "watched, not played".
ARCHIVE_RETRY_SECONDS = 45
ARCHIVE_WAIT_SECONDS = 20 * 60
_waiting_since: dict[str, float] = {}       # game id -> first time it was missing from the archive


def fill_from_api(game: Game, data: dict, perspective: str = CHESS_USERNAME) -> None:
    white, black = data["white"], data["black"]
    headers = read_pgn_headers(data["pgn"])

    game.pgn = data["pgn"]
    game.end_time = datetime.fromtimestamp(data["end_time"], tz=timezone.utc)
    game.time_class = data.get("time_class")
    game.white_username = white["username"]
    game.white_rating = white.get("rating")
    game.black_username = black["username"]
    game.black_rating = black.get("rating")
    game.result = headers.get("Result")
    game.eco = headers.get("ECO")
    game.opening_name = opening_name(headers)
    is_white = white["username"].lower() == perspective.lower()
    game.player_color = "white" if is_white else "black"


def summarize(analysis: list[dict], color: str) -> dict:
    moves = [m for m in analysis if m["color"] == color]
    avg_loss = sum(m["loss"] for m in moves) / len(moves) if moves else 0
    counts = {label: sum(m["label"] == label for m in moves) for _, label in THRESHOLDS}
    return {"color": color, "moves": len(moves), "avgLoss": round(avg_loss), **counts}


def mark_failed(game_id: str) -> None:
    progress.clear(game_id)
    with Session(engine) as session:
        game = session.get(Game, game_id)
        if game:
            # a failed deep pass / re-analysis keeps the previous analysis usable
            game.status = STATUS_ANALYZED if game.analysis else STATUS_FAILED
            session.add(game)
            session.commit()

def _retry_download(game_id: str, priority: int) -> None:
    """Timer callback: queue the game again - unless the poller downloaded it meanwhile."""
    from backend.jobs.worker import enqueue  # avoid circular import
    with Session(engine) as session:
        game = session.get(Game, game_id)
        still_missing = game is not None and game.pgn is None
    if still_missing:
        enqueue(game_id, priority)
    else:
        _waiting_since.pop(game_id, None)


def discard_unknown_game(game_id: str) -> None:
    """Remove a game reported by the userscript that is not in the player's archive.

    Usually a game we only watched. If it was really ours and chess.com was just slow,
    the poller re-inserts it as a missing game later.
    """
    with Session(engine) as session:
        game = session.get(Game, game_id)
        if game is not None and game.pgn is None and game.analysis is None:
            session.delete(game)
            session.commit()
    log.info("Game %s is still not in any tracked player's archive after %d min - removed (watched game?). "
             "The poller will re-add it if it shows up later.", game_id, ARCHIVE_WAIT_SECONDS // 60)


def today_start_utc() -> datetime:
    """Local midnight (server time zone) as a UTC timestamp."""
    now = datetime.now().astimezone()
    return now.replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


def is_recent(game: Game) -> bool:
    """Ended within the last RECENT_HOURS (or just reported, not downloaded yet) -> worth the full d18 pass.
    A rolling window, so a late-evening game still gets its deep pass after midnight."""
    if game.end_time is None:
        return True
    return as_utc(game.end_time) >= datetime.now(timezone.utc) - timedelta(hours=RECENT_HOURS)

def process_game(game_id: str, priority: int | None = None) -> None:
    from backend.jobs.worker import PRIORITY_LIVE, PRIORITY_REFINE, enqueue  # avoid circular import

    # 1. do we need to download? (short session - never sleep while holding the DB)
    with Session(engine) as session:
        game = session.get(Game, game_id)
        if game is None:
            return
        needs_download = game.pgn is None

    found = download_with_retry(game_id) if needs_download else None
    if needs_download and found is None:
        first = _waiting_since.setdefault(game_id, time.monotonic())
        waited = time.monotonic() - first
        if waited < ARCHIVE_WAIT_SECONDS:
            # not in chess.com's archive yet - try again a bit later, without blocking the worker
            log.info("Game %s not in the chess.com archive yet (waiting %ds) - trying again in %ds",
                     game_id, int(waited), ARCHIVE_RETRY_SECONDS)
            timer = threading.Timer(ARCHIVE_RETRY_SECONDS, _retry_download,
                                    args=(game_id, priority if priority is not None else PRIORITY_LIVE))
            timer.daemon = True
            timer.start()
            return
        _waiting_since.pop(game_id, None)
        discard_unknown_game(game_id)
        return
    _waiting_since.pop(game_id, None)
    data, owner = found if found else (None, None)   # owner = tracked player whose archive has the game

    # 2. store data, decide which pass to run
    with Session(engine) as session:
        game = session.get(Game, game_id)
        if game is None:
            return
        if data is not None and game.pgn is None:
            fill_from_api(game, data, owner)

        settings_depth = get_or_create_settings(session).default_depth
        if game.requested_depth:                                  # manual "d18" button / re-analysis
            full_depth = game.requested_depth
        elif game.time_class in QUICK_ONLY_TIME_CLASSES:          # bullet: quick depth is enough
            full_depth = min(QUICK_DEPTH, settings_depth)
        elif is_recent(game):                                     # last 24 h: quick, then deep
            full_depth = settings_depth
        else:                                                     # older game: quick depth only
            full_depth = min(QUICK_DEPTH, settings_depth)

        quick = priority == PRIORITY_LIVE and game.analysis is None and QUICK_DEPTH < full_depth
        depth = QUICK_DEPTH if quick else full_depth
        game.status = STATUS_REFINING if game.analysis else STATUS_ANALYZING
        session.add(game)
        session.commit()
        pgn, color = game.pgn, game.player_color
        players = f"{game.white_username} vs {game.black_username}"

    # 3. analyze (outside any DB session)
    pass_name = "quick" if quick else "deep"
    log.info("Analyzing game %s (%s) - %s pass at depth %d...", game_id, players, pass_name, depth)
    started = time.perf_counter()
    progress.update(game_id, depth, 0, 1)

    try:
        reviews = analyze_pgn(
            pgn, depth=depth,
            on_progress=lambda done, total: progress.update(game_id, depth, done, total),
        )
    except chess.engine.EngineTerminatedError:
        # Stockfish was killed (server stopped / restarted) - not the game's fault.
        # Leave the status as it is: requeue_unfinished() resumes it on the next start.
        progress.clear(game_id)
        log.warning("Analysis of game %s interrupted (engine stopped) - will resume on restart", game_id)
        return
    except TimeoutError:
        # Stockfish stopped answering - give up on this game so the queue keeps moving
        progress.clear(game_id)
        log.error("Analysis of game %s timed out (Stockfish not responding) - press Retry later", game_id)
        mark_failed(game_id)
        return
    except Exception:
        log.exception("Analysis of game %s failed", game_id)
        mark_failed(game_id)
        return

    # 4. save
    analysis = [asdict(r) for r in reviews]
    accuracy = side_accuracy(analysis)
    with Session(engine) as session:
        game = session.get(Game, game_id)
        game.analysis = analysis
        game.analysis_depth = depth
        game.analyzed_at = datetime.now(timezone.utc)
        game.white_accuracy, game.black_accuracy = accuracy["white"], accuracy["black"]
        game.move_counts = move_counts_for(pgn, analysis, depth)
        if not quick and game.requested_depth == depth:
            game.requested_depth = None
        game.status = STATUS_REFINING if quick else STATUS_ANALYZED
        session.add(game)
        session.commit()
    progress.clear(game_id)

    s = summarize(analysis, color)
    log.info(
        "Game %s %s pass (d%d) done in %.1fs - %s: avg loss %d cp, %d blunders, %d mistakes, %d inaccuracies",
        game_id, pass_name, depth, time.perf_counter() - started, color,
        s["avgLoss"], s["blunder"], s["mistake"], s["inaccuracy"],
    )

    # 5. a quick pass is always followed by the deep pass
    if quick:
        enqueue(game_id, PRIORITY_REFINE)


def find_in_archives(game_id: str) -> tuple[dict, str] | None:
    for username in active_usernames():
        data = find_game(username, game_id)
        if data is not None:
            return data, username
    return None


def download_with_retry(game_id: str) -> tuple[dict, str] | None:
    for attempt in range(1, DOWNLOAD_ATTEMPTS + 1):
        try:
            found = find_in_archives(game_id)
        except httpx.HTTPError as exc:
            log.warning("Download of game %s failed (attempt %d/%d): %s", game_id, attempt, DOWNLOAD_ATTEMPTS, exc)
            found = None
        if found is not None:
            return found
        if attempt < DOWNLOAD_ATTEMPTS:
            log.info("Game %s not in any archive yet (attempt %d/%d), retrying in %ds",
                     game_id, attempt, DOWNLOAD_ATTEMPTS, DOWNLOAD_RETRY_SECONDS)
            time.sleep(DOWNLOAD_RETRY_SECONDS)
    return None

