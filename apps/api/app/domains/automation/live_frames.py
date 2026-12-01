"""Lưu tạm khung hình trực tiếp (JPEG) từ Playwright Screencast theo execution_id."""
from __future__ import annotations

import json
import threading
import time
from typing import Any

from app.core.config import get_settings

TTL_SECONDS = 120
MAX_FRAME_BYTES = 2 * 1024 * 1024

_redis_client: Any = None
_redis_lock = threading.Lock()
_mem_lock = threading.Lock()
# Fallback bộ nhớ cục bộ cho môi trường test hoặc khi Redis tạm thời không khả dụng:
# {execution_id: (expires_at, seq, data, meta)}
_mem_frames: dict[str, tuple[float, int, bytes, dict[str, Any]]] = {}


def _get_redis():
    global _redis_client
    if _redis_client is not None:
        return _redis_client
    with _redis_lock:
        if _redis_client is not None:
            return _redis_client
        try:
            import redis

            _redis_client = redis.Redis.from_url(
                get_settings().redis_url,
                socket_connect_timeout=1,
                socket_timeout=1,
            )
            return _redis_client
        except Exception:
            return None


def store_live_frame(execution_id: str, data: bytes, url: str = "") -> int:
    """Lưu khung hình JPEG mới nhất vào Redis (hoặc RAM fallback) và trả về số thứ tự seq."""
    now = time.time()
    clean_url = (url or "")[:500]
    r = _get_redis()
    if r is not None:
        try:
            seq_key = f"qc:live_frame:{execution_id}:seq"
            img_key = f"qc:live_frame:{execution_id}:img"
            meta_key = f"qc:live_frame:{execution_id}:meta"
            seq = int(r.incr(seq_key))
            r.expire(seq_key, TTL_SECONDS)
            meta = {"seq": seq, "url": clean_url, "ts": now}
            pipe = r.pipeline()
            pipe.setex(img_key, TTL_SECONDS, data)
            pipe.setex(meta_key, TTL_SECONDS, json.dumps(meta))
            pipe.execute()
            return seq
        except Exception:
            pass

    with _mem_lock:
        # Dọn các key hết hạn để giữ bộ nhớ gọn
        expired = [k for k, (exp, _, _, _) in _mem_frames.items() if exp <= now]
        for k in expired:
            _mem_frames.pop(k, None)
        prev_seq = _mem_frames[execution_id][1] if execution_id in _mem_frames else 0
        seq = prev_seq + 1
        meta = {"seq": seq, "url": clean_url, "ts": now}
        _mem_frames[execution_id] = (now + TTL_SECONDS, seq, data, meta)
        return seq


def get_live_frame(execution_id: str) -> tuple[bytes, dict[str, Any]] | None:
    """Lấy khung hình JPEG mới nhất và metadata còn hạn, trả về None nếu chưa có hoặc đã hết hạn."""
    now = time.time()
    r = _get_redis()
    if r is not None:
        try:
            img_key = f"qc:live_frame:{execution_id}:img"
            meta_key = f"qc:live_frame:{execution_id}:meta"
            data, raw_meta = r.mget(img_key, meta_key)
            if data and raw_meta:
                meta = json.loads(raw_meta)
                if isinstance(data, str):
                    data = data.encode("latin-1")
                return bytes(data), meta
        except Exception:
            pass

    with _mem_lock:
        entry = _mem_frames.get(execution_id)
        if not entry:
            return None
        exp, _seq, data, meta = entry
        if exp <= now:
            _mem_frames.pop(execution_id, None)
            return None
        return data, meta
