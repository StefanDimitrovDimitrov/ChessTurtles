"""In-memory progress of the analysis currently running (one worker, so tiny)."""
import threading

_lock = threading.Lock()
_progress: dict[str, dict] = {}


def update(game_id: str, depth: int, done: int, total: int) -> None:
    with _lock:
        _progress[game_id] = {
            "depth": depth,
            "done": done,
            "total": total,
            "percent": round(100 * done / total) if total else 0,
        }


def clear(game_id: str) -> None:
    with _lock:
        _progress.pop(game_id, None)


def get(game_id: str) -> dict | None:
    with _lock:
        p = _progress.get(game_id)
        return dict(p) if p else None