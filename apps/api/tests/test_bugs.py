import json

import pytest
from sqlalchemy import select

from app.domains.bugs import service
from app.domains.bugs.models import Bug, BugSnapshot, BugSource, Project
from tests.conftest import login, make_qc


def _legacy(tmp_path, bugs=None):
    bugs = bugs or [
        {"id": "6af2f0135316d2ca5c282235", "t": "[BUG][HRM][EH] Lỗi nhân viên có quyền quản trị", "c": "NotBug", "d": "2026-11-10 17:24", "m": "HRM", "g": "HRM", "how": "tag", "u": "https://t.example/1"},
        {"id": "6af2f0135316d2ca5c282236", "t": "[BUG][MAINT] Không lưu được độ ưu tiên", "c": "Bug", "d": "2026-11-11 09:00", "m": "MAINT", "g": "MAINT", "how": "tag", "u": ""},
    ]
    p = tmp_path / "bugs.json"
    p.write_text(json.dumps({"source": "kb", "count": len(bugs), "revision": 3, "synced_at": "x", "bugs": bugs}, ensure_ascii=False), encoding="utf-8")
    return p


def _live(tmp_path, status=5):
    p = tmp_path / "live.json"
    p.write_text(json.dumps({"fieldsVersion": 2, "projects": [{"id": "p1", "name": "INTEGRITY - EMPTY"}], "bugs": [{
        "id": "6af2f0135316d2ca5c282235", "name": "[BUG][HRM][EH] Lỗi nhân viên có quyền quản trị", "status": status, "priority": 2, "is_Deleted": False,
        "created_At": "2026-11-10T10:24:00.000Z", "status_Updated_At": "2026-11-11T03:38:59Z", "project_Id": "p1",
        "assignTo": json.dumps({"id": 1, "name": "Nguyễn Duy Luật"}), "approverEntity": None, "additionalInfo": [1, 2], "project_Name": "INTEGRITY - EMPTY"}]},
        ensure_ascii=False), encoding="utf-8")
    return p


def test_dry_run_writes_nothing(session, tmp_path):
    rep = service.import_legacy_kb(session, _legacy(tmp_path), apply=False)
    assert rep.created == 2
    session.expire_all()
    assert session.scalars(select(Bug)).all() == [] and session.scalars(select(BugSource)).all() == []


def test_legacy_import_maps_fields_without_inventing_status(session, tmp_path):
    rep = service.import_legacy_kb(session, _legacy(tmp_path), apply=True)
    assert (rep.created, rep.snapshots, len(rep.errors)) == (2, 2, 0)
    b = session.scalar(select(Bug).where(Bug.module_code == "HRM"))
    assert b.status is None and b.classification == "NotBug"  # `c` KHÔNG bị suy ra thành status
    assert b.created_at_ext.isoformat().startswith("2026-11-10T10:24:00")  # 17:24 giờ VN (giả định ghi trong mã) = 10:24 UTC
    assert b.extra == {"g": "HRM", "how": "tag"} and b.title_fold.startswith("[bug][hrm][eh] loi nhan vien")


def test_idempotent_and_change_creates_history_snapshot(session, tmp_path):
    service.import_live(session, _live(tmp_path), apply=True)
    again = service.import_live(session, _live(tmp_path), apply=True)
    assert (again.created, again.updated, again.skipped) == (0, 0, 1)
    changed = service.import_live(session, _live(tmp_path, status=3), apply=True)
    assert changed.updated == 1
    bug = session.scalar(select(Bug))
    assert bug.status == 3
    assert len(session.scalars(select(BugSnapshot).where(BugSnapshot.bug_id == bug.id)).all()) == 2  # lịch sử được giữ


