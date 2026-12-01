import uuid

from sqlalchemy import select

from app.core.principal import Principal, PrincipalType
from app.domains.automation import dedupe, service
from app.domains.automation.models import AutomationTask, CodeVersion, Execution
from app.domains.platform.models import Account, AuditLog, Environment
from tests.conftest import make_qc

STEP = "await step('Mở trang', async () => { await page.waitForLoadState('networkidle'); });"


def _mk(session, actor, name, module="DV5S", script=STEP):
    t, _ = service.create_task(session, actor=actor, name=name, module_code=module, start_url="https://staging.example.com/x",
                               steps=["Mở trang"], script=script, params=[])
    return t


def test_dedupe_retires_empty_same_name_and_same_code_but_keeps_one_with_runs(session):
    qc = make_qc(session, "qcdd")
    actor = Principal(type=PrincipalType.USER, id=qc.id, role="qc", username="qcdd")
    a = _mk(session, actor, "Tạo phiếu bảo trì", script=STEP)
    b = _mk(session, actor, "tạo  phiếu bảo trì ", script=STEP + "\n// khác")  # cùng tên (chuẩn hóa), khác code
    c = _mk(session, actor, "Báo cáo A", script=STEP + "\n// A")
    d = _mk(session, actor, "Báo cáo A bản chép", script=STEP + "\n// A")  # khác tên, cùng code với c
    e = _mk(session, actor, "Tác vụ rỗng")
    session.execute(CodeVersion.__table__.delete().where(CodeVersion.task_id == e.id))
    f = _mk(session, actor, "Luồng riêng", module="MAIL", script=STEP + "\n// riêng")
    env = Environment(code="stg", name="S", type="STAGING", base_url="https://staging.example.com", allowed_actions=["AUTOMATE"])
    session.add(env)
    session.flush()
    acc = Account(environment_id=env.id, name="NV", username_ref="nv@x.com", role_label="")
    session.add(acc)
    session.flush()
    cv = session.scalars(select(CodeVersion).where(CodeVersion.task_id == b.id)).one()
    session.add(Execution(task_id=b.id, code_version_id=cv.id, account_id=acc.id, status="PASSED", requested_by=qc.id, params={}))  # b có lịch sử chạy ⇒ giữ b, bỏ a
    session.flush()

    rep = dedupe.plan(session)
    assert set(rep.retire) == {a.id, d.id, e.id} or set(rep.retire) == {a.id, c.id, e.id}
    assert b.id not in rep.retire and f.id not in rep.retire
    assert rep.kept == 3  # b, một trong (c,d), f
    # chạy khô không đổi gì
    assert session.get(AutomationTask, a.id).status == "active"

    dedupe.apply(session, rep)
    session.flush()
    assert session.get(AutomationTask, a.id).status == "retired" and session.get(AutomationTask, b.id).status == "active"
    assert len(session.scalars(select(CodeVersion).where(CodeVersion.task_id == a.id)).all()) == 1  # phiên bản vẫn được giữ
    assert session.scalars(select(AuditLog).where(AuditLog.action == "AUTOMATION_TASK_RETIRE")).all()
    assert dedupe.plan(session).retire == {}  # chạy lại không còn gì để bỏ
    assert isinstance(uuid.uuid4(), uuid.UUID)
