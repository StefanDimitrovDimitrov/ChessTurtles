import logging
import threading
from collections import OrderedDict

import chess
import chess.engine

from backend.engine.analyzer import EVAL_CAP, MATE_SCORE
from backend.config import ENGINE_THREADS, STOCKFISH_PATH

log = logging.getLogger("chess_review.live_engine")

CACHE_SIZE = 5000


class StaleRequest(Exception):
    """The page has moved on to another position - this engine work is no longer wanted."""


def score_to_dict(score: chess.engine.PovScore) -> dict:
    white = score.white()
    cp = white.score(mate_score=MATE_SCORE)
    return {"cp": max(-EVAL_CAP, min(EVAL_CAP, cp)), "mate": white.mate()}


class LiveEngine:
    """One long-running Stockfish process for interactive evaluations."""

    def __init__(self) -> None:
        self._engine: chess.engine.SimpleEngine | None = None
        self._lock = threading.Lock()  # one search at a time
        self._cache: OrderedDict[tuple[str, str, int], dict] = OrderedDict()
        self._plan_cache: OrderedDict[tuple[str, int], dict] = OrderedDict()
        self._top_cache: OrderedDict[tuple[str, int, int], list[dict]] = OrderedDict()

    def start(self) -> None:
        self._engine = chess.engine.SimpleEngine.popen_uci(STOCKFISH_PATH)
        self._engine.configure({"Threads": ENGINE_THREADS})
        log.info("Live engine started")

    def stop(self) -> None:
        if self._engine is not None:
            self._engine.quit()
            self._engine = None

    def _restart(self) -> None:
        log.warning("Live engine crashed - restarting")
        try:
            self.stop()
        except Exception:
            pass
        self.start()

    def evaluate(self, fen: str, ucis: list[str], depth: int, max_time: float, is_stale=None) -> dict[str, dict]:
        board = chess.Board(fen)  # raises ValueError on an invalid FEN
        moves = [chess.Move.from_uci(u) for u in ucis]
        illegal = [m.uci() for m in moves if m not in board.legal_moves]
        if illegal:
            raise ValueError(f"Illegal moves for this position: {illegal}")

        results: dict[str, dict] = {}
        missing: list[chess.Move] = []
        for move in moves:
            key = (fen, move.uci(), depth)
            if key in self._cache:
                self._cache.move_to_end(key)
                results[move.uci()] = self._cache[key]
            else:
                missing.append(move)

        if missing:
            limit = chess.engine.Limit(depth=depth, time=max_time)
            with self._lock:
                if is_stale and is_stale():
                    raise StaleRequest
                try:
                    infos = self._engine.analyse(board, limit, multipv=len(missing), root_moves=missing)
                except chess.engine.EngineTerminatedError:
                    self._restart()
                    infos = self._engine.analyse(board, limit, multipv=len(missing), root_moves=missing)

            for info in infos:
                if "pv" not in info or "score" not in info:
                    continue
                uci = info["pv"][0].uci()
                value = score_to_dict(info["score"])
                results[uci] = value
                self._cache[(fen, uci, depth)] = value
                if len(self._cache) > CACHE_SIZE:
                    self._cache.popitem(last=False)  # drop the oldest entry

        return results

    def plan(self, fen: str, depth: int, max_time: float, plies: int = 6, is_stale=None) -> dict:
        """Engine's principal variation (best line) from a position."""
        board = chess.Board(fen)  # ValueError on invalid FEN
        key = (fen, depth)
        if key in self._plan_cache:
            self._plan_cache.move_to_end(key)
            return self._plan_cache[key]
        if board.is_game_over():
            return {"pv": [], "score": None}

        limit = chess.engine.Limit(depth=depth, time=max_time)
        with self._lock:
            if is_stale and is_stale():
                raise StaleRequest
            try:
                info = self._engine.analyse(board, limit)
            except chess.engine.EngineTerminatedError:
                self._restart()
                info = self._engine.analyse(board, limit)

        result = {
            "pv": [m.uci() for m in info.get("pv", [])[:plies]],
            "score": score_to_dict(info["score"]) if "score" in info else None,
        }
        self._plan_cache[key] = result
        if len(self._plan_cache) > CACHE_SIZE:
            self._plan_cache.popitem(last=False)
        return result

    def top_moves(self, fen: str, depth: int, max_time: float, count: int = 5, is_stale=None) -> list[dict]:
        """The engine's top `count` moves for the side to move, best first (MultiPV)."""
        board = chess.Board(fen)  # ValueError on invalid FEN
        key = (fen, depth, count)
        if key in self._top_cache:
            self._top_cache.move_to_end(key)
            return self._top_cache[key]
        if board.is_game_over():
            return []

        multipv = min(count, board.legal_moves.count())
        limit = chess.engine.Limit(depth=depth, time=max_time)
        with self._lock:
            if is_stale and is_stale():
                raise StaleRequest
            try:
                infos = self._engine.analyse(board, limit, multipv=multipv)
            except chess.engine.EngineTerminatedError:
                self._restart()
                infos = self._engine.analyse(board, limit, multipv=multipv)

        moves = []
        for info in infos:                       # MultiPV results come best-first
            if "pv" not in info or "score" not in info:
                continue
            move = info["pv"][0]
            moves.append({"uci": move.uci(), "san": board.san(move), **score_to_dict(info["score"])})

        self._top_cache[key] = moves
        if len(self._top_cache) > CACHE_SIZE:
            self._top_cache.popitem(last=False)
        return moves

live_engine = LiveEngine()