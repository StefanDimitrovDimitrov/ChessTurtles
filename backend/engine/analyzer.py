import io
import sys
from dataclasses import dataclass

import chess
import chess.engine
import chess.pgn

from backend.config import ANALYSIS_MAX_TIME, ENGINE_THREADS, STOCKFISH_PATH

EVAL_CAP = 1000
MATE_SCORE = 10_000
THRESHOLDS = [(300, "blunder"), (100, "mistake"), (50, "inaccuracy")]


@dataclass
class MoveReview:
    move_number: int
    color: str
    san: str
    best_san: str | None
    eval_before: int
    eval_after: int
    loss: int
    label: str | None
    second_eval: int | None = None   # eval of the engine's 2nd-best move (for "Great" moves)


def classify(loss: int) -> str | None:
    for threshold, label in THRESHOLDS:
        if loss >= threshold:
            return label
    return None


def white_cp(info: chess.engine.InfoDict) -> int:
    score = info["score"].white().score(mate_score=MATE_SCORE)
    return max(-EVAL_CAP, min(EVAL_CAP, score))


def analyze_pgn(pgn_text: str, depth: int = 18, on_progress=None) -> list[MoveReview]:
    game = chess.pgn.read_game(io.StringIO(pgn_text))
    board = game.board()
    # depth as asked, but never more than ANALYSIS_MAX_TIME per position. With a time in the limit,
    # python-chess also raises TimeoutError if Stockfish stops answering, so a hang can't block the queue.
    limit = chess.engine.Limit(depth=depth, time=ANALYSIS_MAX_TIME)
    reviews: list[MoveReview] = []

    with chess.engine.SimpleEngine.popen_uci(STOCKFISH_PATH) as engine:
        engine.configure({"Threads": ENGINE_THREADS})
        infos = engine.analyse(board, limit, multipv=2)   # best + 2nd-best line
        moves = list(game.mainline_moves())
        total = len(moves)

        for i, move in enumerate(moves, start=1):
            eval_before = white_cp(infos[0])
            second_eval = white_cp(infos[1]) if len(infos) > 1 and "score" in infos[1] else None
            best_move = infos[0].get("pv", [None])[0]
            best_san = board.san(best_move) if best_move else None
            san = board.san(move)
            is_white = board.turn == chess.WHITE
            move_number = board.fullmove_number

            board.push(move)
            infos = engine.analyse(board, limit, multipv=2)
            eval_after = white_cp(infos[0])

            raw_loss = eval_before - eval_after if is_white else eval_after - eval_before
            loss = max(0, raw_loss)

            reviews.append(MoveReview(
                move_number=move_number,
                color="white" if is_white else "black",
                san=san,
                best_san=best_san,
                eval_before=eval_before,
                eval_after=eval_after,
                loss=loss,
                label=classify(loss),
                second_eval=second_eval,
            ))

            if on_progress:
                on_progress(i, total)

    return reviews


if __name__ == "__main__":
    from backend.jobs.chesscom_downloader import find_game
    from backend.config import CHESS_USERNAME

    if len(sys.argv) not in (2, 3):
        print("Usage: uv run python -m backend.engine.analyzer <game_id> [depth]")
        sys.exit(1)

    game_id = sys.argv[1]
    depth = int(sys.argv[2]) if len(sys.argv) == 3 else 12

    game = find_game(CHESS_USERNAME, game_id)
    if game is None:
        print(f"Game {game_id} not found")
        sys.exit(1)

    reviews = analyze_pgn(game["pgn"], depth=depth)

    for r in reviews:
        if r.label:
            dots = "." if r.color == "white" else "..."
            print(
                f"{r.move_number}{dots} {r.san:<7} {r.label:<10} "
                f"-{r.loss:>4} cp   best: {r.best_san or '-':<7} "
                f"({r.eval_before / 100:+.2f} -> {r.eval_after / 100:+.2f})"
            )

    for color in ("white", "black"):
        moves = [r for r in reviews if r.color == color]
        avg_loss = sum(r.loss for r in moves) / len(moves) if moves else 0
        counts = {label: sum(r.label == label for r in moves) for _, label in THRESHOLDS}
        print(f"\n{color}: avg loss {avg_loss:.0f} cp, {counts}")