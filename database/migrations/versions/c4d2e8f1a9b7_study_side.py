"""study side: White / Black repertoire category

Revision ID: c4d2e8f1a9b7
Revises: b3f1a2c4d5e6
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "c4d2e8f1a9b7"
down_revision: Union[str, None] = "b3f1a2c4d5e6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("study", sa.Column("side", sa.String(length=5), nullable=True))


def downgrade() -> None:
    op.drop_column("study", "side")
