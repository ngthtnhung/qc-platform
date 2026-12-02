"""Automation: tác vụ, code version (QC duyệt), hàng đợi thực thi, vòng đời Runner.

Quy tắc cứng:
- Mọi code version mới (người, AI hay nhập) ở PENDING + yêu cầu duyệt; chỉ QC chuyển sang APPROVED (hook của approvals).
- Chỉ phiên bản APPROVED mới xếp hàng chạy được; Runner nhận kèm sha256 và phải kiểm tra lại.
- Chạy chỉ trên môi trường STAGING; PolicyEngine kiểm tra AUTOMATE.
"""
from __future__ import annotations

import datetime as dt
import hmac
import secrets
import uuid

from sqlalchemy import delete, func, select, update
from sqlalchemy.orm import Session

from app.core.db import utcnow
from app.core.errors import AppError, AuthRequired, Conflict, NotFound, PolicyBlocked
from app.core.principal import AI_PRINCIPAL, Principal, PrincipalType
from app.core.security import sha256_hex
from app.domains.automation import rules
from app.domains.automation.models import (
    AutomationTask,
    CodeVersion,
    Execution,
    ExecutionArtifact,
    ExecutionLog,
    ExecutionStep,
    Runner,
    TaskParam,
    TestFolder,
)
from app.domains.platform import approvals, policy
from app.domains.platform.audit import log_audit
from app.domains.platform.models import Account, ApprovalRequest, Environment, User
from app.domains.platform.vault import reveal_secret

LEASE_MINUTES = 5
RATE_LIMIT_RUNS = 120  # mỗi QC trong 10 phút (như bản Node, nhưng bền vì đếm trong DB)
MAX_BATCH = 50
RUNNER_PREFIX = "rn_"


def _aware(d: dt.datetime | None) -> dt.datetime | None:
    return d if d is None or d.tzinfo else d.replace(tzinfo=dt.timezone.utc)


# ------------------------------------------------------------------ duyệt code
def _on_code_version(session: Session, req: ApprovalRequest, approved: bool) -> None:
    cv = session.get(CodeVersion, uuid.UUID(req.subject_id))
    if cv is None:
        raise NotFound("Không thấy phiên bản code")
    if cv.sha256 != req.payload.get("sha256"):
        raise Conflict("Code đã thay đổi sau khi gửi duyệt", code="PAYLOAD_CHANGED")
    if approved:
        cv.status, cv.approved_by, cv.approved_at = "APPROVED", req.decided_by_id, req.decided_at or utcnow()
    else:
        cv.status = "REJECTED"


approvals.register_hook("automation_code_version", _on_code_version)


def _submit(session: Session, cv: CodeVersion, task: AutomationTask, requester: Principal) -> ApprovalRequest:
    prev = session.scalar(select(CodeVersion).where(CodeVersion.task_id == task.id, CodeVersion.status == "APPROVED", CodeVersion.id != cv.id)
                          .order_by(CodeVersion.version_no.desc()))
    return approvals.submit_for_approval(
        session, requester=requester, subject_type="automation_code_version", subject_id=str(cv.id),
        title=f"[Code] {task.name} · v{cv.version_no}",
        payload={"task": task.name, "module": task.module_code, "version": cv.version_no, "sha256": cv.sha256, "origin": cv.origin,
                 "writes": task.writes, "start_url": task.start_url, "steps": task.steps, "script": cv.script,
                 "prev_script": prev.script if prev else None, "prev_version": prev.version_no if prev else None, "note": cv.note},
    )


def sync_steps_from_script(task: AutomationTask, script: str) -> None:
    """Danh sách bước thao tác luôn khớp với code mới nhất: đổi code (thêm/bớt/đổi tên bước) thì bước thao tác đổi theo."""
    derived = rules.steps_from_script(script)
    if derived:
        task.test_steps = derived
        task.steps = [s["action"] for s in derived]


def add_code_version(
    session: Session,
    *,
    task: AutomationTask,
    script: str,
    requester: Principal,
    origin: str,
    note: str = "",
    activate_immediately: bool = False,
) -> CodeVersion:
    errs = rules.validate_script(script)
    if errs:
        raise AppError("; ".join(errs), code="SCRIPT_INVALID", status=422)
    sha = rules.script_sha(script)
    existing = session.scalar(select(CodeVersion).where(CodeVersion.task_id == task.id, CodeVersion.sha256 == sha))
    if existing is not None:
        if activate_immediately and requester.type != PrincipalType.AI:
            if existing.status != "APPROVED":
                existing.status, existing.approved_by, existing.approved_at = "APPROVED", requester.id, utcnow()
                log_audit(session, requester, "CODE_VERSION_ACTIVATE", resource_type="automation_task", resource_id=str(task.id), after={"version": existing.version_no, "sha256": sha})
            sync_steps_from_script(task, script)
            return existing
        raise Conflict("Code này đã có trong một phiên bản của tác vụ", code="DUPLICATE_CODE")
    n = (session.scalar(select(func.max(CodeVersion.version_no)).where(CodeVersion.task_id == task.id)) or 0) + 1
    direct_approve = bool(activate_immediately and requester.type != PrincipalType.AI and origin in ("human", "import", "ai"))
    cv = CodeVersion(
        task_id=task.id,
        version_no=n,
        script=script,
        sha256=sha,
        status="APPROVED" if direct_approve else "PENDING",
        origin=origin,
        created_by_type=requester.type.value,
        approved_by=requester.id if direct_approve else None,
        approved_at=utcnow() if direct_approve else None,
        note=note,
    )
    session.add(cv)
    session.flush()
    sync_steps_from_script(task, script)
    if direct_approve:
        log_audit(session, requester, "CODE_VERSION_ACTIVATE_DIRECT", resource_type="automation_task", resource_id=str(task.id), after={"version": n, "sha256": sha, "origin": origin})
    else:
        _submit(session, cv, task, requester)
    log_audit(session, requester, "CODE_VERSION_CREATE", resource_type="automation_task", resource_id=str(task.id), after={"version": n, "sha256": sha, "origin": origin, "direct": direct_approve})
    return cv


