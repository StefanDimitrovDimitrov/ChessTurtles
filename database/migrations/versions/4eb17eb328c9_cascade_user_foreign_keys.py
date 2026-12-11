"""cascade user foreign keys

Revision ID: 4eb17eb328c9
Revises: fa32d5c5b0ea
Create Date: 2026-11-15 11:51:15.224244

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import sqlmodel


# revision identifiers, used by Alembic.
revision: str = '4eb17eb328c9'
down_revision: Union[str, Sequence[str], None] = 'fa32d5c5b0ea'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # notes of a deleted user are deleted with them
    for table in ("savedanalysis", "positionidea"):
        op.drop_constraint(f"{table}_user_id_fkey", table, type_="foreignkey")
        op.create_foreign_key(
            f"{table}_user_id_fkey", table, "user", ["user_id"], ["id"], ondelete="CASCADE"
        )


def downgrade() -> None:
    for table in ("savedanalysis", "positionidea"):
        op.drop_constraint(f"{table}_user_id_fkey", table, type_="foreignkey")
        op.create_foreign_key(f"{table}_user_id_fkey", table, "user", ["user_id"], ["id"])