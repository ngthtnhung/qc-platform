import datetime as dt

from sqlalchemy import select

from app.core.db import utcnow
from app.core.principal import Principal, PrincipalType
from app.domains.automation import rules, service
from app.domains.automation.models import CodeVersion, ExecutionStep
from app.domains.platform.models import Account, Environment
from tests.conftest import make_qc

SCRIPT = """// Dữ liệu: {{van_de}} | Kỳ vọng: Đã nhập
await step("Bước 1: Nhập vấn đề", async () => { await page.waitForLoadState('networkidle'); });
await step("Bước 2: Bấm Tạo", async () => { await page.waitForLoadState('networkidle'); });
"""


def _setup(session, username="qcrun"):
    qc = make_qc(session, username)
    actor = Principal(type=PrincipalType.USER, id=qc.id, role="qc", username=username)
    env = Environment(code="stg", name="S", type="STAGING", base_url="https://staging.example.com", allowed_actions=["AUTOMATE"])
    session.add(env)
    session.flush()
    session.add(Account(environment_id=env.id, name="NV", username_ref="nv@x.com", role_label=""))
    session.flush()
    params = [{"key": "van_de", "label": "Vấn đề", "value": "Phiếu thử", "type": "multiline"},
              {"key": "gio", "label": "Giờ", "value": "17:00", "type": "text"},
              {"key": "ghi_chu", "label": "Ghi chú", "value": "", "type": "multiline"}]
    t, cv = service.create_task(session, actor=actor, name="Tạo phiếu", module_code="DV5S", start_url="https://staging.example.com/x",
                                steps=["x"], script=SCRIPT, params=params)
    cv.status, cv.approved_by, cv.approved_at = "APPROVED", qc.id, utcnow()
    session.flush()
    return qc, actor, t


def test_steps_derived_from_script_and_follow_code_changes(session):
    _, actor, t = _setup(session)
    assert [s["action"] for s in t.test_steps] == ["Nhập vấn đề", "Bấm Tạo"]
    assert t.test_steps[0]["expected_result"] == "Đã nhập" and t.test_steps[0]["test_data"] == "{{van_de}}"
    new = SCRIPT + "await step(\"Bước 3: Nhập độ ưu tiên\", async () => { await page.waitForLoadState('networkidle'); });\n"
    service.add_code_version(session, task=t, script=new, requester=actor, origin="human", activate_immediately=True)
    assert [s["action"] for s in t.test_steps] == ["Nhập vấn đề", "Bấm Tạo", "Nhập độ ưu tiên"]  # thêm bước trong code ⇒ bước thao tác đổi theo
    assert t.steps == ["Nhập vấn đề", "Bấm Tạo", "Nhập độ ưu tiên"]


def test_multi_run_numbers_marked_text_inputs_from_one(session):
    _, actor, t = _setup(session, "qcnum")
    exs = service.queue_runs(session, actor=actor, task=t, account_id=None, override=None, count=3)
    assert [e.params["van_de"] for e in exs] == ["Phiếu thử 1", "Phiếu thử 2", "Phiếu thử 3"]
    assert {e.params["gio"] for e in exs} == {"17:00"}  # ô không đánh số giữ nguyên
    assert {e.params["ghi_chu"] for e in exs} == {""}  # ô trống không bị gắn số
    one = service.queue_runs(session, actor=actor, task=t, account_id=None, override={"van_de": "Chỉ một"}, count=1)
    assert one[0].params["van_de"] == "Chỉ một"  # chạy 1 lần giữ nguyên
    assert rules.numbered_params({"a": "x"}, set(), 2) == {"a": "x"}


def test_last_run_and_finished_batches_for_pet(session):
    qc, actor, t = _setup(session, "qcpet")
    exs = service.queue_runs(session, actor=actor, task=t, account_id=None, override=None, count=2)
    assert service.finished_batches(session, qc.id, None) == []  # còn đang xếp hàng ⇒ chưa báo
    now = utcnow()
    for i, e in enumerate(exs):
        e.status, e.finished_at = ("PASSED" if i == 0 else "FAILED"), now
        e.error = "" if i == 0 else "Timeout"
    session.add(ExecutionStep(execution_id=exs[1].id, seq=2, name="Bước 2: Bấm Tạo", status="FAIL", ms=5, error="x"))
    session.flush()
    done = service.finished_batches(session, qc.id, None)
    assert len(done) == 1 and done[0]["total"] == 2 and done[0]["passed"] == 1 and done[0]["failed"] == 1
    assert done[0]["execution_id"] == str(exs[1].id)  # dẫn tới lần lỗi đầu tiên
    assert service.finished_batches(session, qc.id, now) == []  # đã báo rồi (mốc since) thì không báo lại
    assert service.finished_batches(session, qc.id, now - dt.timedelta(minutes=1))
    last = service.last_run_info(session, t.id)
    assert last["status"] in ("PASSED", "FAILED") and (last["status"] != "FAILED" or last["failed_step"] == "Bước 2: Bấm Tạo")
    assert session.scalars(select(CodeVersion).where(CodeVersion.task_id == t.id)).all()


def test_new_case_joins_existing_flow_folder_and_shares_its_script(session):
    from app.domains.automation.models import AutomationTask, TestFolder

    qc, actor, flow = _setup(session, "qcflow")
    folder = TestFolder(name="Tạo phiếu", module_code="DV5S")
    session.add(folder)
    session.flush()
    flow.folder_id, flow.flow_code = folder.id, "TAO"
    session.flush()
    # 1) chọn đúng thư mục luồng ⇒ gắn vào script của luồng
    c1, cv1 = service.create_task(session, actor=actor, name="Tạo phiếu với ảnh", module_code="dv5s", folder_id=folder.id, steps=["Mở form", "Bấm Tạo"])
    # 2) không chọn thư mục, chỉ có mã luồng của AI ⇒ vẫn tự vào đúng luồng và thư mục
    c2, _ = service.create_task(session, actor=actor, name="Tạo phiếu thiếu vấn đề", module_code="DV5S", flow_code="tao", steps=["Bấm Tạo"])
    # 3) luồng khác không có sẵn ⇒ không gắn
    c3, _ = service.create_task(session, actor=actor, name="Xuất báo cáo", module_code="DV5S", flow_code="BC", steps=["Bấm xuất"])
    assert cv1 is None and c1.flow_task_id == flow.id and c1.folder_id == folder.id
    assert c2.flow_task_id == flow.id and c2.folder_id == folder.id
    assert c3.flow_task_id is None
    assert session.get(AutomationTask, c1.id) is not None
