"""Chuẩn hóa logic tính toán chỉ số QC Analytics trên backend.

Nguyên tắc bắt buộc:
- Không sử dụng mốc SLA 30 phút chung; tách riêng SLA theo mức độ nghiêm trọng P1–P4.
- Phân biệt rõ các timestamp nghiệp vụ: created_at, qc_assigned_at, dev_assigned_at, completed_at, plan_end_at.
- KHÔNG suy đoán timestamp bị thiếu từ updated_at.
- Mọi phép tính duration trả về phút (float) hoặc None khi thiếu dữ liệu; thống nhất UTC (hiển thị VN UTC+7).
- Xử lý đúng task bị hủy/đóng, task chuyển người, task đổi deadline, task không có deadline và task chờ nhiều vòng.
"""
from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.text import fold

VN = dt.timezone(dt.timedelta(hours=7))

# Ngưỡng cảnh báo At Risk có thể cấu hình (không phải SLA nghiệp vụ)
DEFAULT_AT_RISK_THRESHOLD = 0.80

# SLA theo P1–P4 (phút). P3 có thể cấu hình trong khoảng 24–48h (mặc định 48h = 2880p);
# P4 phụ thuộc deadline QC handoff đã thống nhất (KHÔNG dùng plan_end_at Dev).
SEVERITY_SLA_MINUTES: dict[str, int | None] = {
    "P1": 120,   # < 2 giờ từ created_at
    "P2": 480,   # < 8 giờ từ created_at
    "P3": 2880,  # 24–48 giờ theo quy định deadline xác nhận
    "P4": None,  # Theo kế hoạch & qc_handoff_deadline thống nhất (chưa có trường riêng)
}

CANCELLED_STATUSES = {4, 10, 11}
COMPLETED_STATUSES = {5}
PENDING_STATUSES = {0, 2, 3, 6}


def parse_utc(value: Any) -> dt.datetime | None:
    """Chuyển chuỗi ISO hoặc datetime sang UTC aware; trả None nếu rỗng/không hợp lệ."""
    if value is None:
        return None
    if isinstance(value, dt.datetime):
        return value.replace(tzinfo=dt.timezone.utc) if value.tzinfo is None else value.astimezone(dt.timezone.utc)
    txt = str(value).strip()
    if not txt:
        return None
    try:
        parsed = dt.datetime.fromisoformat(txt.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=VN)
    return parsed.astimezone(dt.timezone.utc)


def map_severity_to_priority_tier(severity_raw: str | None) -> str:
    """Ánh xạ severity Haraworks (Critical/Major/Minor/Trivial hoặc P1–P4) sang chuẩn P1–P4."""
    s = fold(severity_raw or "")
    if not s:
        return "UNSET"
    if s in ("p1", "critical", "blocker", "nghiem trong", "khan cap") or "p1" in s or "critical" in s:
        return "P1"
    if s in ("p2", "major", "high", "cao") or "p2" in s or "major" in s:
        return "P2"
    if s in ("p3", "minor", "medium", "trung binh") or "p3" in s or "minor" in s:
        return "P3"
    if s in ("p4", "trivial", "low", "thap") or "p4" in s or "trivial" in s:
        return "P4"
    return "UNSET"


def classify_lifecycle(status: int | None, is_closed: bool) -> str:
    """Phân tách rõ trạng thái vòng đời: completed | cancelled | active | pending."""
    if status in COMPLETED_STATUSES:
        return "completed"
    if status in CANCELLED_STATUSES:
        return "cancelled"
    if is_closed:
        # Đóng mà không phải status Hoàn thành -> coi là đã đóng/hủy ngoài luồng hoàn thành
        return "cancelled"
    if status == 1:
        return "active"
    return "pending"


def _extract_assignee(payload: dict) -> str:
    a = payload.get("assignTo") if isinstance(payload, dict) else None
    if isinstance(a, dict):
        return str(a.get("name") or "").strip()
    if isinstance(a, list) and a:
        return ", ".join(str(x.get("name") or "") for x in a if isinstance(x, dict) and x.get("name"))
    return ""


