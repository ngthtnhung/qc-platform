from __future__ import annotations

import datetime as dt

from app.domains.sources.analytics import (
    SnapshotEvent,
    analyze_bug_record,
    analyze_non_bug_task,
    map_severity_to_priority_tier,
)

UTC = dt.timezone.utc
QC_MEMBERS = [
    {"name": "Nguyễn Thị Tuyết Nhung", "code": "SC017007"},
    {"name": "Nguyễn Duy Luật", "code": "SC007866"},
]


def test_p1_p4_severity_mapping():
    assert map_severity_to_priority_tier("Critical") == "P1"
    assert map_severity_to_priority_tier("Major") == "P2"
    assert map_severity_to_priority_tier("Minor") == "P3"
    assert map_severity_to_priority_tier("Trivial") == "P4"
    assert map_severity_to_priority_tier("") == "UNSET"


def test_unfinished_task_at_risk_and_due_soon_24h():
    """Task chưa hoàn thành: P1 (120p) đã chờ 100p (83.3% >= 80%) -> At Risk; deadline trong 24h -> is_due_soon_24h=True."""
    created = dt.datetime(2026, 11, 30, 1, 0, tzinfo=UTC)
    now = dt.datetime(2026, 11, 30, 2, 40, tzinfo=UTC)  # +100p
    plan_end = dt.datetime(2026, 11, 30, 10, 0, tzinfo=UTC)  # trong 24h tới

    snaps = [
        SnapshotEvent(taken_at=created + dt.timedelta(minutes=5), assignee="Nguyễn Thị Tuyết Nhung", status=0, is_closed=False, status_updated_at=None, plan_end_at=plan_end),
    ]
    res = analyze_bug_record(
        created_at=created,
        status=0,
        is_closed=False,
        assignee="Nguyễn Thị Tuyết Nhung",
        plan_end_at=plan_end,
        severity_raw="Critical",
        status_updated_at=None,
        snapshots=snaps,
        qc_member_defs=QC_MEMBERS,
        now=now,
    )
    assert res["lifecycle"] == "pending"
    assert res["severity_tier"] == "P1"
    assert res["sla_target_minutes"] == 120
    assert res["pending_qc_intake"] is True
    assert res["pending_intake_aging_minutes"] == 100.0
    assert res["sla_status"] == "at_risk"
    assert res["sla_consumption_pct"] == 83.3
    assert res["is_due_soon_24h"] is True
    assert res["is_overdue"] is False


def test_p2_breached_sla_vs_p1_met_sla():
    """Không dùng mốc 30p: P1 chuyển Dev sau 90p -> Đạt SLA (<120p); P2 chuyển Dev sau 500p -> Vi phạm SLA (>480p)."""
    created = dt.datetime(2026, 11, 30, 0, 0, tzinfo=UTC)
    # P1: giao QC lúc 00:10, chuyển Dev lúc 01:30 -> QC Pickup = 80p, E2E = 90p <= 120p -> met
    res_p1 = analyze_bug_record(
        created_at=created,
        status=1,
        is_closed=False,
        assignee="Dev A",
        plan_end_at=None,
        severity_raw="Critical",
        status_updated_at=None,
        snapshots=[
            SnapshotEvent(taken_at=created + dt.timedelta(minutes=10), assignee="Nguyễn Duy Luật", status=0, is_closed=False, status_updated_at=None, plan_end_at=None),
            SnapshotEvent(taken_at=created + dt.timedelta(minutes=90), assignee="Dev A", status=1, is_closed=False, status_updated_at=None, plan_end_at=None),
        ],
        qc_member_defs=QC_MEMBERS,
        now=created + dt.timedelta(hours=3),
    )
    assert res_p1["sla_status"] == "met"
    assert res_p1["e2e_intake_minutes"] == 90.0
    assert res_p1["qc_pickup_minutes"] == 90.0  # first snap within 60m of created -> qc_assigned_at = created

    # P2: giao QC sau 2h (02:00), chuyển Dev lúc 08:20 (500p từ created_at > 480p) -> breached; tách biệt QC Pickup (380p) vs E2E (500p)
    res_p2 = analyze_bug_record(
        created_at=created,
        status=1,
        is_closed=False,
        assignee="Dev B",
        plan_end_at=None,
        severity_raw="Major",
        status_updated_at=None,
        snapshots=[
            SnapshotEvent(taken_at=created + dt.timedelta(hours=2), assignee="Nguyễn Duy Luật", status=0, is_closed=False, status_updated_at=None, plan_end_at=None),
            SnapshotEvent(taken_at=created + dt.timedelta(minutes=500), assignee="Dev B", status=1, is_closed=False, status_updated_at=None, plan_end_at=None),
        ],
        qc_member_defs=QC_MEMBERS,
        now=created + dt.timedelta(hours=10),
    )
    assert res_p2["sla_status"] == "breached"
    assert res_p2["qc_pickup_minutes"] == 380.0
    assert res_p2["e2e_intake_minutes"] == 500.0


