"""Giải mã numeric userId Haraworks -> họ tên đầy đủ (CHỈ ĐỌC: từ seed/DB cục bộ + GraphQL userInfo, tuyệt đối KHÔNG gọi /hr_api)."""
from __future__ import annotations

import time
from collections.abc import Iterable

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.domains.bugs.models import BugSnapshot
from app.domains.integrations.clients import HaraworksClient

_HW_USER_NAME_CACHE: dict[str, tuple[float, str]] = {}
_HW_USER_TTL = 6 * 3600.0


def _collect_from_task_dict(obj: dict, out: dict[str, str]) -> None:
    if not isinstance(obj, dict):
        return
    for field in ("assignTo", "created_By", "updated_By", "owner"):
        u = obj.get(field)
        if isinstance(u, dict) and u.get("id") and (u.get("name") or u.get("user_Name")):
            uid = str(u["id"]).strip()
            uname = str(u.get("name") or u.get("user_Name") or "").strip()
            if uid.isdigit() and uname:
                out.setdefault(uid, uname)
    for arr_key in ("followers", "supporters"):
        for fu in obj.get(arr_key) or []:
            if isinstance(fu, dict) and fu.get("id") and (fu.get("name") or fu.get("user_Name")):
                uid = str(fu["id"]).strip()
                uname = str(fu.get("name") or fu.get("user_Name") or "").strip()
                if uid.isdigit() and uname:
                    out.setdefault(uid, uname)


def resolve_hw_user_ids(
    session: Session | None,
    client: HaraworksClient | None,
    ids: Iterable[str | int],
    *,
    seed: dict[str, str] | None = None,
) -> dict[str, str]:
    """Giải mã tập numeric userId Haraworks sang họ tên đầy đủ qua cache, seed, BugSnapshot và GraphQL userInfo (chỉ đọc)."""
    now = time.monotonic()
    needed: list[str] = []
    seen: set[str] = set()
    for raw in ids:
        sid = str(raw or "").strip()
        if sid.isdigit() and len(sid) >= 6 and sid not in seen:
            seen.add(sid)
            needed.append(sid)

    resolved: dict[str, str] = {}
    if not needed:
        return resolved

    missing: set[str] = set()
    seed_map = seed or {}
    for uid in needed:
        s_name = str(seed_map.get(uid) or "").strip()
        if s_name:
            resolved[uid] = s_name
            _HW_USER_NAME_CACHE[uid] = (now, s_name)
            continue
        cached = _HW_USER_NAME_CACHE.get(uid)
        if cached and now - cached[0] < _HW_USER_TTL:
            if cached[1]:
                resolved[uid] = cached[1]
        else:
            missing.add(uid)

    if missing and session is not None:
        local_seed: dict[str, str] = {}
        for (p,) in session.execute(select(BugSnapshot.payload)):
            if not isinstance(p, dict):
                continue
            _collect_from_task_dict(p, local_seed)
            if missing.issubset(local_seed.keys()):
                break
        for uid in list(missing):
            if uid in local_seed:
                uname = local_seed[uid]
                resolved[uid] = uname
                _HW_USER_NAME_CACHE[uid] = (now, uname)
                missing.discard(uid)

    if missing and client is not None:
        rem = sorted(missing)
        for i in range(0, len(rem), 10):
            chunk = rem[i : i + 10]
            parts = [f"u{idx}:userInfo(userId:{int(uid)}){{id name}}" for idx, uid in enumerate(chunk)]
            try:
                data = client.gql("query{" + " ".join(parts) + "}", allow_partial=True)
            except Exception:  # noqa: BLE001
                data = {}
            for idx, uid in enumerate(chunk):
                uobj = data.get(f"u{idx}") if isinstance(data, dict) else None
                uname = str(uobj.get("name") or "").strip() if isinstance(uobj, dict) else ""
                _HW_USER_NAME_CACHE[uid] = (now, uname)
                if uname:
                    resolved[uid] = uname
    return resolved
