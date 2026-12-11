import io
import sys
from datetime import datetime, timezone
from urllib.parse import unquote

import chess.pgn
import httpx

BASE_URL = "https://api.chess.com/pub/player"
HEADERS = {"User-Agent": "chess-review/0.1"}

def parse_game_url(url: str) -> tuple[str, str]:
    """'https://www.chess.com/game/live/186979945976' -> ('live', '186979945976')"""
    game_type, game_id = url.split("/game/", 1)[1].split("/")[:2]
    return game_type, game_id


def months_to_check(now: datetime) -> list[tuple[int, int]]:
    """Current month first, then the previous one (for games finished around midnight on the 1st)."""
    previous = (now.year - 1, 12) if now.month == 1 else (now.year, now.month - 1)
    return [(now.year, now.month), previous]


def fetch_month(username: str, year: int, month: int) -> list[dict]:
    url = f"{BASE_URL}/{username.lower()}/games/{year}/{month:02d}"
    response = httpx.get(url, headers=HEADERS, timeout=10)
    if response.status_code == 404:  # no games that month
        return []
    response.raise_for_status()
    return response.json().get("games", [])


def find_game(username: str, game_id: str) -> dict | None:
    for year, month in months_to_check(datetime.now(timezone.utc)):
        games = fetch_month(username, year, month)
        for game in reversed(games):  # newest last in the archive → search from the end
            if game.get("url", "").endswith(f"/{game_id}"):
                return game
    return None


def read_pgn_headers(pgn: str) -> dict[str, str]:
    headers = chess.pgn.read_headers(io.StringIO(pgn))
    return dict(headers) if headers else {}


def opening_name(headers: dict[str, str]) -> str | None:
    if headers.get("Opening"):
        return headers["Opening"]
    eco_url = headers.get("ECOUrl")  # e.g. https://www.chess.com/openings/Scandinavian-Defense-Main-Line
    if not eco_url:
        return None
    slug = unquote(eco_url.rstrip("/").rsplit("/", 1)[-1])
    return slug.replace("-", " ")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        print("Usage: uv run python -m backend.jobs.chesscom_downloader <username> <game_id>")
        sys.exit(1)

    username, game_id = sys.argv[1], sys.argv[2]
    game = find_game(username, game_id)

    if game is None:
        print(f"Game {game_id} not found (yet). The archive may not be updated - try again in a minute.")
        sys.exit(1)

    headers = read_pgn_headers(game["pgn"])
    white, black = game["white"], game["black"]
    print(f"{white['username']} ({white['rating']}) vs {black['username']} ({black['rating']})")
    print(f"Result: {headers.get('Result')}  (white={white['result']}, black={black['result']})")
    print(f"Time class: {game['time_class']}")
    print(f"Opening: {headers.get('ECO')} - {opening_name(headers)}")
    print("\nPGN (first 400 chars):")
    print(game["pgn"][:400])