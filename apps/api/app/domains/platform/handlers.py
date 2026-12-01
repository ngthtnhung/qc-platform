"""Handler của các tác vụ nền (đăng ký vào jobs.HANDLERS)."""
from __future__ import annotations

import logging
import threading
import time
import uuid
from contextlib import contextmanager

from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.errors import AppError
from app.core.principal import Principal
from app.domains.bugs.sync import sync_bugs
from app.domains.integrations import service as integ
from app.domains.integrations.clients import HaraworksAuthError
from app.domains.platform import jobs
from app.domains.sources.sync_live import sync_release_builds, sync_task_functions

logger = logging.getLogger(__name__)
_LOCAL_SYNC_LOCK = threading.Lock()


@contextmanager
def _haraworks_sync_lock(wait_sec: float = 2.0):
    """Khóa phân tán tránh 2 luồng đồng bộ Haraworks (Beat và nút Đồng bộ tay) chạy đè nhau."""
    s = get_settings()
    redis_client = None
    redis_token = ""
    redis_acquired: bool | None = None

    if s.app_env != "test":
        try:
            import redis

            redis_client = redis.Redis.from_url(s.redis_url, socket_connect_timeout=1, socket_timeout=1)
            redis_token = str(uuid.uuid4())
            deadline = time.monotonic() + wait_sec
            redis_acquired = False
            while time.monotonic() <= deadline:
                if redis_client.set("qc:lock:haraworks_sync", redis_token, nx=True, ex=180):
                    redis_acquired = True
                    break
                time.sleep(0.2)
        except Exception:  # noqa: BLE001
            redis_client = None
            redis_acquired = None

    if redis_client is not None and redis_acquired is not None:
        if not redis_acquired:
            yield False
            return
        try:
            yield True
        finally:
            try:
                if redis_client.get("qc:lock:haraworks_sync") == redis_token.encode():
                    redis_client.delete("qc:lock:haraworks_sync")
            except Exception:  # noqa: BLE001
                pass
        return

    acquired = _LOCAL_SYNC_LOCK.acquire(timeout=wait_sec)
    if not acquired:
        yield False
        return
    try:
        yield True
    finally:
        _LOCAL_SYNC_LOCK.release()


def _sync_bugs(session: Session, actor: Principal, payload: dict) -> dict:
    with _haraworks_sync_lock() as acquired:
        if not acquired:
            return {"skipped": "đang có tiến trình đồng bộ khác chạy"}
        client = integ.haraworks_client(session, actor)
        try:
            out = sync_bugs(session, client)
            session.commit()
            return out
        finally:
            client.close()


def _sync_functions(session: Session, actor: Principal, payload: dict) -> dict:
    with _haraworks_sync_lock() as acquired:
        if not acquired:
            return {"skipped": "đang có tiến trình đồng bộ khác chạy"}
        client = integ.haraworks_client(session, actor)
        try:
            out = sync_task_functions(session, client, actor=actor)
            session.commit()
            return out
        finally:
            client.close()


def _sync_builds(session: Session, actor: Principal, payload: dict) -> dict:
    with _haraworks_sync_lock() as acquired:
        if not acquired:
            return {"skipped": "đang có tiến trình đồng bộ khác chạy"}
        client = integ.haraworks_client(session, actor)
        try:
            out = sync_release_builds(session, client, actor=actor)
            session.commit()
            return out
        finally:
            client.close()


def _sync_all(session: Session, actor: Principal, payload: dict) -> dict:
    with _haraworks_sync_lock() as acquired:
        if not acquired:
            return {"skipped": "đang có tiến trình đồng bộ khác chạy"}
        client = integ.haraworks_client(session, actor)
        try:
            result: dict = {}
            partial_errors: dict[str, str] = {}
            sections = (
                ("bugs", lambda: sync_bugs(session, client)),
                ("functions", lambda: sync_task_functions(session, client, actor=actor)),
                ("builds", lambda: sync_release_builds(session, client, actor=actor)),
            )
            for name, runner in sections:
                try:
                    result[name] = runner()
                    session.commit()
                except HaraworksAuthError:
                    session.rollback()
                    raise
                except Exception as exc:  # noqa: BLE001
                    session.rollback()
                    logger.warning("Đồng bộ phần %s gặp lỗi tạm thời: %s", name, exc)
                    msg = f"{exc.__class__.__name__}: {exc}"
                    partial_errors[name] = msg
                    result[name] = {"error": msg}

            if len(partial_errors) == len(sections):
                raise AppError(
                    "Đồng bộ Haraworks thất bại: " + "; ".join(f"{k}: {v}" for k, v in partial_errors.items()),
                    code="SYNC_FAILED",
                    status=502,
                )
            if partial_errors:
                result["partial_errors"] = partial_errors
            return result
        finally:
            client.close()


def _sync_descriptions(session: Session, actor: Principal, payload: dict) -> dict:
    return integ.sync_function_descriptions(session, actor, limit=payload.get("limit"))


jobs.register("sync_bugs", _sync_bugs)
jobs.register("sync_task_functions", _sync_functions)
jobs.register("sync_builds", _sync_builds)
jobs.register("sync_all", _sync_all)
jobs.register("sync_function_descriptions", _sync_descriptions)
