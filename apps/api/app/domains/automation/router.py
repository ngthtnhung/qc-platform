from __future__ import annotations

import uuid
from typing import Any, Literal
from urllib.parse import quote, unquote

from fastapi import APIRouter, Depends, File, Request, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.db import get_session
from app.core.deps import client_ip, correlation_id, current_principal, require
from app.core.errors import AppError, AuthRequired, NotFound
from app.core.principal import Perm, Principal
from app.domains.automation import live_frames, service
from app.domains.automation import schedules as sched
from app.domains.automation.models import (
    AutomationTask,
    CodeVersion,
    Execution,
    ExecutionArtifact,
    ExecutionLog,
    ExecutionSchedule,
    ExecutionStep,
    Runner,
    TestFolder,
)
from app.domains.files import service as file_service
from app.domains.files.storage import StorageBackend, get_storage
from app.domains.platform.audit import log_audit

router = APIRouter(tags=["automation"])
runner_router = APIRouter(prefix="/runner", tags=["runner"])


# ------------------------------------------------------------------ schemas
class ParamIn(BaseModel):
    key: str
    label: str = ""
    type: Literal["text", "multiline", "list", "file", "number", "date", "select"] = "text"
    value: str = ""
    options: list[str] = []
    auto: bool = True
    fallback: Literal["first", "random"] = "first"
    numbered: bool | None = None


class CriterionIn(BaseModel):
    id: str = ""
    description: str
    assertion_hint: str = ""
    required: bool = True


class TestStepIn(BaseModel):
    step_no: int = 1
    action: str
    test_data: str = ""
    expected_result: str = ""


class TaskIn(BaseModel):
    name: str = Field("", max_length=300)
    title: str = Field("", max_length=300)
    module_code: str = Field(min_length=1, max_length=40)
    case_code: str = ""
    case_type: str = "functional"
    priority: Literal["critical", "high", "medium", "low"] = "medium"
    section: str = ""
    folder_id: uuid.UUID | None = None
    sort_order: int = 0
    start_url: str = ""
    steps: list[str] = []
    test_steps: list[TestStepIn] = []
    script: str = ""
    params: list[ParamIn] = []
    flow: str = ""
    flow_code: str = ""
    automation_mode: Literal["AUTO", "SEMI_AUTO", "MANUAL"] = "AUTO"
    target_modules: list[str] = []
    description: str = ""
    required_roles: list[str] = []
    writes: bool = False
    rule_keys: list[str] = []
    preconditions: list[str] = []
    data_policy: dict[str, Any] = {}
    expected_criteria: list[CriterionIn] = []
    manual_checklist: list[str] = []
    source: dict[str, Any] = {}
    activate_immediately: bool = False

    @model_validator(mode="after")
    def _ensure_name(self) -> TaskIn:
        resolved = (self.name or self.title or "").strip()
        if not resolved:
            raise ValueError("Cần nhập tên hoặc tiêu đề Test Case")
        self.name = resolved[:300]
        return self


class BatchTaskIn(BaseModel):
    items: list[TaskIn] = Field(min_length=1, max_length=30)


class CodeIn(BaseModel):
    script: str
    note: str = ""
    origin: Literal["human", "ai"] = "human"
    activate_immediately: bool = False


class RunIn(BaseModel):
    account_id: uuid.UUID | None = None
    params: dict[str, str] | None = None
    count: int = Field(1, ge=1, le=service.MAX_BATCH)
    target_module: str | None = None


class ParamsIn(BaseModel):
    values: dict[str, str] = {}
    params: list[ParamIn] | None = None


class RunnerIn(BaseModel):
    name: str = Field(min_length=1, max_length=80, pattern=r"^[A-Za-z0-9._-]+$")
    type: Literal["host", "docker"]
    capabilities: list[Literal["web", "api", "hybrid"]] = ["web"]
    labels: list[str] = []


class StepIn(BaseModel):
    name: str
    status: str
    ms: int = 0
    error: str = ""


class ReportIn(BaseModel):
    status: Literal["PASSED", "FAILED"]
    sha256: str = Field(min_length=64, max_length=64)
    steps: list[StepIn] = []
    log: list[str] = []
    error: str = ""
    duration_ms: int = 0


class HeartbeatIn(BaseModel):
    status: Literal["ONLINE", "BUSY"] = "ONLINE"


# ------------------------------------------------------------------ QC: tác vụ
def _task_out(session: Session, t: AutomationTask, requested_module: str = "") -> dict[str, Any]:
    vs = list(session.scalars(select(CodeVersion).where(CodeVersion.task_id == t.id).order_by(CodeVersion.version_no.desc())))
    approved = next((v for v in vs if v.status == "APPROVED"), None)
    latest = vs[0] if vs else None
    script_updated_at = None
    if approved is not None:
        dt_val = approved.approved_at or approved.created_at
        script_updated_at = dt_val.isoformat() if dt_val else None
    elif latest is not None and latest.created_at:
        script_updated_at = latest.created_at.isoformat()
    mode = (t.automation_mode or "AUTO").upper()
    inherited = ""
    req_up = requested_module.strip().upper()
    if req_up and t.module_code.strip().upper() != req_up:
        inherited = t.module_code.strip().upper()
    structured_steps = list(t.test_steps or [])
    if not structured_steps and t.steps:
        structured_steps = [
            {"step_no": i + 1, "action": str(s), "test_data": "", "expected_result": ""}
            for i, s in enumerate(t.steps)
            if str(s).strip()
        ]
    return {
        "id": str(t.id),
        "legacy_id": t.legacy_id,
        "case_code": t.case_code or "",
        "case_type": t.case_type or "functional",
        "priority": t.priority or "medium",
        "section": (t.section or "").strip(),
        "folder_id": str(t.folder_id) if t.folder_id else None,
        "sort_order": t.sort_order or 0,
        "name": t.name,
        "module_code": t.module_code,
        "flow": t.flow,
        "flow_code": t.flow_code,
        "automation_mode": mode,
        "target_modules": list(t.target_modules or []),
        "inherited_from_cluster": inherited,
        "description": t.description,
        "start_url": t.start_url,
        "required_roles": t.required_roles,
        "writes": t.writes,
        "rule_keys": t.rule_keys,
        "preconditions": list(t.preconditions or []),
        "data_policy": dict(t.data_policy or {}),
        "expected_criteria": list(t.expected_criteria or []),
        "manual_checklist": list(t.manual_checklist or []),
        "source": dict(t.source or {}),
        "test_steps": structured_steps,
        "steps": t.steps,
        "status": t.status,
        "created_at": t.created_at.isoformat(),
        "updated_at": t.updated_at.isoformat() if t.updated_at else t.created_at.isoformat(),
        "script_updated_at": script_updated_at,
        "params": service.task_params(session, t.id),
        "has_script": len(vs) > 0,
        "flow_task_id": str(t.flow_task_id) if t.flow_task_id else None,
        "case_count": session.scalar(select(func.count()).select_from(AutomationTask).where(AutomationTask.flow_task_id == t.id, AutomationTask.status == "active")) or 0,
        "last_run": service.last_run_info(session, t.id),
        "runnable": (approved is not None) and (mode != "MANUAL"),
        "approved_version": approved.version_no if (approved and mode != "MANUAL") else None,
        "latest_version": vs[0].version_no if vs else None,
        "versions": [
            {
                "id": str(v.id),
                "version_no": v.version_no,
                "status": v.status,
                "origin": v.origin,
                "sha256": v.sha256,
                "note": v.note,
                "created_at": v.created_at.isoformat(),
                "approved_by": str(v.approved_by) if v.approved_by else None,
            }
            for v in vs
        ],
    }


