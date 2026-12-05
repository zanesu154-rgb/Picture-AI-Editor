"""Local & Community SKILL.md management router."""
from __future__ import annotations

from pathlib import Path
import uuid

from fastapi import APIRouter, File, Header, HTTPException, Query, UploadFile
from pydantic import BaseModel, Field

from backend.config import PUBLIC_MODE, SKILLS_DIR, ensure_dirs, sanitize_client_id
from backend.db import get_conn, now_ts

router = APIRouter(prefix="/api/skills", tags=["skills"])


class SkillSaveBody(BaseModel):
    filename: str = Field(..., min_length=1, max_length=120)
    content: str
    enabled: bool = True


class SkillToggleBody(BaseModel):
    enabled: bool


class CommunitySkillCreateBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=80)
    filename: str = Field(..., min_length=1, max_length=120)
    description: str = Field(default="", max_length=400)
    author: str = Field(default="匿名作者", max_length=40)
    tags: str = Field(default="", max_length=120)
    content: str = Field(..., min_length=1, max_length=120000)


class CommunitySkillRateBody(BaseModel):
    score: int = Field(..., ge=1, le=5)


class CommunitySkillInstallBody(BaseModel):
    conflict_mode: str = Field(default="error", pattern="^(error|rename|overwrite)$")


def _safe_md_name(filename: str) -> str:
    clean = Path(filename).name.strip()
    if not clean.lower().endswith(".md"):
        clean += ".md"
    return clean


def _unique_community_md_name(filename: str) -> str:
    base = _safe_md_name(filename)
    stem = Path(base).stem
    cand = f"{stem}-community.md"
    idx = 2
    while (SKILLS_DIR / cand).exists():
        cand = f"{stem}-community-{idx}.md"
        idx += 1
    return cand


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


def _serialize_community_row(conn, row, rater_id: str) -> dict:
    sid = row["id"]
    agg = conn.execute(
        "SELECT AVG(score) AS avg_score, COUNT(*) AS cnt FROM community_skill_ratings WHERE skill_id = ?",
        (sid,),
    ).fetchone()
    mine = conn.execute(
        "SELECT score FROM community_skill_ratings WHERE skill_id = ? AND rater_id = ?",
        (sid, rater_id),
    ).fetchone()
    avg_rating = round(float(agg["avg_score"]), 1) if agg and agg["avg_score"] is not None else 0.0
    rating_count = int(agg["cnt"] or 0) if agg else 0
    return {
        "id": sid,
        "title": row["title"],
        "filename": row["filename"],
        "description": row["description"],
        "author": row["author"],
        "tags": [t.strip() for t in (row["tags"] or "").split(",") if t.strip()],
        "content": row["content"],
        "size": len((row["content"] or "").encode("utf-8")),
        "downloads": int(row["downloads"] or 0),
        "avg_rating": avg_rating,
        "rating_count": rating_count,
        "my_rating": int(mine["score"]) if mine else 0,
        "is_mine": (not PUBLIC_MODE) or (bool(row["owner_id"]) and row["owner_id"] == rater_id),
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


@router.get("/community")
def list_community_skills(
    q: str = Query(default=""),
    sort: str = Query(default="downloads"),
    x_pae_client_id: str | None = Header(default=None, alias="X-PAE-Client-ID"),
):
    rater_id = sanitize_client_id(x_pae_client_id)
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM community_skills ORDER BY created_at DESC").fetchall()
        items = [_serialize_community_row(conn, r, rater_id) for r in rows]

    kw = q.strip().lower()
    if kw:
        items = [
            it
            for it in items
            if kw in it["title"].lower()
            or kw in it["description"].lower()
            or kw in it["author"].lower()
            or kw in it["filename"].lower()
            or any(kw in t.lower() for t in it["tags"])
        ]

    if sort == "rating":
        items.sort(key=lambda it: (it["avg_rating"], it["rating_count"], it["downloads"]), reverse=True)
    elif sort == "newest":
        items.sort(key=lambda it: it["created_at"], reverse=True)
    else:
        items.sort(key=lambda it: (it["downloads"], it["avg_rating"], it["created_at"]), reverse=True)
    return items


@router.post("/community")
def publish_community_skill(
    body: CommunitySkillCreateBody,
    x_pae_client_id: str | None = Header(default=None, alias="X-PAE-Client-ID"),
):
    owner_id = sanitize_client_id(x_pae_client_id)
    fname = _safe_md_name(body.filename)
    sid = f"csk_{uuid.uuid4().hex[:12]}"
    ts = now_ts()
    tags_clean = ",".join(t.strip() for t in body.tags.replace("，", ",").split(",") if t.strip())
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO community_skills
            (id, title, filename, description, author, tags, content, owner_id, downloads, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                sid,
                body.title.strip(),
                fname,
                body.description.strip(),
                (body.author or "匿名作者").strip() or "匿名作者",
                tags_clean,
                body.content,
                owner_id,
                ts,
                ts,
            ),
        )
        row = conn.execute("SELECT * FROM community_skills WHERE id = ?", (sid,)).fetchone()
        return _serialize_community_row(conn, row, owner_id)