def test_live_and_legacy_are_kept_separate_by_source(session, tmp_path):
    service.import_legacy_kb(session, _legacy(tmp_path), apply=True)
    service.import_live(session, _live(tmp_path), apply=True)
    assert len(session.scalars(select(Bug).where(Bug.external_id == "6af2f0135316d2ca5c282235")).all()) == 2  # không gộp tự động
    live = session.scalar(select(Bug).join(BugSource).where(BugSource.code == "haraworks"))
    assert live.assignee == "Nguyễn Duy Luật" and live.project_id is not None and live.extra["additionalInfo"] == [1, 2]
    assert session.scalar(select(Project)).name == "INTEGRITY - EMPTY"


def test_bad_rows_are_reported_not_fatal(session, tmp_path):
    p = _legacy(tmp_path, [{"id": "a" * 24, "t": "ok", "d": "2026-11-10 17:24"}, {"t": "thiếu id"}])
    rep = service.import_legacy_kb(session, p, apply=True)
    assert rep.created == 1 and len(rep.errors) == 1


def test_api_search_is_accent_insensitive_and_filterable(client, session, tmp_path):
    service.import_legacy_kb(session, _legacy(tmp_path), apply=True)
    service.import_live(session, _live(tmp_path), apply=True)
    make_qc(session, "qcbugs")
    assert client.get("/api/v1/bugs").status_code == 401
    login(client, "qcbugs")
    r = client.get("/api/v1/bugs", params={"q": "loi nhan vien quan tri"}).json()
    assert r["total"] == 2
    assert client.get("/api/v1/bugs", params={"q": "do uu tien"}).json()["items"][0]["module_code"] == "MAINT"
    live = client.get("/api/v1/bugs", params={"source": "haraworks"}).json()["items"][0]
    assert live["status_label"] == "Hoàn thành" and live["priority_label"] == "Ưu tiên cao"
    assert client.get("/api/v1/bugs", params={"module": "NOPE"}).json()["total"] == 0
    detail = client.get(f"/api/v1/bugs/{live['id']}").json()
    assert detail["project"] == "INTEGRITY - EMPTY" and len(detail["history"]) == 1
    meta = client.get("/api/v1/bugs/meta").json()
    assert meta["sources"] == {"haraworks": 1, "legacy_kb": 2} and "HRM" in meta["modules"]
    assert client.get("/api/v1/bugs", params={"q": "50%_"}).json()["total"] == 0  # ký tự LIKE được escape


def test_live_module_is_derived_from_title_tags_only_when_known(session, tmp_path):
    from app.domains.knowledge.models import Module

    session.add(Module(code="HRM", name="Nhân sự", prefix="HRM", extra={"bug_aliases": ["HR-M"]}))
    session.add(Module(code="MAINT", name="Bảo trì", extra={}))
    session.commit()
    p = _live(tmp_path)
    data = json.loads(p.read_text(encoding="utf-8"))
    base = data["bugs"][0]
    data["bugs"] = [
        {**base, "id": "a" * 24, "name": "[BUG][HRM][SCF] có thẻ module"},
        {**base, "id": "b" * 24, "name": "[BUG][HR-M] qua alias"},
        {**base, "id": "c" * 24, "name": "[BUG][ZZZ] thẻ lạ"},
        {**base, "id": "d" * 24, "name": "Không có thẻ"},
    ]
    p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    service.import_live(session, p, apply=True)
    got = {b.external_id[0]: b.module_code for b in session.scalars(select(Bug))}
    assert got == {"a": "HRM", "b": "HRM", "c": "", "d": ""}  # không đoán khi không khớp


def test_haraworks_client_retries_on_remote_protocol_error(monkeypatch):
    import httpx
    from app.domains.integrations.clients import HaraworksClient

    monkeypatch.setattr("app.domains.integrations.clients.time.sleep", lambda *_: None)
    attempts = {"n": 0}

    def handler(_req: httpx.Request) -> httpx.Response:
        attempts["n"] += 1
        if attempts["n"] == 1:
            raise httpx.RemoteProtocolError("Server disconnected without sending a response.")
        return httpx.Response(200, json={"data": {"projects": [{"id": "p1", "name": "TEST"}]}})

    c = HaraworksClient("https://tasks.haraworks.vn", "sid=abc", transport=httpx.MockTransport(handler))
    try:
        assert c.projects() == [{"id": "p1", "name": "TEST"}]
        assert attempts["n"] == 2
    finally:
        c.close()