def next_case_code(session: Session, module_code: str) -> str:
    """Sinh mã Test Case kế tiếp dạng TC-<MODULE>-001."""
    import re

    mod = (module_code or "GEN").strip().upper() or "GEN"
    prefix = f"TC-{mod}-"
    existing = session.scalars(select(AutomationTask.case_code).where(AutomationTask.module_code == mod)).all()
    max_n = 0
    for code in existing:
        m = re.match(rf"^{re.escape(prefix)}(\d+)$", (code or "").strip().upper())
        if m:
            max_n = max(max_n, int(m.group(1)))
    return f"{prefix}{max_n + 1:03d}"


def normalize_test_steps(test_steps: list[dict] | None, fallback_steps: list[str] | None = None) -> tuple[list[dict], list[str]]:
    """Chuẩn hóa danh sách bước kiểm thử [{step_no, action, test_data, expected_result}] và trích xuất steps[] văn bản."""
    cleaned: list[dict] = []
    for item in test_steps or []:
        if isinstance(item, str):
            act = item.strip()
            if not act:
                continue
            cleaned.append({"step_no": len(cleaned) + 1, "action": act[:500], "test_data": "", "expected_result": ""})
        elif isinstance(item, dict):
            act = str(item.get("action") or "").strip()
            if not act:
                continue
            cleaned.append({
                "step_no": int(item.get("step_no") or (len(cleaned) + 1)) if str(item.get("step_no") or "").isdigit() else (len(cleaned) + 1),
                "action": act[:500],
                "test_data": str(item.get("test_data") or "").strip()[:500],
                "expected_result": str(item.get("expected_result") or "").strip()[:500],
            })
    if not cleaned and fallback_steps:
        for s in fallback_steps:
            act = str(s or "").strip()
            if act:
                cleaned.append({"step_no": len(cleaned) + 1, "action": act[:500], "test_data": "", "expected_result": ""})
    for i, st in enumerate(cleaned, start=1):
        st["step_no"] = i
    flat_steps = [s["action"] for s in cleaned] if cleaned else [str(s).strip() for s in (fallback_steps or []) if str(s).strip()]
    return cleaned, flat_steps


def submit_assistant_code(session: Session, *, task: AutomationTask, script: str, for_user: User, note: str = "") -> tuple[CodeVersion, bool]:
    """Trợ lý cập nhật code THEO YÊU CẦU của một QC. Luôn tạo phiên bản origin=ai + yêu cầu duyệt (có audit).
    Nếu QC đó đã chủ động bật công tắc `auto_approve_assistant_code` thì yêu cầu được ghi nhận là QC đó đã duyệt trước; ngược lại chờ QC bấm duyệt.
    Trả về (phiên bản, đã_tự_duyệt)."""
    # Cùng code đã nộp trước đó và còn chờ duyệt (ví dụ nộp trước khi QC bật công tắc): dùng lại, không tạo bản trùng
    cv = session.scalar(select(CodeVersion).where(CodeVersion.task_id == task.id, CodeVersion.sha256 == rules.script_sha(script),
                                                  CodeVersion.status == "PENDING", CodeVersion.origin == "ai"))
    if cv is None:
        cv = add_code_version(session, task=task, script=script, requester=AI_PRINCIPAL, origin="ai", note=note or f"Cập nhật theo yêu cầu của {for_user.username}")
    req = session.scalar(select(ApprovalRequest).where(ApprovalRequest.subject_type == "automation_code_version",
                                                       ApprovalRequest.subject_id == str(cv.id), ApprovalRequest.status == "PENDING"))
    if for_user.auto_approve_assistant_code and for_user.is_active and req is not None:
        approvals.decide_preauthorized(session, qc=for_user, request_id=req.id)
        return cv, True
    return cv, False


def resolve_flow_task(session: Session, *, module_code: str, folder_id: uuid.UUID | None, flow_code: str = "", section: str = "",
                      flow: str = "") -> AutomationTask | None:
    """Tìm script dùng chung của luồng mà một test case thuộc về (để tự thêm vào đúng thư mục luồng khi tạo):
    1) thư mục được chọn đã có script; 2) cùng module + cùng mã luồng; 3) cùng module + tên luồng/phân đoạn trùng tên script hoặc thư mục."""
    from app.core.text import fold

    mod = (module_code or "").strip().upper()
    cands = [t for t in session.scalars(select(AutomationTask).where(AutomationTask.status == "active", AutomationTask.flow_task_id.is_(None),
                                                                       AutomationTask.module_code == mod))
             if session.scalar(select(CodeVersion.id).where(CodeVersion.task_id == t.id)) is not None]
    if folder_id is not None:
        in_folder = [t for t in cands if t.folder_id == folder_id]
        if in_folder:
            return in_folder[0]
    fc = fold(flow_code or "")
    if fc:
        for t in cands:
            if fold(t.flow_code or "") == fc:
                return t
    names = [fold(x) for x in (section, flow) if x and fold(x)]
    for t in cands:
        keys = {fold(t.name), fold(t.flow or ""), fold(t.section or "")}
        folder = session.get(TestFolder, t.folder_id) if t.folder_id else None
        if folder is not None:
            keys.add(fold(folder.name))
        if any(n and n in keys for n in names):
            return t
    return None


