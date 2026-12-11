import asyncio
import logging
from collections import OrderedDict, defaultdict, deque
from datetime import date
from fastapi import BackgroundTasks
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
import secrets
from time import monotonic

from backend.config import COOKIE_SECURE, USERSCRIPT_TOKEN
from fastapi import Header, Request
from fastapi.responses import JSONResponse
from starlette.middleware.sessions import SessionMiddleware

from backend.services.auth import CurrentUser, user_out, verify_password, MIN_PASSWORD_LENGTH, hash_password
from backend.config import SECRET_KEY
from backend.db.models import User          # add to the existing models import

import chess
import chess.engine
from fastapi import FastAPI, HTTPException, status
from fastapi.responses import FileResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlmodel import Session, col, select

from backend.jobs import progress, worker
from backend.services.app_settings import get_or_create_settings
from backend.engine.classify import classify_game, classify_single, side_accuracy
from backend.config import EVAL_DEPTH, EVAL_MAX_TIME
from backend.db.session import SessionDep, engine, init_db
from backend.engine.live_engine import live_engine, StaleRequest
from backend.db.models import (
    STATUS_ANALYZED, STATUS_DOWNLOADED, STATUS_FAILED, STATUS_PENDING, STATUS_REFINING,
    Game, PositionIdea, SavedAnalysis, Player,
)
from backend.engine.openings import opening_book
from backend.jobs.pipeline import is_recent, summarize
from backend.jobs.poller import backfill, poll_forever
from sqlalchemy import func, or_
from backend.config import CHESS_USERNAME
from backend.services.studies import router as studies_router
from backend.services.stats import router as stats_router

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(name)s - %(levelname)s - %(message)s")
log = logging.getLogger("chess_review")

STATIC_DIR = Path(__file__).resolve().parent.parent / "frontend"   # project root / frontend
REVIEWABLE = [STATUS_ANALYZED, STATUS_REFINING]   # statuses that have a usable analysis
PUBLIC_PATHS = {"/login", "/auth/login", "/favicon.ico"}
LOGIN_WINDOW_SECONDS = 600
LOGIN_MAX_FAILURES = 5
_login_failures: dict[str, deque] = defaultdict(deque)

def valid_userscript_token(request: Request) -> bool:
    sent = request.headers.get("x-chess-review-token", "")
    return bool(USERSCRIPT_TOKEN) and secrets.compare_digest(sent, USERSCRIPT_TOKEN)


def profile_color(game: Game, username: str | None) -> str | None:
    """Which color `username` played in this game (None if not a player of it)."""
    if not username:
        return None
    u = username.lower()
    if game.white_username and game.white_username.lower() == u:
        return "white"
    if game.black_username and game.black_username.lower() == u:
        return "black"
    return None


def accuracy_for(game: Game, color: str | None) -> float | None:
    if color is None:
        return None
    stored = game.white_accuracy if color == "white" else game.black_accuracy
    if stored is not None:
        return stored
    if game.analysis:
        return side_accuracy(game.analysis)[color]
    return None


def player_accuracy(game: Game) -> float | None:
    return accuracy_for(game, game.player_color)


def require_player(session: Session, username: str) -> Player:
    player = session.get(Player, username.lower())
    if player is None:
        raise HTTPException(status_code=404, detail=f"Unknown player '{username}'")
    return player


# ---------- startup / shutdown ----------

def requeue_priority(game: Game) -> int:
    """Games without any analysis first (today's before older ones), d18 refinements after them."""
    if game.analysis is None:
        return worker.PRIORITY_LIVE if game.pgn is None or is_recent(game) else worker.PRIORITY_QUICK
    return worker.PRIORITY_REFINE


