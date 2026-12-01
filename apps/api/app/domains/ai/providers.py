"""Nhà cung cấp AI qua REST (Gemini, Anthropic). Chỉ gửi văn bản; khóa API lấy từ vault, đặt trong HEADER (không bao giờ nằm trong URL/log).

CHƯA kiểm chứng với dịch vụ thật (cần khóa của bạn): kiểm thử bằng transport giả. Đầu ra của AI luôn được coi là KHÔNG tin cậy:
chỉ đi vào hệ thống dưới dạng đề xuất chờ QC duyệt (xem ai/service.py).
"""
from __future__ import annotations

import json
import logging
import re
import time
from typing import Protocol

import httpx

from app.core.errors import AppError

logger = logging.getLogger(__name__)

# Cache trạng thái model theo tiến trình (chỉ bật khi gọi API thật, không áp dụng khi dùng MockTransport test)
_DEAD_MODELS: set[str] = set()
_COOLDOWN_MODELS: dict[str, float] = {}
_NO_THINKING_MODELS: set[str] = set()
_COOLDOWN_SECONDS = 90.0


class AIProvider(Protocol):
    name: str
    model: str

    def complete_json(self, system: str, user: str, max_tokens: int = 4096) -> dict: ...


def _extract_json(text: str) -> dict:
    t = text.strip()
    m = re.search(r"```(?:json)?\s*(\{.*\})\s*```", t, re.S)
    if m:
        t = m.group(1)
    else:
        a, b = t.find("{"), t.rfind("}")
        if a != -1 and b > a:
            t = t[a:b + 1]
    try:
        out = json.loads(t)
    except ValueError as exc:
        raise AppError("AI trả về nội dung không phải JSON hợp lệ.", code="AI_BAD_OUTPUT", status=502) from exc
    if not isinstance(out, dict):
        raise AppError("AI trả về JSON không đúng cấu trúc (cần một đối tượng).", code="AI_BAD_OUTPUT", status=502)
    return out


class ProviderUnavailable(AppError):
    """429/5xx/timeout: thử nhà cung cấp dự phòng."""

    status, code = 503, "AI_UNAVAILABLE"


def _check(res: httpx.Response, who: str) -> None:
    detail = ""
    try:
        err_obj = res.json().get("error")
        if isinstance(err_obj, dict) and err_obj.get("message"):
            detail = f" — {err_obj['message']}"
    except Exception:  # noqa: BLE001
        pass
    if res.status_code in (401, 403):
        raise AppError(f"Khóa API {who} không hợp lệ hoặc không có quyền.{detail}", code="AI_AUTH", status=502)
    if res.status_code == 429 or res.status_code >= 500:
        raise ProviderUnavailable(f"{who} đang quá tải hoặc lỗi (HTTP {res.status_code}).{detail}")
    if res.status_code >= 400:
        raise AppError(f"{who} từ chối yêu cầu (HTTP {res.status_code}).{detail}", code="AI_ERROR", status=502)


GEMINI_FALLBACK_MODELS = ("gemini-flash-latest", "gemini-flash-lite-latest", "gemini-2.5-flash", "gemini-2.0-flash")


