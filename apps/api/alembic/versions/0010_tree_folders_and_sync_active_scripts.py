"""tree folders and sync active scripts

Revision ID: 0010
Revises: 0009
"""
from __future__ import annotations

import uuid

from alembic import op
import sqlalchemy as sa

revision = "0010"
down_revision = "0009"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "test_folders",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("name", sa.String(length=160), nullable=False),
        sa.Column("module_code", sa.String(length=40), nullable=False),
        sa.Column("parent_id", sa.Uuid(), nullable=True),
        sa.Column("sort_order", sa.Integer(), server_default="0", nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), server_default=sa.text("CURRENT_TIMESTAMP"), nullable=False),
        sa.ForeignKeyConstraint(["parent_id"], ["test_folders.id"], name=op.f("fk_test_folders_parent_id_test_folders"), ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_test_folders")),
    )
    op.create_index("ix_test_folders_module_code", "test_folders", ["module_code"], unique=False)
    op.create_index("ix_test_folders_parent_id", "test_folders", ["parent_id"], unique=False)

    with op.batch_alter_table("automation_tasks", schema=None) as batch_op:
        batch_op.add_column(sa.Column("folder_id", sa.Uuid(), nullable=True))
        batch_op.add_column(sa.Column("sort_order", sa.Integer(), server_default="0", nullable=False))
        batch_op.create_foreign_key(
            "fk_automation_tasks_folder_id_test_folders",
            "test_folders",
            ["folder_id"],
            ["id"],
            ondelete="SET NULL",
        )
        batch_op.create_index("ix_automation_tasks_folder_id", ["folder_id"], unique=False)

    bind = op.get_bind()

    # 1. Tự động chuyển section có thật thành folder tương ứng trong test_folders
    sec_rows = bind.execute(
        sa.text(
            "SELECT DISTINCT module_code, TRIM(section) AS sec "
            "FROM automation_tasks "
            "WHERE TRIM(section) <> '' AND status = 'active'"
        )
    ).mappings().all()

    folder_map: dict[tuple[str, str], uuid.UUID] = {}
    for idx, row in enumerate(sec_rows):
        mod = (row["module_code"] or "GEN").strip().upper()
        sec = (row["sec"] or "").strip()[:160]
        if not sec:
            continue
        fid = uuid.uuid4()
        bind.execute(
            sa.text(
                "INSERT INTO test_folders (id, name, module_code, parent_id, sort_order) "
                "VALUES (:id, :name, :mod, NULL, :ord)"
            ),
            {"id": fid, "name": sec, "mod": mod, "ord": idx},
        )
        folder_map[(mod, sec)] = fid

    if folder_map:
        task_rows = bind.execute(
            sa.text("SELECT id, module_code, TRIM(section) AS sec FROM automation_tasks WHERE TRIM(section) <> ''")
        ).mappings().all()
        for tr in task_rows:
            key = ((tr["module_code"] or "GEN").strip().upper(), (tr["sec"] or "").strip()[:160])
            fid = folder_map.get(key)
            if fid:
                bind.execute(
                    sa.text("UPDATE automation_tasks SET folder_id = :fid WHERE id = :tid"),
                    {"fid": fid, "tid": tr["id"]},
                )

    # 2. Đồng bộ kích hoạt tất cả các Script cũ đang bị kẹt ở PENDING (chưa có bản APPROVED)
    first_user_id = bind.execute(sa.text("SELECT id FROM users ORDER BY created_at ASC LIMIT 1")).scalar()
    if first_user_id is not None:
        pending_tasks = bind.execute(
            sa.text(
                "SELECT t.id FROM automation_tasks t "
                "WHERE t.status = 'active' AND COALESCE(t.automation_mode, 'AUTO') <> 'MANUAL' "
                "AND EXISTS (SELECT 1 FROM automation_code_versions v WHERE v.task_id = t.id) "
                "AND NOT EXISTS (SELECT 1 FROM automation_code_versions v WHERE v.task_id = t.id AND v.status = 'APPROVED')"
            )
        ).scalars().all()
        for tid in pending_tasks:
            latest_vid = bind.execute(
                sa.text(
                    "SELECT id FROM automation_code_versions "
                    "WHERE task_id = :tid ORDER BY version_no DESC LIMIT 1"
                ),
                {"tid": tid},
            ).scalar()
            if latest_vid is not None:
                bind.execute(
                    sa.text(
                        "UPDATE automation_code_versions "
                        "SET status = 'APPROVED', approved_by = :uid, "
                        "    approved_at = COALESCE(approved_at, created_at, CURRENT_TIMESTAMP) "
                        "WHERE id = :vid"
                    ),
                    {"uid": first_user_id, "vid": latest_vid},
                )

    # 3. Hủy các lượt chạy bị treo ở QUEUED quá 10 phút trước khi bật Runner tự động
    if bind.dialect.name == "postgresql":
        bind.execute(
            sa.text(
                "UPDATE executions "
                "SET status = 'CANCELLED', finished_at = NOW(), "
                "    error = 'Đã hủy lượt chờ cũ từ trước khi bật Runner tự động' "
                "WHERE status = 'QUEUED' AND queued_at < (NOW() - INTERVAL '10 minutes')"
            )
        )


def downgrade() -> None:
    with op.batch_alter_table("automation_tasks", schema=None) as batch_op:
        batch_op.drop_index("ix_automation_tasks_folder_id")
        batch_op.drop_constraint("fk_automation_tasks_folder_id_test_folders", type_="foreignkey")
        batch_op.drop_column("sort_order")
        batch_op.drop_column("folder_id")

    op.drop_index("ix_test_folders_parent_id", table_name="test_folders")
    op.drop_index("ix_test_folders_module_code", table_name="test_folders")
    op.drop_table("test_folders")
