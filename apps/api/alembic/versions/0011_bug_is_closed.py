"""add is_closed column on bugs and restore original Haraworks status from snapshot

Revision ID: 0011
Revises: 0010
"""
from __future__ import annotations

import json

from alembic import op
import sqlalchemy as sa

revision = "0011"
down_revision = "0010"
branch_labels = None
depends_on = None

CLOSED_STATUSES = (4, 5, 10, 11)


def upgrade() -> None:
    with op.batch_alter_table("bugs", schema=None) as batch_op:
        batch_op.add_column(sa.Column("is_closed", sa.Boolean(), server_default=sa.false(), nullable=False))
        batch_op.create_index("ix_bugs_is_closed", ["is_closed"], unique=False)

    bind = op.get_bind()
    rows = bind.execute(sa.text("SELECT id, status, extra FROM bugs")).mappings().all()
    for row in rows:
        extra_raw = row["extra"]
        extra = json.loads(extra_raw) if isinstance(extra_raw, str) else (extra_raw or {})
        if not isinstance(extra, dict):
            extra = {}

        cur_status = row["status"]
        active_status = extra.get("active_Status")
        new_status = cur_status

        if cur_status == 12:
            snap_row = bind.execute(
                sa.text(
                    "SELECT payload FROM bug_snapshots "
                    "WHERE bug_id = :bid ORDER BY taken_at DESC LIMIT 1"
                ),
                {"bid": row["id"]},
            ).mappings().first()
            restored = None
            if snap_row is not None:
                p_raw = snap_row["payload"]
                p = json.loads(p_raw) if isinstance(p_raw, str) else (p_raw or {})
                if isinstance(p, dict) and p.get("status") is not None:
                    try:
                        cand = int(p["status"])
                        if cand != 12:
                            restored = cand
                    except (TypeError, ValueError):
                        pass
            new_status = restored if restored is not None else 0

        if cur_status == 12 or active_status is False:
            is_closed = True
        elif active_status is True:
            is_closed = False
        else:
            is_closed = new_status in CLOSED_STATUSES

        if new_status != cur_status or is_closed:
            bind.execute(
                sa.text("UPDATE bugs SET status = :st, is_closed = :cl WHERE id = :bid"),
                {"st": new_status, "cl": is_closed, "bid": row["id"]},
            )


def downgrade() -> None:
    with op.batch_alter_table("bugs", schema=None) as batch_op:
        batch_op.drop_index("ix_bugs_is_closed")
        batch_op.drop_column("is_closed")
