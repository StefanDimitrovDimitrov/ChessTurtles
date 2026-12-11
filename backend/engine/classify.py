import io
import math
from statistics import pstdev

import chess
import chess.pgn

from backend.config import QUICK_DEPTH

# chess.com thresholds in expected points lost (win% lost / 100)
CATEGORY_THRESHOLDS = [(0.02, "excellent"), (0.05, "good"), (0.10, "inaccuracy"), (0.20, "mistake")]
GREAT_GAP = 0.20          # 2nd-best move loses at least this much → the played best move was an "only move"
MISS_MIN_LOSS = 0.10
PIECE_VALUES = {chess.PAWN: 1, chess.KNIGHT: 3, chess.BISHOP: 3, chess.ROOK: 5, chess.QUEEN: 9, chess.KING: 0}
CLASSIFY_VERSION = 6       # bump when the rules change → stored stats counts are recomputed
ERROR_CATEGORIES = ("mistake", "miss", "blunder")
TACTIC_OK_CATEGORIES = ("brilliant", "great", "best", "excellent")   # a played motif only counts on these
TACTIC_MISS_LOSS = 0.10   # a missed motif only counts when the played move lost at least this (mistake+)
CATEGORIES = ["brilliant", "great", "best", "excellent", "good", "book", "inaccuracy", "mistake", "miss", "blunder"]


def win_pct(cp: float) -> float:
    return 50 + 50 * (2 / (1 + math.exp(-0.00368208 * cp)) - 1)


def move_accuracy(win_before: float, win_after: float) -> float:
    acc = 103.1668 * math.exp(-0.04354 * max(0.0, win_before - win_after)) - 3.1669
    return max(0.0, min(100.0, acc))


def _sign(color: str) -> int:
    return 1 if color == "white" else -1


