"""Studies: named collections of chapters (position + line + variations) and attached games."""
import json
from datetime import datetime, timezone
from typing import Any

import chess
from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel, Field
from sqlmodel import Session, col, func, select

from backend.services.auth import CurrentUser
from backend.db.session import SessionDep
from backend.db.models import (
    VISIBILITIES, VISIBILITY_FRIENDS, VISIBILITY_PRIVATE, VISIBILITY_PUBLIC,
    ChapterGame, Game, Study, StudyChapter, User,
)

import chess.pgn
from backend.engine.openings import opening_book

router = APIRouter(prefix="/api", tags=["studies"])
MAX_TREE_BYTES = 500_000          # one chapter tree - plenty for a long line with variations
START_FEN = chess.STARTING_FEN


def now() -> datetime:
    return datetime.now(timezone.utc)


# ---------- access rules ----------

def get_study(session: Session, study_id: int, user: User, edit: bool = False) -> Study:
    """Owner: full access. Others: read-only if the study is friends/public.
    A private study of someone else answers 404 (we don't reveal that it exists)."""
    study = session.get(Study, study_id)
    if study is None:
        raise HTTPException(status_code=404, detail="Study not found")
    if study.owner_id == user.id:
        return study
    if not edit and study.visibility in (VISIBILITY_FRIENDS, VISIBILITY_PUBLIC):
        return study
    if edit and study.visibility != VISIBILITY_PRIVATE:
        raise HTTPException(status_code=403, detail="Only the owner can change this study")
    raise HTTPException(status_code=404, detail="Study not found")


def get_chapter(session: Session, chapter_id: int, user: User, edit: bool = False) -> tuple[StudyChapter, Study]:
    chapter = session.get(StudyChapter, chapter_id)
    if chapter is None:
        raise HTTPException(status_code=404, detail="Chapter not found")
    return chapter, get_study(session, chapter.study_id, user, edit)


def touch(session: Session, study: Study) -> None:
    study.updated_at = now()
    session.add(study)


# ---------- validation ----------

def validate_fen(fen: str) -> str:
    try:
        board = chess.Board(fen)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"Invalid FEN: {exc}")
    if not board.is_valid():
        # e.g. STATUS_NO_WHITE_KING, STATUS_PAWNS_ON_BACKRANK, STATUS_OPPOSITE_CHECK
        problems = [flag.name.replace("STATUS_", "").replace("_", " ").lower()
                    for flag in chess.Status if flag and flag in board.status()]
        raise HTTPException(status_code=400, detail=f"Illegal position: {', '.join(problems)}")
    return board.fen()


def validate_tree(start_fen: str, tree: dict[str, Any]) -> dict[str, Any]:
    if len(json.dumps(tree)) > MAX_TREE_BYTES:
        raise HTTPException(status_code=413, detail="Chapter is too large")
    board = chess.Board(start_fen)
    for i, uci in enumerate(tree.get("line", [])):
        try:
            move = chess.Move.from_uci(uci)
        except (ValueError, TypeError):
            raise HTTPException(status_code=400, detail=f"Bad move #{i + 1}: {uci!r}")
        if move not in board.legal_moves:
            raise HTTPException(status_code=400, detail=f"Illegal move #{i + 1}: {uci}")
        board.push(move)
    return tree


# ---------- output ----------

def study_out(session: Session, study: Study, user: User) -> dict:
    owner = session.get(User, study.owner_id)
    chapters = session.exec(
        select(func.count()).select_from(StudyChapter).where(StudyChapter.study_id == study.id)
    ).one()
    return {
        "id": study.id,
        "name": study.name,
        "visibility": study.visibility,
        "side": study.side,
        "owner": owner.username if owner else None,
        "can_edit": study.owner_id == user.id,
        "chapter_count": chapters,
        "created_at": study.created_at,
        "updated_at": study.updated_at,
    }


def chapter_summary(session: Session, chapter: StudyChapter) -> dict:
    games = session.exec(
        select(func.count()).select_from(ChapterGame).where(ChapterGame.chapter_id == chapter.id)
    ).one()
    return {
        "id": chapter.id,
        "name": chapter.name,
        "section": chapter.section,
        "title": chapter_title(chapter.section, chapter.name),
        "position": chapter.position,
        "moves": len(chapter.tree.get("line", [])),
        "game_count": games,
        "updated_at": chapter.updated_at,
    }