def test_sync_all_commits_bugs_even_when_functions_fails(session, monkeypatch):
    import httpx
    from app.core.principal import Principal, PrincipalType
    from app.domains.integrations import service as integ
    from app.domains.platform import handlers

    monkeypatch.setattr(integ, "haraworks_client", lambda *_a, **_kw: _FakeClient())

    class _FakeClient:
        base = "https://tasks.haraworks.vn"

        def close(self):
            pass

    monkeypatch.setattr(handlers, "sync_bugs", lambda s, _c: (s.add(BugSource(code="haraworks", name="Haraworks")), {"created": 2})[1])

    def _boom(*_a, **_kw):
        raise httpx.RemoteProtocolError("Server disconnected")

    monkeypatch.setattr(handlers, "sync_task_functions", _boom)
    monkeypatch.setattr(handlers, "sync_release_builds", lambda *_a, **_kw: {"created": 0, "updated": 1})

    res = handlers._sync_all(session, Principal(type=PrincipalType.SYSTEM, id=None, username="sys"), {})
    assert res["bugs"] == {"created": 2}
    assert "functions" in res["partial_errors"]
    assert session.scalar(select(BugSource).where(BugSource.code == "haraworks")) is not None


def test_sync_bugs_refreshes_open_bugs_for_active_status_false_and_deleted(session):
    import json
    import re
    import httpx
    from app.domains.bugs.sync import sync_bugs
    from app.domains.integrations.clients import HaraworksClient

    pid = "6a82c660453be0e60a53fa16"
    t_close = "a" * 24
    t_del = "b" * 24
    src = service.get_source(session, "haraworks", "Haraworks (realtime)")
    proj = Project(source_id=src.id, external_id=pid, name="INTEGRITY - EMPTY")
    session.add(proj)
    session.flush()
    src.config = {"versions": {pid: "V1"}, "seen": {pid: [t_close, t_del]}, "all_tasks": {pid: False}}
    rep = service.Report("haraworks")
    base = lambda tid, title: {
        "id": tid, "name": title, "status": 0, "active_Status": True, "priority": 4,
        "is_Deleted": False, "created_At": "2026-11-28T06:00:00Z", "status_Updated_At": None,
        "project_Id": pid, "assignTo": None, "approverEntity": None, "additionalInfo": [],
    }
    service.upsert_bug(session, src, t_close, service.live_fields(base(t_close, "[BUG][LND] Lỗi A"), proj, {}), base(t_close, "[BUG][LND] Lỗi A"), rep)
    service.upsert_bug(session, src, t_del, service.live_fields(base(t_del, "[BUG][HRM] Lỗi B"), proj, {}), base(t_del, "[BUG][HRM] Lỗi B"), rep)
    session.commit()

    # Giả lập Haraworks: getListTask không đổi (trả null), nhưng bug A đóng (active_Status=false, status=0) và bug B bị xóa (is_Deleted=true)
    def handler(req: httpx.Request) -> httpx.Response:
        q = json.loads(req.content)["query"]
        if "projects" in q:
            return httpx.Response(200, json={"data": {"projects": [{"id": pid, "name": "INTEGRITY - EMPTY"}]}})
        if "getListTask" in q:
            return httpx.Response(200, json={"data": {"getListTask": None}})
        ids = re.findall(r'getTaskById\(id:"([0-9a-f]{24})"\)', q)
        items = {}
        for i, tid in enumerate(ids):
            if tid == t_close:
                items[f"t{i}"] = {**base(t_close, "[BUG][LND] Lỗi A"), "active_Status": False, "status_Updated_At": "2026-11-28T09:04:43Z"}
            elif tid == t_del:
                items[f"t{i}"] = {**base(t_del, "[BUG][HRM] Lỗi B"), "is_Deleted": True}
        return httpx.Response(200, json={"data": items})

    c = HaraworksClient("https://tasks.haraworks.vn", "sid=abc", transport=httpx.MockTransport(handler))
    try:
        out = sync_bugs(session, c)
        session.commit()
    finally:
        c.close()

    assert out["updated"] == 2
    b_closed = session.scalar(select(Bug).where(Bug.external_id == t_close))
    b_deleted = session.scalar(select(Bug).where(Bug.external_id == t_del))
    assert b_closed.status == 0  # giữ nguyên Trạng thái gốc của task (Mới), KHÔNG ghi đè thành 12
    assert b_closed.is_closed is True  # Đóng/Mở lưu tách biệt ở is_closed
    assert b_deleted.is_deleted is True
    total_open, _ = service.search_bugs(session, closed="open")
    total_closed, closed_rows = service.search_bugs(session, closed="closed")
    assert total_open == 0 and total_closed == 1
    assert closed_rows[0][0].external_id == t_close


