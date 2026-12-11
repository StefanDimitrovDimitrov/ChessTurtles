"""Explain why a move is / isn't Brilliant.

    uv run python -m backend.cli.why_brilliant <game_id> <SAN>      e.g.  ... 123456789 Ng6
"""
import io
import sys

import chess
import chess.pgn
from sqlmodel import Session

from backend.engine.classify import QUICK_DEPTH, _sign, classify_game, is_sacrifice, net_loss, win_pct
from backend.db.session import engine
from backend.db.models import Game
from backend.engine.openings import opening_book


def main(game_id: str, san: str) -> None:
    with Session(engine) as session:
        game = session.get(Game, game_id)
    if game is None or not game.analysis:
        print("Game not found or not analyzed"); return
    print(f"analysis_depth = {game.analysis_depth}  (brilliant allowed: {game.analysis_depth is None or game.analysis_depth > QUICK_DEPTH})")

    book = set()
    if opening_book.loaded:
        book = set(opening_book.match(game.pgn)["book_plies"])
    cats = classify_game(game.pgn, game.analysis, book, game.analysis_depth)["moves"]

    board = chess.pgn.read_game(io.StringIO(game.pgn)).board()
    for i, (move, m) in enumerate(zip(chess.pgn.read_game(io.StringIO(game.pgn)).mainline_moves(), game.analysis)):
        if m["san"].rstrip("+#") == san.rstrip("+#"):
            sign = _sign(m["color"])
            wb, wa = win_pct(sign * m["eval_before"]), win_pct(sign * m["eval_after"])
            print(f"\nply {i + 1}: {m['color']} {san}   fen before: {board.fen()}")
            print(f"  category           = {cats[i]['category']}")
            print(f"  engine best move   = {m.get('best_san')}")
            print(f"  eval before/after  = {m['eval_before']} / {m['eval_after']}  (white's view, centipawns)")
            print(f"  win% before/after  = {wb:.1f} / {wa:.1f}   need: after >= 50 -> {wa >= 50}, before < 95 -> {wb < 95}")
            print(f"  loss               = {max(0.0, wb - wa):.2f} points   (best/excellent needs <= 2)")
            loss = net_loss(board, move)
            safest = min(net_loss(board, alt) for alt in board.legal_moves)
            print(f"  material given up  = {loss}  (safest other move: {safest})  -> sacrifice: {is_sacrifice(board, move)}")
        board.push(move)

    target = san.rstrip("+#")[-2:]
    near = [f"{i + 1}:{m['san']}" for i, m in enumerate(game.analysis) if target in m["san"]]
    print(f"\nmoves to {target} in this game: {', '.join(near) or 'none'}")
    print(f"analysis has {len(game.analysis)} moves")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print(__doc__); sys.exit(1)
    main(sys.argv[1], sys.argv[2])