def game_out(game: Game) -> dict:
    return {
        "id": game.id,
        "white_username": game.white_username,
        "white_rating": game.white_rating,
        "black_username": game.black_username,
        "black_rating": game.black_rating,
        "result": game.result,
        "time_class": game.time_class,
        "end_time": game.end_time,
        "eco": game.eco,
        "opening_name": game.opening_name,
        "white_accuracy": game.white_accuracy,
        "black_accuracy": game.black_accuracy,
    }


# ---------- studies ----------

SIDES = ("white", "black")


class StudyIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    visibility: str = VISIBILITY_PRIVATE
    side: str | None = None             # "white" / "black" / None


class StudyPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    visibility: str | None = None
    side: str | None = None             # "" = no category


def clean_side(value: str | None) -> str | None:
    value = (value or "").strip().lower() or None
    if value is not None and value not in SIDES:
        raise HTTPException(status_code=400, detail="Side must be white or black")
    return value


def check_visibility(value: str | None) -> None:
    if value is not None and value not in VISIBILITIES:
        raise HTTPException(status_code=400, detail=f"Visibility must be one of {', '.join(VISIBILITIES)}")


@router.get("/studies")
def list_studies(user: CurrentUser, session: SessionDep):
    mine = session.exec(
        select(Study).where(Study.owner_id == user.id).order_by(col(Study.updated_at).desc())
    ).all()
    shared = session.exec(
        select(Study)
        .where(Study.owner_id != user.id, col(Study.visibility).in_([VISIBILITY_FRIENDS, VISIBILITY_PUBLIC]))
        .order_by(col(Study.updated_at).desc())
    ).all()
    return {
        "mine": [study_out(session, s, user) for s in mine],
        "shared": [study_out(session, s, user) for s in shared],
    }


@router.post("/studies", status_code=status.HTTP_201_CREATED)
def create_study(body: StudyIn, user: CurrentUser, session: SessionDep):
    check_visibility(body.visibility)
    study = Study(owner_id=user.id, name=body.name.strip(), visibility=body.visibility,
                  side=clean_side(body.side), created_at=now(), updated_at=now())
    session.add(study)
    session.commit()
    session.refresh(study)
    return study_out(session, study, user)


@router.get("/studies/{study_id}")
def read_study(study_id: int, user: CurrentUser, session: SessionDep):
    study = get_study(session, study_id, user)
    chapters = sorted(
        session.exec(select(StudyChapter).where(StudyChapter.study_id == study.id)).all(), key=sort_key
    )
    return {**study_out(session, study, user), "chapters": [chapter_summary(session, c) for c in chapters]}


class SectionRename(BaseModel):
    old: str = Field(min_length=1, max_length=120)
    new: str = Field(min_length=1, max_length=120)


@router.post("/studies/{study_id}/rename-section")
def rename_section(study_id: int, body: SectionRename, user: CurrentUser, session: SessionDep):
    """Rename a chapter heading: every variation under it moves along
    (and the heading's own chapter, if there is one, gets the new name too)."""
    study = get_study(session, study_id, user, edit=True)
    old, new = body.old.strip(), body.new.strip()
    chapters = session.exec(select(StudyChapter).where(StudyChapter.study_id == study.id)).all()
    moving = [c for c in chapters
              if (c.section or "").lower() == old.lower() or (c.section is None and c.name.lower() == old.lower())]
    if not moving:
        raise HTTPException(status_code=404, detail="Chapter not found")
    staying = [c for c in chapters if c not in moving]
    for c in moving:
        section, name = (new, c.name) if c.section is not None else (None, new)
        if any((s.section or "").lower() == (section or "").lower() and s.name.lower() == name.lower() for s in staying):
            raise HTTPException(status_code=409, detail=f'"{chapter_title(section, name)}" already exists in this study.')
    for c in moving:
        if c.section is not None:
            c.section = new
        else:
            c.name = new
        session.add(c)
    touch(session, study)
    session.commit()
    return read_study(study.id, user, session)


@router.patch("/studies/{study_id}")
def update_study(study_id: int, body: StudyPatch, user: CurrentUser, session: SessionDep):
    study = get_study(session, study_id, user, edit=True)
    check_visibility(body.visibility)
    if body.name is not None:
        study.name = body.name.strip()
    if body.visibility is not None:
        study.visibility = body.visibility
    if body.side is not None:
        study.side = clean_side(body.side)
    touch(session, study)
    session.commit()
    session.refresh(study)
    return study_out(session, study, user)