def test_status_closed_separation_classification_and_log_user_resolution(client, session):
    import json
    import httpx
    from app.domains.integrations.clients import HaraworksClient
    from app.domains.sources.sync_live import get_haraworks_task_detail

    assert service.compute_is_closed(False, 11) is True
    assert service.compute_is_closed(True, 11) is False
    assert service.compute_is_closed(None, 5) is True
    assert service.compute_is_closed(None, 0) is False

    assert service.is_bug_classification("Bug") is True
    assert service.is_bug_classification("Lỗi") is True
    assert service.is_bug_classification("NotBug") is False
    assert service.is_bug_classification("Lỗi không tái hiện") is False
    assert service.is_bug_classification("") is False

    pid = "6a82c660453be0e60a53fa17"
    tid = "c" * 24
    src = service.get_source(session, "haraworks", "Haraworks (realtime)")
    proj = Project(source_id=src.id, external_id=pid, name="Super Team - Empty")
    session.add(proj)
    session.flush()
    raw_task = {
        "id": tid,
        "name": "[BUG][MAINT] Xuất file txt",
        "status": 11,
        "active_Status": False,
        "priority": 2,
        "is_Deleted": False,
        "created_At": "2026-11-28T06:00:00Z",
        "status_Updated_At": "2026-11-28T08:00:00Z",
        "project_Id": pid,
        "created_By": {"id": "200001111111", "name": "Phan Thị Ánh Ngọc"},
        "assignTo": {"id": "200002222222", "name": "Nguyễn Thị Tuyết Nhung"},
        "approverEntity": {"user_Name": "Trần Duy"},
        "additionalInfo": [
            {"key": "customer", "value": "AIDI"},
            {"key": "module", "value": "Bảo trì"},
            {"key": "type", "value": "Bug"},
        ],
    }
    service.upsert_bug(session, src, tid, service.live_fields(raw_task, proj, {}), raw_task, service.Report("haraworks"))
    session.commit()

    make_qc(session, "qc_sep")
    login(client, "qc_sep")
    res = client.get("/api/v1/bugs").json()
    item = res["items"][0]
    assert item["status"] == 11 and item["status_label"] == "Không thực hiện"
    assert item["closed"] is True
    assert item["created_by"] == "Phan Thị Ánh Ngọc"
    assert item["additional_info"] == {
        "customer": "AIDI",
        "app_module": "Bảo trì",
        "platform": "",
        "classification": "Bug",
        "severity": "",
    }

    # Kiểm tra get_haraworks_task_detail giải mã numeric ID trong logs mà KHÔNG gọi /hr_api/
    called_urls = []

    def handler(req: httpx.Request) -> httpx.Response:
        called_urls.append(str(req.url))
        assert "/hr_api/" not in str(req.url)
        q = json.loads(req.content)["query"]
        if "userInfo(" in q:
            return httpx.Response(200, json={"data": {"u0": {"id": "200003711699", "name": "Lê Nguyễn Huy Hoàng"}}})
        if "logs{" in q:
            return httpx.Response(
                200,
                json={
                    "data": {
                        "getTaskById": {
                            "logs": [
                                {
                                    "log_Type": 7,
                                    "value": "200003711699",
                                    "reason": "",
                                    "additional_Info": [],
                                    "created_At": "2026-11-28T07:26:46.804Z",
                                    "created_By": {"id": "200002222222", "name": "Nguyễn Thị Tuyết Nhung"},
                                }
                            ]
                        }
                    }
                },
            )
        if "childs{" in q:
            return httpx.Response(200, json={"data": {"getTaskById": {"childs": {"totalCount": 0, "data": []}}}})
        return httpx.Response(200, json={"data": {"getTaskById": raw_task}})

    hw = HaraworksClient("https://tasks.haraworks.vn", "sid=abc", transport=httpx.MockTransport(handler))
    try:
        detail = get_haraworks_task_detail(hw, tid, session=session)
    finally:
        hw.close()

    assert detail["status"] == 11 and detail["status_label"] == "Không thực hiện"
    assert detail["closed"] is True
    assert detail["additional_info"]["customer"] == "AIDI"
    assert detail["logs"][0]["value"] == "Lê Nguyễn Huy Hoàng"
    assert all("/hr_api/" not in u for u in called_urls)