def _get_task(session: Session, task_id: uuid.UUID) -> AutomationTask:
    t = session.get(AutomationTask, task_id)
    if t is None:
        raise NotFound("Không thấy tác vụ")
    return t


@router.get("/automation/tasks")
def list_tasks(
    module: str = "",
    flow_code: str = "",
    automation_mode: str = "",
    include_shared: bool = True,
    _: Principal = Depends(current_principal),
    session: Session = Depends(get_session),
):
    from app.domains.knowledge.models import Module

    q = (
        select(AutomationTask)
        .where(
            AutomationTask.status == "active",
            (AutomationTask.legacy_id.is_(None)) | (AutomationTask.legacy_id != service.SYSTEM_LOGIN_LEGACY_ID),
        )
        .order_by(AutomationTask.module_code, AutomationTask.sort_order, AutomationTask.name)
    )
    mod_up = module.strip().upper()
    rows = list(session.scalars(q))
    cluster_code = ""
    if mod_up:
        mod_row = session.scalar(select(Module).where(Module.code == mod_up))
        cluster_code = (mod_row.cluster_code or "").strip().upper() if mod_row else ""
        if not cluster_code and mod_up in ("MAINT", "SCM", "IOT"):
            cluster_code = "DV5S"

    out = []
    fc_up = flow_code.strip().upper()
    am_up = automation_mode.strip().upper()
    for t in rows:
        t_mod = (t.module_code or "").strip().upper()
        t_targets = [str(x).strip().upper() for x in (t.target_modules or [])]
        if mod_up:
            direct_match = t_mod == mod_up
            shared_match = include_shared and ((cluster_code and t_mod == cluster_code) or (mod_up in t_targets))
            if not direct_match and not shared_match:
                continue
        if fc_up and (t.flow_code or "").strip().upper() != fc_up and (t.flow or "").strip().upper() != fc_up:
            continue
        if am_up and (t.automation_mode or "AUTO").strip().upper() != am_up:
            continue
        out.append(_task_out(session, t, requested_module=mod_up))
    return out