def create_task(
    session: Session,
    *,
    actor: Principal,
    name: str,
    module_code: str,
    start_url: str = "",
    steps: list[str] | None = None,
    test_steps: list[dict] | None = None,
    script: str = "",
    params: list[dict] | None = None,
    case_code: str = "",
    case_type: str = "functional",
    priority: str = "medium",
    section: str = "",
    folder_id: uuid.UUID | None = None,
    sort_order: int = 0,
    flow: str = "",
    flow_code: str = "",
    automation_mode: str = "AUTO",
    target_modules: list[str] | None = None,
    description: str = "",
    required_roles: list[str] | None = None,
    writes: bool = False,
    rule_keys: list[str] | None = None,
    preconditions: list[str] | None = None,
    data_policy: dict | None = None,
    expected_criteria: list[dict] | None = None,
    manual_checklist: list[str] | None = None,
    source: dict | None = None,
    legacy_id: str | None = None,
    origin: str = "human",
    activate_immediately: bool = False,
) -> tuple[AutomationTask, CodeVersion | None]:
    if not name.strip() or not module_code.strip():
        raise AppError("Thiếu tên hoặc module", code="VALIDATION_ERROR", status=422)
    mode = (automation_mode or "AUTO").strip().upper()
    if mode not in ("AUTO", "SEMI_AUTO", "MANUAL"):
        raise AppError("automation_mode phải là AUTO, SEMI_AUTO hoặc MANUAL", code="VALIDATION_ERROR", status=422)

    ctype = (case_type or "functional").strip().lower()[:30]
    prio = (priority or "medium").strip().lower()[:16]
    if prio not in ("critical", "high", "medium", "low"):
        prio = "medium"

    clean_test_steps, clean_steps = normalize_test_steps(test_steps, steps)
    clean_manual = [str(s).strip() for s in (manual_checklist or []) if str(s).strip()]
    if not clean_steps and not clean_manual:
        raise AppError("Cần ít nhất 1 bước kiểm thử hoặc checklist kiểm tra", code="VALIDATION_ERROR", status=422)

    effective_url = (start_url or "").strip() or "/"
    staging = [e for (e,) in session.execute(select(Environment.base_url).where(Environment.type == "STAGING", Environment.is_active.is_(True)))]
    if (script or "").strip() and mode != "MANUAL":
        bad_url = rules.validate_start_url(effective_url, staging)
        if bad_url:
            raise AppError(bad_url, code="VALIDATION_ERROR", status=422)
    norm, perrs = rules.normalize_params(params or [])
    if perrs:
        raise AppError("; ".join(perrs), code="VALIDATION_ERROR", status=422)

    clean_policy = dict(data_policy or {})
    if "test_prefix" not in clean_policy:
        clean_policy["test_prefix"] = "[AI TEST]"

    up_mod = module_code.strip().upper()[:40]
    # Test case của Dịch vụ 5 sao (mã TC-DV5S-…) luôn thuộc module DV5S, kể cả khi chạy trên MAINT/SCM/IOT.
    if (case_code or "").strip().upper().startswith("TC-DV5S-"):
        up_mod = "DV5S"
    resolved_code = (case_code or "").strip().upper()[:40] or next_case_code(session, up_mod)
    resolved_section = (section or "").strip()[:120]

    task = AutomationTask(
        legacy_id=legacy_id,
        name=name.strip()[:300],
        case_code=resolved_code,
        case_type=ctype,
        priority=prio,
        section=resolved_section,
        folder_id=folder_id,
        sort_order=sort_order,
        module_code=up_mod,
        flow=(flow or resolved_section)[:80],
        flow_code=flow_code.strip()[:60],
        automation_mode=mode,
        target_modules=[str(m).strip().upper() for m in (target_modules or []) if str(m).strip()],
        description=description,
        start_url=effective_url,
        required_roles=[str(r).strip() for r in (required_roles or []) if str(r).strip()],
        writes=writes,
        rule_keys=rule_keys or [],
        preconditions=[str(p).strip() for p in (preconditions or []) if str(p).strip()],
        data_policy=clean_policy,
        expected_criteria=list(expected_criteria or []),
        manual_checklist=clean_manual,
        source=source or {},
        test_steps=clean_test_steps,
        steps=clean_steps or clean_manual,
    )
    session.add(task)
    session.flush()
    if not (script or "").strip():
        # test case không có script riêng: tự gắn vào script dùng chung của luồng (và thư mục của luồng) nếu tìm được
        flow_task = resolve_flow_task(session, module_code=up_mod, folder_id=folder_id, flow_code=flow_code, section=resolved_section, flow=flow)
        if flow_task is not None:
            task.flow_task_id = flow_task.id
            if task.folder_id is None:
                task.folder_id = flow_task.folder_id
            if not task.flow_code:
                task.flow_code = flow_task.flow_code
    session.add_all(TaskParam(task_id=task.id, **p) for p in norm)
    cv: CodeVersion | None = None
    if (script or "").strip() and mode != "MANUAL":
        cv = add_code_version(
            session,
            task=task,
            script=script,
            requester=actor,
            origin=origin,
            activate_immediately=activate_immediately,
        )
    log_audit(
        session,
        actor,
        "AUTOMATION_TASK_CREATE",
        resource_type="automation_task",
        resource_id=str(task.id),
        after={"name": task.name, "case_code": resolved_code, "module": task.module_code, "mode": mode, "has_script": cv is not None},
    )
    return task, cv


def latest_approved(session: Session, task_id: uuid.UUID) -> CodeVersion | None:
    return session.scalar(select(CodeVersion).where(CodeVersion.task_id == task_id, CodeVersion.status == "APPROVED").order_by(CodeVersion.version_no.desc()))


def task_params(session: Session, task_id: uuid.UUID) -> list[dict]:
    rows = session.scalars(select(TaskParam).where(TaskParam.task_id == task_id).order_by(TaskParam.key))
    return [{"key": p.key, "label": p.label, "type": p.type, "value": p.value, "options": list(p.options or []), "auto": p.auto, "fallback": p.fallback, "numbered": p.numbered} for p in rows]


def update_param_values(session: Session, *, actor: Principal, task: AutomationTask, values: dict[str, str] | None = None, params_def: list[dict] | None = None) -> list[dict]:
    """Cập nhật giá trị tham số hoặc danh sách định nghĩa tham số (không đổi code ⇒ không cần duyệt lại)."""
    if params_def is not None:
        norm, perrs = rules.normalize_params(params_def)
        if perrs:
            raise AppError("; ".join(perrs), code="VALIDATION_ERROR", status=422)
        for row in session.scalars(select(TaskParam).where(TaskParam.task_id == task.id)).all():
            session.delete(row)
        session.flush()
        session.add_all(TaskParam(task_id=task.id, **p) for p in norm)
        session.flush()
        log_audit(session, actor, "AUTOMATION_PARAMS_SAVE", resource_type="automation_task", resource_id=str(task.id), after={"keys": [p["key"] for p in norm]})
        return task_params(session, task.id)

    cur = {p.key: p for p in session.scalars(select(TaskParam).where(TaskParam.task_id == task.id))}
    for k, v in (values or {}).items():
        p = cur.get(k)
        if p is None:
            raise AppError(f'Không có tham số "{k}"', code="VALIDATION_ERROR", status=422)
        if len(str(v)) > rules.MAX_LEN.get(p.type, 200):
            raise AppError(f'Giá trị của "{k}" quá dài', code="VALIDATION_ERROR", status=422)
        p.value = str(v)
    log_audit(session, actor, "AUTOMATION_PARAMS_SAVE", resource_type="automation_task", resource_id=str(task.id), after={"keys": sorted(values or {})})
    return task_params(session, task.id)


