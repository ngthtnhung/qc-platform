from __future__ import annotations

import json
import uuid

import httpx
import pytest

from app.domains.ai import service as ai_service
from app.domains.automation import rules
from app.domains.bugs.models import Bug, BugSource
from app.domains.knowledge.models import BusinessRule, BusinessRuleVersion, Module, Source, SourceVersion
from app.domains.sources.models import SourcePassage
from tests.conftest import login, make_qc


@pytest.fixture()
def qc(client, session):
    make_qc(session, "qctrail")
    login(client, "qctrail")
    return client


def test_validate_script_allows_forbidden_words_inside_comments_only():
    commented_ok = """
// Bước 1: Kiểm tra Task Function xuất dữ liệu và process đồng bộ
/* Không được dùng eval hay Function ở ngoài nhưng trong comment mô tả nghiệp vụ thì hợp lệ */
await step('Bước 1: Mở trang', async () => {
  await page.goto(ctx.startUrl);
  assert(true, 'Trang đã mở');
});
"""
    assert rules.validate_script(commented_ok) == []

    bad_code = "await step('X', async () => { process.exit(1); });"
    assert rules.validate_script(bad_code) != []


def test_ai_test_cases_to_commented_script_and_testmo_overview(qc, session):
    # 1. Seed Bug, Module KB rule và tài khoản Staging (vai trò khác required_roles)
    assert qc.put("/api/v1/integrations/gemini", json={"value": "fake-gem-key"}).status_code == 204
    session.add(Module(code="MAINT", name="Bảo trì", subsystem_slug="maintenance"))
    bs = BugSource(code="haraworks", name="Haraworks")
    session.add(bs)
    session.flush()
    bug = Bug(
        source_id=bs.id,
        external_id="66f100000000000000000001",
        title="[MAINT] Tìm kiếm phiếu bảo trì theo tên không phân biệt dấu",
        module_code="MAINT",
        url="https://tasks.haraworks.vn/task/me/66f100000000000000000001",
    )
    session.add(bug)

    br = BusinessRule(rule_key="MAINT-SEARCH-01", module_code="MAINT", origin="kb")
    session.add(br)
    session.flush()
    session.add(
        BusinessRuleVersion(
            rule_id=br.id,
            version_no=1,
            state="active",
            title="Tìm kiếm tên phiếu bảo trì",
            description="Ô tìm kiếm hỗ trợ tìm gần đúng theo tên phiếu và hiển thị trạng thái rỗng nếu không khớp.",
            content_hash="h" * 64,
        )
    )

    # Tạo thêm Task Function nguồn
    src_fn = Source(kind="task_function", title="Task Function Sync", status="active")
    session.add(src_fn)
    session.flush()
    sv_fn = SourceVersion(source_id=src_fn.id, label="live")
    session.add(sv_fn)
    session.flush()
    sp_fn = SourcePassage(
        source_version_id=sv_fn.id,
        seq=0,
        kind="task",
        heading_path="MAINT",
        locator={"task_id": "66f100000000000000000002", "module": "MAINT", "url": "https://tasks.haraworks.vn/task/me/66f100000000000000000002"},
        text="[MAINT] Xuất danh sách phiếu\nCho phép xuất Excel danh sách đang lọc.",
        text_fold="maint xuat danh sach phieu",
        content_hash="f" * 64,
        external_key="66f100000000000000000002",
        is_current=True,
    )
    session.add(sp_fn)
    session.flush()

    env = qc.post(
        "/api/v1/environments",
        json={"code": "stg", "name": "Staging", "type": "STAGING", "base_url": "https://tasks.zuizui.io", "allowed_actions": ["AUTOMATE"]},
    ).json()
    acc = qc.post(
        "/api/v1/accounts",
        json={"environment_id": env["id"], "name": "QC-Test-Acc", "username_ref": "qc@zuizui.io", "role_label": "Nhân viên"},
    ).json()

    # 2. Lưu ngữ cảnh Selector từ codegen cho Module MAINT
    loc_res = qc.put(
        "/api/v1/library/modules/MAINT/locator-context",
        json={
            "raw_codegen": (
                "await page.goto('https://id.zuizui.io/account/org');\n"
                "await page.getByRole('textbox', { name: 'Nhập mật khẩu' }).fill('secret123');\n"
                "await page.goto('https://tasks.zuizui.io/maintenance/create/list');\n"
                "await page.getByRole('textbox', { name: 'Nhập tên phiếu để tìm' }).fill('bao tri');"
            )
        },
    )
    assert loc_res.status_code == 200
    assert "secret123" not in loc_res.json()["locator_context"]
    assert "Nhập tên phiếu để tìm" in loc_res.json()["locator_context"]

    # 3. Mock Gemini cho cả bước Generate Test Cases & Generate Script
    def _gemini_mock(req: httpx.Request) -> httpx.Response:
        body_text = req.content.decode("utf-8", errors="ignore")
        if "test_steps - PHẢI ánh xạ 1-1" in body_text:
            payload = {
                "script": (
                    "// Nguồn: Bug / Task Function kiểm tra search\n"
                    "// Bước 1: Mở danh sách phiếu bảo trì\n"
                    "// Dữ liệu: Mặc định | Kỳ vọng: Bảng phiếu hiển thị\n"
                    "await step('Bước 1: Mở danh sách phiếu', async () => {\n"
                    "  await page.goto(ctx.startUrl);\n"
                    "  assert(Boolean(page.url()), 'Bước 1: Mở trang thành công');\n"
                    "});\n\n"
                    "// Bước 2: Nhập từ khóa tìm kiếm\n"
                    "// Dữ liệu: tu_khoa | Kỳ vọng: Danh sách lọc theo từ khóa\n"
                    "await step('Bước 2: Nhập từ khóa tìm kiếm', async () => {\n"
                    "  const searchBox = page.getByRole('textbox', { name: 'Nhập tên phiếu để tìm' });\n"
                    "  await searchBox.fill(ctx.val('tu_khoa', 'bao tri'));\n"
                    "  assert(true, 'Bước 2: Kết quả lọc khớp từ khóa');\n"
                    "});\n"
                ),
                "start_url": "/maintenance/create/list",
                "params": [
                    {"key": "tu_khoa", "label": "Từ khóa tìm kiếm", "type": "text", "value": "bao tri", "options": [], "auto": True, "fallback": "first"}
                ],
                "explanation": "Đã sinh script Playwright ánh xạ 1-1 từng bước test và dùng selector thật của Module MAINT.",
                "selector_notes": ["Đã dùng getByRole('textbox', { name: 'Nhập tên phiếu để tìm' }) từ ngữ cảnh Module."],
            }
        else:
            payload = {
                "drafts": [
                    {
                        "title": "Tìm kiếm phiếu bảo trì hợp lệ theo tên",
                        "section": "Quản lý phiếu bảo trì",
                        "flow_code": "MAINT_SEARCH",
                        "case_type": "bug_verify",
                        "priority": "high",
                        "automation_mode": "AUTO",
                        "required_roles": ["Quản trị module"],
                        "writes": False,
                        "preconditions": ["Đăng nhập Staging"],
                        "test_steps": [
                            {"step_no": 1, "action": "Mở danh sách phiếu bảo trì", "test_data": "", "expected_result": "Bảng phiếu hiển thị"},
                            {"step_no": 2, "action": "Nhập tên phiếu cần tìm", "test_data": "bao tri", "expected_result": "Danh sách lọc đúng phiếu khớp"},
                        ],
                        "expected_criteria": [{"id": "C1", "description": "Hiển thị phiếu khớp", "assertion_hint": "table row count > 0", "required": True}],
                        "cited_rules": ["MAINT-SEARCH-01"],
                    },
                    {
                        "title": "Kiểm tra trực quan bố cục mobile",
                        "section": "Quản lý phiếu bảo trì",
                        "flow_code": "MAINT_LAYOUT",
                        "case_type": "functional",
                        "priority": "low",
                        "automation_mode": "MANUAL",
                        "required_roles": [],
                        "writes": False,
                        "preconditions": [],
                        "test_steps": [{"step_no": 1, "action": "Mở trên màn hình nhỏ", "test_data": "", "expected_result": "Không vỡ layout"}],
                        "expected_criteria": [],
                    },
                ]
            }
        return httpx.Response(
            200,
            json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload, ensure_ascii=False)}]}}]},
        )

    ai_service.TRANSPORT["gemini"] = httpx.MockTransport(_gemini_mock)
    try:
        gen_tc = qc.post(
            "/api/v1/ai/test-cases/generate",
            json={"source_kind": "bug", "source_id": bug.external_id, "module_code": "MAINT"},
        )
        assert gen_tc.status_code == 200
        gdata = gen_tc.json()
        assert len(gdata["drafts"]) == 2
        assert gdata["kb_citations_used"][0]["id"] == "MAINT-SEARCH-01"

        # Test cả source-preview & source_kind='function'
        prev_fn = qc.get(f"/api/v1/ai/source-preview?kind=function&id={sp_fn.id}")
        assert prev_fn.status_code == 200
        assert "Cho phép xuất Excel danh sách đang lọc." in prev_fn.json()["description"]
        assert prev_fn.json()["module_code"] == "MAINT"

        gen_fn = qc.post(
            "/api/v1/ai/test-cases/generate",
            json={"source_kind": "function", "source_id": str(sp_fn.id), "module_code": "MAINT"},
        )
        assert gen_fn.status_code == 200 and gen_fn.json()["source"]["kind"] == "function"

        # 4. Lưu hàng loạt vào Kho Test Case khi chưa có script -> tự sinh TC-MAINT-001, TC-MAINT-002
        batch = qc.post(
            "/api/v1/automation/test-cases/batch",
            json={"items": gdata["drafts"]},
        )
        assert batch.status_code == 201
        saved_items = batch.json()["items"]
        assert saved_items[0]["case_code"] == "TC-MAINT-001"
        assert saved_items[1]["case_code"] == "TC-MAINT-002"
        assert saved_items[0]["has_script"] is False
        assert saved_items[0]["runnable"] is False
        assert saved_items[0]["script_updated_at"] is None

        tc_id = saved_items[0]["id"]

        # 5. Chọn Test Case -> AI sinh Commented Script ánh xạ từng bước & kích hoạt sẵn sàng chạy
        gen_script = qc.post(f"/api/v1/ai/test-cases/{tc_id}/generate-script", json={"auto_save_version": True, "activate_immediately": True})
        assert gen_script.status_code == 201
        gs = gen_script.json()
        assert "// Test Case:" in gs["script"]
        assert "// Nguồn gốc: Bug" in gs["script"]
        assert "// Bước 1:" in gs["script"]
        assert "// Bước 2:" in gs["script"]
        assert gs["status"] == "APPROVED"
        assert gs["version_no"] == 1
        assert gs["params"][0]["key"] == "tu_khoa"

        tc_after = qc.get(f"/api/v1/automation/tasks/{tc_id}").json()
        assert tc_after["script_updated_at"] is not None

        # 6. Chạy thử bằng tài khoản bất kỳ (vai trò "Nhân viên" dù required_roles là "Quản trị module")
        run_res = qc.post(f"/api/v1/automation/tasks/{tc_id}/run", json={"account_id": acc["id"]})
        assert run_res.status_code == 201
        exec_id = run_res.json()["executions"][0]["id"]

        # Giả lập runner đăng ký, claim và report PASSED để kiểm tra Active Sources
        rn = qc.post("/api/v1/runners", json={"name": "win-host-1", "type": "host"}).json()
        r_hdr = {"Authorization": f"Bearer {rn['token']}"}
        claimed = qc.post("/api/v1/runner/claim", headers=r_hdr).json()["job"]
        assert claimed["execution_id"] == exec_id
        assert qc.post(f"/api/v1/runner/executions/{exec_id}/start", headers=r_hdr).status_code == 204
        rep = qc.post(
            f"/api/v1/runner/executions/{exec_id}/report",
            headers=r_hdr,
            json={
                "status": "PASSED",
                "sha256": claimed["sha256"],
                "steps": [{"name": "Bước 1: Mở danh sách phiếu", "status": "PASS", "ms": 420, "error": ""}],
                "log": ["PASS all steps"],
                "error": "",
                "duration_ms": 1450,
            },
        )
        assert rep.status_code == 200

        # 7. Kiểm tra /automation/overview chuẩn Testmo
        ov = qc.get("/api/v1/automation/overview").json()
        assert ov["metrics"]["total_cases"] >= 2
        assert ov["metrics"]["total_runs"] >= 1
        assert ov["metrics"]["pass_rate_pct"] == 100.0
        maint_src = next((s for s in ov["active_sources"] if s["source_code"] == "MAINT"), None)
        assert maint_src is not None
        assert maint_src["display_code"] == "maint-web"
        assert maint_src["status"] == "passed"
        assert maint_src["total_runs"] >= 1
        assert len(maint_src["bars"]) == 1
        assert ov["recent_runs"][0]["case_code"] == "TC-MAINT-001"
        assert ov["recent_runs"][0]["source"]["kind"] == "bug"
    finally:
        ai_service.TRANSPORT.clear()


