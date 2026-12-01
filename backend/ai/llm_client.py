"""Unified Vision LLM client supporting OpenAI-compatible APIs and Gemini native REST API."""
from __future__ import annotations

import base64
import re
from dataclasses import dataclass
from typing import Any

import httpx

_THINK_TAG_RE = re.compile(r"<think>([\s\S]*?)</think>", re.IGNORECASE)


def _split_think_tags(text: str) -> tuple[str, str]:
    """Extract <think>...</think> blocks from text, returning (clean_text, extracted_thinking)."""
    thoughts: list[str] = []

    def _collect(m: re.Match[str]) -> str:
        inner = m.group(1).strip()
        if inner:
            thoughts.append(inner)
        return ""

    cleaned = _THINK_TAG_RE.sub(_collect, text).strip()
    return cleaned, "\n\n".join(thoughts)


@dataclass
class ImageInput:
    label: str
    png_bytes: bytes
    mime_type: str = "image/png"


@dataclass
class LlmProfile:
    provider: str  # 'openai' | 'gemini'
    base_url: str
    api_key: str
    model: str
    temperature: float = 0.2
    max_tokens: int = 8192


@dataclass
class LlmResponse:
    text: str
    thinking: str = ""
    finish_reason: str = ""


async def call_vision_llm_detailed(
    profile: LlmProfile,
    system_prompt: str,
    user_text: str,
    images: list[ImageInput] | None = None,
    timeout: float = 180.0,
) -> LlmResponse:
    """Send multimodal request and return both final text and any model thinking/reasoning."""
    images = images or []
    provider = profile.provider.lower().strip()
    if provider == "gemini":
        return await _call_gemini(profile, system_prompt, user_text, images, timeout)
    return await _call_openai(profile, system_prompt, user_text, images, timeout)


async def call_vision_llm(
    profile: LlmProfile,
    system_prompt: str,
    user_text: str,
    images: list[ImageInput] | None = None,
    timeout: float = 180.0,
) -> str:
    """Send multimodal (text + PNG images) request to OpenAI-compatible or Gemini native endpoint."""
    res = await call_vision_llm_detailed(profile, system_prompt, user_text, images, timeout)
    return res.text


async def _call_openai(
    profile: LlmProfile,
    system_prompt: str,
    user_text: str,
    images: list[ImageInput],
    timeout: float,
) -> LlmResponse:
    base = profile.base_url.rstrip("/")
    if not base.endswith("/chat/completions"):
        if base.endswith("/v1") or "/v1/" in base:
            url = f"{base}/chat/completions"
        else:
            url = f"{base}/v1/chat/completions"
    else:
        url = base

    content_parts: list[dict[str, Any]] = [{"type": "text", "text": user_text}]
    for img in images:
        b64 = base64.b64encode(img.png_bytes).decode("ascii")
        content_parts.append({"type": "text", "text": f"[Image: {img.label}]"})
        content_parts.append(
            {
                "type": "image_url",
                "image_url": {
                    "url": f"data:{img.mime_type};base64,{b64}",
                    "detail": "high",
                },
            }
        )

    payload = {
        "model": profile.model,
        "temperature": profile.temperature,
        "max_tokens": profile.max_tokens,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": content_parts},
        ],
    }
    headers = {
        "Authorization": f"Bearer {profile.api_key}",
        "Content-Type": "application/json",
    }

    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(url, json=payload, headers=headers)
        if resp.status_code >= 400:
            raise RuntimeError(f"OpenAI 接口返回 {resp.status_code}: {resp.text[:800]}")
        data = resp.json()

    choices = data.get("choices") or []
    if not choices:
        raise RuntimeError(f"OpenAI 返回空 choices: {str(data)[:500]}")
    choice0 = choices[0]
    msg = choice0.get("message") or {}
    finish_reason = choice0.get("finish_reason") or "unknown"
    content = msg.get("content")
    if isinstance(content, list):
        text_out = "\n".join(p.get("text", "") for p in content if isinstance(p, dict)).strip()
    elif content is None:
        text_out = ""
    else:
        text_out = str(content).strip()

    reasoning_raw = msg.get("reasoning_content") or msg.get("reasoning") or ""
    if isinstance(reasoning_raw, list):
        reasoning_str = "\n".join(
            p.get("text", "") if isinstance(p, dict) else str(p) for p in reasoning_raw
        ).strip()
    else:
        reasoning_str = str(reasoning_raw).strip()

    text_out, inline_think = _split_think_tags(text_out)
    thinking = "\n\n".join(t for t in (reasoning_str, inline_think) if t)

    if not text_out:
        has_reasoning = bool(thinking)
        if finish_reason == "length" and has_reasoning:
            raise RuntimeError(
                f"模型 {profile.model} 在思考阶段耗尽了 max_tokens ({profile.max_tokens})，未能输出最终 Python 代码。"
                f"请在「API 设置」中调大 max_tokens（建议 16384+）或切换支持视觉的非思考模型。"
            )
        raise RuntimeError(
            f"模型 {profile.model} 返回了空内容（finish_reason={finish_reason}）。"
            f"请确认该模型支持视觉多模态输入（image_url），或尝试切换为 Gemini / GPT-4o / Claude / Qwen-VL 等视觉模型。"
        )
    return LlmResponse(text=text_out, thinking=thinking, finish_reason=str(finish_reason))