def requeue_unfinished() -> int:
    """Put every game that is not finished back into the in-memory queue.
    Safe to call any time: a game that is already queued is not added twice."""
    with Session(engine) as session:
        games = session.exec(
            select(Game).where(Game.status.not_in([STATUS_ANALYZED, STATUS_FAILED]))
        ).all()
        jobs = [(g.id, requeue_priority(g)) for g in games]
    for game_id, priority in sorted(jobs, key=lambda j: j[1]):
        worker.enqueue(game_id, priority)
    if jobs:
        log.info("Re-queued %d unfinished game(s)", len(jobs))
    return len(jobs)


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    try:
        opening_book.load()
    except Exception:
        log.exception("Could not load the opening book - opening features will be unavailable")
    live_engine.start()
    worker.start()
    requeue_unfinished()
    poller_task = asyncio.create_task(poll_forever())
    yield
    poller_task.cancel()
    worker.stop()
    live_engine.stop()


# ---------- app (everything below registers on THIS object) ----------

app = FastAPI(title="Chess Review", lifespan=lifespan)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
app.include_router(studies_router)
app.include_router(stats_router)

# ---------- pages ----------

@app.get("/", include_in_schema=False)
def home(request: Request, session: SessionDep):
    user = session.get(User, request.session.get("user_id"))
    target = (user.player_username if user and user.player_username else CHESS_USERNAME).lower()
    return RedirectResponse(url=f"/p/{target}")


@app.get("/p/{username}", include_in_schema=False)
def profile_page(username: str):
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/review/{game_id}", include_in_schema=False)
def review_page(game_id: str):
    return FileResponse(STATIC_DIR / "review.html")


@app.get("/analysis/{game_id}", include_in_schema=False)
def analysis_page(game_id: str):
    return RedirectResponse(url=f"/review/{game_id}")


# ---------- API: trigger ----------

class GameFinished(BaseModel):
    gameType: str
    gameId: str
    gameUrl: str
    detectedAt: datetime | None = None


@app.post("/game-finished", status_code=status.HTTP_202_ACCEPTED)
def game_finished(event: GameFinished, session: SessionDep):
    if session.get(Game, event.gameId):
        log.info("Duplicate event for game %s, ignoring", event.gameId)
        return {"status": "duplicate", "gameId": event.gameId}

    session.add(Game(
        id=event.gameId,
        game_type=event.gameType,
        url=event.gameUrl,
        detected_at=event.detectedAt,
        status=STATUS_PENDING,
    ))
    session.commit()

    worker.enqueue(event.gameId, worker.PRIORITY_LIVE)   # quick pass first, then deep pass
    log.info("Game %s (%s) finished, queued", event.gameId, event.gameType)
    return {"status": "accepted", "gameId": event.gameId}


# ---------- API: games ----------

@app.get("/games")
def list_games(user: CurrentUser, session: SessionDep, player: str | None = None):
    username = (player or CHESS_USERNAME).lower()
    require_player(session, username)

    conditions = [
        func.lower(Game.white_username) == username,
        func.lower(Game.black_username) == username,
    ]
    if username == CHESS_USERNAME.lower():
        # just reported by your userscript, no data yet -> only on your own page
        conditions.append(col(Game.white_username).is_(None))

    games = session.exec(
        select(Game).where(or_(*conditions)).order_by(col(Game.end_time).desc())
    ).all()
    trees = {
        s.game_id: s.tree
        for s in session.exec(select(SavedAnalysis).where(SavedAnalysis.user_id == user.id)).all()
    }
    result = []
    for g in games:
        tree = trees.get(g.id)
        color = profile_color(g, username) or g.player_color
        result.append({
            **g.model_dump(exclude={"pgn", "analysis"}),
            "player_color": color,                     # from THIS profile's point of view
            "has_saved_analysis": tree is not None,
            "has_variations": bool(tree and tree.get("variations")),
            "accuracy": accuracy_for(g, color),
            "progress": progress.get(g.id),
        })
    return result


@app.get("/games/{game_id}/progress")
def game_progress(game_id: str, session: SessionDep):
    game = session.get(Game, game_id)
    if game is None:
        raise HTTPException(status_code=404, detail="Game not found")
    return {
        "status": game.status,
        "analysis_depth": game.analysis_depth,
        "progress": progress.get(game_id),
    }


@app.get("/games/{game_id}/pgn", response_class=PlainTextResponse)
def get_pgn(game_id: str, session: SessionDep):
    game = session.get(Game, game_id)
    if game is None or game.pgn is None:
        raise HTTPException(status_code=404, detail="PGN not available (yet)")
    return game.pgn