@router.delete("/studies/{study_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_study(study_id: int, user: CurrentUser, session: SessionDep):
    study = get_study(session, study_id, user, edit=True)
    chapters = session.exec(select(StudyChapter).where(StudyChapter.study_id == study.id)).all()
    # The models have no relationship()s, so SQLAlchemy doesn't know the order the rows must go in.
    # Flush each level before the next: game links -> chapters -> study.
    for chapter in chapters:
        for link in session.exec(select(ChapterGame).where(ChapterGame.chapter_id == chapter.id)).all():
            session.delete(link)
    session.flush()
    for chapter in chapters:
        session.delete(chapter)
    session.flush()
    session.delete(study)
    session.commit()


# ---------- chapters ----------

class ChapterIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)          # the variation (or the chapter, without a section)
    section: str | None = Field(default=None, max_length=120)  # the chapter heading, e.g. "Anglo-Scandinavian Defense"
    start_fen: str = START_FEN
    tree: dict[str, Any] = Field(default_factory=dict)


def clean_section(value: str | None) -> str | None:
    value = (value or "").strip()
    return value or None


def chapter_title(section: str | None, name: str) -> str:
    return f"{section} › {name}" if section else name


def ensure_unique(session: Session, study_id: int, section: str | None, name: str, exclude_id: int | None = None) -> None:
    """No two chapters with the same section + name (ignoring upper/lower case) in one study."""
    for c in session.exec(select(StudyChapter).where(StudyChapter.study_id == study_id)).all():
        if c.id == exclude_id:
            continue
        if (c.section or "").lower() == (section or "").lower() and c.name.lower() == name.lower():
            raise HTTPException(
                status_code=409,
                detail=f'"{chapter_title(section, name)}" already exists in this study - choose another name.',
            )


def sort_key(c: StudyChapter) -> tuple:
    """Alphabetical: by chapter heading, the heading's own chapter first, then its variations."""
    head = (c.section or c.name).lower()
    return (head, 0 if c.section is None else 1, c.name.lower())


class ChapterPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    section: str | None = Field(default=None, max_length=120)   # "" = no section
    start_fen: str | None = None
    tree: dict[str, Any] | None = None
    position: int | None = None


@router.post("/studies/{study_id}/chapters", status_code=status.HTTP_201_CREATED)
def create_chapter(study_id: int, body: ChapterIn, user: CurrentUser, session: SessionDep):
    study = get_study(session, study_id, user, edit=True)
    section, name = clean_section(body.section), body.name.strip()
    ensure_unique(session, study.id, section, name)
    fen = validate_fen(body.start_fen)
    tree = validate_tree(fen, body.tree)
    last = session.exec(
        select(func.max(StudyChapter.position)).where(StudyChapter.study_id == study.id)
    ).one()
    chapter = StudyChapter(study_id=study.id, section=section, name=name, position=(last or 0) + 1,
                           start_fen=fen, tree=tree, created_at=now(), updated_at=now())
    session.add(chapter)
    touch(session, study)
    session.commit()
    session.refresh(chapter)
    return read_chapter(chapter.id, user, session)


@router.get("/chapters/{chapter_id}")
def read_chapter(chapter_id: int, user: CurrentUser, session: SessionDep):
    chapter, study = get_chapter(session, chapter_id, user)
    games = session.exec(
        select(Game).join(ChapterGame, ChapterGame.game_id == Game.id)
        .where(ChapterGame.chapter_id == chapter.id)
        .order_by(col(Game.end_time).desc())
    ).all()
    return {
        "id": chapter.id,
        "study": {"id": study.id, "name": study.name, "can_edit": study.owner_id == user.id},
        "name": chapter.name,
        "section": chapter.section,
        "title": chapter_title(chapter.section, chapter.name),
        "position": chapter.position,
        "start_fen": chapter.start_fen,
        "tree": chapter.tree,
        "games": [game_out(g) for g in games],
        "updated_at": chapter.updated_at,
    }