@router.get("/automation/tasks/{task_id}")
def get_task(task_id: uuid.UUID, _: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    out = _task_out(session, _get_task(session, task_id))
    out["scripts"] = {v.sha256: v.script for v in session.scalars(select(CodeVersion).where(CodeVersion.task_id == task_id))}
    out["script_by_version"] = {str(v.version_no): v.script for v in session.scalars(select(CodeVersion).where(CodeVersion.task_id == task_id))}
    last_fail = session.scalar(
        select(Execution)
        .where(Execution.task_id == task_id, Execution.status == "FAILED")
        .order_by(Execution.queued_at.desc())
        .limit(1)
    )
    if last_fail is not None:
        fail_steps = [
            {"name": s.name, "status": s.status, "ms": s.ms, "error": s.error}
            for s in session.scalars(select(ExecutionStep).where(ExecutionStep.execution_id == last_fail.id).order_by(ExecutionStep.seq))
        ]
        fail_logs = [
            m
            for (m,) in session.execute(select(ExecutionLog.message).where(ExecutionLog.execution_id == last_fail.id).order_by(ExecutionLog.seq))
        ]
        first_failed_step = next((s["name"] for s in fail_steps if s["status"] == "FAIL"), "")
        out["last_failed_execution"] = {
            "id": str(last_fail.id),
            "error": last_fail.error or "",
            "failed_step": first_failed_step,
            "steps": fail_steps,
            "log_tail": fail_logs[-30:],
            "finished_at": (last_fail.finished_at or last_fail.queued_at).isoformat() if (last_fail.finished_at or last_fail.queued_at) else None,
        }
    else:
        out["last_failed_execution"] = None
    return out


@router.post("/automation/tasks", status_code=201)
def create_task(body: TaskIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    """Tạo Test Case / tác vụ; hỗ trợ lưu Test Case chưa có script hoặc kèm script kích hoạt ngay."""
    t, _cv = service.create_task(
        session,
        actor=p,
        name=body.name,
        module_code=body.module_code,
        case_code=body.case_code,
        case_type=body.case_type,
        priority=body.priority,
        section=body.section,
        folder_id=body.folder_id,
        sort_order=body.sort_order,
        start_url=body.start_url,
        steps=body.steps,
        test_steps=[x.model_dump() for x in body.test_steps],
        script=body.script,
        params=[x.model_dump() for x in body.params],
        flow=body.flow,
        flow_code=body.flow_code,
        automation_mode=body.automation_mode,
        target_modules=body.target_modules,
        description=body.description,
        required_roles=body.required_roles,
        writes=body.writes,
        rule_keys=body.rule_keys,
        preconditions=body.preconditions,
        data_policy=body.data_policy,
        expected_criteria=[x.model_dump() for x in body.expected_criteria],
        manual_checklist=body.manual_checklist,
        source=body.source,
        activate_immediately=body.activate_immediately,
    )
    return _task_out(session, t)


@router.post("/automation/test-cases/batch", status_code=201)
def create_test_cases_batch(body: BatchTaskIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    """Lưu hàng loạt các Test Case đã được QC chọn & rà soát từ trình sinh Test Case AI."""
    created = []
    for item in body.items:
        t, _cv = service.create_task(
            session,
            actor=p,
            name=item.name,
            module_code=item.module_code,
            case_code=item.case_code,
            case_type=item.case_type,
            priority=item.priority,
            section=item.section,
            folder_id=item.folder_id,
            sort_order=item.sort_order,
            start_url=item.start_url,
            steps=item.steps,
            test_steps=[x.model_dump() for x in item.test_steps],
            script=item.script,
            params=[x.model_dump() for x in item.params],
            flow=item.flow,
            flow_code=item.flow_code,
            automation_mode=item.automation_mode,
            target_modules=item.target_modules,
            description=item.description,
            required_roles=item.required_roles,
            writes=item.writes,
            rule_keys=item.rule_keys,
            preconditions=item.preconditions,
            data_policy=item.data_policy,
            expected_criteria=[x.model_dump() for x in item.expected_criteria],
            manual_checklist=item.manual_checklist,
            source=item.source,
            activate_immediately=item.activate_immediately,
        )
        created.append(_task_out(session, t))
    return {"created_count": len(created), "items": created}


@router.post("/automation/tasks/{task_id}/versions", status_code=201)
def add_version(task_id: uuid.UUID, body: CodeIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    t = _get_task(session, task_id)
    cv = service.add_code_version(
        session,
        task=t,
        script=body.script,
        requester=p,
        origin=body.origin,
        note=body.note,
        activate_immediately=body.activate_immediately,
    )
    return {"id": str(cv.id), "version_no": cv.version_no, "status": cv.status, "sha256": cv.sha256}


class TaskPatchIn(BaseModel):
    name: str | None = None
    flow_task_id: uuid.UUID | None = None
    clear_flow: bool = False
    module_code: str | None = None
    case_code: str | None = None
    case_type: str | None = None
    priority: Literal["critical", "high", "medium", "low"] | None = None
    section: str | None = None
    folder_id: uuid.UUID | None = None
    clear_folder: bool = False
    sort_order: int | None = None
    flow: str | None = None
    flow_code: str | None = None
    automation_mode: Literal["AUTO", "SEMI_AUTO", "MANUAL"] | None = None
    target_modules: list[str] | None = None
    start_url: str | None = None
    description: str | None = None
    required_roles: list[str] | None = None
    writes: bool | None = None
    test_steps: list[TestStepIn] | None = None
    steps: list[str] | None = None
    preconditions: list[str] | None = None
    data_policy: dict[str, Any] | None = None
    expected_criteria: list[CriterionIn] | None = None
    manual_checklist: list[str] | None = None
    source: dict[str, Any] | None = None


@router.patch("/automation/tasks/{task_id}")
def update_task(task_id: uuid.UUID, body: TaskPatchIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    t = _get_task(session, task_id)
    if body.name is not None and body.name.strip():
        t.name = body.name.strip()[:300]
    if body.module_code is not None and body.module_code.strip():
        t.module_code = body.module_code.strip().upper()[:40]
    if body.case_code is not None and body.case_code.strip():
        t.case_code = body.case_code.strip().upper()[:40]
    if body.case_type is not None and body.case_type.strip():
        t.case_type = body.case_type.strip().lower()[:30]
    if body.priority is not None:
        t.priority = body.priority
    if body.section is not None:
        t.section = body.section.strip()[:120]
    if body.clear_folder:
        t.folder_id = None
    elif body.folder_id is not None:
        tf = session.get(TestFolder, body.folder_id)
        if tf is None:
            raise NotFound("Không thấy thư mục đích")
        t.folder_id = tf.id
        t.module_code = tf.module_code.strip().upper()[:40]
        if body.section is None:
            t.section = tf.name[:120]
    if body.clear_flow:
        t.flow_task_id = None
    elif body.flow_task_id is not None:
        ft = session.get(AutomationTask, body.flow_task_id)
        if ft is None or ft.flow_task_id is not None:
            raise NotFound("Không thấy script của luồng đích")
        t.flow_task_id = ft.id
        t.folder_id = ft.folder_id
        t.module_code = ft.module_code
    if body.sort_order is not None:
        t.sort_order = body.sort_order
    if body.flow is not None:
        t.flow = body.flow.strip()[:80]
    if body.flow_code is not None:
        t.flow_code = body.flow_code.strip()[:60]
    if body.automation_mode is not None:
        t.automation_mode = body.automation_mode
    if body.target_modules is not None:
        t.target_modules = [str(m).strip().upper() for m in body.target_modules if str(m).strip()]
    if body.start_url is not None and body.start_url.strip():
        t.start_url = body.start_url.strip()
    if body.description is not None:
        t.description = body.description
    if body.required_roles is not None:
        t.required_roles = [str(r).strip() for r in body.required_roles if str(r).strip()]
    if body.writes is not None:
        t.writes = body.writes
    if body.test_steps is not None:
        cleaned_ts, flat_steps = service.normalize_test_steps([x.model_dump() for x in body.test_steps], body.steps)
        t.test_steps = cleaned_ts
        t.steps = flat_steps or t.steps
    elif body.steps is not None:
        cleaned_ts, flat_steps = service.normalize_test_steps(None, body.steps)
        t.steps = flat_steps
        if cleaned_ts:
            t.test_steps = cleaned_ts
    if body.preconditions is not None:
        t.preconditions = [str(x).strip() for x in body.preconditions if str(x).strip()]
    if body.data_policy is not None:
        t.data_policy = body.data_policy
    if body.expected_criteria is not None:
        t.expected_criteria = [x.model_dump() for x in body.expected_criteria]
    if body.manual_checklist is not None:
        t.manual_checklist = [str(x).strip() for x in body.manual_checklist if str(x).strip()]
    if body.source is not None:
        t.source = body.source
    log_audit(session, p, "AUTOMATION_TASK_UPDATE", resource_type="automation_task", resource_id=str(t.id))
    return _task_out(session, t)


@router.post("/automation/tasks/{task_id}/versions/{version_id}/activate")
def activate_version(task_id: uuid.UUID, version_id: uuid.UUID, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    """QC kích hoạt trực tiếp 1 phiên bản code do mình quản lý (không cần qua trang Duyệt)."""
    from app.core.db import utcnow
    from app.domains.platform import approvals as approval_service
    from app.domains.platform.models import ApprovalRequest

    _get_task(session, task_id)
    cv = session.get(CodeVersion, version_id)
    if cv is None or cv.task_id != task_id:
        raise NotFound("Không thấy phiên bản code")
    if cv.status != "APPROVED":
        req = session.scalar(
            select(ApprovalRequest).where(
                ApprovalRequest.subject_type == "automation_code_version",
                ApprovalRequest.subject_id == str(cv.id),
                ApprovalRequest.status == "PENDING",
            )
        )
        if req is not None:
            approval_service.decide(
                session,
                actor=p,
                request_id=req.id,
                approve=True,
                payload_hash=req.payload_hash,
                note="QC kích hoạt trực tiếp",
            )
        else:
            cv.status, cv.approved_by, cv.approved_at = "APPROVED", p.id, utcnow()
            log_audit(session, p, "CODE_VERSION_ACTIVATE", resource_type="automation_task", resource_id=str(task_id), after={"version": cv.version_no})
    return {"id": str(cv.id), "version_no": cv.version_no, "status": "APPROVED"}


@router.put("/automation/tasks/{task_id}/params")
def set_params(task_id: uuid.UUID, body: ParamsIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    return service.update_param_values(
        session,
        actor=p,
        task=_get_task(session, task_id),
        values=body.values,
        params_def=[x.model_dump() for x in body.params] if body.params is not None else None,
    )


@router.delete("/automation/tasks/{task_id}", status_code=204)
def retire_task(task_id: uuid.UUID, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    t = _get_task(session, task_id)
    t.status = "retired"
    # Xóa luồng: các test case từng dùng script của luồng này trở về mục "Chưa gắn luồng" (không bị xóa theo)
    for c in session.scalars(select(AutomationTask).where(AutomationTask.flow_task_id == t.id)):
        c.flow_task_id = None
    log_audit(session, p, "AUTOMATION_TASK_RETIRE", resource_type="automation_task", resource_id=str(t.id))


class DuplicateTaskIn(BaseModel):
    target_folder_id: uuid.UUID | None = None
    target_module_code: str | None = None
    new_name: str | None = None


@router.post("/automation/tasks/{task_id}/duplicate", status_code=201)
def duplicate_task_ep(task_id: uuid.UUID, body: DuplicateTaskIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    src = _get_task(session, task_id)
    dup = service.duplicate_task(
        session,
        actor=p,
        src_task=src,
        target_folder_id=body.target_folder_id,
        target_module_code=body.target_module_code,
        new_name=body.new_name,
    )
    return _task_out(session, dup)


# ------------------------------------------------------------------ Cây thư mục Test Case & Script
class FolderIn(BaseModel):
    name: str = Field(min_length=1, max_length=160)
    module_code: str = Field(min_length=1, max_length=40)
    parent_id: uuid.UUID | None = None
    sort_order: int = 0


class FolderPatchIn(BaseModel):
    name: str | None = None
    module_code: str | None = None
    parent_id: uuid.UUID | None = None
    clear_parent: bool = False
    sort_order: int | None = None


class FolderCopyIn(BaseModel):
    target_parent_id: uuid.UUID | None = None
    target_module_code: str | None = None


def _folder_out(f: TestFolder) -> dict[str, Any]:
    return {
        "id": str(f.id),
        "name": f.name,
        "module_code": f.module_code,
        "parent_id": str(f.parent_id) if f.parent_id else None,
        "sort_order": f.sort_order or 0,
        "created_at": f.created_at.isoformat() if f.created_at else None,
    }


@router.get("/automation/folders")
def list_folders(module: str = "", _: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    q = select(TestFolder).order_by(TestFolder.module_code, TestFolder.sort_order, TestFolder.name)
    if module.strip():
        q = q.where(TestFolder.module_code == module.strip().upper())
    return [_folder_out(f) for f in session.scalars(q)]


@router.post("/automation/folders", status_code=201)
def create_folder(body: FolderIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    up_mod = body.module_code.strip().upper()[:40]
    if body.parent_id is not None:
        par = session.get(TestFolder, body.parent_id)
        if par is None:
            raise NotFound("Không thấy thư mục cha")
        up_mod = par.module_code.strip().upper()[:40]
    f = TestFolder(name=body.name.strip()[:160], module_code=up_mod, parent_id=body.parent_id, sort_order=body.sort_order)
    session.add(f)
    session.flush()
    log_audit(session, p, "TEST_FOLDER_CREATE", resource_type="test_folder", resource_id=str(f.id), after={"name": f.name, "module": up_mod})
    return _folder_out(f)


@router.patch("/automation/folders/{folder_id}")
def update_folder(folder_id: uuid.UUID, body: FolderPatchIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    from app.core.errors import AppError

    f = session.get(TestFolder, folder_id)
    if f is None:
        raise NotFound("Không thấy thư mục")
    all_folders = {x.id: x for x in session.scalars(select(TestFolder))}

    if body.name is not None and body.name.strip():
        f.name = body.name.strip()[:160]
    if body.clear_parent:
        f.parent_id = None
    elif body.parent_id is not None:
        if body.parent_id == f.id:
            raise AppError("Không thể chuyển thư mục vào chính nó", code="VALIDATION_ERROR", status=422)
        cur_p = all_folders.get(body.parent_id)
        if cur_p is None:
            raise NotFound("Không thấy thư mục cha đích")
        probe = cur_p
        while probe is not None:
            if probe.id == f.id:
                raise AppError("Không thể chuyển thư mục cha vào thư mục con của nó", code="VALIDATION_ERROR", status=422)
            probe = all_folders.get(probe.parent_id) if probe.parent_id else None
        f.parent_id = cur_p.id
        if body.module_code is None:
            body.module_code = cur_p.module_code

    if body.module_code is not None and body.module_code.strip():
        new_mod = body.module_code.strip().upper()[:40]
        # Cập nhật đệ quy module_code cho cây con và Test Case bên trong
        subtree_ids = {f.id}
        changed = True
        while changed:
            changed = False
            for fid, node in all_folders.items():
                if node.parent_id in subtree_ids and fid not in subtree_ids:
                    subtree_ids.add(fid)
                    changed = True
        for sid in subtree_ids:
            all_folders[sid].module_code = new_mod
        for t in session.scalars(select(AutomationTask).where(AutomationTask.folder_id.in_(subtree_ids))):
            t.module_code = new_mod

    if body.sort_order is not None:
        f.sort_order = body.sort_order
    log_audit(session, p, "TEST_FOLDER_UPDATE", resource_type="test_folder", resource_id=str(f.id))
    return _folder_out(f)


@router.post("/automation/folders/{folder_id}/copy", status_code=201)
def copy_folder_ep(folder_id: uuid.UUID, body: FolderCopyIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    src = session.get(TestFolder, folder_id)
    if src is None:
        raise NotFound("Không thấy thư mục")
    nf = service.copy_folder_recursive(
        session,
        actor=p,
        src_folder=src,
        target_parent_id=body.target_parent_id,
        target_module_code=body.target_module_code,
    )
    return _folder_out(nf)


@router.delete("/automation/folders/{folder_id}", status_code=204)
def delete_folder_ep(folder_id: uuid.UUID, delete_cases: bool = False, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    f = session.get(TestFolder, folder_id)
    if f is None:
        raise NotFound("Không thấy thư mục")
    for child in session.scalars(select(TestFolder).where(TestFolder.parent_id == f.id)):
        child.parent_id = f.parent_id
    for t in session.scalars(select(AutomationTask).where(AutomationTask.folder_id == f.id)):
        if delete_cases:
            t.status = "retired"
        t.folder_id = f.parent_id
    session.delete(f)
    log_audit(session, p, "TEST_FOLDER_DELETE", resource_type="test_folder", resource_id=str(folder_id))


class AccountLaunchIn(BaseModel):
    target_url: str = ""
    keep_open: bool = True


@router.post("/accounts/{account_id}/launch", status_code=201)
def launch_account(
    account_id: uuid.UUID,
    body: AccountLaunchIn,
    request: Request,
    p: Principal = Depends(require(Perm.APPROVE)),
    session: Session = Depends(get_session),
):
    ex, url = service.launch_account_login(
        session,
        actor=p,
        account_id=account_id,
        target_url=body.target_url,
        keep_open=body.keep_open,
        correlation_id=correlation_id(request),
    )
    return {"execution_id": str(ex.id), "status": ex.status, "target_url": url}


@router.post("/automation/tasks/{task_id}/run", status_code=201)
def run_task(task_id: uuid.UUID, body: RunIn, request: Request, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    exs = service.queue_runs(
        session,
        actor=p,
        task=_get_task(session, task_id),
        account_id=body.account_id,
        override=body.params,
        count=body.count,
        correlation_id=correlation_id(request),
        target_module=body.target_module,
    )
    return {"executions": [{"id": str(e.id), "status": e.status} for e in exs]}


# ------------------------------------------------------------------ QC: lần chạy
def _ex_out(e: Execution, task: AutomationTask | None = None, account_name: str = "") -> dict[str, Any]:
    params = e.params or {}
    is_login = bool(
        (task and task.legacy_id == service.SYSTEM_LOGIN_LEGACY_ID)
        or (params.get("__keep_open") is not None and params.get("target_url"))
        or params.get("__target_url")
    )
    login_url = str(params.get("target_url") or params.get("__target_url") or "") if is_login else ""
    d: dict[str, Any] = {
        "id": str(e.id),
        "task_id": str(e.task_id),
        "status": e.status,
        "attempt": e.attempt,
        "runner_id": str(e.runner_id) if e.runner_id else None,
        "account_id": str(e.account_id),
        "account_name": account_name,
        "target_module": e.target_module,
        "error": e.error,
        "duration_ms": e.duration_ms,
        "batch_id": e.batch_id,
        "queued_at": e.queued_at.isoformat(),
        "started_at": e.started_at.isoformat() if e.started_at else None,
        "finished_at": e.finished_at.isoformat() if e.finished_at else None,
        "is_login_run": is_login,
        "login_target_url": login_url,
    }
    if is_login:
        d["case_code"] = ""
        d["task_name"] = f"Đăng nhập tự động · {account_name}" if account_name else "Đăng nhập tự động"
        d["module_code"] = "LOGIN"
        d["source"] = {}
    elif task is not None:
        d["case_code"] = task.case_code or ""
        d["task_name"] = task.name
        d["module_code"] = (task.module_code or e.target_module or "").upper()
        d["source"] = dict(task.source or {})
    return d


@router.get("/automation/executions")
def list_executions(
    task_id: uuid.UUID | None = None,
    module: str = "",
    status: str = "",
    batch_id: str = "",
    limit: int = 50,
    _: Principal = Depends(current_principal),
    session: Session = Depends(get_session),
):
    from app.domains.platform.models import Account

    q = select(Execution).order_by(Execution.queued_at.desc())
    if task_id:
        q = q.where(Execution.task_id == task_id)
    if status:
        q = q.where(Execution.status == status)
    if batch_id:
        q = q.where(Execution.batch_id == batch_id)
    rows = list(session.scalars(q.limit(min(max(limit, 1), 200) if not module else 400)))
    tids = {e.task_id for e in rows}
    aids = {e.account_id for e in rows}
    tmap = {t.id: t for t in session.scalars(select(AutomationTask).where(AutomationTask.id.in_(tids)))} if tids else {}
    amap = {a.id: a.name for a in session.scalars(select(Account).where(Account.id.in_(aids)))} if aids else {}
    mod_up = module.strip().upper()
    out = []
    for e in rows:
        t = tmap.get(e.task_id)
        eff_mod = (((t.module_code if t else "") or e.target_module) or "").strip().upper()
        if mod_up and eff_mod != mod_up:
            continue
        out.append(_ex_out(e, task=t, account_name=amap.get(e.account_id, "")))
        if len(out) >= min(limit, 200):
            break
    return out


@router.get("/automation/overview")
def automation_overview(_: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    """Tổng hợp số liệu kiểm thử tự động & Active Sources chuẩn Testmo."""
    from collections import defaultdict

    from app.domains.knowledge.models import Module
    from app.domains.platform.models import Account

    tasks = list(
        session.scalars(
            select(AutomationTask).where(
                AutomationTask.status == "active",
                (AutomationTask.legacy_id.is_(None)) | (AutomationTask.legacy_id != service.SYSTEM_LOGIN_LEGACY_ID),
            )
        )
    )
    approved_task_ids = set(
        session.scalars(select(CodeVersion.task_id).where(CodeVersion.status == "APPROVED")).all()
    )
    modules_map = {m.code.upper(): m for m in session.scalars(select(Module))}

    all_execs = list(session.scalars(select(Execution).order_by(Execution.queued_at.desc()).limit(1000)))
    all_tasks_map = (
        {
            t.id: t
            for t in session.scalars(select(AutomationTask).where(AutomationTask.id.in_({e.task_id for e in all_execs})))
        }
        if all_execs
        else {}
    )
    accounts_map = {
        a.id: a.name
        for a in session.scalars(select(Account).where(Account.id.in_({e.account_id for e in all_execs})))
    } if all_execs else {}
    runners = list(session.scalars(select(Runner).where(Runner.revoked_at.is_(None))))
    online_runners_list = [r for r in runners if service.is_runner_online(r)]

    passed_runs = sum(1 for e in all_execs if e.status == "PASSED")
    failed_runs = sum(1 for e in all_execs if e.status == "FAILED")
    active_runs = sum(1 for e in all_execs if e.status in ("QUEUED", "CLAIMED", "RUNNING"))
    finished_runs = passed_runs + failed_runs
    pass_rate = round((passed_runs / finished_runs) * 100, 1) if finished_runs > 0 else 0.0
    durations = [e.duration_ms for e in all_execs if e.duration_ms and e.duration_ms > 0]
    avg_duration_ms = int(sum(durations) / len(durations)) if durations else 0

    total_cases = len(tasks)
    auto_ready_cases = sum(1 for t in tasks if (t.automation_mode or "AUTO") != "MANUAL" and t.id in approved_task_ids)
    manual_cases = sum(1 for t in tasks if (t.automation_mode or "AUTO") == "MANUAL")
    coverage_pct = round((auto_ready_cases / total_cases) * 100, 1) if total_cases > 0 else 0.0

    # Nhóm theo Source = Module Code
    cases_by_mod: dict[str, list[AutomationTask]] = defaultdict(list)
    for t in tasks:
        cases_by_mod[(t.module_code or "GEN").strip().upper()].append(t)

    execs_by_mod: dict[str, list[Execution]] = defaultdict(list)
    for e in all_execs:
        t = all_tasks_map.get(e.task_id)
        ep = e.params or {}
        if (t and t.legacy_id == service.SYSTEM_LOGIN_LEGACY_ID) or (ep.get("__keep_open") is not None and ep.get("target_url")) or ep.get("__target_url"):
            continue
        mod_c = (((t.module_code if t else "") or e.target_module) or "GEN").strip().upper()
        execs_by_mod[mod_c].append(e)

    all_mod_codes = sorted(set(cases_by_mod.keys()) | set(execs_by_mod.keys()))
    active_sources = []
    for mod_code in all_mod_codes:
        m_obj = modules_map.get(mod_code)
        m_cases = cases_by_mod.get(mod_code, [])
        m_execs = execs_by_mod.get(mod_code, [])
        runnable_c = sum(1 for t in m_cases if (t.automation_mode or "AUTO") != "MANUAL" and t.id in approved_task_ids)
        m_durs = [e.duration_ms for e in m_execs if e.duration_ms and e.duration_ms > 0]
        latest = m_execs[0] if m_execs else None
        if latest is None:
            src_status = "idle"
        elif latest.status == "FAILED":
            src_status = "failed"
        elif latest.status in ("QUEUED", "CLAIMED", "RUNNING"):
            src_status = "running"
        else:
            src_status = "passed"

        # Tối đa 20 cột gần nhất (trái -> phải theo thời gian)
        recent_20 = list(reversed(m_execs[:20]))
        bars = [
            {
                "execution_id": str(ex.id),
                "status": ex.status,
                "passed": 1 if ex.status == "PASSED" else 0,
                "failed": 1 if ex.status == "FAILED" else 0,
                "duration_ms": ex.duration_ms or 0,
                "at": ex.queued_at.isoformat(),
            }
            for ex in recent_20
        ]
        active_sources.append({
            "source_code": mod_code,
            "display_code": f"{mod_code.lower()}-web",
            "module_name": m_obj.name if m_obj and m_obj.name else mod_code,
            "status": src_status,
            "total_runs": len(m_execs),
            "passed_runs": sum(1 for e in m_execs if e.status == "PASSED"),
            "failed_runs": sum(1 for e in m_execs if e.status == "FAILED"),
            "case_count": len(m_cases),
            "runnable_count": runnable_c,
            "avg_duration_ms": int(sum(m_durs) / len(m_durs)) if m_durs else 0,
            "last_duration_ms": (latest.duration_ms or 0) if latest else 0,
            "last_run_at": latest.queued_at.isoformat() if latest else None,
            "bars": bars,
        })

    active_sources.sort(key=lambda s: (-s["total_runs"], -s["case_count"], s["source_code"]))
    recent_runs = [
        _ex_out(e, task=all_tasks_map.get(e.task_id), account_name=accounts_map.get(e.account_id, ""))
        for e in all_execs[:40]
    ]

    return {
        "metrics": {
            "total_cases": total_cases,
            "auto_ready_cases": auto_ready_cases,
            "manual_cases": manual_cases,
            "coverage_pct": coverage_pct,
            "total_runs": len(all_execs),
            "passed_runs": passed_runs,
            "failed_runs": failed_runs,
            "active_runs": active_runs,
            "pass_rate_pct": pass_rate,
            "avg_duration_ms": avg_duration_ms,
            "online_runners": len(online_runners_list),
            "online_host_runners": sum(1 for r in online_runners_list if r.type == "host"),
            "online_docker_runners": sum(1 for r in online_runners_list if r.type == "docker"),
            "total_runners": len(runners),
        },
        "active_sources": active_sources,
        "recent_runs": recent_runs,
    }


@router.get("/automation/executions/{execution_id}")
def get_execution(execution_id: uuid.UUID, _: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    from app.domains.platform.models import Account

    e = session.get(Execution, execution_id)
    if e is None:
        raise NotFound("Không thấy lần chạy")
    t = session.get(AutomationTask, e.task_id)
    acc = session.get(Account, e.account_id)
    runners = list(session.scalars(select(Runner).where(Runner.revoked_at.is_(None))))
    online_runners = [r for r in runners if service.is_runner_online(r)]
    steps = session.scalars(select(ExecutionStep).where(ExecutionStep.execution_id == e.id).order_by(ExecutionStep.seq))
    logs = session.scalars(select(ExecutionLog).where(ExecutionLog.execution_id == e.id).order_by(ExecutionLog.seq))
    arts = session.scalars(select(ExecutionArtifact).where(ExecutionArtifact.execution_id == e.id))
    return {
        **_ex_out(e, task=t, account_name=acc.name if acc else ""),
        "online_runners_count": len(online_runners),
        "has_host_runner_online": any(r.type == "host" for r in online_runners),
        "params": e.params or {},
        "steps": [{"name": s.name, "status": s.status, "ms": s.ms, "error": s.error} for s in steps],
        "log": [x.message for x in logs],
        "artifacts": [{"id": str(a.id), "kind": a.kind, "file_id": str(a.file_id)} for a in arts],
    }


@router.get("/automation/executions/{execution_id}/live-frame")
def get_live_frame(execution_id: uuid.UUID, request: Request, _: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    e = session.get(Execution, execution_id)
    if e is None:
        raise NotFound("Không thấy lần chạy")
    frame = live_frames.get_live_frame(str(execution_id))
    if frame is None:
        return Response(status_code=204, headers={"Cache-Control": "no-store"})
    data, meta = frame
    seq = str(meta.get("seq", 0))
    etag = f'"{seq}"'
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers={"ETag": etag, "Cache-Control": "no-store"})
    safe_url = quote(str(meta.get("url") or ""), safe=":/?&=._-%#")
    return Response(
        content=data,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "no-store",
            "ETag": etag,
            "X-Frame-Seq": seq,
            "X-Page-Url": safe_url,
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/automation/executions/{execution_id}/cancel")
def cancel(execution_id: uuid.UUID, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    return _ex_out(service.cancel_execution(session, actor=p, execution_id=execution_id))


# ------------------------------------------------------------------ QC: lịch chạy định kỳ
class ScheduleIn(BaseModel):
    task_id: uuid.UUID
    interval_minutes: int = Field(ge=5, le=60 * 24 * 30)
    account_id: uuid.UUID | None = None
    target_module: str | None = None
    params: dict[str, str] = {}
    run_count: int = Field(1, ge=1, le=service.MAX_BATCH)
    first_run_in_minutes: int | None = Field(None, ge=0, le=60 * 24)


def _sched_out(s: ExecutionSchedule) -> dict[str, Any]:
    return {"id": str(s.id), "task_id": str(s.task_id), "interval_minutes": s.interval_minutes, "run_count": s.run_count, "enabled": s.enabled,
            "target_module": s.target_module, "next_run_at": s.next_run_at.isoformat(), "last_run_at": s.last_run_at.isoformat() if s.last_run_at else None, "last_status": s.last_status,
            "account_id": str(s.account_id) if s.account_id else None}


@router.get("/automation/schedules")
def list_schedules(_: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    return [_sched_out(s) for s in session.scalars(select(ExecutionSchedule).order_by(ExecutionSchedule.next_run_at))]


@router.post("/automation/schedules", status_code=201)
def create_schedule(body: ScheduleIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    return _sched_out(sched.create_schedule(session, actor=p, task_id=body.task_id, interval_minutes=body.interval_minutes, account_id=body.account_id,
                                            params=body.params, run_count=body.run_count, first_run_in_minutes=body.first_run_in_minutes, target_module=body.target_module))


class ScheduleToggle(BaseModel):
    enabled: bool


@router.put("/automation/schedules/{schedule_id}")
def toggle_schedule(schedule_id: uuid.UUID, body: ScheduleToggle, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    s = session.get(ExecutionSchedule, schedule_id)
    if s is None:
        raise NotFound("Không thấy lịch")
    s.enabled = body.enabled
    log_audit(session, p, "SCHEDULE_TOGGLE", resource_type="automation_task", resource_id=str(s.task_id), after={"schedule": str(s.id), "enabled": body.enabled})
    return _sched_out(s)


@router.delete("/automation/schedules/{schedule_id}", status_code=204)
def delete_schedule(schedule_id: uuid.UUID, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    s = session.get(ExecutionSchedule, schedule_id)
    if s is None:
        raise NotFound("Không thấy lịch")
    log_audit(session, p, "SCHEDULE_DELETE", resource_type="automation_task", resource_id=str(s.task_id), after={"schedule": str(s.id)})
    session.delete(s)


# ------------------------------------------------------------------ QC: runner
def _runner_out(r: Runner) -> dict[str, Any]:
    online = service.is_runner_online(r)
    eff_status = "REVOKED" if r.revoked_at is not None else ("BUSY" if (online and r.status == "BUSY") else ("ONLINE" if online else "OFFLINE"))
    return {
        "id": str(r.id),
        "name": r.name,
        "type": r.type,
        "capabilities": r.capabilities,
        "labels": r.labels,
        "status": eff_status,
        "online": online,
        "last_heartbeat_at": r.last_heartbeat_at.isoformat() if r.last_heartbeat_at else None,
        "revoked": r.revoked_at is not None,
    }


@router.get("/runners")
def list_runners(_: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    return [_runner_out(r) for r in session.scalars(select(Runner).order_by(Runner.name))]


@router.post("/runners", status_code=201)
def create_runner(body: RunnerIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    r, token = service.create_runner(session, actor=p, name=body.name, type_=body.type, capabilities=list(body.capabilities), labels=body.labels)
    return {**_runner_out(r), "token": token}  # token chỉ hiển thị MỘT lần


@router.post("/runners/host-setup", status_code=201)
def setup_host_runner(p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    """Cấp token cho Host Runner của tài khoản hiện tại để mở Chrome thật trên máy Windows."""
    import re

    safe_user = re.sub(r"[^A-Za-z0-9._-]+", "-", p.username or "qc").strip("-") or "qc"
    rname = f"host-{safe_user}"[:80]
    r, token = service.upsert_runner_token(session, name=rname, type_="host", owner_id=p.id)
    return {**_runner_out(r), "token": token}


@router.post("/runners/{runner_id}/revoke")
def revoke(runner_id: uuid.UUID, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    return _runner_out(service.revoke_runner(session, actor=p, runner_id=runner_id))


# ------------------------------------------------------------------ Runner API (xác thực bằng token runner)
class BootstrapIn(BaseModel):
    name: str = Field("docker-chromium-1", min_length=1, max_length=80)
    type: Literal["docker", "host"] = "docker"
    secret: str = ""


class ProgressIn(BaseModel):
    steps: list[StepIn] = []
    log_lines: list[str] = []


@runner_router.post("/bootstrap")
def runner_bootstrap(body: BootstrapIn, request: Request, session: Session = Depends(get_session)):
    from app.core.config import get_settings

    sec = request.headers.get("x-runner-bootstrap", "") or body.secret
    r, token = service.bootstrap_runner(
        session,
        secret=sec,
        expected_secret=get_settings().effective_runner_bootstrap_secret,
        name=body.name,
        type_=body.type,
    )
    return {"id": str(r.id), "name": r.name, "type": r.type, "token": token}


def current_runner(request: Request, session: Session = Depends(get_session)) -> Runner:
    h = request.headers.get("authorization", "")
    if not h.lower().startswith("bearer "):
        raise AuthRequired("Thiếu token runner")
    runner, _principal = service.authenticate_runner(session, h[7:].strip())
    return runner


@runner_router.post("/heartbeat", status_code=204)
def runner_heartbeat(body: HeartbeatIn, runner: Runner = Depends(current_runner), session: Session = Depends(get_session)):
    service.heartbeat(session, runner, body.status)


@runner_router.post("/claim")
def runner_claim(runner: Runner = Depends(current_runner), session: Session = Depends(get_session)):
    job = service.claim(session, runner)
    session.commit()
    return {"job": job}


@runner_router.post("/executions/{execution_id}/credentials")
def runner_credentials(execution_id: uuid.UUID, runner: Runner = Depends(current_runner), session: Session = Depends(get_session)):
    return service.serve_credentials(session, runner, execution_id)


@runner_router.get("/executions/{execution_id}/files")
def runner_files(execution_id: uuid.UUID, runner: Runner = Depends(current_runner), session: Session = Depends(get_session)):
    return service.execution_files(session, runner, execution_id)


@runner_router.get("/executions/{execution_id}/files/{file_id}")
def runner_file(execution_id: uuid.UUID, file_id: uuid.UUID, runner: Runner = Depends(current_runner), session: Session = Depends(get_session),
                storage: StorageBackend = Depends(lambda: get_storage())):
    from fastapi.responses import Response

    allowed = {f["file_id"]: f for f in service.execution_files(session, runner, execution_id)}
    meta = allowed.get(str(file_id))
    if meta is None:
        raise NotFound("File không thuộc tham số của lần chạy này")
    rec = file_service.get_file(session, file_id)
    log_audit(session, Principal(type=__import__("app.core.principal", fromlist=["PrincipalType"]).PrincipalType.RUNNER, id=runner.id, username=runner.name),
              "RUNNER_FILE_DOWNLOAD", resource_type="execution", resource_id=str(execution_id), after={"file": str(file_id)})
    return Response(storage.get(rec.storage_key), media_type=rec.mime, headers={"X-Content-Type-Options": "nosniff"})


@runner_router.post("/executions/{execution_id}/start", status_code=204)
def runner_start(execution_id: uuid.UUID, runner: Runner = Depends(current_runner), session: Session = Depends(get_session)):
    service.mark_running(session, runner, execution_id)


@runner_router.post("/executions/{execution_id}/progress", status_code=204)
def runner_progress(execution_id: uuid.UUID, body: ProgressIn, runner: Runner = Depends(current_runner), session: Session = Depends(get_session)):
    service.update_progress(
        session,
        runner,
        execution_id,
        steps=[s.model_dump() for s in body.steps],
        log_lines=body.log_lines,
    )


@runner_router.post("/executions/{execution_id}/report")
def runner_report(execution_id: uuid.UUID, body: ReportIn, runner: Runner = Depends(current_runner), session: Session = Depends(get_session)):
    ex = service.report(session, runner, execution_id, status=body.status, steps=[s.model_dump() for s in body.steps], log=body.log,
                        error=body.error, duration_ms=body.duration_ms, sha256=body.sha256)
    return _ex_out(ex)


@runner_router.post("/executions/{execution_id}/artifacts", status_code=201)
async def runner_artifact(execution_id: uuid.UUID, request: Request, kind: str, file: UploadFile = File(...), runner: Runner = Depends(current_runner),
                          session: Session = Depends(get_session), storage: StorageBackend = Depends(lambda: get_storage())):
    from app.core.config import get_settings
    from app.core.errors import AppError
    from app.core.principal import PrincipalType

    limit = 50 * 1024 * 1024 if kind == "video" else get_settings().max_upload_bytes
    data = await file.read(limit + 1)
    if len(data) > limit:
        raise AppError("File vượt quá giới hạn kích thước", code="FILE_TOO_LARGE", status=413)
    owner = Principal(type=PrincipalType.RUNNER, id=runner.id, username=runner.name)
    rec = file_service.save_file(session, storage, data=data, name=file.filename or "artifact", owner=owner, max_bytes=limit)
    art = service.add_artifact(session, runner, execution_id, kind, rec.id)
    log_audit(session, owner, "ARTIFACT_UPLOAD", resource_type="execution", resource_id=str(execution_id), after={"kind": kind, "file": str(rec.id)}, ip=client_ip(request))
    return {"id": str(art.id), "file_id": str(rec.id)}


@runner_router.post("/executions/{execution_id}/live-frame", status_code=204)
async def runner_live_frame(
    execution_id: uuid.UUID,
    request: Request,
    runner: Runner = Depends(current_runner),
    session: Session = Depends(get_session),
):
    ex = session.get(Execution, execution_id)
    if ex is None or ex.runner_id != runner.id:
        raise NotFound("Lần chạy không thuộc runner này")
    if ex.status not in ("CLAIMED", "RUNNING"):
        return Response(status_code=204)
    data = await request.body()
    if not data:
        return Response(status_code=204)
    if len(data) > live_frames.MAX_FRAME_BYTES:
        raise AppError("Khung hình quá lớn", code="FRAME_TOO_LARGE", status=413)
    page_url = unquote(request.headers.get("x-page-url", ""))[:500]
    live_frames.store_live_frame(str(execution_id), data, page_url)
    return Response(status_code=204)