@app.get("/games/{game_id}/analysis")
def get_analysis(game_id: str, session: SessionDep, only_mistakes: bool = True):
    game = session.get(Game, game_id)
    if game is None or game.analysis is None:
        raise HTTPException(status_code=404, detail="Analysis not available (yet)")

    moves = [
        m for m in game.analysis
        if m["color"] == game.player_color and (m["label"] or not only_mistakes)
    ]
    return {
        "gameId": game_id,
        "summary": summarize(game.analysis, game.player_color),
        "moves": moves,
    }


class ReanalyzeRequest(BaseModel):
    depth: int | None = Field(default=None, ge=1, le=30)   # None = the deep depth from settings


@app.post("/games/{game_id}/reanalyze", status_code=status.HTTP_202_ACCEPTED)
def reanalyze(game_id: str, request: ReanalyzeRequest, session: SessionDep):
    game = session.get(Game, game_id)
    if game is None:
        raise HTTPException(status_code=404, detail="Game not found")
    if game.pgn is None:
        raise HTTPException(status_code=409, detail="Game not downloaded yet")

    depth = request.depth or get_or_create_settings(session).default_depth
    game.requested_depth = depth
    game.status = STATUS_DOWNLOADED
    session.add(game)
    session.commit()

    # a click by a person waits only for live games, not for the whole backlog
    worker.enqueue(game_id, worker.PRIORITY_REFINE)
    log.info("Game %s queued for deep analysis at depth %d", game_id, depth)
    return {"status": "queued", "gameId": game_id, "depth": depth}

@app.post("/games/{game_id}/retry", status_code=status.HTTP_202_ACCEPTED)
def retry_game(game_id: str, session: SessionDep):
    game = session.get(Game, game_id)
    if game is None:
        raise HTTPException(status_code=404, detail="Game not found")
    game.requested_depth = None
    game.status = STATUS_PENDING if game.pgn is None else STATUS_DOWNLOADED
    session.add(game)
    session.commit()
    worker.enqueue(game_id, worker.PRIORITY_LIVE)   # quick pass first, then deep
    log.info("Game %s queued for retry", game_id)
    return {"status": "queued", "gameId": game_id}

@app.get("/games/{game_id}/review")
def get_review(game_id: str, session: SessionDep, player: str | None = None):
    game = session.get(Game, game_id)
    if game is None or game.pgn is None or game.analysis is None:
        raise HTTPException(status_code=404, detail="Review not available (yet)")

    book_plies: set[int] = set()
    if opening_book.loaded:
        try:
            book_plies = set(opening_book.match(game.pgn)["book_plies"])
        except Exception:
            log.exception("Opening match failed for game %s", game_id)

    data = game.model_dump()
    color = profile_color(game, player)
    if color:
        data["player_color"] = color                   # review from this profile's side
    return {
        **data,
        "profile": (player or "").lower() or None,
        "classification": classify_game(game.pgn, game.analysis, book_plies, game.analysis_depth),
        "progress": progress.get(game_id),
    }

# ---------- API: queue status ----------

@app.get("/status")
def queue_status():
    return {"queue_size": worker.size()}


@app.post("/api/admin/requeue")
def admin_requeue(user: CurrentUser):
    """Admin: put all unfinished games back into the analysis queue (no restart needed)."""
    if not user.is_admin:
        raise HTTPException(status_code=403, detail="Admins only")
    count = requeue_unfinished()
    log.info("Admin %s re-queued %d game(s)", user.username, count)
    return {"requeued": count, "queue_size": worker.size()}


class BackfillRequest(BaseModel):
    since: date
    time_classes: list[str] | None = None   # e.g. ["rapid", "blitz"]; None = all
    players: list[str] | None = None        # e.g. ["radulable"]; None = all active players



@app.post("/backfill", status_code=status.HTTP_202_ACCEPTED)
def start_backfill(request: BackfillRequest, background_tasks: BackgroundTasks):
    since = datetime(request.since.year, request.since.month, request.since.day, tzinfo=timezone.utc)
    background_tasks.add_task(backfill, since, request.time_classes, request.players)
    log.info("Backfill requested since %s for %s", request.since, request.players or "all players")
    return {"status": "started", "since": request.since, "players": request.players}

