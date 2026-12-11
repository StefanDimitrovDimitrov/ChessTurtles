"""Tactic motifs created by a single move (fork, pin, skewer, ...), found with simple board rules.

Only the position before and after the move is looked at. Whether the tactic actually *works*
is decided by the engine evaluation in classify.py (a played motif only counts on a good move,
a missed one only when the engine's best move had it and the played move was a mistake)."""
import chess

from backend.engine.classify import PIECE_VALUES, see

MOTIFS = ["fork", "pin", "skewer", "discovered", "double_check", "greek_gift", "desperado",
          "hanging", "mate", "back_rank"]
LABELS = {
    "fork": "Fork", "pin": "Pin", "skewer": "Skewer", "discovered": "Discovered attack",
    "double_check": "Double check", "greek_gift": "Greek gift", "desperado": "Desperado", "hanging": "Free piece", "mate": "Checkmate", "back_rank": "Back-rank mate",
}
DESCRIPTIONS = {
    "fork": "The moved piece attacks 2+ targets: the king, more valuable pieces, or undefended pieces",
    "pin": "A piece can't move without exposing a more valuable piece (or the king) behind it",
    "skewer": "A king, queen or rook is attacked and has to move, exposing the piece behind it",
    "discovered": "Moving a piece opens a line for another piece to attack",
    "double_check": "Two pieces give check at once",
    "greek_gift": "Bishop sacrifice on h7/h2 with check against the castled king",
    "desperado": "A piece that is lost anyway grabs material before it is taken",
    "hanging": "Taking a knight, bishop, rook or queen the opponent can't win back",
    "mate": "Checkmate",
    "back_rank": "Mate on the back rank with the king boxed in by its own pieces",
}
SLIDER_DIRECTIONS = {
    chess.BISHOP: [(1, 1), (1, -1), (-1, 1), (-1, -1)],
    chess.ROOK: [(1, 0), (-1, 0), (0, 1), (0, -1)],
    chess.QUEEN: [(1, 1), (1, -1), (-1, 1), (-1, -1), (1, 0), (-1, 0), (0, 1), (0, -1)],
}
KING_VALUE = 100


def _value(piece: chess.Piece) -> int:
    return KING_VALUE if piece.piece_type == chess.KING else PIECE_VALUES[piece.piece_type]


def _is_target(board: chess.Board, square: chess.Square, attacker_value: int) -> bool:
    """An enemy piece on `square` worth attacking: the king, a piece worth more than the attacker,
    or an undefended knight/bishop/rook/queen."""
    piece = board.piece_at(square)
    if piece is None or piece.piece_type == chess.PAWN:
        return False
    if piece.piece_type == chess.KING:
        return True
    value = PIECE_VALUES[piece.piece_type]
    return value > attacker_value or not board.attackers(piece.color, square)


def _targets(board: chess.Board, square: chess.Square) -> set[chess.Square]:
    """Enemy targets attacked by the piece on `square`."""
    piece = board.piece_at(square)
    value = _value(piece)
    return {t for t in board.attacks(square)
            if board.color_at(t) == (not piece.color) and _is_target(board, t, value)}


def _ray_pieces(board: chess.Board, square: chess.Square, step: tuple[int, int]) -> list[chess.Square]:
    """The first two occupied squares along a direction."""
    file, rank = chess.square_file(square), chess.square_rank(square)
    found = []
    while len(found) < 2:
        file, rank = file + step[0], rank + step[1]
        if not (0 <= file < 8 and 0 <= rank < 8):
            break
        sq = chess.square(file, rank)
        if board.piece_at(sq):
            found.append(sq)
    return found


def _line_motifs(board: chess.Board, square: chess.Square) -> set[str]:
    """Pin / skewer by the slider on `square`: two enemy pieces behind each other on its line."""
    piece = board.piece_at(square)
    found = set()
    for step in SLIDER_DIRECTIONS.get(piece.piece_type, []):
        line = _ray_pieces(board, square, step)
        if len(line) < 2:
            continue
        front, back = (board.piece_at(s) for s in line)
        if front.color == piece.color or back.color == piece.color:
            continue
        if front.piece_type != chess.PAWN and _value(back) > _value(front) and back.piece_type != chess.PAWN:
            found.add("pin")                       # the front piece can't move without exposing the back one
        elif front.piece_type in (chess.KING, chess.QUEEN, chess.ROOK) and _value(front) > _value(back) \
                and back.piece_type != chess.PAWN and _value(front) > _value(piece):
            found.add("skewer")                    # the valuable front piece must move, the back one falls
    return found


