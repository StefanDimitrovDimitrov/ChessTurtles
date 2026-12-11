from datetime import datetime
from typing import Any
from sqlalchemy import DateTime
from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel
from sqlalchemy import JSON

STATUS_PENDING = "pending"
STATUS_DOWNLOADED = "downloaded"
STATUS_ANALYZING = "analyzing"
STATUS_ANALYZED = "analyzed"
STATUS_FAILED = "failed"

DEFAULT_DEPTH = 18
STATUS_REFINING = "refining"   # quick analysis available, deep pass queued/running
VISIBILITY_PRIVATE = "private"   # only the owner
VISIBILITY_FRIENDS = "friends"   # every logged-in user
VISIBILITY_PUBLIC = "public"     # anyone with the link (read-only) - public access comes later
VISIBILITIES = (VISIBILITY_PRIVATE, VISIBILITY_FRIENDS, VISIBILITY_PUBLIC)

def tz_datetime(**kwargs):
    """A datetime column stored with time zone (TIMESTAMPTZ in PostgreSQL)."""
    return Field(sa_type=DateTime(timezone=True), **kwargs)

class Game(SQLModel, table=True):
    id: str = Field(primary_key=True)
    game_type: str
    url: str
    status: str = Field(default=STATUS_PENDING, index=True)
    detected_at: datetime | None = None
    end_time: datetime | None = Field(default=None, index=True)
    time_class: str | None = None
    white_username: str | None = None
    white_rating: int | None = None
    black_username: str | None = None
    black_rating: int | None = None
    result: str | None = None
    player_color: str | None = None
    eco: str | None = None
    opening_name: str | None = None
    pgn: str | None = None
    requested_depth: int | None = None    # set by "re-analyze", cleared when done
    analysis_depth: int | None = None     # depth of the stored analysis
    analyzed_at: datetime | None = None
    white_accuracy: float | None = Field(default=None)
    black_accuracy: float | None = Field(default=None)
    analysis: list[dict[str, Any]] | None = Field(default=None, sa_column=Column(JSON))
    # {"white": {category: n}, "black": {...}} - brilliant/great/blunder... per side, for the stats page
    move_counts: dict[str, Any] | None = Field(default=None, sa_column=Column(JSON))


class AppSettings(SQLModel, table=True):
    id: int = Field(default=1, primary_key=True)
    import_since: datetime
    default_depth: int = DEFAULT_DEPTH


class SavedAnalysis(SQLModel, table=True):
    user_id: int = Field(foreign_key="user.id", primary_key=True, ondelete="CASCADE")
    game_id: str = Field(primary_key=True, foreign_key="game.id")  # one saved analysis per game
    tree: dict[str, Any] = Field(sa_column=Column(JSON, nullable=False))
    created_at: datetime
    updated_at: datetime

class PositionIdea(SQLModel, table=True):
    user_id: int = Field(foreign_key="user.id", primary_key=True, ondelete="CASCADE")
    epd: str = Field(primary_key=True)        # position without move counters → same position in any game
    text: str = ""
    shapes: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
    updated_at: datetime

class Player(SQLModel, table=True):
    """A tracked chess.com account (you + friends). Games are imported per player."""
    username: str = Field(primary_key=True)        # lowercase chess.com username
    display_name: str                              # as chess.com writes it, e.g. "Stefan_Dimitrov"
    active: bool = Field(default=True)
    import_since: datetime = tz_datetime()
    created_at: datetime = tz_datetime()

class User(SQLModel, table=True):
    """A person who logs in. Linked to the chess.com profile they own."""
    id: int | None = Field(default=None, primary_key=True)
    username: str = Field(index=True, unique=True)          # login name, lowercase
    password_hash: str
    player_username: str | None = Field(default=None, foreign_key="player.username")
    is_admin: bool = Field(default=False)
    created_at: datetime = tz_datetime()

class Study(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    owner_id: int = Field(foreign_key="user.id", index=True)
    name: str
    visibility: str = Field(default=VISIBILITY_PRIVATE, index=True)
    # repertoire category: "white" / "black" (the board opens from that side) or None
    side: str | None = Field(default=None, max_length=5)
    created_at: datetime = tz_datetime()
    updated_at: datetime = tz_datetime()


class StudyChapter(SQLModel, table=True):
    id: int | None = Field(default=None, primary_key=True)
    study_id: int = Field(foreign_key="study.id", index=True)
    # shown as  section › name  (e.g. "Anglo-Scandinavian Defense" › "Malvinas Variation");
    # no section = a chapter on its own. (section, name) is unique inside a study.
    section: str | None = Field(default=None, max_length=120)
    name: str
    position: int = 0                                  # order inside the study (not used for sorting any more)
    start_fen: str                                     # set up in the position editor
    # {"version": 1, "line": [uci, ...], "variations": [...], "comments": {node_id: text}}
    tree: dict = Field(default_factory=dict, sa_type=JSON)
    created_at: datetime = tz_datetime()
    updated_at: datetime = tz_datetime()


class ChapterGame(SQLModel, table=True):
    """A game attached to a chapter (one game can be in several chapters)."""
    chapter_id: int = Field(foreign_key="studychapter.id", primary_key=True)
    game_id: str = Field(foreign_key="game.id", primary_key=True)
    added_at: datetime = tz_datetime()