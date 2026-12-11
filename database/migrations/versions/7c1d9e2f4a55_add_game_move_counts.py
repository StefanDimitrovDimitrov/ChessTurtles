"""add move_counts to game (per-color move categories for the stats page)

Revision ID: 7c1d9e2f4a55
Revises: 4eb17eb328c9
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "7c1d9e2f4a55"
down_revision: Union[str, None] = "4eb17eb328c9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("game", sa.Column("move_counts", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("game", "move_counts")
