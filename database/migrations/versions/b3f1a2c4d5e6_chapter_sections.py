"""chapter sections: "Chapter › Variation" instead of one long name

Adds studychapter.section and splits existing names like
"Anglo-Scandinavian Defense, Malvinas Variation" at the first ", "
into section "Anglo-Scandinavian Defense" and name "Malvinas Variation".

Revision ID: b3f1a2c4d5e6
Revises: 7c1d9e2f4a55
"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "b3f1a2c4d5e6"
down_revision: Union[str, None] = "7c1d9e2f4a55"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("studychapter", sa.Column("section", sa.String(length=120), nullable=True))
    conn = op.get_bind()
    rows = conn.execute(sa.text("SELECT id, name FROM studychapter")).fetchall()
    for chapter_id, name in rows:
        if name and ", " in name:
            section, rest = name.split(", ", 1)
            if section.strip() and rest.strip():
                conn.execute(
                    sa.text("UPDATE studychapter SET section = :s, name = :n WHERE id = :i"),
                    {"s": section.strip(), "n": rest.strip(), "i": chapter_id},
                )


def downgrade() -> None:
    conn = op.get_bind()
    conn.execute(sa.text(
        "UPDATE studychapter SET name = section || ', ' || name WHERE section IS NOT NULL"
    ))
    op.drop_column("studychapter", "section")