class GeminiProvider:
    name = "gemini"

    def __init__(self, api_key: str, model: str, base: str, transport: httpx.BaseTransport | None = None, timeout: float = 60.0):
        self.model, self._base, self._key = model, base.rstrip("/"), api_key
        self._transport = transport
        self._timeout = timeout
        self._http = httpx.Client(transport=transport, timeout=timeout)

    def _candidate_models(self) -> list[str]:
        base_list = list(dict.fromkeys([self.model, *GEMINI_FALLBACK_MODELS]))
        if self._transport is not None:
            return base_list
        now = time.monotonic()
        alive = [m for m in base_list if m not in _DEAD_MODELS]
        if not alive:
            _DEAD_MODELS.clear()
            alive = base_list
        ready = [m for m in alive if _COOLDOWN_MODELS.get(m, 0.0) <= now]
        cooling = sorted(
            (m for m in alive if _COOLDOWN_MODELS.get(m, 0.0) > now),
            key=lambda m: _COOLDOWN_MODELS[m],
        )
        return [*ready, *cooling]

    def _build_payload(self, system: str, user: str, max_tokens: int, model_name: str, use_thinking: bool) -> dict:
        gen_cfg: dict = {
            "responseMimeType": "application/json",
            "maxOutputTokens": max_tokens,
            "temperature": 0.2,
        }
        if use_thinking and "flash-lite" not in model_name and model_name not in _NO_THINKING_MODELS:
            gen_cfg["thinkingConfig"] = {"thinkingBudget": 512}
        return {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user}]}],
            "generationConfig": gen_cfg,
        }

    def complete_json(self, system: str, user: str, max_tokens: int = 4096) -> dict:
        models_to_try = self._candidate_models()
        res: httpx.Response | None = None
        for idx, m in enumerate(models_to_try):
            has_next = idx < len(models_to_try) - 1
            read_timeout = min(self._timeout, 40.0) if has_next else self._timeout
            timeout = httpx.Timeout(connect=8.0, read=read_timeout, write=15.0, pool=10.0)
            payload = self._build_payload(system, user, max_tokens, m, use_thinking=True)
            t0 = time.monotonic()
            try:
                res = self._http.post(
                    f"{self._base}/v1beta/models/{m}:generateContent",
                    headers={"x-goog-api-key": self._key},
                    json=payload,
                    timeout=timeout,
                )
            except httpx.HTTPError as exc:
                logger.warning("Gemini %s -> %s in %.1fs", m, exc.__class__.__name__, time.monotonic() - t0)
                if self._transport is None:
                    _COOLDOWN_MODELS[m] = time.monotonic() + _COOLDOWN_SECONDS
                if has_next:
                    continue
                raise ProviderUnavailable(f"Không gọi được Gemini ({exc.__class__.__name__}).") from exc

            # Nếu model không hỗ trợ thinkingConfig (HTTP 400), tự động gỡ bỏ và gọi lại ngay
            if res.status_code == 400 and "thinkingConfig" in payload["generationConfig"]:
                if self._transport is None:
                    _NO_THINKING_MODELS.add(m)
                payload = self._build_payload(system, user, max_tokens, m, use_thinking=False)
                t0 = time.monotonic()
                try:
                    res = self._http.post(
                        f"{self._base}/v1beta/models/{m}:generateContent",
                        headers={"x-goog-api-key": self._key},
                        json=payload,
                        timeout=timeout,
                    )
                except httpx.HTTPError as exc:
                    if has_next:
                        continue
                    raise ProviderUnavailable(f"Không gọi được Gemini ({exc.__class__.__name__}).") from exc

            elapsed = time.monotonic() - t0
            logger.info("Gemini %s -> HTTP %s in %.1fs", m, res.status_code, elapsed)

            if res.status_code == 404:
                if self._transport is None:
                    _DEAD_MODELS.add(m)
                if has_next:
                    continue
            if res.status_code in (429, 503):
                if self._transport is None:
                    _COOLDOWN_MODELS[m] = time.monotonic() + _COOLDOWN_SECONDS
                if has_next:
                    continue

            self.model = m
            break
        assert res is not None
        _check(res, "Gemini")
        try:
            text = res.json()["candidates"][0]["content"]["parts"][0]["text"]
        except (KeyError, IndexError, ValueError) as exc:
            raise AppError("Gemini không trả về nội dung (có thể bị bộ lọc an toàn chặn).", code="AI_BAD_OUTPUT", status=502) from exc
        return _extract_json(text)


class AnthropicProvider:
    name = "anthropic"

    def __init__(self, api_key: str, model: str, base: str, transport: httpx.BaseTransport | None = None, timeout: float = 90.0):
        self.model, self._base, self._key = model, base.rstrip("/"), api_key
        self._http = httpx.Client(transport=transport, timeout=timeout)

    def complete_json(self, system: str, user: str, max_tokens: int = 4096) -> dict:
        try:
            res = self._http.post(f"{self._base}/v1/messages", headers={"x-api-key": self._key, "anthropic-version": "2023-06-01"},
                                  json={"model": self.model, "max_tokens": max_tokens, "temperature": 0.2, "system": system, "messages": [{"role": "user", "content": user}]})
        except httpx.HTTPError as exc:
            raise ProviderUnavailable(f"Không gọi được Anthropic ({exc.__class__.__name__}).") from exc
        _check(res, "Anthropic")
        try:
            text = "".join(b.get("text", "") for b in res.json()["content"] if b.get("type") == "text")
        except (KeyError, TypeError, ValueError) as exc:
            raise AppError("Anthropic không trả về nội dung.", code="AI_BAD_OUTPUT", status=502) from exc
        return _extract_json(text)