def side_accuracy(analysis: list[dict]) -> dict[str, float | None]:
    """Game accuracy per side: (volatility-weighted mean + harmonic mean) / 2, Lichess-style."""
    if not analysis:
        return {"white": None, "black": None}
    white_wins = [win_pct(analysis[0]["eval_before"])] + [win_pct(m["eval_after"]) for m in analysis]
    window = max(2, min(8, len(analysis) // 10))
    per_side: dict[str, tuple[list[float], list[float]]] = {"white": ([], []), "black": ([], [])}

    for i, m in enumerate(analysis):
        sign = _sign(m["color"])
        acc = move_accuracy(win_pct(sign * m["eval_before"]), win_pct(sign * m["eval_after"]))
        recent = white_wins[max(0, i + 2 - window): i + 2]           # how much the game swung around this move
        weight = min(12.0, max(0.5, pstdev(recent))) if len(recent) > 1 else 0.5
        per_side[m["color"]][0].append(acc)
        per_side[m["color"]][1].append(weight)

    result: dict[str, float | None] = {}
    for color, (accs, weights) in per_side.items():
        if not accs:
            result[color] = None
            continue
        weighted = sum(a * w for a, w in zip(accs, weights)) / sum(weights)
        harmonic = len(accs) / sum(1 / max(a, 1.0) for a in accs)
        result[color] = round((weighted + harmonic) / 2, 1)
    return result


PIECE_SAC_TYPES = (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN)
SAC_MIN_POINTS = 1             # material given up (in pawns): 1 = e.g. a knight for two pawns counts


def _value(piece: chess.Piece) -> int:
    return PIECE_VALUES[piece.piece_type] or 100          # king = "infinite" as a capturer


def _legal_captures(board: chess.Board, square: chess.Square) -> list[chess.Move]:
    """Legal captures onto `square` for the side to move (pinned pieces excluded)."""
    moves = []
    for frm in board.attackers(board.turn, square):
        move = chess.Move(frm, square)
        piece = board.piece_at(frm)
        if piece.piece_type == chess.PAWN and chess.square_rank(square) in (0, 7):
            move.promotion = chess.QUEEN
        if board.is_legal(move):
            moves.append(move)
    return moves


def see(board: chess.Board, square: chess.Square) -> int:
    """Static exchange evaluation: material the side to move wins by capturing on `square`
    (both sides always recapture with their cheapest legal piece and may stop at any time).
    Uses legal moves, so pins are respected and x-ray attackers join in as pieces are traded off."""
    target = board.piece_at(square)
    captures = _legal_captures(board, square)
    if target is None or not captures:
        return 0
    move = min(captures, key=lambda m: _value(board.piece_at(m.from_square)))
    board.push(move)
    gain = PIECE_VALUES[target.piece_type] - see(board, square)
    board.pop()
    return max(0, gain)


def material_at_risk(board_after: chess.Board, color: chess.Color) -> int:
    """Most material the opponent (to move) can win from one of `color`'s pieces."""
    risk = 0                                  # (mate/stalemate: no legal captures → 0)
    for piece_type in PIECE_SAC_TYPES:
        for square in board_after.pieces(piece_type, color):
            if board_after.is_attacked_by(not color, square):
                risk = max(risk, see(board_after, square))
    return risk


def net_loss(board: chess.Board, move: chess.Move) -> int:
    """Material this move puts at risk minus what it captures right away."""
    captured = board.piece_at(move.to_square)
    gained = PIECE_VALUES[captured.piece_type] if captured else (1 if board.is_en_passant(move) else 0)
    board.push(move)
    risk = material_at_risk(board, not board.turn)
    board.pop()
    return risk - gained


def is_sacrifice(board: chess.Board, move: chess.Move) -> bool:
    """The move leaves material (a knight/bishop/rook/queen - the moved piece or any other)
    that the opponent can win, AND another legal move would have kept that material.
    Pieces that were lost anyway (trapped, desperado) don't count."""
    loss = net_loss(board, move)
    if loss < SAC_MIN_POINTS:
        return False
    safest = min(net_loss(board, alt) for alt in board.legal_moves)
    return loss - safest >= SAC_MIN_POINTS


def classify_game(pgn: str | None, analysis: list[dict], book_plies: set[int] = frozenset(),
                  depth: int | None = None) -> dict:
    # quick (d12) analyses can misjudge sacrifices, so brilliants only come from the deep pass
    allow_brilliant = depth is None or depth > QUICK_DEPTH
    game = chess.pgn.read_game(io.StringIO(pgn)) if pgn else None
    board = game.board() if game else None
    moves = list(game.mainline_moves()) if game else []

    out = []
    counts = {color: {c: 0 for c in CATEGORIES} for color in ("white", "black")}
    prev_category = None
    prev_move = None
    first_error = None           # color of the first mistake / miss / blunder in the game
    from backend.engine.tactics import motifs   # (late import: tactics.py uses helpers from this module)
    tactics = {c: {"played": {}, "missed": {}, "fallen": {}} for c in ("white", "black")}
    prev_loss = 0.0

    for i, m in enumerate(analysis):
        ply = i + 1
        sign = _sign(m["color"])
        wb = win_pct(sign * m["eval_before"])
        wa = win_pct(sign * m["eval_after"])
        loss = max(0.0, (wb - wa) / 100)
        move = moves[i] if i < len(moves) else None

        if ply in book_plies:
            category = "book"
        elif m["san"] == m.get("best_san") or loss < 0.001:
            category = "best"
        else:
            category = next((name for limit, name in CATEGORY_THRESHOLDS if loss <= limit), "blunder")

        if category in ("best", "excellent") and board is not None and move is not None:
            if allow_brilliant and wa >= 50 and wb < 95 and is_sacrifice(board, move):
                category = "brilliant"
            elif category == "best" and m.get("second_eval") is not None:
                gap = (wb - win_pct(sign * m["second_eval"])) / 100
                recapture = prev_move is not None and board.is_capture(move) and move.to_square == prev_move.to_square
                if gap >= GREAT_GAP and not recapture and wb < 95:
                    category = "great"

        if category in ("inaccuracy", "mistake", "blunder") and prev_category in ("mistake", "blunder") and loss >= MISS_MIN_LOSS:
            category = "miss"

        counts[m["color"]][category] += 1
        entry = {"category": category, "accuracy": round(move_accuracy(wb, wa), 1)}

        # tactics: played (on a good move), missed (the engine's best move had one), fallen for
        if board is not None and move is not None and category != "book":
            color, other = m["color"], ("black" if m["color"] == "white" else "white")
            if category in TACTIC_OK_CATEGORIES:
                played = motifs(board, move)
                if played:
                    entry["tactics"] = played
                for motif in played:
                    tactics[color]["played"][motif] = tactics[color]["played"].get(motif, 0) + 1
                    if prev_loss >= TACTIC_MISS_LOSS:            # the opponent's last move allowed it
                        tactics[other]["fallen"][motif] = tactics[other]["fallen"].get(motif, 0) + 1
            elif loss >= TACTIC_MISS_LOSS and m.get("best_san") and m["best_san"] != m["san"]:
                try:
                    missed = motifs(board, board.parse_san(m["best_san"]))
                except ValueError:
                    missed = []
                if missed:
                    entry["missed"] = missed
                for motif in missed:
                    tactics[color]["missed"][motif] = tactics[color]["missed"].get(motif, 0) + 1
        if first_error is None and category in ERROR_CATEGORIES:
            first_error = m["color"]
        out.append(entry)
        prev_loss = loss
        prev_category, prev_move = category, move
        if board is not None and move is not None:
            board.push(move)

    return {
        "moves": out,
        "accuracy": side_accuracy(analysis),
        "counts": {**counts, "v": CLASSIFY_VERSION, "first_error": first_error, "tactics": tactics},
    }

def classify_single(board: chess.Board, move: chess.Move, best_cp: int, played_cp: int,
                    second_cp: int | None, best_uci: str | None, prev_move: chess.Move | None = None) -> str:
    """Category of one move from live-engine numbers (white's view, centipawns):
    best_cp = eval of the engine's best move (= the position), played_cp = eval after the move,
    second_cp = eval of the 2nd-best move. Same thresholds as classify_game; no "miss"/"book"."""
    sign = 1 if board.turn == chess.WHITE else -1
    wb, wa = win_pct(sign * best_cp), win_pct(sign * played_cp)
    loss = max(0.0, (wb - wa) / 100)
    if move.uci() == best_uci or loss < 0.001:
        category = "best"
    else:
        category = next((name for limit, name in CATEGORY_THRESHOLDS if loss <= limit), "blunder")

    if category in ("best", "excellent"):
        if wa >= 50 and wb < 95 and is_sacrifice(board, move):
            return "brilliant"
        if category == "best" and second_cp is not None:
            gap = (wb - win_pct(sign * second_cp)) / 100
            recapture = prev_move is not None and board.is_capture(move) and move.to_square == prev_move.to_square
            if gap >= GREAT_GAP and not recapture and wb < 95:
                return "great"
    return category