def _stage_from_state(status: int | None, is_closed: bool, assignee: str, is_qc_fn) -> str:
    lc = classify_lifecycle(status, is_closed)
    if lc == "completed":
        return "Done"
    if lc == "cancelled":
        return "Cancelled"
    if status in (3, 6):
        return "Release"
    if is_qc_fn(assignee):
        return "QC"
    if not assignee.strip() or status == 2:
        return "CX"
    return "Dev"


@dataclass
class SnapshotEvent:
    taken_at: dt.datetime
    assignee: str
    status: int | None
    is_closed: bool
    status_updated_at: dt.datetime | None
    plan_end_at: dt.datetime | None


def analyze_bug_record(
    *,
    created_at: dt.datetime | None,
    status: int | None,
    is_closed: bool,
    assignee: str,
    plan_end_at: dt.datetime | None,
    severity_raw: str | None,
    status_updated_at: dt.datetime | None,
    snapshots: list[SnapshotEvent],
    qc_member_defs: list[dict[str, str]],
    now: dt.datetime | None = None,
    at_risk_threshold: float = DEFAULT_AT_RISK_THRESHOLD,
    p3_sla_minutes: int | None = None,
) -> dict[str, Any]:
    """Hàm thuần (pure) tính toàn bộ timestamp nghiệp vụ, SLA P1–P4, waiting history và assignment history cho 1 Bug."""
    now_utc = parse_utc(now) or dt.datetime.now(dt.timezone.utc)
    created_utc = parse_utc(created_at)
    plan_end_utc = parse_utc(plan_end_at)
    st_upd_utc = parse_utc(status_updated_at)

    member_matchers = [
        (m["name"], [fold(t) for t in (m.get("name", ""), m.get("code", "")) if t and len(t.strip()) >= 3])
        for m in qc_member_defs
    ]

    def match_qc_name(person_str: str) -> str | None:
        fp = fold(person_str or "")
        if not fp:
            return None
        for m_name, toks in member_matchers:
            if any(tok in fp for tok in toks):
                return m_name
        return None

    def is_qc(person_str: str) -> bool:
        return match_qc_name(person_str) is not None

    snaps = sorted(snapshots, key=lambda x: x.taken_at)

    # 1. Assignment history & timestamps (qc_assigned_at, dev_assigned_at, completed_at)
    qc_assigned_at: dt.datetime | None = None
    dev_assigned_at: dt.datetime | None = None
    completed_at: dt.datetime | None = None
    qc_owners_seen: list[str] = []
    owner_intervals: list[dict[str, Any]] = []

    # 2. Workflow stage transitions cho Accumulated Waiting Duration & Current Waiting Aging
    stage_intervals: list[tuple[str, dt.datetime, dt.datetime]] = []
    accum_wait_min: dict[str, float] = {"CX": 0.0, "QC": 0.0, "Dev": 0.0, "Release": 0.0}

    prev_stage: str | None = None
    prev_stage_ts: dt.datetime | None = None
    prev_owner: str | None = None
    prev_owner_ts: dt.datetime | None = None

    for sn in snaps:
        ts = parse_utc(sn.taken_at)
        if ts is None:
            continue
        sn_qc = match_qc_name(sn.assignee)
        if sn_qc and sn_qc not in qc_owners_seen:
            qc_owners_seen.append(sn_qc)

        # Phát hiện lần đầu giao QC (không suy đoán từ updated_at)
        if qc_assigned_at is None and sn_qc is not None:
            if created_utc is not None and abs((ts - created_utc).total_seconds()) <= 3600:
                qc_assigned_at = created_utc
            else:
                qc_assigned_at = ts
        # Phát hiện lần đầu QC chuyển sang Dev (assignee không thuộc QC)
        elif qc_assigned_at is not None and dev_assigned_at is None and sn.assignee.strip() and sn_qc is None:
            dev_assigned_at = ts

        # Phát hiện completed_at thực sự từ chuyển trạng thái sang 5
        if completed_at is None and sn.status in COMPLETED_STATUSES:
            completed_at = parse_utc(sn.status_updated_at) or ts

        # Theo dõi owner intervals (phục vụ task chuyển người giữa các thành viên QC)
        if sn_qc != prev_owner:
            if prev_owner is not None and prev_owner_ts is not None and ts > prev_owner_ts:
                owner_intervals.append({
                    "member": prev_owner,
                    "start_at": prev_owner_ts.isoformat(),
                    "end_at": ts.isoformat(),
                    "minutes": round((ts - prev_owner_ts).total_seconds() / 60.0, 1),
                })
            prev_owner = sn_qc
            prev_owner_ts = ts

        # Theo dõi stage transitions
        stg = _stage_from_state(sn.status, sn.is_closed, sn.assignee, is_qc)
        if prev_stage is not None and prev_stage_ts is not None and ts > prev_stage_ts:
            stage_intervals.append((prev_stage, prev_stage_ts, ts))
        if stg != prev_stage:
            prev_stage = stg
            prev_stage_ts = ts

    # Trạng thái hiện tại của bản ghi Bug
    current_lifecycle = classify_lifecycle(status, is_closed)
    current_stage = _stage_from_state(status, is_closed, assignee, is_qc)
    current_qc_owner = match_qc_name(assignee)
    if current_qc_owner and current_qc_owner not in qc_owners_seen:
        qc_owners_seen.append(current_qc_owner)

    # Nếu chưa có snapshot nào nhưng hiện tại đang gán QC từ đầu -> có thể lấy created_at nếu không đổi người
    if qc_assigned_at is None and not snaps and current_qc_owner is not None and created_utc is not None:
        qc_assigned_at = created_utc

    # Nếu completed nhưng chưa có snapshot chuyển sang 5 -> CHỈ dùng status_Updated_At nếu có, KHÔNG dùng updated_at!
    if completed_at is None and current_lifecycle == "completed" and st_upd_utc is not None:
        completed_at = st_upd_utc

    # Khép khoảng stage cuối cùng đến now_utc cho task chưa kết thúc
    current_stage_started_at: dt.datetime | None = None
    if current_stage in ("CX", "QC", "Dev", "Release"):
        if prev_stage == current_stage and prev_stage_ts is not None:
            current_stage_started_at = prev_stage_ts
        elif not snaps and created_utc is not None:
            current_stage_started_at = created_utc
        if current_stage_started_at is not None and now_utc > current_stage_started_at:
            stage_intervals.append((current_stage, current_stage_started_at, now_utc))

    if prev_owner is not None and prev_owner_ts is not None and current_stage not in ("Done", "Cancelled") and now_utc > prev_owner_ts:
        owner_intervals.append({
            "member": prev_owner,
            "start_at": prev_owner_ts.isoformat(),
            "end_at": now_utc.isoformat(),
            "minutes": round((now_utc - prev_owner_ts).total_seconds() / 60.0, 1),
        })

    for stg, s_ts, e_ts in stage_intervals:
        if stg in accum_wait_min and e_ts > s_ts:
            accum_wait_min[stg] = round(accum_wait_min[stg] + (e_ts - s_ts).total_seconds() / 60.0, 1)

    current_waiting_minutes: float | None = None
    if current_stage in ("CX", "QC", "Dev", "Release") and current_stage_started_at is not None and now_utc >= current_stage_started_at:
        current_waiting_minutes = round((now_utc - current_stage_started_at).total_seconds() / 60.0, 1)

    # 3. QC Pickup Time & End-to-end Intake Time (tách biệt hoàn toàn, chỉ tính khi đủ timestamp hợp lệ)
    qc_pickup_minutes: float | None = None
    e2e_intake_minutes: float | None = None
    if qc_assigned_at is not None and dev_assigned_at is not None and dev_assigned_at >= qc_assigned_at:
        qc_pickup_minutes = round((dev_assigned_at - qc_assigned_at).total_seconds() / 60.0, 1)
    if created_utc is not None and dev_assigned_at is not None and dev_assigned_at >= created_utc:
        e2e_intake_minutes = round((dev_assigned_at - created_utc).total_seconds() / 60.0, 1)

    # Pending QC Intake: đã giao QC, chưa có sự kiện chuyển Dev hợp lệ, và vẫn đang mở ở giai đoạn QC
    pending_qc_intake = bool(
        current_lifecycle in ("active", "pending")
        and current_stage == "QC"
        and qc_assigned_at is not None
        and dev_assigned_at is None
    )
    pending_intake_aging_minutes: float | None = None
    if pending_qc_intake and qc_assigned_at is not None and now_utc >= qc_assigned_at:
        pending_intake_aging_minutes = round((now_utc - qc_assigned_at).total_seconds() / 60.0, 1)

    # 4. SLA theo P1–P4 (KHÔNG dùng SLA 30p, KHÔNG dùng plan_end_at Dev cho P4)
    severity_tier = map_severity_to_priority_tier(severity_raw)
    sla_target_min = p3_sla_minutes if (severity_tier == "P3" and p3_sla_minutes is not None) else SEVERITY_SLA_MINUTES.get(severity_tier)
    sla_start = created_utc if severity_tier in ("P1", "P2", "P3") else None

    sla_consumption_pct: float | None = None
    sla_status = "not_applicable"
    if severity_tier == "UNSET":
        sla_status = "no_severity"
    elif sla_target_min is None:
        sla_status = "no_sla_target"
    elif sla_start is not None:
        if dev_assigned_at is not None and dev_assigned_at >= sla_start:
            elapsed_min = (dev_assigned_at - sla_start).total_seconds() / 60.0
            sla_consumption_pct = round((elapsed_min / sla_target_min) * 100.0, 1)
            sla_status = "met" if elapsed_min <= sla_target_min else "breached"
        elif pending_qc_intake and now_utc >= sla_start:
            elapsed_min = (now_utc - sla_start).total_seconds() / 60.0
            sla_consumption_pct = round((elapsed_min / sla_target_min) * 100.0, 1)
            if elapsed_min > sla_target_min:
                sla_status = "breached"
            elif elapsed_min >= sla_target_min * at_risk_threshold:
                sla_status = "at_risk"
            else:
                sla_status = "in_sla"

    # 5. Deadline & On-time / Overdue / Due Soon (24h)
    has_valid_deadline = plan_end_utc is not None
    is_overdue = bool(current_lifecycle in ("active", "pending") and plan_end_utc is not None and now_utc > plan_end_utc)
    is_due_soon_24h = bool(
        current_lifecycle in ("active", "pending")
        and plan_end_utc is not None
        and now_utc <= plan_end_utc <= now_utc + dt.timedelta(hours=24)
    )
    is_on_time_completed: bool | None = None
    if current_lifecycle == "completed" and plan_end_utc is not None and completed_at is not None:
        is_on_time_completed = completed_at <= plan_end_utc

    return {
        "lifecycle": current_lifecycle,
        "severity_tier": severity_tier,
        "qc_assigned_at": qc_assigned_at.isoformat() if qc_assigned_at else "",
        "dev_assigned_at": dev_assigned_at.isoformat() if dev_assigned_at else "",
        "completed_at": completed_at.isoformat() if completed_at else "",
        "has_valid_deadline": has_valid_deadline,
        "is_overdue": is_overdue,
        "is_due_soon_24h": is_due_soon_24h,
        "is_on_time_completed": is_on_time_completed,
        "qc_pickup_minutes": qc_pickup_minutes,
        "e2e_intake_minutes": e2e_intake_minutes,
        "pending_qc_intake": pending_qc_intake,
        "pending_intake_aging_minutes": pending_intake_aging_minutes,
        "sla_target_minutes": sla_target_min,
        "sla_consumption_pct": sla_consumption_pct,
        "sla_status": sla_status,
        "stage": current_stage,
        "current_waiting_minutes": current_waiting_minutes,
        "accumulated_waiting_minutes": accum_wait_min,
        "blocked_duration_minutes": None,  # Chưa có event log blocked riêng từ Haraworks
        "qc_owners_history": qc_owners_seen,
        "owner_intervals": owner_intervals,
        "has_workflow_history": len(snaps) > 0,
    }


