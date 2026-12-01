"""test cases and module locator context

Revision ID: 0008
Revises: 0007
"""
from __future__ import annotations

import json
import re
from collections import defaultdict

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None

JSON = sa.JSON().with_variant(postgresql.JSONB(astext_type=sa.Text()), "postgresql")


def upgrade() -> None:
    with op.batch_alter_table("modules", schema=None) as batch_op:
        batch_op.add_column(sa.Column("locator_context", sa.Text(), server_default="", nullable=False))

    with op.batch_alter_table("automation_tasks", schema=None) as batch_op:
        batch_op.add_column(sa.Column("case_code", sa.String(length=40), server_default="", nullable=False))
        batch_op.add_column(sa.Column("case_type", sa.String(length=30), server_default="functional", nullable=False))
        batch_op.add_column(sa.Column("priority", sa.String(length=16), server_default="medium", nullable=False))
        batch_op.add_column(sa.Column("section", sa.String(length=120), server_default="", nullable=False))
        batch_op.add_column(sa.Column("test_steps", JSON, server_default="[]", nullable=False))
        batch_op.create_index("ix_automation_tasks_case_code", ["case_code"], unique=False)

    # Backfill case_code, section, and structured test_steps for existing tasks
    bind = op.get_bind()
    rows = bind.execute(
        sa.text(
            "SELECT id, module_code, flow, steps, case_code, section, test_steps "
            "FROM automation_tasks ORDER BY created_at ASC, id ASC"
        )
    ).mappings().all()

    counters: dict[str, int] = defaultdict(int)
    for row in rows:
        mod = (row["module_code"] or "GEN").strip().upper() or "GEN"
        cur_code = (row["case_code"] or "").strip()
        m = re.match(r"^TC-[A-Z0-9_-]+-(\d+)$", cur_code.upper())
        if m:
            counters[mod] = max(counters[mod], int(m.group(1)))

    for row in rows:
        mod = (row["module_code"] or "GEN").strip().upper() or "GEN"
        cur_code = (row["case_code"] or "").strip()
        cur_section = (row["section"] or "").strip()
        raw_steps = row["steps"]
        if isinstance(raw_steps, str):
            try:
                raw_steps = json.loads(raw_steps)
            except Exception:
                raw_steps = []
        raw_test_steps = row["test_steps"]
        if isinstance(raw_test_steps, str):
            try:
                raw_test_steps = json.loads(raw_test_steps)
            except Exception:
                raw_test_steps = []

        new_code = cur_code
        if not new_code:
            counters[mod] += 1
            new_code = f"TC-{mod}-{counters[mod]:03d}"

        new_section = cur_section or (row["flow"] or "").strip()[:120]
        new_test_steps = raw_test_steps if isinstance(raw_test_steps, list) and len(raw_test_steps) > 0 else [
            {
                "step_no": i + 1,
                "action": str(s).strip(),
                "test_data": "",
                "expected_result": "",
            }
            for i, s in enumerate(raw_steps or [])
            if str(s).strip()
        ]

        if new_code != cur_code or new_section != cur_section or (new_test_steps and not raw_test_steps):
            bind.execute(
                sa.text(
                    "UPDATE automation_tasks "
                    "SET case_code = :code, section = :sec, test_steps = :ts "
                    "WHERE id = :id"
                ),
                {
                    "code": new_code,
                    "sec": new_section,
                    "ts": json.dumps(new_test_steps, ensure_ascii=False),
                    "id": row["id"],
                },
            )


def downgrade() -> None:
    with op.batch_alter_table("automation_tasks", schema=None) as batch_op:
        batch_op.drop_index("ix_automation_tasks_case_code")
        batch_op.drop_column("test_steps")
        batch_op.drop_column("section")
        batch_op.drop_column("priority")
        batch_op.drop_column("case_type")
        batch_op.drop_column("case_code")

    with op.batch_alter_table("modules", schema=None) as batch_op:
        batch_op.drop_column("locator_context")