# ------------------------------------------------------------------ xếp hàng chạy
def queue_runs(session: Session, *, actor: Principal, task: AutomationTask, account_id: uuid.UUID | None, override: dict | None,
               count: int = 1, correlation_id: str = "", target_module: str | None = None) -> list[Execution]:
    if not actor.is_qc_user:
        raise PolicyBlocked("Chỉ QC được yêu cầu chạy tác vụ")
    if task.status != "active":
        raise NotFound("Tác vụ đã ngừng dùng")
    if (task.automation_mode or "AUTO") == "MANUAL":
        raise AppError("Tác vụ thủ công (MANUAL) không có script chạy tự động qua Runner.", code="MANUAL_TASK", status=422)
    if not 1 <= count <= MAX_BATCH:
        raise AppError(f"Số lần chạy phải từ 1 đến {MAX_BATCH}", code="VALIDATION_ERROR", status=422)
    cv = latest_approved(session, task.id)
    if cv is None:
        raise Conflict("Tác vụ chưa có phiên bản code nào sẵn sàng chạy (chưa kích hoạt)", code="NOT_APPROVED")
    since = utcnow() - dt.timedelta(minutes=10)
    recent = session.scalar(select(func.count()).select_from(Execution).where(Execution.requested_by == actor.id, Execution.queued_at >= since)) or 0
    if recent + count > RATE_LIMIT_RUNS:
        raise AppError(f"Chạy quá nhiều lần trong 10 phút (tối đa {RATE_LIMIT_RUNS})", code="RATE_LIMITED", status=429)

    rows = session.execute(select(Account, Environment).join(Environment, Environment.id == Account.environment_id)
                           .where(Account.is_active.is_(True), Environment.type == "STAGING", Environment.is_active.is_(True))).all()
    pool = [{"id": a.id, "role_label": a.role_label, "has_secret": a.secret_id is not None, "env": e} for a, e in rows]
    if account_id:
        chosen = next((a for a in pool if a["id"] == account_id), None)
    else:
        chosen = rules.choose_account(task.required_roles, pool)
    if chosen is None:
        raise AppError(_no_account_reason(task, pool, account_id), code="NO_ACCOUNT", status=422)
    policy.evaluate_action(session, actor=actor, action="AUTOMATE", env=chosen["env"], correlation_id=correlation_id)

    saved_params = task_params(session, task.id)
    params = rules.merge_params(saved_params, override)
    numbered_keys = {p["key"] for p in saved_params if p.get("numbered")}
    tmod = target_module.strip().upper()[:40] if target_module and target_module.strip() else None
    batch = secrets.token_hex(6) if count > 1 else ""
    out = []
    for i in range(1, count + 1):
        # chạy nhiều lần: mỗi lần tự đánh số 1..N vào các ô nhập đánh dấu để phân biệt; chạy 1 lần giữ nguyên giá trị
        run_params = rules.numbered_params(params, numbered_keys, i) if count > 1 else params
        ex = Execution(task_id=task.id, code_version_id=cv.id, account_id=chosen["id"], params=run_params, target_module=tmod, batch_id=batch, requested_by=actor.id)
        session.add(ex)
        out.append(ex)
    session.flush()
    log_audit(session, actor, "AUTOMATION_RUN_QUEUED", resource_type="automation_task", resource_id=str(task.id),
              after={"executions": [str(e.id) for e in out], "code_sha256": cv.sha256, "account": str(chosen["id"]), "target_module": tmod}, correlation_id=correlation_id)
    return out


TERMINAL = ("PASSED", "FAILED", "CANCELLED")


def last_run_info(session: Session, task_id: uuid.UUID) -> dict | None:
    """Lần chạy gần nhất của tác vụ (để Studio hiện lỗi khi FAIL; PASS thì Studio không hiện gì)."""
    ex = session.scalar(select(Execution).where(Execution.task_id == task_id, Execution.status.in_(TERMINAL)).order_by(Execution.queued_at.desc()))
    if ex is None:
        return None
    failed_step = ""
    if ex.status == "FAILED":
        st = session.scalar(select(ExecutionStep).where(ExecutionStep.execution_id == ex.id, ExecutionStep.status.in_(("FAIL", "FAILED")))
                            .order_by(ExecutionStep.seq))
        failed_step = st.name if st else ""
    return {"id": str(ex.id), "status": ex.status, "error": ex.error or "", "failed_step": failed_step,
            "batch_id": ex.batch_id, "finished_at": ex.finished_at.isoformat() if ex.finished_at else None}


def finished_batches(session: Session, user_id: uuid.UUID | None, since: dt.datetime | None, limit: int = 20) -> list[dict]:
    """Các lô chạy (hoặc lần chạy lẻ) của người dùng đã chạy xong HOÀN TOÀN, để Pet báo "đã chạy xong N lần script X"."""
    if user_id is None:
        return []
    q = select(Execution).where(Execution.requested_by == user_id).order_by(Execution.queued_at.desc()).limit(400)
    rows = list(session.scalars(q))
    groups: dict[str, list[Execution]] = {}
    for e in rows:
        groups.setdefault(e.batch_id or f"single:{e.id}", []).append(e)
    names = {t.id: t.name for t in session.scalars(select(AutomationTask).where(AutomationTask.id.in_({e.task_id for e in rows})))} if rows else {}
    out = []
    for key, items in groups.items():
        if any(e.status not in TERMINAL for e in items):
            continue
        fin = max((_aware(e.finished_at) for e in items if e.finished_at), default=None)
        if fin is None or (since is not None and fin <= since):
            continue
        items.sort(key=lambda e: e.queued_at)
        passed = sum(1 for e in items if e.status == "PASSED")
        failed = sum(1 for e in items if e.status == "FAILED")
        pick = next((e for e in items if e.status == "FAILED"), items[0])
        out.append({"key": key, "batch_id": items[0].batch_id, "task_id": str(items[0].task_id), "task_name": names.get(items[0].task_id, "Script"),
                    "total": len(items), "passed": passed, "failed": failed, "finished_at": fin.isoformat(), "execution_id": str(pick.id)})
    out.sort(key=lambda d: d["finished_at"], reverse=True)
    return out[:limit]


