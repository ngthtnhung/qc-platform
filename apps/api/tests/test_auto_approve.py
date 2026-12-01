import pytest
from sqlalchemy import select

from app.core.errors import PermissionDenied
from app.core.principal import Principal, PrincipalType
from app.domains.automation import service
from app.domains.automation.models import CodeVersion
from app.domains.platform import approvals
from app.domains.platform.models import ApprovalRequest, AuditLog
from tests.conftest import login, make_qc

STEP = "await step('Mở trang', async () => { await page.waitForLoadState('networkidle'); });"


def _task(session, qc):
    actor = Principal(type=PrincipalType.USER, id=qc.id, role="qc", username=qc.username)
    t, _ = service.create_task(session, actor=actor, name="Tạo phiếu", module_code="DV5S", start_url="https://staging.example.com/x",
                               steps=["Mở trang"], script=STEP, params=[])
    return t


def test_switch_off_keeps_assistant_code_pending(session):
    qc = make_qc(session, "qcoff")
    t = _task(session, qc)
    cv, auto = service.submit_assistant_code(session, task=t, script=STEP + "\n// v2", for_user=qc)
    assert auto is False and cv.status == "PENDING" and cv.origin == "ai"


def test_switch_on_records_that_qc_approved_in_advance_with_audit(session):
    qc = make_qc(session, "qcon")
    t = _task(session, qc)
    qc.auto_approve_assistant_code = True
    cv, auto = service.submit_assistant_code(session, task=t, script=STEP + "\n// v2", for_user=qc, note="đổi selector")
    assert auto is True and cv.status == "APPROVED" and cv.approved_by == qc.id and cv.origin == "ai"
    req = session.scalars(select(ApprovalRequest).where(ApprovalRequest.subject_id == str(cv.id))).one()
    assert req.status == "APPROVED" and req.decided_by_id == qc.id and req.requested_by_type == "AI"
    log = session.scalars(select(AuditLog).where(AuditLog.action == "APPROVAL_APPROVED", AuditLog.resource_id == str(cv.id))).one()
    assert log.after["preauthorized"] is True


def test_other_qcs_switch_does_not_approve_for_me(session):
    a, b = make_qc(session, "qca"), make_qc(session, "qcb")
    b.auto_approve_assistant_code = True
    t = _task(session, a)
    cv, auto = service.submit_assistant_code(session, task=t, script=STEP + "\n// v2", for_user=a)  # a chưa bật
    assert auto is False and cv.status == "PENDING"


def test_preauthorized_decision_requires_switch_and_pending(session):
    qc = make_qc(session, "qcx")
    t = _task(session, qc)
    cv, _ = service.submit_assistant_code(session, task=t, script=STEP + "\n// v2", for_user=qc)
    req = session.scalars(select(ApprovalRequest).where(ApprovalRequest.subject_id == str(cv.id))).one()
    with pytest.raises(PermissionDenied):
        approvals.decide_preauthorized(session, qc=qc, request_id=req.id)  # công tắc tắt
    assert session.get(CodeVersion, cv.id).status == "PENDING"


def test_toggle_api_is_per_user_and_audited(client, session):
    make_qc(session, "qctog")
    login(client, "qctog")
    assert client.get("/api/v1/auth/me").json()["auto_approve_assistant_code"] is False
    r = client.patch("/api/v1/auth/me", json={"auto_approve_assistant_code": True})
    assert r.status_code == 200 and r.json()["auto_approve_assistant_code"] is True
    assert session.scalars(select(AuditLog).where(AuditLog.action == "AUTO_APPROVE_TOGGLE")).all()
    assert client.patch("/api/v1/auth/me", json={"auto_approve_assistant_code": "yes"}).status_code == 422


def test_resubmitting_same_pending_code_after_enabling_switch_approves_it(session):
    qc = make_qc(session, "qclate")
    t = _task(session, qc)
    cv1, auto1 = service.submit_assistant_code(session, task=t, script=STEP + "\n// v2", for_user=qc)
    assert auto1 is False and cv1.status == "PENDING"
    qc.auto_approve_assistant_code = True  # QC bật công tắc sau đó
    cv2, auto2 = service.submit_assistant_code(session, task=t, script=STEP + "\n// v2", for_user=qc)
    assert auto2 is True and cv2.id == cv1.id and cv2.status == "APPROVED"
