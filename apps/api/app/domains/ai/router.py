from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app.core.db import get_session
from app.core.deps import current_principal, require
from app.core.principal import Perm, Principal
from app.domains.ai import service
from app.domains.files.storage import StorageBackend, get_storage

router = APIRouter(prefix="/ai", tags=["ai"])


class FlowSuggestIn(BaseModel):
    description: str = Field(..., min_length=4, max_length=6000)
    module: str = ""


class BugAnalysisIn(BaseModel):
    description: str = Field("", max_length=6000)
    lookup_id: uuid.UUID | None = None


class CodeIn(BaseModel):
    instruction: str = Field("", max_length=3000)
    execution_id: uuid.UUID | None = None
    error_text: str = Field("", max_length=10000)


class CodegenNormalizeIn(BaseModel):
    raw_code: str = Field(..., min_length=5, max_length=120000)
    module_code: str = Field("", max_length=40)
    flow_code: str = Field("", max_length=60)
    note: str = Field("", max_length=4000)
    use_ai: bool = True


class TestCaseGenIn(BaseModel):
    source_kind: str = Field("manual", max_length=20)  # bug | function | manual
    source_id: str = Field("", max_length=120)
    module_code: str = Field("", max_length=40)
    title: str = Field("", max_length=400)
    description: str = Field("", max_length=12000)
    custom_prompt: str = Field("", max_length=3000)
    scenario_types: list[str] = ["happy_path", "edge_case", "negative", "regression"]
    include_kb_rules: bool = True
    max_cases: int = Field(5, ge=1, le=10)


class CaseScriptGenIn(BaseModel):
    instruction: str = Field("", max_length=4000)
    locator_snippet: str = Field("", max_length=80000)
    save_locator_to_module: bool = False
    current_script: str = Field("", max_length=40000)
    execution_id: uuid.UUID | None = None
    error_text: str = Field("", max_length=12000)
    use_latest_failure: bool = True
    auto_save_version: bool = False
    activate_immediately: bool = True


@router.post("/suggest-flow")
def suggest_flow(body: FlowSuggestIn, p: Principal = Depends(current_principal), session: Session = Depends(get_session)):
    """AI xác định tên chức năng / luồng ứng dụng liên quan trước khi tra cứu từ khóa."""
    return service.suggest_flow(session, p, description=body.description, module=body.module)


@router.post("/bug-analysis")
def bug_analysis(body: BugAnalysisIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    """AI phân tích bug dựa trên các trích dẫn của một lần tra cứu. Kết quả là ĐỀ XUẤT chờ QC duyệt (mục Duyệt), không phải sự thật."""
    return service.analyze_bug(session, p, description=body.description, lookup_id=body.lookup_id)


@router.post("/tasks/{task_id}/suggest-code", status_code=201)
def suggest_code(task_id: uuid.UUID, body: CodeIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session),
                 storage: StorageBackend = Depends(lambda: get_storage())):
    """AI sửa/viết code: tạo PHIÊN BẢN MỚI (origin=ai) chờ QC duyệt. Không bao giờ tự chạy."""
    return service.suggest_code(session, p, storage, task_id=task_id, instruction=body.instruction, execution_id=body.execution_id, error_text=body.error_text)


@router.post("/codegen/normalize")
def normalize_codegen(body: CodegenNormalizeIn, p: Principal = Depends(require(Perm.APPROVE)), session: Session = Depends(get_session)):
    """Tiền xử lý + AI chuẩn hóa mã `playwright codegen` thành các luồng nghiệp vụ tách biệt kèm 5 nhóm đầu vào chuẩn."""
    return service.normalize_codegen(
        session,
        p,
        raw_code=body.raw_code,
        module_code=body.module_code,
        flow_code=body.flow_code,
        note=body.note,
        use_ai=body.use_ai,
    )


@router.get("/source-preview")
def source_preview(
    kind: str,
    id: str,
    p: Principal = Depends(current_principal),
    session: Session = Depends(get_session),
):
    """Lấy trước tiêu đề, mô tả đầy đủ và module của Bug / Task Function cho màn AI Sinh Test Case."""
    return service.get_source_preview(session, p, kind=kind, source_id=id)


@router.post("/test-cases/generate")
def generate_test_cases(
    body: TestCaseGenIn,
    p: Principal = Depends(require(Perm.APPROVE)),
    session: Session = Depends(get_session),
):
    """Từ mô tả Bug / Task Function / yêu cầu (+ BA/Wiki rule), AI đề xuất bộ Test Case chuẩn có từng bước test."""
    return service.generate_test_cases(
        session,
        p,
        source_kind=body.source_kind,
        source_id=body.source_id,
        module_code=body.module_code,
        title=body.title,
        description=body.description,
        custom_prompt=body.custom_prompt,
        scenario_types=body.scenario_types,
        include_kb_rules=body.include_kb_rules,
        max_cases=body.max_cases,
    )


@router.post("/test-cases/{task_id}/generate-script", status_code=201)
def generate_script_from_case(
    task_id: uuid.UUID,
    body: CaseScriptGenIn,
    p: Principal = Depends(require(Perm.APPROVE)),
    session: Session = Depends(get_session),
    storage: StorageBackend = Depends(lambda: get_storage()),
):
    """Chọn Test Case → AI sinh Playwright script có comment ánh xạ 1-1 từng bước test & trích xuất tham số."""
    return service.generate_script_from_case(
        session,
        p,
        storage,
        task_id=task_id,
        instruction=body.instruction,
        locator_snippet=body.locator_snippet,
        save_locator_to_module=body.save_locator_to_module,
        current_script=body.current_script,
        execution_id=body.execution_id,
        error_text=body.error_text,
        use_latest_failure=body.use_latest_failure,
        auto_save_version=body.auto_save_version,
        activate_immediately=body.activate_immediately,
    )
