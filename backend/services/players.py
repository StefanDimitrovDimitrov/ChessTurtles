"""Tracked players (you + friends)."""
from datetime import datetime, timezone

from sqlmodel import Session, select

from backend.config import CHESS_USERNAME
from backend.db.session import engine
from backend.db.models import Player


def as_utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def active_players() -> list[tuple[str, datetime]]:
    """[(username, import_since)] - you first, so your own games are found fastest."""
    with Session(engine) as session:
        players = session.exec(select(Player).where(Player.active == True)).all()  # noqa: E712
        result = [(p.username, as_utc(p.import_since)) for p in players]
    me = CHESS_USERNAME.lower()
    return sorted(result, key=lambda p: p[0] != me)


def active_usernames() -> list[str]:
    return [username for username, _ in active_players()]