def _no_account_reason(task: AutomationTask, pool: list[dict], account_id: uuid.UUID | None) -> str:
    """Giải thích RÕ vì sao không chọn được tài khoản để người dùng biết sửa ở đâu."""
    if account_id:
        return "Tài khoản đã chọn không thuộc môi trường loại STAGING đang hoạt động (hoặc đã bị vô hiệu)."
    return ("Chưa có tài khoản nào trong môi trường loại STAGING đang hoạt động. Vào \"Môi trường & tài khoản\": "
            "môi trường phải có loại STAGING và có ít nhất một tài khoản.")


def cancel_execution(session: Session, *, actor: Principal, execution_id: uuid.UUID) -> Execution:
    ex = session.get(Execution, execution_id)
    if ex is None:
        raise NotFound("Không thấy lần chạy")
    if ex.status not in ("QUEUED", "CLAIMED", "RUNNING"):
        raise Conflict(f"Lần chạy đã {ex.status}")
    ex.status, ex.finished_at, ex.error = "CANCELLED", utcnow(), "Bị hủy bởi QC"
    log_audit(session, actor, "AUTOMATION_RUN_CANCELLED", resource_type="execution", resource_id=str(ex.id))
    return ex


# ------------------------------------------------------------------ Runner
def is_runner_online(r: Runner, now: dt.datetime | None = None) -> bool:
    if r.revoked_at is not None or r.last_heartbeat_at is None:
        return False
    cur = now or utcnow()
    last = _aware(r.last_heartbeat_at)
    if last is None:
        return False
    return (cur - last).total_seconds() < 90


def create_runner(session: Session, *, actor: Principal, name: str, type_: str, capabilities: list[str], labels: list[str]) -> tuple[Runner, str]:
    if session.scalar(select(Runner.id).where(Runner.name == name)):
        raise Conflict("Tên runner đã tồn tại")
    token = RUNNER_PREFIX + secrets.token_urlsafe(32)
    r = Runner(name=name, type=type_, token_hash=sha256_hex(token), capabilities=capabilities or ["web"], labels=labels, owner_user_id=actor.id)
    session.add(r)
    session.flush()
    log_audit(session, actor, "RUNNER_CREATE", resource_type="runner", resource_id=str(r.id), after={"name": name, "type": type_})
    return r, token


def upsert_runner_token(session: Session, *, name: str, type_: str, owner_id: uuid.UUID | None = None) -> tuple[Runner, str]:
    """Tạo mới hoặc cấp lại token cho Runner cùng tên."""
    token = RUNNER_PREFIX + secrets.token_urlsafe(32)
    r = session.scalar(select(Runner).where(Runner.name == name))
    if r is None:
        r = Runner(
            name=name,
            type=type_,
            token_hash=sha256_hex(token),
            capabilities=["web"],
            labels=[],
            owner_user_id=owner_id,
            status="OFFLINE",
        )
        session.add(r)
    else:
        r.type = type_
        r.token_hash = sha256_hex(token)
        r.revoked_at = None
        if owner_id is not None and r.owner_user_id is None:
            r.owner_user_id = owner_id
    session.flush()
    return r, token


def bootstrap_runner(session: Session, *, secret: str, expected_secret: str, name: str = "docker-chromium-1", type_: str = "docker") -> tuple[Runner, str]:
    if not secret or not expected_secret or not hmac.compare_digest(secret.strip(), expected_secret.strip()):
        raise AuthRequired("Bootstrap secret không hợp lệ", code="INVALID_BOOTSTRAP_SECRET")
    clean_name = (name or "docker-chromium-1").strip()[:80] or "docker-chromium-1"
    r, token = upsert_runner_token(session, name=clean_name, type_=("host" if type_ == "host" else "docker"))
    r.last_heartbeat_at = utcnow()
    r.status = "ONLINE"
    session.flush()
    return r, token


def revoke_runner(session: Session, *, actor: Principal, runner_id: uuid.UUID) -> Runner:
    r = session.get(Runner, runner_id)
    if r is None:
        raise NotFound("Không thấy runner")
    r.revoked_at, r.status = utcnow(), "REVOKED"
    log_audit(session, actor, "RUNNER_REVOKE", resource_type="runner", resource_id=str(r.id))
    return r


def authenticate_runner(session: Session, token: str) -> tuple[Runner, Principal]:
    if not token.startswith(RUNNER_PREFIX):
        raise AuthRequired("Token runner không hợp lệ", code="INVALID_RUNNER_TOKEN")
    r = session.scalar(select(Runner).where(Runner.token_hash == sha256_hex(token)))
    if r is None or r.revoked_at is not None:
        raise AuthRequired("Token runner không hợp lệ hoặc đã thu hồi", code="INVALID_RUNNER_TOKEN")
    return r, Principal(type=PrincipalType.RUNNER, id=r.id, username=r.name)


def heartbeat(session: Session, runner: Runner, status: str = "ONLINE") -> None:
    runner.last_heartbeat_at, runner.status = utcnow(), status if status in ("ONLINE", "BUSY") else "ONLINE"


def reclaim_expired(session: Session) -> int:
    """Lease hết hạn (runner mất kết nối) ⇒ xếp lại hàng nếu còn lượt, hết lượt ⇒ FAILED."""
    now, n = utcnow(), 0
    for ex in session.scalars(select(Execution).where(Execution.status.in_(["CLAIMED", "RUNNING"]), Execution.lease_expires_at < now)):
        if ex.attempt >= ex.max_attempts:
            ex.status, ex.finished_at, ex.error = "FAILED", now, "Runner mất kết nối và đã hết số lần thử"
        else:
            ex.status, ex.runner_id, ex.lease_expires_at = "QUEUED", None, None
        n += 1
    return n


