"""Local SKILL.md management router."""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, File, HTTPException, UploadFile
from pydantic import BaseModel, Field

from backend.config import SKILLS_DIR, ensure_dirs
from backend.db import get_conn, now_ts

router = APIRouter(prefix="/api/skills", tags=["skills"])


class SkillSaveBody(BaseModel):
    filename: str = Field(..., min_length=1, max_length=120)
    content: str
    enabled: bool = True


class SkillToggleBody(BaseModel):
    enabled: bool


def _safe_md_name(filename: str) -> str:
    clean = Path(filename).name.strip()
    if not clean.lower().endswith(".md"):
        clean += ".md"
    return clean


def _get_enabled_map() -> dict[str, bool]:
    with get_conn() as conn:
        rows = conn.execute("SELECT filename, enabled FROM skill_states").fetchall()
    return {r["filename"]: bool(r["enabled"]) for r in rows}


def get_enabled_skills() -> list[tuple[str, str]]:
    ensure_dirs()
    enabled_map = _get_enabled_map()
    result: list[tuple[str, str]] = []
    for p in sorted(SKILLS_DIR.glob("*.md")):
        if enabled_map.get(p.name, True):
            result.append((p.name, p.read_text(encoding="utf-8", errors="replace")))
    return result


@router.get("")
def list_skills():
    ensure_dirs()
    enabled_map = _get_enabled_map()
    items = []
    for p in sorted(SKILLS_DIR.glob("*.md")):
        content = p.read_text(encoding="utf-8", errors="replace")
        items.append(
            {
                "filename": p.name,
                "enabled": enabled_map.get(p.name, True),
                "size": len(content.encode("utf-8")),
                "content": content,
            }
        )
    return items


@router.post("")
def save_skill(body: SkillSaveBody):
    ensure_dirs()
    fname = _safe_md_name(body.filename)
    target = SKILLS_DIR / fname
    target.write_text(body.content, encoding="utf-8")
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO skill_states (filename, enabled, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(filename) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
            """,
            (fname, 1 if body.enabled else 0, now_ts()),
        )
    return {"filename": fname, "enabled": body.enabled, "content": body.content}


@router.post("/upload")
async def upload_skill(file: UploadFile = File(...)):
    ensure_dirs()
    fname = _safe_md_name(file.filename or "custom-skill.md")
    raw = await file.read()
    text = raw.decode("utf-8", errors="replace")
    (SKILLS_DIR / fname).write_text(text, encoding="utf-8")
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO skill_states (filename, enabled, updated_at)
            VALUES (?, 1, ?)
            ON CONFLICT(filename) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at
            """,
            (fname, now_ts()),
        )
    return {"filename": fname, "enabled": True, "content": text}


@router.patch("/{filename}/toggle")
def toggle_skill(filename: str, body: SkillToggleBody):
    fname = _safe_md_name(filename)
    if not (SKILLS_DIR / fname).exists():
        raise HTTPException(status_code=404, detail="Skill 文件不存在")
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO skill_states (filename, enabled, updated_at)
            VALUES (?, ?, ?)
            ON CONFLICT(filename) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
            """,
            (fname, 1 if body.enabled else 0, now_ts()),
        )
    return {"filename": fname, "enabled": body.enabled}


@router.delete("/{filename}")
def delete_skill(filename: str):
    fname = _safe_md_name(filename)
    target = SKILLS_DIR / fname
    if not target.exists():
        raise HTTPException(status_code=404, detail="Skill 文件不存在")
    target.unlink()
    with get_conn() as conn:
        conn.execute("DELETE FROM skill_states WHERE filename = ?", (fname,))
    return {"deleted": True}