# ---------- API: settings ----------

class SettingsUpdate(BaseModel):
    default_depth: int = Field(ge=1, le=30)


@app.get("/api/settings")
def read_settings(session: SessionDep):
    s = get_or_create_settings(session)
    return {"default_depth": s.default_depth, "import_since": s.import_since}


@app.put("/api/settings")
def update_settings(update: SettingsUpdate, session: SessionDep):
    s = get_or_create_settings(session)
    s.default_depth = update.default_depth
    session.add(s)
    session.commit()
    return {"default_depth": s.default_depth, "import_since": s.import_since}


# ---------- API: live evaluation ----------

class EvaluateRequest(BaseModel):
    fen: str
    moves: list[str] = Field(min_length=1, max_length=64)


# ---- skipping work for positions the page has already left ----
# The board page numbers every position it shows (X-Live-Pos) and sends it with the requests that
# belong to that position (bubbles, top moves, plan). Requests wait in line for the one engine; when
# a request's turn comes and the page has meanwhile moved to a newer position, it is skipped (409).
_latest_pos: dict[str, int] = {}


def stale_check(client: str | None, pos: int | None):
    if not client or pos is None:
        return None                       # background work (graph, classification) is never skipped
    if pos > _latest_pos.get(client, -1):
        _latest_pos[client] = pos
        if len(_latest_pos) > 500:
            _latest_pos.pop(next(iter(_latest_pos)))
    return lambda: _latest_pos.get(client, -1) > pos


STALE = HTTPException(status_code=409, detail="stale - the page moved on to another position")


@app.post("/evaluate")
def evaluate(request: EvaluateRequest, x_live_client: str | None = Header(default=None), x_live_pos: int | None = Header(default=None)):
    try:
        results = live_engine.evaluate(request.fen, request.moves, EVAL_DEPTH, EVAL_MAX_TIME,
                                       is_stale=stale_check(x_live_client, x_live_pos))
    except StaleRequest:
        raise STALE
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except chess.engine.EngineError as exc:
        raise HTTPException(status_code=503, detail=f"Engine error: {exc}")
    return {"fen": request.fen, "depth": EVAL_DEPTH, "results": results}


class PlanRequest(BaseModel):
    fen: str


@app.post("/plan")
def plan(request: PlanRequest, x_live_client: str | None = Header(default=None), x_live_pos: int | None = Header(default=None)):
    try:
        return live_engine.plan(request.fen, EVAL_DEPTH, EVAL_MAX_TIME, is_stale=stale_check(x_live_client, x_live_pos))
    except StaleRequest:
        raise STALE
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except chess.engine.EngineError as exc:
        raise HTTPException(status_code=503, detail=f"Engine error: {exc}")

class ClassifyMoveRequest(BaseModel):
    fen: str
    move: str                      # uci of the move played from `fen`
    prev_move: str | None = None   # uci of the move before (to recognise recaptures)


_move_category_cache: "OrderedDict[tuple, str]" = OrderedDict()


@app.post("/classify-move")
def classify_move(request: ClassifyMoveRequest):
    """Brilliant / great / best / ... / blunder for a move made on the board (studies, variations)."""
    key = (request.fen, request.move, request.prev_move)
    if key in _move_category_cache:
        return {"category": _move_category_cache[key]}
    try:
        board = chess.Board(request.fen)
        move = chess.Move.from_uci(request.move)
        if move not in board.legal_moves:
            raise ValueError("Illegal move")
        prev = chess.Move.from_uci(request.prev_move) if request.prev_move else None
        top = live_engine.top_moves(request.fen, EVAL_DEPTH, EVAL_MAX_TIME)
        if not top:
            return {"category": None}
        played = next((m for m in top if m["uci"] == request.move), None) \
            or live_engine.evaluate(request.fen, [request.move], EVAL_DEPTH, EVAL_MAX_TIME).get(request.move)
        if played is None:
            return {"category": None}
        second = top[1]["cp"] if len(top) > 1 else None
        category = classify_single(board, move, top[0]["cp"], played["cp"], second, top[0]["uci"], prev)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except chess.engine.EngineError as exc:
        raise HTTPException(status_code=503, detail=f"Engine error: {exc}")
    _move_category_cache[key] = category
    if len(_move_category_cache) > 5000:
        _move_category_cache.popitem(last=False)
    return {"category": category}