async def _call_gemini(
    profile: LlmProfile,
    system_prompt: str,
    user_text: str,
    images: list[ImageInput],
    timeout: float,
) -> LlmResponse:
    base = profile.base_url.rstrip("/") or "https://generativelanguage.googleapis.com"
    model = profile.model.removeprefix("models/")
    if "/v1beta" in base or "/v1/" in base:
        url = f"{base}/models/{model}:generateContent"
    else:
        url = f"{base}/v1beta/models/{model}:generateContent"

    parts: list[dict[str, Any]] = [{"text": user_text}]
    for img in images:
        b64 = base64.b64encode(img.png_bytes).decode("ascii")
        parts.append({"text": f"[Image: {img.label}]"})
        parts.append(
            {
                "inline_data": {
                    "mime_type": img.mime_type,
                    "data": b64,
                }
            }
        )

    payload: dict[str, Any] = {
        "system_instruction": {"parts": [{"text": system_prompt}]},
        "contents": [{"role": "user", "parts": parts}],
        "generationConfig": {
            "temperature": profile.temperature,
            "maxOutputTokens": profile.max_tokens,
        },
    }
    params = {"key": profile.api_key}

    async with httpx.AsyncClient(timeout=timeout) as client:
        resp = await client.post(url, params=params, json=payload)
        if resp.status_code >= 400:
            raise RuntimeError(f"Gemini 接口返回 {resp.status_code}: {resp.text[:800]}")
        data = resp.json()

    candidates = data.get("candidates") or []
    if not candidates:
        raise RuntimeError(f"Gemini 返回空 candidates: {str(data)[:500]}")
    cand0 = candidates[0]
    finish_reason = str(cand0.get("finishReason") or "")
    out_parts = cand0.get("content", {}).get("parts") or []
    thought_parts: list[str] = []
    text_parts: list[str] = []
    for p in out_parts:
        if not isinstance(p, dict) or "text" not in p:
            continue
        if p.get("thought"):
            thought_parts.append(str(p.get("text", "")))
        else:
            text_parts.append(str(p.get("text", "")))
    raw_text = "\n".join(text_parts).strip()
    clean_text, inline_think = _split_think_tags(raw_text)
    thinking = "\n\n".join(t for t in ("\n".join(thought_parts).strip(), inline_think) if t)
    return LlmResponse(text=clean_text, thinking=thinking, finish_reason=finish_reason)


async def test_llm_connection(profile: LlmProfile) -> dict[str, Any]:
    """Quickly verify API credentials and model reachability."""
    reply = await call_vision_llm(
        profile=profile,
        system_prompt="You are a concise connectivity test responder.",
        user_text="Reply with exactly: OK",
        images=[],
        timeout=30.0,
    )
    return {"ok": True, "reply": reply.strip()[:120]}