def compute_bugs_analytics(
    session: Session,
    bugs: list,
    qc_member_defs: list[dict[str, str]],
    *,
    now: dt.datetime | None = None,
) -> dict[uuid.UUID, dict[str, Any]]:
    """Tải toàn bộ BugSnapshot và chạy analyze_bug_record cho tập Bug."""
    from app.domains.bugs.models import BugSnapshot
    from app.domains.bugs.service import extract_additional_info

    if not bugs:
        return {}

    bug_ids = [b.id for b in bugs]
    snaps = session.scalars(
        select(BugSnapshot).where(BugSnapshot.bug_id.in_(bug_ids)).order_by(BugSnapshot.taken_at.asc())
    ).all()
    by_bug: dict[uuid.UUID, list[SnapshotEvent]] = {}
    for sn in snaps:
        p = sn.payload if isinstance(sn.payload, dict) else {}
        act_st = p.get("active_Status")
        sn_closed = (act_st is False) or (str(act_st).lower() == "false")
        by_bug.setdefault(sn.bug_id, []).append(
            SnapshotEvent(
                taken_at=parse_utc(sn.taken_at) or dt.datetime.now(dt.timezone.utc),
                assignee=_extract_assignee(p),
                status=p.get("status") if isinstance(p.get("status"), int) else None,
                is_closed=sn_closed,
                status_updated_at=parse_utc(p.get("status_Updated_At")),
                plan_end_at=parse_utc(p.get("plan_End_At") or p.get("planEndAt")),
            )
        )

    out: dict[uuid.UUID, dict[str, Any]] = {}
    for b in bugs:
        extra = b.extra if isinstance(b.extra, dict) else {}
        ai = extract_additional_info(extra.get("additionalInfo"), extra)
        out[b.id] = analyze_bug_record(
            created_at=b.created_at_ext,
            status=b.status,
            is_closed=bool(b.is_closed),
            assignee=b.assignee or "",
            plan_end_at=parse_utc(extra.get("plan_End_At") or extra.get("planEndAt")),
            severity_raw=ai.get("severity"),
            status_updated_at=parse_utc(extra.get("status_Updated_At")),
            snapshots=by_bug.get(b.id, []),
            qc_member_defs=qc_member_defs,
            now=now,
        )
    return out