def _back_rank_mate(board: chess.Board) -> bool:
    """Checkmate on the back rank by a rook or queen, the king boxed in by its own pieces."""
    loser = board.turn
    king = board.king(loser)
    home = 0 if loser == chess.WHITE else 7
    if king is None or chess.square_rank(king) != home:
        return False
    checkers = [board.piece_at(s) for s in board.checkers()]
    if not checkers or not all(p.piece_type in (chess.ROOK, chess.QUEEN) for p in checkers):
        return False
    if not all(chess.square_rank(s) == home for s in board.checkers()):
        return False
    forward = 1 if loser == chess.WHITE else -1
    f = chess.square_file(king)
    in_front = [chess.square(x, home + forward) for x in (f - 1, f, f + 1) if 0 <= x < 8]
    return all(board.color_at(s) == loser for s in in_front)


def _greek_gift(board: chess.Board, move: chess.Move, after: chess.Board) -> bool:
    """Bxh7+ (or ...Bxh2+) against a king castled short, leaving the bishop to be won."""
    piece = board.piece_at(move.from_square)
    if piece.piece_type != chess.BISHOP or not board.is_capture(move) or not after.is_check():
        return False
    white = piece.color == chess.WHITE
    if move.to_square != (chess.H7 if white else chess.H2):
        return False
    if board.king(not piece.color) != (chess.G8 if white else chess.G1):
        return False
    return see(after, move.to_square) >= 2          # the opponent can win the bishop for (at most) a pawn


def _desperado(board: chess.Board, move: chess.Move, after: chess.Board) -> bool:
    """A knight/bishop/rook/queen that can't be saved captures something before it is taken."""
    piece = board.piece_at(move.from_square)
    captured = board.piece_at(move.to_square)
    if piece.piece_type not in (chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN) or captured is None:
        return False
    if see(after, move.to_square) == 0:              # it survives → an ordinary capture, not a desperado
        return False
    # lost anyway: attacked where it stands ...
    threatened = board.copy(stack=False)
    threatened.push(chess.Move.null())
    if board.is_check() or see(threatened, move.from_square) == 0:
        return False
    # ... and no quiet move of that piece reaches a safe square
    for alt in board.legal_moves:
        if alt.from_square != move.from_square or board.is_capture(alt):
            continue
        board.push(alt)
        safe = see(board, alt.to_square) == 0
        board.pop()
        if safe:
            return False
    return True


def motifs(board: chess.Board, move: chess.Move) -> list[str]:
    """Tactic motifs the move creates, in MOTIFS order. `board` is the position before the move."""
    mover = board.turn
    captured = board.piece_at(move.to_square)
    before_targets = {
        s: _targets(board, s) for s in board.pieces(chess.BISHOP, mover) | board.pieces(chess.ROOK, mover)
        | board.pieces(chess.QUEEN, mover) if s != move.from_square
    }

    after = board.copy(stack=False)
    after.push(move)
    found: set[str] = set()

    if after.is_checkmate():
        found.add("mate")
        if _back_rank_mate(after):
            found.add("back_rank")

    if len(after.checkers()) >= 2:
        found.add("double_check")

    # fork: the moved piece hits two targets at once
    if len(_targets(after, move.to_square)) >= 2:
        found.add("fork")

    # pin / skewer created by the moved piece
    if after.piece_at(move.to_square).piece_type in SLIDER_DIRECTIONS:
        found |= _line_motifs(after, move.to_square)

    # discovered attack: moving away opened a line for another of our pieces
    if "double_check" not in found:
        for s, old in before_targets.items():
            if after.piece_at(s) is None or after.color_at(s) != mover:
                continue
            # only targets whose line to our piece ran through the square we just left
            if any(chess.BB_SQUARES[move.from_square] & chess.between(s, t) for t in _targets(after, s) - old):
                found.add("discovered")
                break

    if _greek_gift(board, move, after):
        found.add("greek_gift")
    if _desperado(board, move, after):
        found.add("desperado")

    # free piece: a capture the opponent can't win back
    if captured is not None and captured.piece_type not in (chess.PAWN, chess.KING):
        if see(after, move.to_square) == 0:
            found.add("hanging")

    return [m for m in MOTIFS if m in found]