def test_tree_folders_duplicate_draft_ai_progress_bootstrap_and_account_launch(qc, session):
    from datetime import datetime, timedelta, timezone
    from app.core.config import get_settings
    from app.domains.automation.models import Runner

    assert qc.put("/api/v1/integrations/gemini", json={"value": "fake-gem-key"}).status_code == 204
    session.add(Module(code="MAINT", name="Bảo trì", subsystem_slug="maintenance"))
    session.flush()

    env = qc.post(
        "/api/v1/environments",
        json={"code": "stg2", "name": "Staging 2", "type": "STAGING", "base_url": "https://tasks.zuizui.io", "allowed_actions": ["AUTOMATE"]},
    ).json()
    acc = qc.post(
        "/api/v1/accounts",
        json={"environment_id": env["id"], "name": "Acc-Auto", "username_ref": "qc@zuizui.io", "role_label": "QC"},
    ).json()
    assert qc.put(f"/api/v1/accounts/{acc['id']}/secret", json={"password": "pw-secret"}).status_code == 204

    created = qc.post(
        "/api/v1/automation/tasks",
        json={
            "name": "Kiểm tra tạo phiếu nháp",
            "module_code": "MAINT",
            "test_steps": [{"step_no": 1, "action": "Mở danh sách", "test_data": "", "expected_result": "Hiển thị bảng"}],
            "activate_immediately": True,
        },
    )
    assert created.status_code == 201
    tc_id = created.json()["id"]

    # 1. AI generate-script mặc định trả về draft (KHÔNG tự lưu vào DB khi chưa bấm Lưu thay đổi)
    def _mock_draft(_req: httpx.Request) -> httpx.Response:
        payload = {
            "script": "await step('Bước 1: Mở trang', async () => {\n  await page.goto(ctx.startUrl);\n  assert(true, 'OK');\n});",
            "start_url": "/maintenance/list",
            "params": [],
            "explanation": "Draft script",
            "selector_notes": [],
        }
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload, ensure_ascii=False)}]}}]})

    ai_service.TRANSPORT["gemini"] = httpx.MockTransport(_mock_draft)
    try:
        draft_res = qc.post(f"/api/v1/ai/test-cases/{tc_id}/generate-script", json={})
        assert draft_res.status_code == 201
        dr = draft_res.json()
        assert dr["version_no"] is None
        assert "await step" in dr["script"]
        tc_before_save = qc.get(f"/api/v1/automation/tasks/{tc_id}").json()
        assert tc_before_save["has_script"] is False
        assert tc_before_save["versions"] == []

        # Người dùng bấm Lưu thay đổi -> lưu version APPROVED
        save_ver = qc.post(
            f"/api/v1/automation/tasks/{tc_id}/versions",
            json={"script": dr["script"], "origin": "human", "note": "Lưu thủ công", "activate_immediately": True},
        )
        assert save_ver.status_code == 201
        assert save_ver.json()["status"] == "APPROVED"
    finally:
        ai_service.TRANSPORT.clear()

    # 2. Tree Directory Folders: create, parent/child, move task, duplicate task, copy folder, cycle reject, delete
    f_root = qc.post("/api/v1/automation/folders", json={"name": "Luồng Phiếu", "module_code": "MAINT"}).json()
    f_child = qc.post(
        "/api/v1/automation/folders",
        json={"name": "Tạo mới", "module_code": "MAINT", "parent_id": f_root["id"]},
    ).json()
    patched = qc.patch(f"/api/v1/automation/tasks/{tc_id}", json={"folder_id": f_child["id"]})
    assert patched.status_code == 200 and patched.json()["folder_id"] == f_child["id"]

    dup = qc.post(f"/api/v1/automation/tasks/{tc_id}/duplicate", json={"target_folder_id": f_root["id"]})
    assert dup.status_code == 201
    assert dup.json()["folder_id"] == f_root["id"]
    assert "(Bản sao)" in dup.json()["name"]

    copied = qc.post(f"/api/v1/automation/folders/{f_root['id']}/copy", json={"target_module_code": "MAINT"})
    assert copied.status_code == 201
    assert "Bản sao" in copied.json()["name"]

    # Chống vòng lặp khi kéo thư mục cha vào con của chính nó
    cycle = qc.patch(f"/api/v1/automation/folders/{f_root['id']}", json={"parent_id": f_child["id"]})
    assert cycle.status_code == 422

    assert qc.delete(f"/api/v1/automation/folders/{f_root['id']}").status_code == 204
    folders_left = qc.get("/api/v1/automation/folders?module=MAINT").json()
    assert any(x["id"] == f_child["id"] and x["parent_id"] is None for x in folders_left)

    # 3. Runner bootstrap + 90s online check + realtime progress + clean report
    boot = qc.post(
        "/api/v1/runner/bootstrap",
        json={"name": "docker-chromium-test", "type": "docker", "secret": get_settings().effective_runner_bootstrap_secret},
    )
    assert boot.status_code == 200
    r_tok = boot.json()["token"]
    assert r_tok.startswith("rn_")
    r_hdr = {"Authorization": f"Bearer {r_tok}"}

    # Thêm một runner cũ quá 90s để kiểm tra is_runner_online()
    stale_r = Runner(
        name="stale-runner",
        type="host",
        capabilities=["web"],
        labels=[],
        token_hash="z" * 64,
        status="ONLINE",
        last_heartbeat_at=datetime.now(timezone.utc) - timedelta(seconds=150),
    )
    session.add(stale_r)
    session.commit()

    ov1 = qc.get("/api/v1/automation/overview").json()
    assert ov1["metrics"]["online_runners"] == 1

    run_q = qc.post(f"/api/v1/automation/tasks/{tc_id}/run", json={"account_id": acc["id"]})
    assert run_q.status_code == 201
    ex_id = run_q.json()["executions"][0]["id"]

    job = qc.post("/api/v1/runner/claim", headers=r_hdr).json()["job"]
    assert job["execution_id"] == ex_id
    assert qc.post(f"/api/v1/runner/executions/{ex_id}/start", headers=r_hdr).status_code == 204

    prog = qc.post(
        f"/api/v1/runner/executions/{ex_id}/progress",
        headers=r_hdr,
        json={"steps": [{"name": "Bước 1: Mở trang", "status": "RUNNING", "ms": 0}], "log_lines": ["log-1", "log-2"]},
    )
    assert prog.status_code == 204

    live_det = qc.get(f"/api/v1/automation/executions/{ex_id}").json()
    assert live_det["status"] == "RUNNING"
    assert live_det["online_runners_count"] == 1
    assert live_det["steps"] == [{"name": "Bước 1: Mở trang", "status": "RUNNING", "ms": 0, "error": ""}]
    assert live_det["log"] == ["log-1", "log-2"]

    fin = qc.post(
        f"/api/v1/runner/executions/{ex_id}/report",
        headers=r_hdr,
        json={
            "status": "PASSED",
            "sha256": job["sha256"],
            "steps": [{"name": "Bước 1: Mở trang", "status": "PASS", "ms": 310, "error": ""}],
            "log": ["final-log"],
            "error": "",
            "duration_ms": 500,
        },
    )
    assert fin.status_code == 200
    after_det = qc.get(f"/api/v1/automation/executions/{ex_id}").json()
    assert after_det["status"] == "PASSED"
    assert after_det["steps"] == [{"name": "Bước 1: Mở trang", "status": "PASS", "ms": 310, "error": ""}]
    assert after_det["log"] == ["final-log"]

    # 4. Launch account login tự động và không làm bẩn danh sách /automation/tasks
    launch = qc.post(
        f"/api/v1/accounts/{acc['id']}/launch",
        json={"target_url": "https://tasks.zuizui.io/maintenance", "keep_open": True},
    )
    assert launch.status_code == 201
    launch_ex_id = launch.json()["execution_id"]
    assert launch_ex_id
    listed = qc.get("/api/v1/automation/tasks").json()
    assert not any(t.get("legacy_id") == "__system_account_login__" for t in listed)

    # Dọn queue của lần launch để bước 5 kiểm tra claim FIFO sạch sẽ
    launch_job = qc.post("/api/v1/runner/claim", headers=r_hdr).json()["job"]
    assert launch_job and launch_job["execution_id"] == launch_ex_id
    assert qc.post(f"/api/v1/runner/executions/{launch_ex_id}/start", headers=r_hdr).status_code == 204
    assert qc.post(
        f"/api/v1/runner/executions/{launch_ex_id}/report",
        headers=r_hdr,
        json={"status": "PASSED", "sha256": launch_job["sha256"], "steps": [], "log": ["logged in"], "error": "", "duration_ms": 100},
    ).status_code == 200

    # 5. Host runner ưu tiên nhận việc trong 4s đầu + AI tự nhớ lỗi lần chạy FAILED gần nhất
    host_boot = qc.post(
        "/api/v1/runner/bootstrap",
        json={"name": "win-host-pref", "type": "host", "secret": get_settings().effective_runner_bootstrap_secret},
    )
    assert host_boot.status_code == 200
    h_hdr = {"Authorization": f"Bearer {host_boot.json()['token']}"}

    fail_q = qc.post(f"/api/v1/automation/tasks/{tc_id}/run", json={"account_id": acc["id"]})
    assert fail_q.status_code == 201
    fail_ex_id = fail_q.json()["executions"][0]["id"]

    # Docker runner thử claim ngay -> phải nhường host runner trong 4 giây đầu
    assert qc.post("/api/v1/runner/claim", headers=r_hdr).json()["job"] is None
    # Host runner claim được việc ngay
    h_job = qc.post("/api/v1/runner/claim", headers=h_hdr).json()["job"]
    assert h_job and h_job["execution_id"] == fail_ex_id
    assert qc.post(f"/api/v1/runner/executions/{fail_ex_id}/start", headers=h_hdr).status_code == 204
    assert qc.post(
        f"/api/v1/runner/executions/{fail_ex_id}/report",
        headers=h_hdr,
        json={
            "status": "FAILED",
            "sha256": h_job["sha256"],
            "steps": [{"name": "Bước 1: Mở trang", "status": "FAIL", "ms": 200, "error": "Timeout waiting for btn"}],
            "log": ["log-fail-line-1", "Error: Timeout waiting for btn"],
            "error": "Timeout waiting for btn",
            "duration_ms": 400,
        },
    ).status_code == 200

    task_with_fail = qc.get(f"/api/v1/automation/tasks/{tc_id}").json()
    assert task_with_fail["last_failed_execution"] is not None
    assert task_with_fail["last_failed_execution"]["id"] == fail_ex_id
    assert task_with_fail["last_failed_execution"]["failed_step"] == "Bước 1: Mở trang"

    captured_prompts: list[str] = []

    def _mock_refine(req: httpx.Request) -> httpx.Response:
        captured_prompts.append(req.content.decode("utf-8", errors="ignore"))
        payload = {
            "script": "await step('Bước 1: Mở trang', async () => {\n  await page.goto(ctx.startUrl);\n});\nawait step('Bước 2: Chờ nút sẵn sàng', async () => {\n  assert(true, 'Fixed');\n});",
            "start_url": "/maintenance/list",
            "test_steps": [
                {"step_no": 1, "action": "Mở trang", "test_data": "", "expected_result": "Mở thành công"},
                {"step_no": 2, "action": "Chờ nút sẵn sàng", "test_data": "", "expected_result": "Nút hiển thị"},
            ],
            "params": [],
            "explanation": "Fixed",
            "selector_notes": [],
        }
        return httpx.Response(200, json={"candidates": [{"content": {"parts": [{"text": json.dumps(payload, ensure_ascii=False)}]}}]})

    ai_service.TRANSPORT["gemini"] = httpx.MockTransport(_mock_refine)
    try:
        ref_res = qc.post(
            f"/api/v1/ai/test-cases/{tc_id}/generate-script",
            json={"current_script": "await step('Bước 1', async () => {});", "instruction": "Sửa lỗi"},
        )
        assert ref_res.status_code == 201
        rjson = ref_res.json()
        assert rjson["used_execution_id"] == fail_ex_id
        assert len(rjson["test_steps"]) == 2
        assert rjson["test_steps"][1]["action"] == "Chờ nút sẵn sàng"
        assert "Timeout waiting for btn" in captured_prompts[0]
        assert "log-fail-line-1" in captured_prompts[0]
    finally:
        ai_service.TRANSPORT.clear()

    # 6. Kiểm tra login history formatting (không ra UUID, không lọt vào active_sources) & tải video Range 206
    ov_login = qc.get("/api/v1/automation/overview").json()
    login_runs = [r for r in ov_login["recent_runs"] if r.get("is_login_run")]
    assert len(login_runs) == 1
    assert login_runs[0]["login_target_url"] == "https://tasks.zuizui.io/maintenance"
    assert "Đăng nhập tự động" in login_runs[0]["task_name"]
    assert not any(s["source_code"] == "LOGIN" for s in ov_login["active_sources"])

    # Tạo 1 lượt chạy mới để upload video artifact và test Range 206
    vid_q = qc.post(f"/api/v1/automation/tasks/{tc_id}/run", json={"account_id": acc["id"]}).json()
    vid_ex_id = vid_q["executions"][0]["id"]
    vid_job = qc.post("/api/v1/runner/claim", headers=h_hdr).json()["job"]
    assert vid_job and vid_job["execution_id"] == vid_ex_id
    webm_bytes = b"\x1a\x45\xdf\xa3" + b"WEBMVIDEO" * 4
    art_res = qc.post(
        f"/api/v1/runner/executions/{vid_ex_id}/artifacts?kind=video",
        headers=h_hdr,
        files={"file": ("run-recording.webm", webm_bytes, "video/webm")},
    )
    assert art_res.status_code == 201
    fid = art_res.json()["file_id"]
    full_dl = qc.get(f"/api/v1/files/{fid}/download?inline=true")
    assert full_dl.status_code == 200 and full_dl.content == webm_bytes
    assert full_dl.headers.get("accept-ranges") == "bytes"
    part_dl = qc.get(f"/api/v1/files/{fid}/download?inline=true", headers={"Range": "bytes=0-3"})
    assert part_dl.status_code == 206 and part_dl.content == webm_bytes[:4]
    assert part_dl.headers.get("content-range", "").startswith("bytes 0-3/")