def analyze_non_bug_task(
    *,
    status: int | None,
    is_closed: bool,
    plan_end_at: Any,
    now: dt.datetime | None = None,
) -> dict[str, Any]:
    """Chuẩn hóa cờ lifecycle, deadline, overdue, due_soon_24h cho Task Function / Release Function.
    Lưu ý: source_passages hiện chưa có status_history/completed_at nên completed_at = '' và is_on_time_completed = None.
    """
    now_utc = parse_utc(now) or dt.datetime.now(dt.timezone.utc)
    plan_end_utc = parse_utc(plan_end_at)
    lc = classify_lifecycle(status, is_closed)
    has_valid_deadline = plan_end_utc is not None
    is_overdue = bool(lc in ("active", "pending") and plan_end_utc is not None and now_utc > plan_end_utc)
    is_due_soon_24h = bool(
        lc in ("active", "pending")
        and plan_end_utc is not None
        and now_utc <= plan_end_utc <= now_utc + dt.timedelta(hours=24)
    )
    return {
        "lifecycle": lc,
        "completed_at": "",
        "has_valid_deadline": has_valid_deadline,
        "is_overdue": is_overdue,
        "is_due_soon_24h": is_due_soon_24h,
        "is_on_time_completed": None,
        "has_workflow_history": False,
    }