class TopMovesRequest(BaseModel):
    fen: str


@app.post("/top-moves")
def top_moves(request: TopMovesRequest, x_live_client: str | None = Header(default=None), x_live_pos: int | None = Header(default=None)):
    try:
        moves = live_engine.top_moves(request.fen, EVAL_DEPTH, EVAL_MAX_TIME, is_stale=stale_check(x_live_client, x_live_pos))
    except StaleRequest:
        raise STALE
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except chess.engine.EngineError as exc:
        raise HTTPException(status_code=503, detail=f"Engine error: {exc}")
    return {"fen": request.fen, "moves": moves}

# ---------- API: saved analysis (variations + comments) ----------

class SavedAnalysisIn(BaseModel):
    tree: dict[str, Any]


@app.get("/games/{game_id}/saved-analysis")
def get_saved_analysis(game_id: str, user: CurrentUser, session: SessionDep):
    saved = session.get(SavedAnalysis, {"user_id": user.id, "game_id": game_id})
    if saved is None:
        return {"game_id": game_id, "tree": None, "updated_at": None}
    return {"game_id": game_id, "tree": saved.tree, "updated_at": saved.updated_at}


@app.put("/games/{game_id}/saved-analysis")
def put_saved_analysis(game_id: str, body: SavedAnalysisIn, user: CurrentUser, session: SessionDep):
    if session.get(Game, game_id) is None:
        raise HTTPException(status_code=404, detail="Game not found")

    now = datetime.now(timezone.utc)
    saved = session.get(SavedAnalysis, {"user_id": user.id, "game_id": game_id})
    if saved is None:
        saved = SavedAnalysis(user_id=user.id, game_id=game_id, tree=body.tree, created_at=now, updated_at=now)
    else:
        saved.tree = body.tree      # assign a NEW dict so SQLAlchemy sees the change
        saved.updated_at = now
    session.add(saved)
    session.commit()
    log.info("User %s saved analysis for game %s", user.username, game_id)
    return {"game_id": game_id, "updated_at": now}


# ---------- API: openings ----------

@app.get("/games/{game_id}/opening")
def get_opening(game_id: str, session: SessionDep):
    game = session.get(Game, game_id)
    if game is None or game.pgn is None:
        raise HTTPException(status_code=404, detail="Game not available (yet)")
    if not opening_book.loaded:
        raise HTTPException(status_code=503, detail="Opening book not loaded")
    return {"game_id": game_id, **opening_book.match(game.pgn)}


@app.get("/openings/explore")
def explore_opening(fen: str):
    if not opening_book.loaded:
        raise HTTPException(status_code=503, detail="Opening book not loaded")
    try:
        moves = opening_book.explore(fen)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid FEN: {exc}")
    return {"fen": fen, "moves": moves}


# ---------- API: position ideas (shared across all games) ----------

def position_key(fen: str) -> str:
    try:
        return chess.Board(fen).epd()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid FEN: {exc}")


def idea_out(idea: PositionIdea | None) -> dict | None:
    if idea is None:
        return None
    return {"text": idea.text, "shapes": idea.shapes, "updated_at": idea.updated_at}


class IdeaIn(BaseModel):
    fen: str
    text: str = ""
    shapes: list[dict[str, Any]] = Field(default_factory=list, max_length=64)


@app.get("/ideas")
def get_idea(fen: str, user: CurrentUser, session: SessionDep):
    idea = session.get(PositionIdea, {"user_id": user.id, "epd": position_key(fen)})
    return {"idea": idea_out(idea)}