@router.put("/chapters/{chapter_id}")
def update_chapter(chapter_id: int, body: ChapterPatch, user: CurrentUser, session: SessionDep):
    chapter, study = get_chapter(session, chapter_id, user, edit=True)
    if body.name is not None or body.section is not None:
        name = body.name.strip() if body.name is not None else chapter.name
        section = clean_section(body.section) if body.section is not None else chapter.section
        ensure_unique(session, study.id, section, name, exclude_id=chapter.id)
        chapter.name, chapter.section = name, section
    if body.start_fen is not None:
        chapter.start_fen = validate_fen(body.start_fen)
    if body.tree is not None or body.start_fen is not None:
        chapter.tree = validate_tree(chapter.start_fen, body.tree if body.tree is not None else chapter.tree)
    if body.position is not None:
        chapter.position = body.position
    chapter.updated_at = now()
    session.add(chapter)
    touch(session, study)
    session.commit()
    return read_chapter(chapter.id, user, session)


@router.delete("/chapters/{chapter_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_chapter(chapter_id: int, user: CurrentUser, session: SessionDep):
    chapter, study = get_chapter(session, chapter_id, user, edit=True)
    for link in session.exec(select(ChapterGame).where(ChapterGame.chapter_id == chapter.id)).all():
        session.delete(link)
    session.flush()                      # links first, then the chapter (see delete_study)
    session.delete(chapter)
    touch(session, study)
    session.commit()


# ---------- games attached to chapters ----------

class AttachGame(BaseModel):
    game_id: str


@router.post("/chapters/{chapter_id}/games", status_code=status.HTTP_201_CREATED)
def attach_game(chapter_id: int, body: AttachGame, user: CurrentUser, session: SessionDep):
    chapter, study = get_chapter(session, chapter_id, user, edit=True)
    if session.get(Game, body.game_id) is None:
        raise HTTPException(status_code=404, detail="Game not found")
    if session.get(ChapterGame, {"chapter_id": chapter.id, "game_id": body.game_id}) is None:
        session.add(ChapterGame(chapter_id=chapter.id, game_id=body.game_id, added_at=now()))
        touch(session, study)
        session.commit()
    return {"chapter_id": chapter.id, "game_id": body.game_id}


@router.delete("/chapters/{chapter_id}/games/{game_id}", status_code=status.HTTP_204_NO_CONTENT)
def detach_game(chapter_id: int, game_id: str, user: CurrentUser, session: SessionDep):
    chapter, study = get_chapter(session, chapter_id, user, edit=True)
    link = session.get(ChapterGame, {"chapter_id": chapter.id, "game_id": game_id})
    if link is not None:
        session.delete(link)
        touch(session, study)
        session.commit()


@router.get("/games/{game_id}/chapters")
def chapters_of_game(game_id: str, user: CurrentUser, session: SessionDep):
    """Which of MY chapters contain this game (for the "Add to study" dialog in Game Review)."""
    rows = session.exec(
        select(StudyChapter, Study)
        .join(ChapterGame, ChapterGame.chapter_id == StudyChapter.id)
        .join(Study, Study.id == StudyChapter.study_id)
        .where(ChapterGame.game_id == game_id, Study.owner_id == user.id)
    ).all()
    return [{"chapter_id": c.id, "chapter": chapter_title(c.section, c.name), "study_id": s.id, "study": s.name}
            for c, s in rows]


class OpeningMatchIn(BaseModel):
    start_fen: str = START_FEN
    moves: list[str] = Field(default_factory=list, max_length=400)


NO_OPENING = {"eco": None, "name": None, "book_ply": 0, "book_plies": [],
              "left_book": None, "opening_line": [], "book_path": []}


@router.post("/openings/match")
def match_opening(body: OpeningMatchIn, user: CurrentUser):
    """Opening of a study line (same answer format as /games/{id}/opening)."""
    if not opening_book.loaded:
        raise HTTPException(status_code=503, detail="Opening book not loaded")
    fen = validate_fen(body.start_fen)
    board = chess.Board(fen)
    game = chess.pgn.Game()
    if fen != chess.STARTING_FEN:
        game.setup(board.copy())
    current = game
    for i, uci in enumerate(body.moves):
        try:
            move = chess.Move.from_uci(uci)
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Bad move #{i + 1}: {uci!r}")
        if move not in board.legal_moves:
            raise HTTPException(status_code=400, detail=f"Illegal move #{i + 1}: {uci}")
        current = current.add_variation(move)
        board.push(move)
    try:
        return opening_book.match(str(game))
    except Exception:
        return NO_OPENING                     # e.g. a custom start position the book can't replay