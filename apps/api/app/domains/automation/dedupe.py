"""Lọc tác vụ automation trùng lặp: ngừng dùng (retired, mềm) — không xóa dữ liệu, lịch sử chạy và phiên bản được giữ.

Quy tắc (an toàn, xác định):
1. Tác vụ chưa có code nào ⇒ ngừng dùng (không chạy được).
2. Các tác vụ active cùng module + cùng tên (đã chuẩn hóa khoảng trắng/hoa thường) HOẶC cùng code (sha256 phiên bản mới nhất)
   tạo thành một cụm; giữ 1 tác vụ: nhiều lần chạy nhất, rồi phiên bản mới nhất, rồi tạo sớm nhất; các tác vụ còn lại ngừng dùng.
Việc GỘP luồng tương tự (ví dụ tạo phiếu MAINT/SCM/IOT) là việc khác: tạo tác vụ gộp ở trạng thái chờ QC duyệt rồi mới ngừng bản cũ.
"""
from __future__ import annotations

import uuid
from collections import defaultdict
from dataclasses import dataclass, field

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.principal import SYSTEM_PRINCIPAL
from app.domains.automation.models import AutomationTask, CodeVersion, Execution
from app.domains.platform.audit import log_audit


@dataclass
class DedupeReport:
    retire: dict[uuid.UUID, str] = field(default_factory=dict)
    kept: int = 0
    lines: list[str] = field(default_factory=list)

    def summary(self) -> dict:
        return {"retire": len(self.retire), "active_after": self.kept}


def _norm(name: str) -> str:
    return " ".join(name.lower().split())


def plan(session: Session) -> DedupeReport:
    tasks = list(session.scalars(select(AutomationTask).where(AutomationTask.status == "active")))
    info: dict[uuid.UUID, dict] = {}
    for t in tasks:
        vs = list(session.scalars(select(CodeVersion).where(CodeVersion.task_id == t.id).order_by(CodeVersion.version_no.desc())))
        runs = session.scalar(select(func.count()).select_from(Execution).where(Execution.task_id == t.id)) or 0
        info[t.id] = {"task": t, "sha": vs[0].sha256 if vs else None, "runs": runs, "maxv": vs[0].version_no if vs else 0}
    rep = DedupeReport()
    for i, d in info.items():
        if d["sha"] is None:
            rep.retire[i] = "chưa có code nào (tác vụ rỗng)"
    by_name: dict[tuple, list[uuid.UUID]] = defaultdict(list)
    by_sha: dict[str, list[uuid.UUID]] = defaultdict(list)
    for i, d in info.items():
        if i in rep.retire:
            continue
        by_name[(d["task"].module_code, _norm(d["task"].name))].append(i)
        by_sha[d["sha"]].append(i)
    clusters: list[set[uuid.UUID]] = []
    for ids in [*by_name.values(), *by_sha.values()]:
        if len(ids) < 2:
            continue
        cur = set(ids)
        for m in [m for m in clusters if m & cur]:
            cur |= m
            clusters.remove(m)
        clusters.append(cur)
    for cl in clusters:
        order = sorted(cl, key=lambda i: (-info[i]["runs"], -info[i]["maxv"], info[i]["task"].created_at))
        for i in order[1:]:
            rep.retire[i] = f"trùng với tác vụ {str(order[0])[:8]} (cùng tên hoặc cùng code)"
    rep.kept = len(tasks) - len(rep.retire)
    for i, why in rep.retire.items():
        d = info[i]
        rep.lines.append(f"{str(i)[:8]} lần chạy={d['runs']} | {d['task'].module_code} | {d['task'].name[:70]} | {why}")
    return rep


def apply(session: Session, rep: DedupeReport) -> None:
    for i, why in rep.retire.items():
        t = session.get(AutomationTask, i)
        if t is None or t.status != "active":
            continue
        t.status = "retired"
        log_audit(session, SYSTEM_PRINCIPAL, "AUTOMATION_TASK_RETIRE", resource_type="automation_task", resource_id=str(i),
                  after={"reason": why, "by": "dedupe-automation"})