@app.put("/ideas")
def put_idea(body: IdeaIn, user: CurrentUser, session: SessionDep):
    key = position_key(body.fen)
    idea = session.get(PositionIdea, {"user_id": user.id, "epd": key})
    text = body.text.strip()
    shapes = [
        {"orig": s["orig"], "dest": s.get("dest")}
        for s in body.shapes
        if isinstance(s.get("orig"), str)
    ]

    if not text and not shapes:          # empty idea = delete it
        if idea is not None:
            session.delete(idea)
            session.commit()
        return {"idea": None}

    now = datetime.now(timezone.utc)
    if idea is None:
        idea = PositionIdea(user_id=user.id, epd=key, text=text, shapes=shapes, updated_at=now)
    else:
        idea.text = text
        idea.shapes = shapes             # assign a new list so SQLAlchemy sees the change
        idea.updated_at = now
    session.add(idea)
    session.commit()
    return {"idea": idea_out(idea)}


# ---------- API: better games in the same opening ----------

@app.get("/games/{game_id}/neighbors")
def game_neighbors(game_id: str, session: SessionDep, player: str | None = None):
    """The analysed games just before and just after this one (by end time) of the same profile -
    for the "Previous game / Next game" buttons in Game Review."""
    game = session.get(Game, game_id)
    if game is None:
        raise HTTPException(status_code=404, detail="Game not found")
    color = profile_color(game, player) or game.player_color
    username = None
    if color:
        username = ((game.white_username if color == "white" else game.black_username) or "").lower() or None

    def neighbour(newer: bool) -> dict | None:
        if game.end_time is None:
            return None
        query = select(Game).where(col(Game.status).in_(REVIEWABLE), col(Game.end_time).is_not(None), Game.id != game.id)
        if username:
            query = query.where(or_(func.lower(Game.white_username) == username, func.lower(Game.black_username) == username))
        query = (query.where(Game.end_time > game.end_time).order_by(col(Game.end_time).asc()) if newer
                 else query.where(Game.end_time < game.end_time).order_by(col(Game.end_time).desc()))
        other = session.exec(query.limit(1)).first()
        if other is None:
            return None
        side = profile_color(other, username) or other.player_color
        opponent = (other.black_username if side == "white" else other.white_username) if side else None
        return {"id": other.id, "opponent": opponent, "result": other.result, "time_class": other.time_class,
                "end_time": other.end_time, "opening_name": other.opening_name}

    return {"player": username, "prev": neighbour(False), "next": neighbour(True)}


@app.get("/games/{game_id}/better-games")
def better_games(game_id: str, session: SessionDep, player: str | None = None, limit: int = 5):
    game = session.get(Game, game_id)
    if game is None or not game.analysis:
        raise HTTPException(status_code=404, detail="Game not analyzed (yet)")

    color = profile_color(game, player) or game.player_color
    if not color:
        raise HTTPException(status_code=404, detail="Player color unknown")
    username = (game.white_username if color == "white" else game.black_username or "").lower()

    current = accuracy_for(game, color)
    if current is None or not game.eco:
        return {"current_accuracy": current, "eco": game.eco, "games": []}

    accuracy_col = Game.white_accuracy if color == "white" else Game.black_accuracy
    player_col = Game.white_username if color == "white" else Game.black_username
    candidates = session.exec(
        select(Game)
        .where(
            Game.eco == game.eco,
            func.lower(player_col) == username,        # same player, same color
            Game.id != game_id,
            col(Game.status).in_(REVIEWABLE),
            accuracy_col > current,
        )
        .order_by(col(accuracy_col).desc())
        .limit(limit)
    ).all()

    better = []
    for g in candidates:
        opponent_is_white = color == "black"
        better.append({
            "id": g.id,
            "accuracy": accuracy_for(g, color),
            "end_time": g.end_time,
            "time_class": g.time_class,
            "opening_name": g.opening_name,
            "result": g.result,
            "player_color": color,
            "opponent": g.white_username if opponent_is_white else g.black_username,
            "opponent_rating": g.white_rating if opponent_is_white else g.black_rating,
        })
    return {"current_accuracy": current, "eco": game.eco, "games": better}


@app.get("/players")
def list_players(session: SessionDep):
    players = session.exec(select(Player).where(Player.active == True)).all()  # noqa: E712
    me = CHESS_USERNAME.lower()
    players = sorted(players, key=lambda p: (p.username != me, p.display_name.lower()))
    return [{"username": p.username, "display_name": p.display_name, "is_owner": p.username == me}
            for p in players]

