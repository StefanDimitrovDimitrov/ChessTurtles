import asyncio
import logging
import time
from datetime import datetime, timezone

import httpx
from sqlmodel import Session

from backend.jobs import worker
from backend.jobs.chesscom_downloader import fetch_month, months_to_check, parse_game_url
from backend.config import POLL_INTERVAL_SECONDS
from backend.db.session import engine
from backend.db.models import STATUS_DOWNLOADED, Game, Player
from backend.jobs.pipeline import fill_from_api
from backend.services.players import active_players, as_utc

log = logging.getLogger("chess_review.poller")

BACKFILL_PAUSE_SECONDS = 1   # be polite to the chess.com API between months
LIVE_WINDOW_SECONDS = 3600   # games that ended within the last hour count as "just played"


def months_between(start: datetime, end: datetime) -> list[tuple[int, int]]:
    """All (year, month) pairs from start to end, inclusive."""
    months, (y, m) = [], (start.year, start.month)
    while (y, m) <= (end.year, end.month):
        months.append((y, m))
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return months


def insert_missing(
    archive: list[dict],
    username: str,
    since: datetime,
    priority: int,
    time_classes: set[str] | None = None,
) -> int:
    """Store archive games we don't have yet (or have without PGN) and queue them.
    A game between two tracked players is stored only once (the id is the key).
    Live priority is only used for games that ended recently; older ones go to the background."""
    jobs: list[tuple[str, int]] = []
    archive = sorted(archive, key=lambda d: d["end_time"], reverse=True)   # newest first
    now = datetime.now(timezone.utc)

    with Session(engine) as session:
        for data in archive:
            ended = datetime.fromtimestamp(data["end_time"], tz=timezone.utc)
            if ended < since:
                continue
            if time_classes and data.get("time_class") not in time_classes:
                continue
            game_type, game_id = parse_game_url(data["url"])
            game = session.get(Game, game_id)
            if game is not None and game.pgn is not None:
                continue                                 # already have it (maybe via a friend)

            if game is None:
                game = Game(id=game_id, game_type=game_type, url=data["url"])
            fill_from_api(game, data, username)
            game.status = STATUS_DOWNLOADED
            session.add(game)

            recent = (now - ended).total_seconds() <= LIVE_WINDOW_SECONDS
            # older games only need their d12 pass - after today's games, before any d18 pass
            jobs.append((game_id, priority if recent else worker.PRIORITY_QUICK))
        session.commit()

    for game_id, game_priority in jobs:                  # enqueue only after commit
        worker.enqueue(game_id, game_priority)
    return len(jobs)


# ---------- regular polling (all active players) ----------

def poll_player(username: str, since: datetime) -> int:
    months = [
        (y, m) for y, m in months_to_check(datetime.now(timezone.utc))
        if (y, m) >= (since.year, since.month)
    ]
    archive: list[dict] = []
    for year, month in months:
        archive.extend(fetch_month(username, year, month))
    return insert_missing(archive, username, since, worker.PRIORITY_LIVE)


def poll_once() -> int:
    total = 0
    for username, since in active_players():
        try:
            count = poll_player(username, since)
        except httpx.HTTPError as exc:
            log.warning("Poll of %s failed: %s", username, exc)
            continue
        if count:
            log.info("Poll: %d new game(s) for %s", count, username)
        total += count
    return total


async def poll_forever() -> None:
    while True:
        try:
            count = await asyncio.to_thread(poll_once)
            log.info("Poll done: %d new game(s)", count)
        except Exception:
            log.exception("Poll crashed")
        await asyncio.sleep(POLL_INTERVAL_SECONDS)


# ---------- one-off backfill ----------

def backfill(since: datetime, time_classes: list[str] | None = None,
             usernames: list[str] | None = None) -> int:
    """Import all games since `since` (background priority = deep pass only).
    `usernames=None` means all active players."""
    since = as_utc(since)
    wanted = set(time_classes) if time_classes else None
    players = [u for u, _ in active_players()]
    if usernames:
        selected = {u.lower() for u in usernames}
        players = [u for u in players if u in selected]
    months = list(reversed(months_between(since, datetime.now(timezone.utc))))

    total = 0
    for username in players:
        log.info("Backfill %s: %d month(s) since %s", username, len(months), since.date())
        for year, month in months:
            try:
                archive = fetch_month(username, year, month)
            except httpx.HTTPError as exc:
                log.warning("Backfill %s %04d-%02d failed (%s) - skipped", username, year, month, exc)
                continue
            count = insert_missing(archive, username, since, worker.PRIORITY_QUICK, wanted)
            total += count
            log.info("Backfill %s %04d-%02d -> %d new game(s)", username, year, month, count)
            time.sleep(BACKFILL_PAUSE_SECONDS)

        with Session(engine) as session:               # remember how far back this player goes
            player = session.get(Player, username)
            if player and since < as_utc(player.import_since):
                player.import_since = since
                session.add(player)
                session.commit()

    log.info("Backfill finished: %d game(s) queued", total)
    return total