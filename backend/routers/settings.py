"""LLM API profile management & connectivity testing."""
from __future__ import annotations

import uuid
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.ai.llm_client import LlmProfile, test_llm_connection
from backend.db import get_conn, now_ts, row_to_dict

router = APIRouter(prefix="/api/profiles", tags=["settings"])


class ProfileCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    provider: Literal["openai", "gemini"] = "openai"
    base_url: str = Field(..., min_length=1)
    api_key: str = Field(..., min_length=1)
    model: str = Field(..., min_length=1)
    temperature: float = Field(default=0.2, ge=0.0, le=2.0)
    max_tokens: int = Field(default=8192, ge=256, le=65536)
    is_default: bool = False


class ProfileUpdate(BaseModel):
    name: str | None = None
    provider: Literal["openai", "gemini"] | None = None
    base_url: str | None = None
    api_key: str | None = None
    model: str | None = None
    temperature: float | None = None
    max_tokens: int | None = None
    is_default: bool | None = None


def _mask_key(key: str) -> str:
    if len(key) <= 8:
        return "****"
    return f"{key[:4]}...{key[-4:]}"


def _serialize_profile(row: dict) -> dict:
    out = dict(row)
    out["api_key_masked"] = _mask_key(out.get("api_key", ""))
    out["is_default"] = bool(out.get("is_default", 0))
    return out


@router.get("")
def list_profiles():
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM api_profiles ORDER BY is_default DESC, created_at ASC"
        ).fetchall()
    return [_serialize_profile(dict(r)) for r in rows]


@router.post("")
def create_profile(body: ProfileCreate):
    pid = uuid.uuid4().hex[:10]
    ts = now_ts()
    with get_conn() as conn:
        existing_count = conn.execute("SELECT COUNT(*) FROM api_profiles").fetchone()[0]
        is_def = 1 if (body.is_default or existing_count == 0) else 0
        if is_def:
            conn.execute("UPDATE api_profiles SET is_default = 0")
        conn.execute(
            """
            INSERT INTO api_profiles
            (id, name, provider, base_url, api_key, model, temperature, max_tokens, is_default, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                pid,
                body.name.strip(),
                body.provider,
                body.base_url.strip(),
                body.api_key.strip(),
                body.model.strip(),
                body.temperature,
                body.max_tokens,
                is_def,
                ts,
                ts,
            ),
        )
        row = conn.execute("SELECT * FROM api_profiles WHERE id = ?", (pid,)).fetchone()
    return _serialize_profile(dict(row))


@router.put("/{profile_id}")
def update_profile(profile_id: str, body: ProfileUpdate):
    with get_conn() as conn:
        row = row_to_dict(conn.execute("SELECT * FROM api_profiles WHERE id = ?", (profile_id,)).fetchone())
        if not row:
            raise HTTPException(status_code=404, detail="API 配置不存在")

        updates = body.model_dump(exclude_none=True)
        if updates.get("is_default"):
            conn.execute("UPDATE api_profiles SET is_default = 0")
        if "is_default" in updates:
            updates["is_default"] = 1 if updates["is_default"] else 0
        updates["updated_at"] = now_ts()

        set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
        conn.execute(
            f"UPDATE api_profiles SET {set_clause} WHERE id = ?",
            [*updates.values(), profile_id],
        )
        updated = conn.execute("SELECT * FROM api_profiles WHERE id = ?", (profile_id,)).fetchone()
    return _serialize_profile(dict(updated))


@router.delete("/{profile_id}")
def delete_profile(profile_id: str):
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM api_profiles WHERE id = ?", (profile_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="API 配置不存在")
    return {"deleted": True}


@router.post("/{profile_id}/test")
async def test_profile(profile_id: str):
    with get_conn() as conn:
        row = row_to_dict(conn.execute("SELECT * FROM api_profiles WHERE id = ?", (profile_id,)).fetchone())
    if not row:
        raise HTTPException(status_code=404, detail="API 配置不存在")
    profile = LlmProfile(
        provider=row["provider"],
        base_url=row["base_url"],
        api_key=row["api_key"],
        model=row["model"],
        temperature=row["temperature"],
        max_tokens=256,
    )
    try:
        return await test_llm_connection(profile)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


def get_active_llm_profile(profile_id: str | None = None) -> LlmProfile:
    with get_conn() as conn:
        if profile_id:
            row = row_to_dict(conn.execute("SELECT * FROM api_profiles WHERE id = ?", (profile_id,)).fetchone())
        else:
            row = row_to_dict(
                conn.execute("SELECT * FROM api_profiles ORDER BY is_default DESC, updated_at DESC LIMIT 1").fetchone()
            )
    if not row:
        raise HTTPException(status_code=400, detail="尚未配置大模型 API，请先点击右上角「API 设置」添加模型配置。")
    return LlmProfile(
        provider=row["provider"],
        base_url=row["base_url"],
        api_key=row["api_key"],
        model=row["model"],
        temperature=row["temperature"],
        max_tokens=row["max_tokens"],
    )