@router.post("/community/{skill_id}/install")
def install_community_skill(
    skill_id: str,
    body: CommunitySkillInstallBody | None = None,
    x_pae_client_id: str | None = Header(default=None, alias="X-PAE-Client-ID"),
):
    ensure_dirs()
    rater_id = sanitize_client_id(x_pae_client_id)
    mode = body.conflict_mode if body else "error"
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM community_skills WHERE id = ?", (skill_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="社区 SKILL 不存在")
        fname = _safe_md_name(row["filename"])
        target = SKILLS_DIR / fname
        if target.exists():
            if mode == "error":
                raise HTTPException(
                    status_code=409,
                    detail=f"本地已存在同名规范「{fname}」，为保护你的修改默认不覆盖，请选择「保留原文件另存」或明确「覆盖替换」",
                )
            if mode == "rename":
                fname = _unique_community_md_name(fname)
                target = SKILLS_DIR / fname
        target.write_text(row["content"], encoding="utf-8")
        conn.execute(
            """
            INSERT INTO skill_states (filename, enabled, updated_at)
            VALUES (?, 1, ?)
            ON CONFLICT(filename) DO UPDATE SET enabled = 1, updated_at = excluded.updated_at
            """,
            (fname, now_ts()),
        )
        conn.execute("UPDATE community_skills SET downloads = downloads + 1 WHERE id = ?", (skill_id,))
        updated = conn.execute("SELECT * FROM community_skills WHERE id = ?", (skill_id,)).fetchone()
        return {"ok": True, "installed_filename": fname, "skill": _serialize_community_row(conn, updated, rater_id)}


@router.post("/community/{skill_id}/download")
def record_community_download(
    skill_id: str,
    x_pae_client_id: str | None = Header(default=None, alias="X-PAE-Client-ID"),
):
    rater_id = sanitize_client_id(x_pae_client_id)
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM community_skills WHERE id = ?", (skill_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="社区 SKILL 不存在")
        conn.execute("UPDATE community_skills SET downloads = downloads + 1 WHERE id = ?", (skill_id,))
        updated = conn.execute("SELECT * FROM community_skills WHERE id = ?", (skill_id,)).fetchone()
        return {"ok": True, "skill": _serialize_community_row(conn, updated, rater_id)}


@router.post("/community/{skill_id}/rate")
def rate_community_skill(
    skill_id: str,
    body: CommunitySkillRateBody,
    x_pae_client_id: str | None = Header(default=None, alias="X-PAE-Client-ID"),
):
    rater_id = sanitize_client_id(x_pae_client_id)
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM community_skills WHERE id = ?", (skill_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="社区 SKILL 不存在")
        conn.execute(
            """
            INSERT INTO community_skill_ratings (skill_id, rater_id, score, updated_at)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(skill_id, rater_id) DO UPDATE SET score = excluded.score, updated_at = excluded.updated_at
            """,
            (skill_id, rater_id, body.score, now_ts()),
        )
        return _serialize_community_row(conn, row, rater_id)


@router.delete("/community/{skill_id}")
def delete_community_skill(
    skill_id: str,
    x_pae_client_id: str | None = Header(default=None, alias="X-PAE-Client-ID"),
):
    requester = sanitize_client_id(x_pae_client_id)
    with get_conn() as conn:
        row = conn.execute("SELECT owner_id FROM community_skills WHERE id = ?", (skill_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="社区 SKILL 不存在")
        if PUBLIC_MODE and row["owner_id"] and row["owner_id"] != requester:
            raise HTTPException(status_code=403, detail="仅原作者可删除该社区 SKILL")
        conn.execute("DELETE FROM community_skills WHERE id = ?", (skill_id,))
    return {"deleted": True}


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