def claim(session: Session, runner: Runner) -> dict | None:
    """Nhận một lần chạy: cập nhật có điều kiện (status='QUEUED') nên hai runner không nhận trùng."""
    reclaim_expired(session)
    session.flush()  # autoflush tắt: ghi việc tái xếp hàng trước khi truy vấn hàng đợi
    heartbeat(session, runner, "ONLINE")
    now = utcnow()
    host_online = False
    if runner.type != "host":
        host_runners = list(session.scalars(select(Runner).where(Runner.type == "host", Runner.revoked_at.is_(None))))
        host_online = any(is_runner_online(hr, now) for hr in host_runners)

    candidates = session.scalars(select(Execution).where(Execution.status == "QUEUED").order_by(Execution.queued_at).limit(12).with_for_update(skip_locked=True)).all()
    for ex in candidates:
        # Khi có Host Runner (Chrome Windows hiển thị) đang trực tuyến, Docker (Chromium ẩn) luôn nhường để việc chạy trên cửa sổ Chrome thật
        if runner.type != "host" and host_online:
            continue
        res = session.execute(update(Execution).where(Execution.id == ex.id, Execution.status == "QUEUED").values(
            status="CLAIMED", runner_id=runner.id, attempt=Execution.attempt + 1, lease_expires_at=utcnow() + dt.timedelta(minutes=LEASE_MINUTES)))
        if res.rowcount != 1:
            continue
        session.refresh(ex)
        heartbeat(session, runner, "BUSY")
        task, cv = session.get(AutomationTask, ex.task_id), session.get(CodeVersion, ex.code_version_id)
        acc = session.get(Account, ex.account_id)
        env = session.get(Environment, acc.environment_id)
        if cv.status != "APPROVED":  # bị thu hồi giữa chừng ⇒ không chạy
            ex.status, ex.finished_at, ex.error = "FAILED", utcnow(), "Phiên bản code không còn ở trạng thái APPROVED"
            continue
        from app.domains.knowledge.models import Module

        mod_code = (ex.target_module or task.module_code or "").strip().upper()
        mod = session.scalar(select(Module).where(Module.code == mod_code)) if mod_code else None
        default_slugs = {"MAINT": "maintenance", "SCM": "scm", "IOT": "iot", "DV5S": "maintenance"}
        slug = (mod.subsystem_slug if mod and mod.subsystem_slug else default_slugs.get(mod_code, mod_code.lower() if mod_code else ""))
        resolved_start_url = task.start_url or ""
        if "{subsystem}" in resolved_start_url and slug:
            resolved_start_url = resolved_start_url.replace("{subsystem}", slug)
        if resolved_start_url.startswith("/"):
            base = (env.base_url or env.login_url or "").rstrip("/")
            if base:
                resolved_start_url = f"{base}{resolved_start_url}"

        t_params = task_params(session, task.id)
        test_prefix = str((task.data_policy or {}).get("test_prefix") or "[AI TEST]")
        log_audit(session, Principal(type=PrincipalType.RUNNER, id=runner.id, username=runner.name), "AUTOMATION_CLAIM", resource_type="execution", resource_id=str(ex.id))
        return {
            "execution_id": str(ex.id),
            "attempt": ex.attempt,
            "lease_seconds": LEASE_MINUTES * 60,
            "keep_browser_open": bool((ex.params or {}).get("__keep_open") == "1" and runner.type == "host"),
            "task": {"name": task.name, "start_url": resolved_start_url, "writes": task.writes, "target_module": mod_code},
            "script": cv.script,
            "sha256": cv.sha256,
            "params": ex.params,
            "param_meta": [{"key": p["key"], "value": p["value"], "type": p["type"], "auto": p["auto"], "fallback": p["fallback"]} for p in t_params],
            "test_prefix": test_prefix,
            "account": {"id": str(acc.id), "username": acc.username_ref, "expected_org": env.org_identifier or acc.expected_org_ref, "route": acc.default_route, "routes": acc.routes or []},
            "environment": {"code": env.code, "type": env.type, "login_url": env.login_url or env.base_url},
        }
    return None


def _owned(session: Session, runner: Runner, execution_id: uuid.UUID) -> Execution:
    ex = session.get(Execution, execution_id)
    if ex is None or ex.runner_id != runner.id:
        raise NotFound("Không thấy lần chạy của runner này")
    return ex


def serve_credentials(session: Session, runner: Runner, execution_id: uuid.UUID) -> dict:
    """Một lần cho mỗi lần nhận việc, chỉ khi còn lease; luôn ghi audit. Runner không ghi mật khẩu ra đĩa."""
    ex = _owned(session, runner, execution_id)
    if ex.status not in ("CLAIMED", "RUNNING") or (_aware(ex.lease_expires_at) or utcnow()) < utcnow():
        raise Conflict("Lần chạy không còn hiệu lực", code="LEASE_EXPIRED")
    if ex.credentials_served:
        raise Conflict("Thông tin đăng nhập của lần chạy này đã được lấy", code="CREDENTIALS_ALREADY_SERVED")
    acc = session.get(Account, ex.account_id)
    env = session.get(Environment, acc.environment_id)
    if env.type not in ("STAGING", "PRODUCTION_TEST"):
        return {"username": acc.username_ref, "password": None}
    ex.credentials_served = True
    from app.domains.platform.models import Secret

    secret = session.get(Secret, acc.secret_id) if acc.secret_id else None
    pw = reveal_secret(session, secret, actor=Principal(type=PrincipalType.RUNNER, id=runner.id, username=runner.name),
                       purpose=f"execution {ex.id}") if secret else None
    return {"username": acc.username_ref, "password": pw}


def execution_files(session: Session, runner: Runner, execution_id: uuid.UUID) -> list[dict]:
    """Các file đính kèm của lần chạy (tham số kiểu `file`): chỉ file được liệt kê trong tham số của lần chạy này, chỉ khi runner đang giữ việc."""
    from app.domains.files.models import StoredFile

    ex = _owned(session, runner, execution_id)
    if ex.status not in ("CLAIMED", "RUNNING"):
        raise Conflict(f"Lần chạy ở trạng thái {ex.status}")
    out = []
    for p in session.scalars(select(TaskParam).where(TaskParam.task_id == ex.task_id, TaskParam.type == "file")):
        for raw in str((ex.params or {}).get(p.key, "")).split(","):
            raw = raw.strip()
            try:
                fid = uuid.UUID(raw)
            except ValueError:
                continue  # mã file cũ của bản Node (f_xxx) không có trong platform mới: bỏ qua
            rec = session.get(StoredFile, fid)
            if rec is not None:
                out.append({"key": p.key, "file_id": str(rec.id), "name": rec.original_name, "size": rec.size, "mime": rec.mime})
    return out


