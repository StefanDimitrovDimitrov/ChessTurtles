"""personal notes per user

Revision ID: e41b0d9c0742
Revises: e525e1c5aa8f
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "e41b0d9c0742"
down_revision: Union[str, None] = "e525e1c5aa8f"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

OWNER = "stefan_dimitrov"   # existing notes go to this user


def _make_personal(table: str, key: str) -> None:
    op.add_column(table, sa.Column("user_id", sa.Integer(), nullable=True))
    # "user" is a reserved word in PostgreSQL -> must be quoted
    op.execute(f"""UPDATE {table} SET user_id = (SELECT id FROM "user" WHERE username = '{OWNER}')""")
    op.execute(f"DELETE FROM {table} WHERE user_id IS NULL")       # only if that user is missing
    op.alter_column(table, "user_id", nullable=False)
    op.drop_constraint(f"{table}_pkey", table, type_="primary")
    op.create_primary_key(f"{table}_pkey", table, ["user_id", key])
    op.create_foreign_key(f"{table}_user_id_fkey", table, "user", ["user_id"], ["id"], ondelete="CASCADE")


def _make_shared(table: str, key: str) -> None:
    op.drop_constraint(f"{table}_user_id_fkey", table, type_="foreignkey")
    op.drop_constraint(f"{table}_pkey", table, type_="primary")
    # keep one row per key (the owner's) so the old single-key primary key fits again
    op.execute(f"""DELETE FROM {table} WHERE user_id <> (SELECT id FROM "user" WHERE username = '{OWNER}')""")
    op.create_primary_key(f"{table}_pkey", table, [key])
    op.drop_column(table, "user_id")


def upgrade() -> None:
    _make_personal("savedanalysis", "game_id")
    _make_personal("positionidea", "epd")


def downgrade() -> None:
    _make_shared("positionidea", "epd")
    _make_shared("savedanalysis", "game_id")