def test_reassigned_task_tracks_owner_history():
    """Task chuyển người phụ trách giữa 2 QC rồi sang Dev: ghi nhận đủ owner_intervals và qc_owners_history."""
    t0 = dt.datetime(2026, 11, 28, 0, 0, tzinfo=UTC)
    snaps = [
        SnapshotEvent(taken_at=t0 + dt.timedelta(hours=2), assignee="Nguyễn Duy Luật", status=0, is_closed=False, status_updated_at=None, plan_end_at=None),
        SnapshotEvent(taken_at=t0 + dt.timedelta(hours=4), assignee="Nguyễn Thị Tuyết Nhung", status=1, is_closed=False, status_updated_at=None, plan_end_at=None),
        SnapshotEvent(taken_at=t0 + dt.timedelta(hours=5), assignee="Dev C", status=1, is_closed=False, status_updated_at=None, plan_end_at=None),
    ]
    res = analyze_bug_record(
        created_at=t0,
        status=1,
        is_closed=False,
        assignee="Dev C",
        plan_end_at=None,
        severity_raw="Minor",
        status_updated_at=None,
        snapshots=snaps,
        qc_member_defs=QC_MEMBERS,
        now=t0 + dt.timedelta(hours=6),
    )
    assert res["qc_owners_history"] == ["Nguyễn Duy Luật", "Nguyễn Thị Tuyết Nhung"]
    assert len(res["owner_intervals"]) == 2
    assert res["owner_intervals"][0]["member"] == "Nguyễn Duy Luật"
    assert res["owner_intervals"][0]["minutes"] == 120.0
    assert res["owner_intervals"][1]["member"] == "Nguyễn Thị Tuyết Nhung"
    assert res["owner_intervals"][1]["minutes"] == 60.0


def test_deadline_change_and_missing_deadline():
    """Task đổi deadline dùng deadline hiện hành; task không có deadline bị loại khỏi mẫu số On-time (is_on_time_completed=None)."""
    t0 = dt.datetime(2026, 11, 25, 0, 0, tzinfo=UTC)
    old_dl = dt.datetime(2026, 11, 26, 0, 0, tzinfo=UTC)
    new_dl = dt.datetime(2026, 11, 29, 0, 0, tzinfo=UTC)
    done_at = dt.datetime(2026, 11, 27, 12, 0, tzinfo=UTC)

    res_changed = analyze_bug_record(
        created_at=t0,
        status=5,
        is_closed=True,
        assignee="Dev A",
        plan_end_at=new_dl,
        severity_raw="Major",
        status_updated_at=done_at,
        snapshots=[
            SnapshotEvent(taken_at=t0 + dt.timedelta(hours=1), assignee="Nguyễn Duy Luật", status=0, is_closed=False, status_updated_at=None, plan_end_at=old_dl),
            SnapshotEvent(taken_at=done_at, assignee="Dev A", status=5, is_closed=True, status_updated_at=done_at, plan_end_at=new_dl),
        ],
        qc_member_defs=QC_MEMBERS,
        now=dt.datetime(2026, 11, 30, 0, 0, tzinfo=UTC),
    )
    assert res_changed["has_valid_deadline"] is True
    assert res_changed["is_on_time_completed"] is True
    assert res_changed["is_overdue"] is False

    # Không có deadline -> has_valid_deadline=False, is_on_time_completed=None
    res_no_dl = analyze_bug_record(
        created_at=t0,
        status=5,
        is_closed=True,
        assignee="Dev A",
        plan_end_at=None,
        severity_raw="Trivial",
        status_updated_at=done_at,
        snapshots=[],
        qc_member_defs=QC_MEMBERS,
        now=dt.datetime(2026, 11, 30, 0, 0, tzinfo=UTC),
    )
    assert res_no_dl["has_valid_deadline"] is False
    assert res_no_dl["is_on_time_completed"] is None
    assert res_no_dl["sla_status"] == "no_sla_target"  # P4 không tự lấy plan_end_at