def mark_running(session: Session, runner: Runner, execution_id: uuid.UUID) -> Execution:
    ex = _owned(session, runner, execution_id)
    if ex.status == "RUNNING":
        ex.lease_expires_at = utcnow() + dt.timedelta(minutes=LEASE_MINUTES)
        return ex
    if ex.status != "CLAIMED":
        raise Conflict(f"Lần chạy ở trạng thái {ex.status}")
    ex.status, ex.started_at = "RUNNING", utcnow()
    ex.lease_expires_at = utcnow() + dt.timedelta(minutes=LEASE_MINUTES)
    return ex


def update_progress(session: Session, runner: Runner, execution_id: uuid.UUID, *, steps: list[dict], log_lines: list[str]) -> None:
    """Cập nhật log và trạng thái step theo thời gian thực khi script đang chạy."""
    ex = _owned(session, runner, execution_id)
    if ex.status not in ("CLAIMED", "RUNNING"):
        return
    if ex.status == "CLAIMED":
        ex.status, ex.started_at = "RUNNING", utcnow()
    ex.lease_expires_at = utcnow() + dt.timedelta(minutes=LEASE_MINUTES)
    heartbeat(session, runner, "BUSY")

    if steps is not None:
        session.execute(delete(ExecutionStep).where(ExecutionStep.execution_id == ex.id))
        for i, s in enumerate(steps[:500]):
            st_raw = str(s.get("status") or "RUNNING").upper()
            st = st_raw if st_raw in ("RUNNING", "PASS", "FAIL") else "RUNNING"
            session.add(
                ExecutionStep(
                    execution_id=ex.id,
                    seq=i,
                    name=str(s.get("name", ""))[:300],
                    status=st,
                    ms=int(s.get("ms", 0) or 0),
                    error=str(s.get("error", ""))[:2000],
                )
            )
    if log_lines:
        cur_max = session.scalar(select(func.max(ExecutionLog.seq)).where(ExecutionLog.execution_id == ex.id))
        next_seq = (cur_max if cur_max is not None else -1) + 1
        for line in log_lines[:200]:
            if next_seq >= 1000:
                break
            session.add(ExecutionLog(execution_id=ex.id, seq=next_seq, message=str(line)[:2000]))
            next_seq += 1


def report(session: Session, runner: Runner, execution_id: uuid.UUID, *, status: str, steps: list[dict], log: list[str], error: str,
           duration_ms: int, sha256: str) -> Execution:
    ex = _owned(session, runner, execution_id)
    if ex.status not in ("CLAIMED", "RUNNING"):
        raise Conflict(f"Lần chạy đã ở trạng thái {ex.status}")
    cv = session.get(CodeVersion, ex.code_version_id)
    if sha256 != cv.sha256:  # runner phải báo đúng sha đã chạy: không thể báo kết quả cho code khác bản đã duyệt
        raise Conflict("sha256 không khớp bản code đã duyệt", code="SHA_MISMATCH")
    ex.status = "PASSED" if status == "PASSED" else "FAILED"
    ex.error, ex.duration_ms, ex.finished_at = (error or "")[:4000], duration_ms, utcnow()
    session.execute(delete(ExecutionStep).where(ExecutionStep.execution_id == ex.id))
    for i, s in enumerate(steps[:500]):
        session.add(ExecutionStep(execution_id=ex.id, seq=i, name=str(s.get("name", ""))[:300], status="PASS" if s.get("status") == "PASS" else "FAIL",
                                  ms=int(s.get("ms", 0) or 0), error=str(s.get("error", ""))[:2000]))
    if log:
        session.execute(delete(ExecutionLog).where(ExecutionLog.execution_id == ex.id))
        for i, line in enumerate(log[:1000]):
            session.add(ExecutionLog(execution_id=ex.id, seq=i, message=str(line)[:2000]))
    heartbeat(session, runner, "ONLINE")
    log_audit(session, Principal(type=PrincipalType.RUNNER, id=runner.id, username=runner.name), "AUTOMATION_REPORT", resource_type="execution",
              resource_id=str(ex.id), after={"status": ex.status, "duration_ms": duration_ms})
    return ex


def add_artifact(session: Session, runner: Runner, execution_id: uuid.UUID, kind: str, file_id: uuid.UUID) -> ExecutionArtifact:
    ex = _owned(session, runner, execution_id)
    if kind not in ("screenshot", "video", "trace", "log"):
        raise AppError("Loại artifact không hợp lệ", code="VALIDATION_ERROR", status=422)
    art = ExecutionArtifact(execution_id=ex.id, kind=kind, file_id=file_id)
    session.add(art)
    session.flush()
    return art


# ------------------------------------------------------------------ Đăng nhập nhanh tài khoản + Tree Folder / Nhân bản
SYSTEM_LOGIN_LEGACY_ID = "__system_account_login__"
SYSTEM_LOGIN_SCRIPT = """// Tác vụ hệ thống: tự động đăng nhập tài khoản và mở đường dẫn đã chọn
const target = ctx.val('target_url', ctx.startUrl);
await step('Mở đường dẫn đã chọn và kiểm tra đăng nhập', async () => {
  if (target && page.url() !== target) {
    await page.goto(target, { waitUntil: 'domcontentloaded' });
  }
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
  ctx.log('URL hiện tại:', page.url());
  ctx.log('Tiêu đề trang:', await page.title());
  assert(!/(^|\\/\\/)id\\./i.test(page.url()), 'Vẫn đang ở trang đăng nhập, chưa vào được hệ thống đích');
});
"""