def test_security_haraworks_readonly_hr_block_and_redaction():
    from app.core.errors import AppError
    from app.core.redaction import redact_text
    from app.domains.integrations.clients import HaraworksClient

    hc = HaraworksClient("https://tasks.haraworks.vn", "sid=secret_cookie_123")
    try:
        with pytest.raises(AppError) as exc_mut:
            hc.gql('mutation { deleteTask(id: "66f100000000000000000001") }')
        assert exc_mut.value.status == 403 and exc_mut.value.code == "HARAWORKS_READONLY_BLOCKED"

        with pytest.raises(AppError) as exc_hr:
            hc.get_readonly("/call/hr_api/colleague", params={"HaraId": "123"})
        assert exc_hr.value.status == 403 and exc_hr.value.code == "HARAWORKS_HR_BLOCKED"
    finally:
        hc.close()

    masked = redact_text(
        "tok=rn_abcdefghijklmnopqrstu key1=AIzaSyAbcdefghijklmnopqrstu123 "
        "key2=sk-ant-api03-abcdefghijklmnop key3=figd_abcdefghijklmnopqrstu"
    )
    assert "rn_abcdefghijklmnopqrstu" not in masked
    assert "AIzaSyAbcdefghijklmnopqrstu123" not in masked
    assert "sk-ant-api03-abcdefghijklmnop" not in masked
    assert "figd_abcdefghijklmnopqrstu" not in masked