def test_dv5s_expansion_multiselect_and_specific_date_filter(client, session):
    assert service.expand_module_codes("DV5S") == ["DV5S", "MAINT", "IOT", "SCM"]
    assert service.expand_module_codes("HRM,dv5s") == ["HRM", "DV5S", "MAINT", "IOT", "SCM"]

    src = service.get_source(session, "haraworks", "Haraworks (realtime)")
    proj = Project(source_id=src.id, external_id="p_dv5s", name="Super Team - Empty")
    session.add(proj)
    session.flush()
    rep = service.Report("haraworks")
    rows = [
        ("1" * 24, "[BUG][MAINT] Bảo trì", "MAINT", 0, "An", "Duy", "2026-11-28T03:00:00Z", "2026-11-28T00:00:00Z", "2026-11-29T23:59:00Z"),
        ("2" * 24, "[BUG][IOT] Cảm biến", "IOT", 1, "Bình", "Duy", "2026-11-27T03:00:00Z", "", ""),
        ("3" * 24, "[BUG][SCM] Kho hàng", "SCM", 5, "An", "Lan", "2026-11-20T03:00:00Z", "", ""),
        ("4" * 24, "[BUG][HRM] Chấm công", "HRM", 0, "Cường", "Lan", "2026-11-28T04:00:00Z", "", ""),
    ]
    for tid, title, mod, st, asg, app, cr, ps, pe in rows:
        raw = {
            "id": tid, "name": title, "status": st, "active_Status": True, "priority": 3, "is_Deleted": False,
            "created_At": cr, "status_Updated_At": cr, "plan_Start_At": ps, "plan_End_At": pe,
            "project_Id": "p_dv5s", "assignTo": {"id": 1, "name": asg}, "approverEntity": {"user_Name": app},
        }
        fields = service.live_fields(raw, proj, {mod: mod})
        service.upsert_bug(session, src, tid, fields, raw, rep)
    session.commit()

    make_qc(session, "qc_multi")
    login(client, "qc_multi")

    # Chọn DV5S tự động lọc cả MAINT, IOT, SCM
    r_dv = client.get("/api/v1/bugs", params={"module": "DV5S"}).json()
    assert r_dv["total"] == 3
    assert {x["module_code"] for x in r_dv["items"]} == {"MAINT", "IOT", "SCM"}
    maint_item = next(x for x in r_dv["items"] if x["module_code"] == "MAINT")
    assert maint_item["plan_start_at"] == "2026-11-28T00:00:00Z"
    assert maint_item["plan_end_at"] == "2026-11-29T23:59:00Z"

    # Chọn nhiều trạng thái, người thực hiện, người duyệt
    r_multi = client.get("/api/v1/bugs", params={"status": "0,1", "assignee": "An,Bình", "approver": "Duy"}).json()
    assert r_multi["total"] == 2

    # Lọc đúng 1 ngày cụ thể theo giờ VN
    r_day = client.get("/api/v1/bugs", params={"date_from": "2026-11-28"}).json()
    assert r_day["total"] == 2
    assert {x["module_code"] for x in r_day["items"]} == {"MAINT", "HRM"}

    # Meta tự có DV5S khi có MAINT/IOT/SCM
    meta = client.get("/api/v1/bugs/meta").json()
    assert "DV5S" in meta["modules"]