def launch_account_login(
    session: Session,
    *,
    actor: Principal,
    account_id: uuid.UUID,
    target_url: str = "",
    keep_open: bool = True,
    correlation_id: str = "",
) -> tuple[Execution, str]:
    acc = session.get(Account, account_id)
    if acc is None or not acc.is_active:
        raise NotFound("Không thấy tài khoản")
    env = session.get(Environment, acc.environment_id)
    if env is None or not env.is_active:
        raise NotFound("Không thấy môi trường")
    if env.type not in ("STAGING", "PRODUCTION_TEST"):
        raise AppError("Chỉ hỗ trợ tự động đăng nhập với môi trường STAGING hoặc PRODUCTION_TEST.", code="ENV_NOT_ALLOWED", status=422)
    if acc.secret_id is None:
        raise AppError("Tài khoản này chưa lưu mật khẩu. Hãy cập nhật mật khẩu rồi thử lại.", code="NO_SECRET", status=422)

    routes = [str(r.get("url") or "").strip() for r in (acc.routes or []) if isinstance(r, dict) and str(r.get("url") or "").strip()]
    chosen_url = (target_url or "").strip() or (acc.default_route or "").strip() or (routes[0] if routes else "") or (env.base_url or env.login_url or "").strip()
    if not chosen_url:
        raise AppError("Chưa có URL đích cho tài khoản hoặc môi trường này.", code="NO_URL", status=422)

    task = session.scalar(select(AutomationTask).where(AutomationTask.legacy_id == SYSTEM_LOGIN_LEGACY_ID))
    if task is None:
        task, cv = create_task(
            session,
            actor=actor,
            legacy_id=SYSTEM_LOGIN_LEGACY_ID,
            name="Đăng nhập & Mở trang kiểm thử tài khoản",
            module_code="AUTH",
            start_url="/",
            steps=["Đăng nhập hệ thống đích bằng tài khoản đã chọn", "Mở liên kết đích và kiểm tra vào được trang"],
            script=SYSTEM_LOGIN_SCRIPT,
            params=[{"key": "target_url", "label": "Đường dẫn mở sau đăng nhập", "type": "text", "value": "", "options": [], "auto": True, "fallback": "first"}],
            automation_mode="AUTO",
            activate_immediately=True,
        )
    else:
        cv = latest_approved(session, task.id)
        if cv is None:
            cv = add_code_version(
                session,
                task=task,
                script=SYSTEM_LOGIN_SCRIPT,
                requester=actor,
                origin="human",
                activate_immediately=True,
            )

    ex = Execution(
        task_id=task.id,
        code_version_id=cv.id,
        account_id=acc.id,
        params={"target_url": chosen_url, "__keep_open": "1" if keep_open else "0"},
        target_module=None,
        batch_id="",
        requested_by=actor.id,
    )
    session.add(ex)
    session.flush()
    log_audit(
        session,
        actor,
        "ACCOUNT_AUTO_LOGIN_QUEUED",
        resource_type="account",
        resource_id=str(acc.id),
        after={"execution_id": str(ex.id), "target_url": chosen_url},
        correlation_id=correlation_id,
    )
    return ex, chosen_url


def duplicate_task(
    session: Session,
    *,
    actor: Principal,
    src_task: AutomationTask,
    target_folder_id: uuid.UUID | None = None,
    target_module_code: str | None = None,
    new_name: str | None = None,
) -> AutomationTask:
    eff_mod = (target_module_code or src_task.module_code or "MAINT").strip().upper()
    if target_folder_id is not None:
        tf = session.get(TestFolder, target_folder_id)
        if tf is None:
            raise NotFound("Không thấy thư mục đích")
        eff_mod = tf.module_code.strip().upper()
        section_name = tf.name
    else:
        section_name = src_task.section or ""

    src_cv = latest_approved(session, src_task.id) or session.scalar(
        select(CodeVersion).where(CodeVersion.task_id == src_task.id).order_by(CodeVersion.version_no.desc())
    )
    copy_name = (new_name or f"{src_task.name} (Bản sao)").strip()[:300]
    new_task, _cv = create_task(
        session,
        actor=actor,
        name=copy_name,
        module_code=eff_mod,
        section=section_name,
        folder_id=target_folder_id,
        start_url=src_task.start_url or "/",
        steps=list(src_task.steps or []),
        test_steps=list(src_task.test_steps or []),
        script=src_cv.script if src_cv else "",
        params=task_params(session, src_task.id),
        case_type=src_task.case_type or "functional",
        priority=src_task.priority or "medium",
        flow=src_task.flow or "",
        flow_code=src_task.flow_code or "",
        automation_mode=src_task.automation_mode or "AUTO",
        target_modules=list(src_task.target_modules or []),
        description=src_task.description or "",
        required_roles=list(src_task.required_roles or []),
        writes=bool(src_task.writes),
        rule_keys=list(src_task.rule_keys or []),
        preconditions=list(src_task.preconditions or []),
        data_policy=dict(src_task.data_policy or {}),
        expected_criteria=list(src_task.expected_criteria or []),
        manual_checklist=list(src_task.manual_checklist or []),
        source=dict(src_task.source or {}),
        activate_immediately=True,
    )
    return new_task


def copy_folder_recursive(
    session: Session,
    *,
    actor: Principal,
    src_folder: TestFolder,
    target_parent_id: uuid.UUID | None = None,
    target_module_code: str | None = None,
) -> TestFolder:
    eff_mod = (target_module_code or src_folder.module_code or "MAINT").strip().upper()
    if target_parent_id is not None:
        parent = session.get(TestFolder, target_parent_id)
        if parent is None:
            raise NotFound("Không thấy thư mục cha đích")
        eff_mod = parent.module_code.strip().upper()

    all_folders = list(session.scalars(select(TestFolder).order_by(TestFolder.sort_order, TestFolder.name)))
    all_tasks = list(
        session.scalars(
            select(AutomationTask)
            .where(AutomationTask.status == "active")
            .order_by(AutomationTask.sort_order, AutomationTask.name)
        )
    )

    def _clone(node: TestFolder, new_parent_id: uuid.UUID | None, is_root: bool) -> TestFolder:
        cloned_name = f"{node.name} - Bản sao" if is_root and new_parent_id == node.parent_id and eff_mod == node.module_code else node.name
        nf = TestFolder(name=cloned_name[:160], module_code=eff_mod, parent_id=new_parent_id, sort_order=node.sort_order)
        session.add(nf)
        session.flush()
        for t in [x for x in all_tasks if x.folder_id == node.id]:
            duplicate_task(
                session,
                actor=actor,
                src_task=t,
                target_folder_id=nf.id,
                target_module_code=eff_mod,
                new_name=t.name,
            )
        for child in [f for f in all_folders if f.parent_id == node.id]:
            _clone(child, nf.id, False)
        return nf

    return _clone(src_folder, target_parent_id, True)
