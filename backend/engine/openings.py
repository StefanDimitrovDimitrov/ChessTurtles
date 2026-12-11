import csv
import io
import logging
from dataclasses import dataclass
from pathlib import Path

import chess
import chess.pgn
import httpx

log = logging.getLogger("chess_review.openings")

DATA_DIR = Path(__file__).resolve().parents[2] / "data" / "openings"   # project root / data / openings
BASE_URL = "https://raw.githubusercontent.com/lichess-org/chess-openings/master"
VOLUMES = "abcde"
MAIN_LINE_MAX_PLIES = 24
BOOK_SEARCH_PLIES = 40

@dataclass(frozen=True)
class Opening:
    eco: str
    name: str
    moves: tuple[str, ...]


class OpeningBook:
    def __init__(self) -> None:
        self.by_position: dict[str, Opening] = {}           # exact named positions
        self.general_name: dict[str, Opening] = {}          # any book position → most general opening through it
        self.line_count: dict[str, int] = {}                # how many named lines pass through a position
        self.next_moves: dict[str, dict[str, str]] = {}     # position → {san: uci}
        self.loaded = False

    # ---------- loading ----------

    def _ensure_files(self) -> None:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        for volume in VOLUMES:
            path = DATA_DIR / f"{volume}.tsv"
            if path.exists():
                continue
            log.info("Downloading opening data %s.tsv", volume)
            response = httpx.get(f"{BASE_URL}/{volume}.tsv", timeout=30, follow_redirects=True)
            response.raise_for_status()
            path.write_text(response.text, encoding="utf-8")

    def _add(self, eco: str, name: str, pgn: str) -> None:
        board = chess.Board()
        sans: list[str] = []
        visited = [board.epd()]
        for token in pgn.split():
            if token[0].isdigit():               # move numbers like "1."
                continue
            move = board.parse_san(token)
            san = board.san(move)
            self.next_moves.setdefault(board.epd(), {})[san] = move.uci()
            sans.append(san)
            board.push(move)
            visited.append(board.epd())

        opening = Opening(eco, name, tuple(sans))
        self.by_position.setdefault(board.epd(), opening)
        for i, epd in enumerate(visited):
            self.line_count[epd] = self.line_count.get(epd, 0) + 1
            if i == 0:
                continue                          # the start position has no opening name
            current = self.general_name.get(epd)
            if current is None or len(opening.moves) < len(current.moves):
                self.general_name[epd] = opening

    def load(self) -> None:
        self._ensure_files()
        for volume in VOLUMES:
            with open(DATA_DIR / f"{volume}.tsv", encoding="utf-8", newline="") as f:
                for row in csv.DictReader(f, delimiter="\t"):
                    try:
                        self._add(row["eco"], row["name"], row["pgn"])
                    except (KeyError, ValueError) as exc:
                        log.warning("Skipping opening row %s: %s", row.get("name"), exc)
        self.loaded = True
        log.info("Opening book loaded: %d named openings, %d book positions",
                 len(self.by_position), len(self.line_count))

    # ---------- queries ----------

    def in_book(self, epd: str) -> bool:
        return epd in self.line_count

    def name_for(self, epd: str) -> Opening | None:
        return self.by_position.get(epd) or self.general_name.get(epd)

    def _child(self, board: chess.Board, uci: str) -> str:
        child = board.copy()
        child.push(chess.Move.from_uci(uci))
        return child.epd()

    def explore(self, fen: str) -> list[dict]:
        """Book moves from a position, most-played-in-theory first."""
        board = chess.Board(fen)  # ValueError on invalid FEN
        moves = []
        for san, uci in self.next_moves.get(board.epd(), {}).items():
            child = self._child(board, uci)
            opening = self.name_for(child)
            moves.append({
                "san": san,
                "uci": uci,
                "eco": opening.eco if opening else None,
                "name": opening.name if opening else None,
                "lines": self.line_count.get(child, 0),
            })
        moves.sort(key=lambda m: -m["lines"])
        return moves

    def main_line(self, prefix: list[str]) -> list[str]:
        """Follow the prefix, then keep choosing the book move with the most theory behind it."""
        board = chess.Board()
        line: list[str] = []
        for san in prefix:
            board.push_san(san)
            line.append(san)
        while len(line) < MAIN_LINE_MAX_PLIES:
            options = self.next_moves.get(board.epd())
            if not options:
                break
            san, uci = max(options.items(), key=lambda kv: self.line_count.get(self._child(board, kv[1]), 0))
            board.push(chess.Move.from_uci(uci))
            line.append(san)
        return line

    def match(self, pgn: str) -> dict:
        game = chess.pgn.read_game(io.StringIO(pgn))
        board = game.board()
        sans: list[str] = []
        epds = [board.epd()]
        fens = [board.fen()]
        for move in game.mainline_moves():
            sans.append(board.san(move))
            board.push(move)
            epds.append(board.epd())
            fens.append(board.fen())

        # every ply whose resulting position is known theory - transpositions included
        last = min(len(sans), BOOK_SEARCH_PLIES)
        book_plies = [ply for ply in range(1, last + 1) if self.in_book(epds[ply])]
        book_ply = max(book_plies, default=0)  # last book position the game reached

        opening = None
        for ply in range(book_ply, 0, -1):  # deepest NAMED position up to there
            if epds[ply] in self.by_position:
                opening = self.by_position[epds[ply]]
                break
        if opening is None and book_ply > 0:
            opening = self.general_name.get(epds[book_ply])

        left_book = None
        if book_ply < len(sans):
            left_book = {
                "ply": book_ply + 1,
                "played": sans[book_ply],
                "book_moves": self.explore(fens[book_ply]),
            }

        return {
            "eco": opening.eco if opening else None,
            "name": opening.name if opening else None,
            "book_ply": book_ply,
            "book_plies": book_plies,
            "left_book": left_book,
            "opening_line": list(opening.moves) if opening else [],
            "main_line": self.main_line(sans[:book_ply]),  # theory continues from the game's last book position
        }


opening_book = OpeningBook()