"""clean legacy abbreviated section codes on automation tasks

Revision ID: 0009
Revises: 0008
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

LEGACY_CODES = ("BC", "LOC", "XL", "DS", "CHUNG", "PT", "TAO", "HL", "TL", "COT", "LICH")


def upgrade() -> None:
    bind = op.get_bind()
    placeholders = ", ".join(f"'{c}'" for c in LEGACY_CODES)
    bind.execute(
        sa.text(
            f"UPDATE automation_tasks "
            f"SET section = '' "
            f"WHERE UPPER(TRIM(section)) IN ({placeholders}) "
            f"   OR (TRIM(flow_code) <> '' AND UPPER(TRIM(section)) = UPPER(TRIM(flow_code)))"
        )
    )


def downgrade() -> None:
    pass
