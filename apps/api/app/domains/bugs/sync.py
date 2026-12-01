"""Đồng bộ bug trực tiếp từ Haraworks (CHỈ ĐỌC), theo từng dự án, giữ con trỏ phiên bản như bản Node (bug-live.js)."""
from __future__ import annotations

import datetime as dt
import re

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.domains.bugs.models import Bug, Project
from app.domains.bugs.service import Report, get_source, live_fields, module_index, upsert_bug
from app.domains.integrations.clients import HaraworksAuthError, HaraworksClient

BIG_PROJECT = 1000  # dự án lớn hơn mức này: chỉ lấy chi tiết task MỚI hoặc tạo gần đây
RECENT_DAYS = 14
BUG_FIELDS = """id name status active_Status priority is_Deleted created_At status_Updated_At plan_Start_At plan_End_At project_Id
  created_By { id name } assignTo { id name } approverEntity { user_Name department_Name } additionalInfo { key value }"""
IS_BUG_TITLE = re.compile(r"\[\s*(bug|iss\w*)\s*\]", re.I)  # tag [Bug]/[Issue] (kể cả gõ sai như [Issuse]), như bản Node
BUG_PROJECT_RE = re.compile(r"-\s*empty$|^ODOO BUG PRODUCTION$", re.I)
ALL_TASKS_RE = re.compile(r"^ODOO BUG PRODUCTION$", re.I)


def _discover_bug_projects(session: Session, client: HaraworksClient, src, all_tasks: dict, rep: Report) -> list[Project]:
    existing = {p.external_id: p for p in session.scalars(select(Project).where(Project.source_id == src.id))}
    try:
        remote = client.projects() or []
    except HaraworksAuthError:
        raise
    except Exception:  # noqa: BLE001
        remote = []
    for rp in remote:
        pid = str(rp.get("id") or "").strip()
        name = str(rp.get("name") or "").strip()
        if not pid or not name or not BUG_PROJECT_RE.search(name):
            continue
        if pid not in existing:
            proj = Project(source_id=src.id, external_id=pid, name=name)
            session.add(proj)
            session.flush()
            existing[pid] = proj
            rep.projects_created += 1
        elif existing[pid].name != name:
            existing[pid].name = name
        if ALL_TASKS_RE.search(name):
            all_tasks[pid] = True
    return list(existing.values())


def _apply_remote_task(
    session: Session,
    src,
    t: dict,
    proj: Project | None,
    idx: dict[str, str],
    rep: Report,
    *,
    all_tasks_project: bool = False,
) -> None:
    """Áp dụng 1 task trả về từ Haraworks: đánh dấu xóa nếu is_Deleted=True, hoặc cập nhật/tạo bug trong savepoint."""
    tid = str(t.get("id") or "").strip()
    if not tid:
        return
    if t.get("is_Deleted"):
        existing = session.scalar(select(Bug).where(Bug.source_id == src.id, Bug.external_id == tid))
        if existing is not None and not existing.is_deleted:
            existing.is_deleted = True
            rep.updated += 1
        return
    if not (t.get("name") or "").strip():
        return
    if not all_tasks_project and not IS_BUG_TITLE.search(t["name"]):
        return
    try:
        with session.begin_nested():
            upsert_bug(session, src, tid, live_fields(t, proj, idx), t, rep)
    except Exception as exc:  # noqa: BLE001
        rep.errors.append(f"{tid}: {exc}")


def sync_bugs(session: Session, client: HaraworksClient, *, now: dt.datetime | None = None) -> dict:
    now = now or utcnow()
    src = get_source(session, "haraworks", "Haraworks (realtime)")
    cfg = dict(src.config or {})
    versions, seen, all_tasks = dict(cfg.get("versions") or {}), dict(cfg.get("seen") or {}), dict(cfg.get("all_tasks") or {})
    rep = Report("haraworks")
    idx = module_index(session)
    recent = (now - dt.timedelta(days=RECENT_DAYS)).isoformat()
    changed_projects = 0
    fetched_ids: set[str] = set()
    projects = _discover_bug_projects(session, client, src, all_tasks, rep)
    proj_by_id = {p.id: p for p in projects}
    proj_by_ext = {p.external_id: p for p in projects}

    for proj in projects:
        pid = proj.external_id
        lst = client.get_list_task(versions.get(pid, "0"), pid)
        if lst is None:  # không đổi danh sách ID từ lần trước
            continue
        changed_projects += 1
        ids = lst["ids"]
        before = set(seen.get(pid) or [])
        if len(ids) <= BIG_PROJECT:
            to_fetch = ids
        else:
            known = {e: c for e, c in session.execute(select(Bug.external_id, Bug.created_at_ext).where(Bug.source_id == src.id, Bug.project_id == proj.id))}
            to_fetch = [i for i in ids if i not in before or (known.get(i) and known[i].isoformat() >= recent)]
        for t in client.get_tasks(to_fetch, BUG_FIELDS):
            tid = str(t.get("id") or "").strip()
            if tid:
                fetched_ids.add(tid)
            _apply_remote_task(session, src, t, proj, idx, rep, all_tasks_project=bool(all_tasks.get(pid)))
        versions[pid], seen[pid] = lst["timestamp"], ids

    # Luôn làm mới các bug ĐANG MỞ trong DB chưa được lấy ở trên để bắt kịp mọi thay đổi trạng thái (đóng/hoàn thành/xóa)
    open_bugs = session.scalars(
        select(Bug).where(
            Bug.source_id == src.id,
            Bug.is_deleted.is_(False),
            Bug.is_closed.is_(False),
        )
    ).all()
    open_to_refresh = [b for b in open_bugs if b.external_id and b.external_id not in fetched_ids]
    if open_to_refresh:
        open_map = {b.external_id: b for b in open_to_refresh}
        for t in client.get_tasks(list(open_map.keys()), BUG_FIELDS):
            tid = str(t.get("id") or "").strip()
            if not tid:
                continue
            b_row = open_map.get(tid)
            b_proj = proj_by_id.get(b_row.project_id) if (b_row and b_row.project_id) else proj_by_ext.get(str(t.get("project_Id") or ""))
            _apply_remote_task(
                session,
                src,
                t,
                b_proj,
                idx,
                rep,
                all_tasks_project=bool(b_proj and all_tasks.get(b_proj.external_id)),
            )

    src.config = {**cfg, "versions": versions, "seen": seen, "all_tasks": all_tasks}
    src.last_sync_at, src.last_sync_status = now, f"ok: {rep.created} mới, {rep.updated} đổi, {len(rep.errors)} lỗi"
    out = rep.summary()
    out["projects_changed"] = changed_projects
    return out
