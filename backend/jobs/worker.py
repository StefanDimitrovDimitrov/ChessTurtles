import itertools
import logging
import queue
import threading

from backend.jobs import pipeline

log = logging.getLogger("chess_review.worker")

# Lanes - a lower number is always analyzed first:
PRIORITY_LIVE = 0        # no analysis yet, played today: quick d12 pass (then the deep pass)
PRIORITY_QUICK = 1       # no analysis yet, older game: its d12 pass
PRIORITY_REFINE = 2      # d18 deep passes (after a quick pass, or the manual "d18" button)
PRIORITY_BACKGROUND = 3  # anything else
_STOP = -1

_queue: queue.PriorityQueue = queue.PriorityQueue()
_counter = itertools.count()          # FIFO order inside the same priority
_queued: dict[str, int] = {}          # game_id -> best priority currently queued
_lock = threading.Lock()
_thread: threading.Thread | None = None


def enqueue(game_id: str, priority: int = PRIORITY_BACKGROUND) -> None:
    with _lock:
        current = _queued.get(game_id)
        if current is not None and current <= priority:
            return  # already queued with the same or better priority
        _queued[game_id] = priority
    _queue.put((priority, next(_counter), game_id))


def size() -> int:
    with _lock:
        return len(_queued)


def _run() -> None:
    while True:
        priority, _, game_id = _queue.get()
        if priority == _STOP:
            break
        with _lock:
            if _queued.get(game_id) != priority:
                continue  # stale entry: the game was re-queued with a better priority
            del _queued[game_id]
        try:
            pipeline.process_game(game_id, priority)
        except Exception:
            log.exception("Processing of game %s crashed", game_id)
            pipeline.mark_failed(game_id)


def start() -> None:
    global _thread
    if _thread and _thread.is_alive():
        return
    _thread = threading.Thread(target=_run, name="analysis-worker", daemon=True)
    _thread.start()


def stop() -> None:
    _queue.put((_STOP, -1, ""))
    if _thread:
        _thread.join(timeout=5)