# ---------- authentication gate ----------

LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost"}


@app.middleware("http")
async def require_login(request: Request, call_next):
    path = request.url.path
    if path in PUBLIC_PATHS or path.startswith("/static/"):
        return await call_next(request)
    # the userscript has no login: it proves itself with the secret token
    # (behind Tailscale Funnel EVERY request comes from localhost, so the address proves nothing)
    if path == "/game-finished" and valid_userscript_token(request):
        return await call_next(request)
    if request.session.get("user_id"):
        return await call_next(request)

    wants_page = request.method == "GET" and "text/html" in request.headers.get("accept", "")
    if wants_page:
        return RedirectResponse(url=f"/login?next={request.url.path}", status_code=303)
    return JSONResponse({"detail": "Not logged in"}, status_code=401)

app.add_middleware(
    SessionMiddleware,
    secret_key=SECRET_KEY,
    session_cookie="chess_review_session",
    max_age=30 * 24 * 3600,      # stay logged in for 30 days
    same_site="lax",
    https_only=COOKIE_SECURE,            # set True once the app runs behind HTTPS
)


def login_blocked(username: str) -> bool:
    attempts = _login_failures[username]
    now = monotonic()
    while attempts and now - attempts[0] > LOGIN_WINDOW_SECONDS:
        attempts.popleft()
    return len(attempts) >= LOGIN_MAX_FAILURES


class LoginRequest(BaseModel):
    username: str
    password: str


@app.post("/auth/login")
def login(body: LoginRequest, request: Request, session: SessionDep):
    username = body.username.strip().lower()
    if login_blocked(username):
        raise HTTPException(status_code=429, detail="Too many failed attempts - try again in 10 minutes")
    user = session.exec(select(User).where(User.username == username)).first()
    if user is None or not verify_password(user.password_hash, body.password):
        _login_failures[username].append(monotonic())
        raise HTTPException(status_code=401, detail="Wrong username or password")
    _login_failures.pop(username, None)
    request.session.clear()                      # new session on every login
    request.session["user_id"] = user.id
    log.info("User %s logged in", user.username)
    return user_out(user)


@app.post("/auth/logout")
def logout(request: Request):
    request.session.clear()
    return {"status": "logged out"}


@app.get("/auth/me")
def me(user: CurrentUser):
    return user_out(user)

class ChangePasswordRequest(BaseModel):
    current_password: str
    new_password: str


@app.post("/auth/change-password")
def change_password(body: ChangePasswordRequest, user: CurrentUser, session: SessionDep):
    if not verify_password(user.password_hash, body.current_password):
        raise HTTPException(status_code=400, detail="Current password is wrong")
    if len(body.new_password) < MIN_PASSWORD_LENGTH:
        raise HTTPException(status_code=400, detail=f"New password needs at least {MIN_PASSWORD_LENGTH} characters")
    user.password_hash = hash_password(body.new_password)
    session.add(user)
    session.commit()
    log.info("User %s changed their password", user.username)
    return {"status": "changed"}


@app.get("/studies", include_in_schema=False)
def studies_page():
    return FileResponse(STATIC_DIR / "studies.html")      # the LIST (with "s")


@app.get("/study/{study_id}", include_in_schema=False)
def study_page(study_id: int):
    return FileResponse(STATIC_DIR / "study.html")   # the BOARD (no "s")

@app.get("/stats", include_in_schema=False)
def stats_page():
    return FileResponse(STATIC_DIR / "stats.html")


@app.get("/about", include_in_schema=False)
def about_page():
    return FileResponse(STATIC_DIR / "about.html")


@app.get("/settings", include_in_schema=False)
def settings_page():
    return FileResponse(STATIC_DIR / "settings.html")


@app.get("/playground", include_in_schema=False)
def playground_page():
    return FileResponse(STATIC_DIR / "playground.html")


@app.get("/login", include_in_schema=False)
def login_page():
    return FileResponse(STATIC_DIR / "login.html")