def test_missing_timestamps_never_fabricated_and_cancelled_excluded():
    """Task thiếu snapshot & thiếu status_Updated_At không suy luận completed_at hay dev_assigned_at; task hủy không tính Completed/Overdue."""
    t0 = dt.datetime(2026, 11, 20, 0, 0, tzinfo=UTC)
    res_missing = analyze_bug_record(
        created_at=t0,
        status=5,
        is_closed=True,
        assignee="Dev X",
        plan_end_at=t0 + dt.timedelta(days=2),
        severity_raw="Major",
        status_updated_at=None,
        snapshots=[],
        qc_member_defs=QC_MEMBERS,
        now=t0 + dt.timedelta(days=5),
    )
    assert res_missing["completed_at"] == ""
    assert res_missing["dev_assigned_at"] == ""
    assert res_missing["qc_pickup_minutes"] is None
    assert res_missing["is_on_time_completed"] is None

    res_cancelled = analyze_bug_record(
        created_at=t0,
        status=11,  # Không thực hiện
        is_closed=True,
        assignee="Nguyễn Duy Luật",
        plan_end_at=t0 + dt.timedelta(days=1),
        severity_raw="Critical",
        status_updated_at=None,
        snapshots=[],
        qc_member_defs=QC_MEMBERS,
        now=t0 + dt.timedelta(days=5),
    )
    assert res_cancelled["lifecycle"] == "cancelled"
    assert res_cancelled["stage"] == "Cancelled"
    assert res_cancelled["is_overdue"] is False


def test_multiple_waiting_cycles_accumulated_vs_current():
    """Task qua nhiều vòng chờ (QC -> Dev -> QC -> Dev): Accumulated Waiting cộng dồn chính xác, tách biệt với Current Aging."""
    t0 = dt.datetime(2026, 11, 28, 0, 0, tzinfo=UTC)
    snaps = [
        SnapshotEvent(taken_at=t0, assignee="Nguyễn Thị Tuyết Nhung", status=0, is_closed=False, status_updated_at=None, plan_end_at=None),       # QC: 0..2h (120p)
        SnapshotEvent(taken_at=t0 + dt.timedelta(hours=2), assignee="Dev A", status=1, is_closed=False, status_updated_at=None, plan_end_at=None),  # Dev: 2..5h (180p)
        SnapshotEvent(taken_at=t0 + dt.timedelta(hours=5), assignee="Nguyễn Thị Tuyết Nhung", status=1, is_closed=False, status_updated_at=None, plan_end_at=None),  # QC: 5..6h (60p)
        SnapshotEvent(taken_at=t0 + dt.timedelta(hours=6), assignee="Dev A", status=1, is_closed=False, status_updated_at=None, plan_end_at=None),  # Dev: 6..8h (120p current)
    ]
    res = analyze_bug_record(
        created_at=t0,
        status=1,
        is_closed=False,
        assignee="Dev A",
        plan_end_at=None,
        severity_raw="Major",
        status_updated_at=None,
        snapshots=snaps,
        qc_member_defs=QC_MEMBERS,
        now=t0 + dt.timedelta(hours=8),
    )
    assert res["stage"] == "Dev"
    assert res["current_waiting_minutes"] == 120.0
    assert res["accumulated_waiting_minutes"]["QC"] == 180.0   # 120 + 60
    assert res["accumulated_waiting_minutes"]["Dev"] == 300.0  # 180 + 120


def test_non_bug_task_missing_completed_at():
    """Task Function / Release không có completed_at xác thực -> is_on_time_completed=None."""
    now = dt.datetime(2026, 11, 30, 2, 0, tzinfo=UTC)
    res = analyze_non_bug_task(status=5, is_closed=True, plan_end_at=now + dt.timedelta(days=1), now=now)
    assert res["lifecycle"] == "completed"
    assert res["completed_at"] == ""
    assert res["is_on_time_completed"] is None
