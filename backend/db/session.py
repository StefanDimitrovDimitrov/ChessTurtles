from typing import Annotated, Iterator

from fastapi import Depends
from sqlalchemy import text
from sqlmodel import Session, create_engine

from backend.config import DATABASE_URL

engine = create_engine(
    DATABASE_URL,
    pool_pre_ping=True,  # reconnect transparently if PostgreSQL was restarted
    # SQLite only: background threads use the same connection
    connect_args={"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {},
)


def init_db() -> None:
    """The schema is managed by Alembic (`uv run alembic upgrade head`).
    Here we only check that the database is reachable, so a wrong URL fails at startup."""
    with engine.connect() as conn:
        conn.execute(text("SELECT 1"))


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session


SessionDep = Annotated[Session, Depends(get_session)]