def test_source_default_filename_content_search_preview_and_team_dashboard(client, session):
    make_qc(session, "qc_src_team")
    login(client, "qc_src_team")

    # 1. Upload không nhập title -> tự lấy tên file; tìm theo nội dung + lọc module DV5S; preview trả HTML hoàn chỉnh
    md_bytes = "# Quy trình duyệt phiếu\n\nNội dung đặc biệt: **kích hoạt cảnh báo SLA** cho bảo trì.".encode("utf-8")
    up = client.post(
        "/api/v1/sources/upload",
        data={"kind": "code_wiki", "title": "", "module": "MAINT"},
        files={"file": ("spec_bao_tri.md", md_bytes, "text/markdown")},
    )
    assert up.status_code == 201
    sid = up.json()["source_id"]

    listed = client.get("/api/v1/sources", params={"q": "canh bao sla", "module": "DV5S"}).json()
    assert len(listed["items"]) == 1
    assert listed["items"][0]["title"] == "spec_bao_tri.md"

    not_found = client.get("/api/v1/sources", params={"q": "canh bao sla", "module": "HRM"}).json()
    assert len(not_found["items"]) == 0

    prev = client.get(f"/api/v1/sources/{sid}/preview").json()
    assert prev["mode"] == "html"
    assert "<h1>Quy trình duyệt phiếu</h1>" in prev["html"]
    assert "<strong>kích hoạt cảnh báo SLA</strong>" in prev["html"]

    # 2. Team QC Dashboard trả task của các thành viên trong Team QC
    src = service.get_source(session, "haraworks", "Haraworks (realtime)")
    proj = Project(source_id=src.id, external_id="p_qc_team", name="Super Team - Empty")
    session.add(proj)
    session.flush()
    raw_t = {
        "id": "9" * 24,
        "name": "[BUG][MAINT] Kiểm tra Team QC",
        "status": 0,
        "active_Status": True,
        "priority": 2,
        "is_Deleted": False,
        "created_At": "2026-11-28T05:00:00Z",
        "status_Updated_At": "2026-11-28T05:00:00Z",
        "project_Id": "p_qc_team",
        "assignTo": {"id": 1, "name": "Lâm Ngô Khánh"},
        "approverEntity": {"user_Name": "Nguyễn Duy Luật"},
    }
    service.upsert_bug(session, src, "9" * 24, service.live_fields(raw_t, proj, {"MAINT": "MAINT"}), raw_t, service.Report("haraworks"))
    session.commit()

    td = client.get("/api/v1/sources/team-dashboard").json()
    assert len(td["members"]) == 4
    assert len(td["items"]) == 1
    assert set(td["items"][0]["qc_members"]) == {"Lâm Ngô Khánh", "Nguyễn Duy Luật"}


def test_haraworks_sync_lock_propagates_auth_error_without_double_yield(monkeypatch):
    from app.domains.integrations.clients import HaraworksAuthError
    from app.domains.platform import handlers

    class _DummySettings:
        app_env = "dev"
        redis_url = "redis://127.0.0.1:6399/0"  # buộc dùng nhánh fallback/local nếu không có redis thật

    monkeypatch.setattr(handlers, "get_settings", lambda: _DummySettings())
    with pytest.raises(HaraworksAuthError):
        with handlers._haraworks_sync_lock(wait_sec=0.1) as ok:
            assert ok is True
            raise HaraworksAuthError("401")
