"""Unified Vision LLM client supporting OpenAI-compatible APIs and Gemini native REST API."""
from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Any

import httpx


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


async def call_vision_llm(
    profile: LlmProfile,
    system_prompt: str,
    user_text: str,
    images: list[ImageInput] | None = None,
    timeout: float = 180.0,
) -> str:
    """Send multimodal (text + PNG images) request to OpenAI-compatible or Gemini native endpoint."""
    images = images or []
    provider = profile.provider.lower().strip()
    if provider == "gemini":
        return await _call_gemini(profile, system_prompt, user_text, images, timeout)
    return await _call_openai(profile, system_prompt, user_text, images, timeout)


async def _call_openai(
    profile: LlmProfile,
    system_prompt: str,
    user_text: str,
    images: list[ImageInput],
    timeout: float,
) -> str:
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

    if not text_out:
        has_reasoning = bool(msg.get("reasoning_content") or msg.get("reasoning"))
        if finish_reason == "length" and has_reasoning:
            raise RuntimeError(
                f"模型 {profile.model} 在思考阶段耗尽了 max_tokens ({profile.max_tokens})，未能输出最终 Python 代码。"
                f"请在「API 设置」中调大 max_tokens（建议 16384+）或切换支持视觉的非思考模型。"
            )
        raise RuntimeError(
            f"模型 {profile.model} 返回了空内容（finish_reason={finish_reason}）。"
            f"请确认该模型支持视觉多模态输入（image_url），或尝试切换为 Gemini / GPT-4o / Claude / Qwen-VL 等视觉模型。"
        )
    return text_out


async def _call_gemini(
    profile: LlmProfile,
    system_prompt: str,
    user_text: str,
    images: list[ImageInput],
    timeout: float,
) -> str:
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
    out_parts = candidates[0].get("content", {}).get("parts") or []
    return "\n".join(p.get("text", "") for p in out_parts if isinstance(p, dict) and "text" in p)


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
