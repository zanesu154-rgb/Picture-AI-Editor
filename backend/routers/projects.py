"""Project & MCBE addon import, texture triage, UV configuration, vision triage, and export."""
from __future__ import annotations

import json
import re
import shutil
import uuid
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend.ai.llm_client import call_vision_llm
from backend.ai.prompt_builder import build_vision_triage_request
from backend.config import PROJECTS_DIR, PUBLIC_MODE, current_owner_id, ensure_dirs
from backend.db import get_conn, now_ts, parse_json_col, row_to_dict
from backend.mcbe.pack_exporter import export_full_pack, export_override_mcpack
from backend.mcbe.pack_parser import (
    PackScanResult,
    copy_directory_to_workspace,
    scan_pack_directory,
    unpack_archive_to_dir,
)
from backend.routers.settings import get_active_llm_profile

router = APIRouter(prefix="/api/projects", tags=["projects"])


class ImportDirBody(BaseModel):
    directory_path: str = Field(..., min_length=1)
    name: str | None = None


class TextureDecisionBody(BaseModel):
    user_decision: Literal["auto", "include", "skip"]


class ManualUvBody(BaseModel):
    slices: list[dict[str, Any]]


class VisionTriageBody(BaseModel):
    texture_ids: list[str] | None = None
    profile_id: str | None = None


def _persist_project(
    project_id: str,
    name: str,
    source_type: str,
    source_filename: str,
    root_dir: Path,
    scan: PackScanResult,
) -> dict[str, Any]:
    ts = now_ts()
    meta = {
        "diagnostics": scan.diagnostics[:100],
        "nested_archives": scan.nested_archives,
        "lang_entries": [e.to_dict() for e in scan.lang_entries],
        "stats": scan.stats,
    }
    owner = current_owner_id()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO projects (id, name, source_type, source_filename, root_dir, meta_json, created_at, updated_at, owner_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                project_id,
                name,
                source_type,
                source_filename,
                str(root_dir),
                json.dumps(meta, ensure_ascii=False),
                ts,
                ts,
                owner,
            ),
        )
        for tex in scan.textures:
            conn.execute(
                """
                INSERT INTO texture_items
                (id, project_id, rel_path, pack_rel_path, width, height, source_kind,
                 triage_level, triage_score, triage_reason, user_decision,
                 uv_slices_json, manual_uv_json, backdrop_texture_id, active_version_id, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'auto', ?, '[]', ?, NULL, ?)
                """,
                (
                    tex.id,
                    project_id,
                    tex.rel_path,
                    tex.pack_rel_path,
                    tex.width,
                    tex.height,
                    tex.source_kind,
                    tex.triage_level,
                    tex.triage_score,
                    tex.triage_reason,
                    json.dumps(tex.uv_slices, ensure_ascii=False),
                    tex.backdrop_texture_id,
                    ts,
                ),
            )
    return get_project_detail(project_id)


@router.get("")
def list_projects():
    owner = current_owner_id()
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM projects WHERE owner_id = ? ORDER BY updated_at DESC",
            (owner,),
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            meta = parse_json_col(d.pop("meta_json", "{}"), {})
            tex_count = conn.execute(
                "SELECT COUNT(*) FROM texture_items WHERE project_id = ?", (d["id"],)
            ).fetchone()[0]
            localized_count = conn.execute(
                "SELECT COUNT(*) FROM texture_items WHERE project_id = ? AND active_version_id IS NOT NULL",
                (d["id"],),
            ).fetchone()[0]
            d["stats"] = meta.get("stats", {})
            d["texture_count"] = tex_count
            d["localized_count"] = localized_count
            d["lang_count"] = len(meta.get("lang_entries", []))
            out.append(d)
    return out


@router.post("/import-archive")
async def import_archive(file: UploadFile = File(...)):
    ensure_dirs()
    fname = Path(file.filename or "addon.mcaddon").name
    ext = Path(fname).suffix.lower()
    if ext not in (".mcaddon", ".mcpack", ".zip"):
        raise HTTPException(status_code=400, detail="仅支持 .mcaddon / .mcpack / .zip 压缩包")

    project_id = uuid.uuid4().hex[:10]
    proj_dir = PROJECTS_DIR / project_id
    unpacked_dir = proj_dir / "pack"
    raw_archive = proj_dir / f"source{ext}"
    proj_dir.mkdir(parents=True, exist_ok=True)

    with open(raw_archive, "wb") as f:
        while chunk := await file.read(1024 * 1024):
            f.write(chunk)

    try:
        nested = unpack_archive_to_dir(raw_archive, unpacked_dir)
        scan = scan_pack_directory(unpacked_dir, nested_archives=nested)
    except Exception as exc:
        shutil.rmtree(proj_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail=f"解包或扫描失败: {exc}") from exc

    return _persist_project(
        project_id=project_id,
        name=Path(fname).stem,
        source_type=ext.lstrip("."),
        source_filename=fname,
        root_dir=unpacked_dir,
        scan=scan,
    )


@router.post("/import-directory")
def import_directory(body: ImportDirBody):
    if PUBLIC_MODE:
        raise HTTPException(status_code=403, detail="在线公开模式下不支持读取服务器本地目录，请上传 .mcaddon / .mcpack / .zip 压缩包。")
    ensure_dirs()
    src = Path(body.directory_path).expanduser().resolve()
    if not src.exists() or not src.is_dir():
        raise HTTPException(status_code=400, detail=f"目录不存在: {src}")

    project_id = uuid.uuid4().hex[:10]
    proj_dir = PROJECTS_DIR / project_id
    unpacked_dir = proj_dir / "pack"
    try:
        copy_directory_to_workspace(src, unpacked_dir)
        scan = scan_pack_directory(unpacked_dir)
    except Exception as exc:
        shutil.rmtree(proj_dir, ignore_errors=True)
        raise HTTPException(status_code=400, detail=f"导入目录失败: {exc}") from exc

    return _persist_project(
        project_id=project_id,
        name=(body.name or src.name).strip(),
        source_type="directory",
        source_filename=src.name,
        root_dir=unpacked_dir,
        scan=scan,
    )


def _serialize_texture(r: dict[str, Any]) -> dict[str, Any]:
    out = dict(r)
    out["uv_slices"] = parse_json_col(out.pop("uv_slices_json", "[]"), [])
    out["manual_uv"] = parse_json_col(out.pop("manual_uv_json", "[]"), [])
    return out


@router.get("/{project_id}")
def get_project_detail(project_id: str):
    owner = current_owner_id()
    with get_conn() as conn:
        proj = row_to_dict(
            conn.execute("SELECT * FROM projects WHERE id = ? AND owner_id = ?", (project_id, owner)).fetchone()
        )
        if not proj:
            raise HTTPException(status_code=404, detail="项目不存在")
        tex_rows = conn.execute(
            "SELECT * FROM texture_items WHERE project_id = ?", (project_id,)
        ).fetchall()

    meta = parse_json_col(proj.pop("meta_json", "{}"), {})
    textures = [_serialize_texture(dict(r)) for r in tex_rows]
    order = {"must_localize": 0, "review_needed": 1, "skip_suggested": 2}
    textures.sort(key=lambda t: (order.get(t["triage_level"], 9), -t["triage_score"], t["pack_rel_path"]))

    return {
        **proj,
        "diagnostics": meta.get("diagnostics", []),
        "lang_entries": meta.get("lang_entries", []),
        "stats": meta.get("stats", {}),
        "textures": textures,
    }


@router.delete("/{project_id}")
def delete_project(project_id: str):
    owner = current_owner_id()
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM projects WHERE id = ? AND owner_id = ?", (project_id, owner))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="项目不存在")
    proj_dir = PROJECTS_DIR / project_id
    if proj_dir.exists():
        shutil.rmtree(proj_dir, ignore_errors=True)
    return {"deleted": True}


@router.patch("/{project_id}/textures/{texture_id}/decision")
def update_texture_decision(project_id: str, texture_id: str, body: TextureDecisionBody):
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE texture_items SET user_decision = ?, updated_at = ? WHERE id = ? AND project_id = ?",
            (body.user_decision, now_ts(), texture_id, project_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="贴图不存在")
    return {"id": texture_id, "user_decision": body.user_decision}


@router.put("/{project_id}/textures/{texture_id}/manual-uv")
def save_manual_uv(project_id: str, texture_id: str, body: ManualUvBody):
    with get_conn() as conn:
        cur = conn.execute(
            "UPDATE texture_items SET manual_uv_json = ?, updated_at = ? WHERE id = ? AND project_id = ?",
            (json.dumps(body.slices, ensure_ascii=False), now_ts(), texture_id, project_id),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="贴图不存在")
    return {"id": texture_id, "manual_uv": body.slices}


@router.post("/{project_id}/vision-triage")
async def run_vision_triage(project_id: str, body: VisionTriageBody):
    """Use configured Vision LLM to batch-screen ambiguous textures via contact sheets."""
    profile = get_active_llm_profile(body.profile_id)
    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        if not proj:
            raise HTTPException(status_code=404, detail="项目不存在")
        if body.texture_ids:
            placeholders = ",".join("?" for _ in body.texture_ids)
            rows = conn.execute(
                f"SELECT * FROM texture_items WHERE project_id = ? AND id IN ({placeholders})",
                [project_id, *body.texture_ids],
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM texture_items WHERE project_id = ? AND triage_level = 'review_needed' LIMIT 16",
                (project_id,),
            ).fetchall()

    items = [dict(r) for r in rows]
    if not items:
        return {"updated": [], "message": "没有需要 AI 视觉复筛的贴图"}

    root_dir = Path(proj["root_dir"])
    updated_all: list[dict[str, Any]] = []

    # Process in chunks of 16
    for i in range(0, len(items), 16):
        batch = items[i : i + 16]
        prompt, images = build_vision_triage_request(batch, root_dir)
        reply = await call_vision_llm(
            profile=profile,
            system_prompt="你是精准的 MCBE 资源包贴图视觉初筛助手，只返回合法 JSON 数组。",
            user_text=prompt,
            images=images,
            timeout=120.0,
        )
        match = re.search(r"\[[\s\S]*\]", reply)
        if not match:
            continue
        try:
            parsed = json.loads(match.group(0))
        except json.JSONDecodeError:
            continue
        if not isinstance(parsed, list):
            continue

        valid_ids = {b["id"] for b in batch}
        with get_conn() as conn:
            for entry in parsed:
                if not isinstance(entry, dict):
                    continue
                tid = str(entry.get("id", ""))
                level = str(entry.get("triage_level", ""))
                reason = str(entry.get("reason", "")).strip()
                if tid not in valid_ids or level not in ("must_localize", "review_needed", "skip_suggested"):
                    continue
                score = 85.0 if level == "must_localize" else (40.0 if level == "review_needed" else 5.0)
                conn.execute(
                    """
                    UPDATE texture_items
                    SET triage_level = ?, triage_score = ?, triage_reason = ?, updated_at = ?
                    WHERE id = ? AND project_id = ?
                    """,
                    (level, score, f"[AI视觉复筛] {reason}", now_ts(), tid, project_id),
                )
                updated_all.append({"id": tid, "triage_level": level, "reason": reason})

    return {"updated": updated_all}


@router.get("/{project_id}/textures/{texture_id}/original.png")
def get_original_texture(project_id: str, texture_id: str):
    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        tex = row_to_dict(
            conn.execute(
                "SELECT * FROM texture_items WHERE id = ? AND project_id = ?", (texture_id, project_id)
            ).fetchone()
        )
    if not proj or not tex:
        raise HTTPException(status_code=404, detail="贴图不存在")
    path = Path(proj["root_dir"]) / tex["rel_path"]
    if not path.exists():
        raise HTTPException(status_code=404, detail="原始贴图文件丢失")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/{project_id}/textures/{texture_id}/thumb.png")
def get_texture_thumbnail(project_id: str, texture_id: str):
    """Serve a cached 64x64 pixelated thumbnail so large packs (1000+ PNGs) load instantaneously."""
    thumb_path = PROJECTS_DIR / project_id / "thumbs" / f"{texture_id}.png"
    if thumb_path.exists():
        return FileResponse(thumb_path, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})

    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        tex = row_to_dict(
            conn.execute(
                "SELECT * FROM texture_items WHERE id = ? AND project_id = ?", (texture_id, project_id)
            ).fetchone()
        )
    if not proj or not tex:
        raise HTTPException(status_code=404, detail="贴图不存在")
    src_path = Path(proj["root_dir"]) / tex["rel_path"]
    if not src_path.exists():
        raise HTTPException(status_code=404, detail="原始贴图文件丢失")

    from PIL import Image

    thumb_path.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(src_path) as im:
        t = im.convert("RGBA")
        t.thumbnail((64, 64), Image.Resampling.NEAREST)
        t.save(thumb_path, format="PNG", optimize=True)

    return FileResponse(thumb_path, media_type="image/png", headers={"Cache-Control": "public, max-age=86400"})


@router.get("/{project_id}/interactive-guidebooks")
def list_interactive_guidebooks(project_id: str):
    """Return lightweight list of triggerable guidebook items in this project."""
    from backend.mcbe.interactive_runtime import list_interactive_guidebook_items

    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        if not proj:
            raise HTTPException(status_code=404, detail="项目不存在")
        tex_rows = conn.execute(
            "SELECT id, pack_rel_path, width, height, active_version_id FROM texture_items WHERE project_id = ?",
            (project_id,),
        ).fetchall()

    meta = parse_json_col(proj.get("meta_json", "{}"), {})
    tex_lookup: dict[str, dict[str, Any]] = {}
    for r in tex_rows:
        d = dict(r)
        stem = d["pack_rel_path"][:-4] if d["pack_rel_path"].lower().endswith(".png") else d["pack_rel_path"]
        tex_lookup[stem.lower()] = d

    return {"items": list_interactive_guidebook_items(Path(proj["root_dir"]), tex_lookup, meta.get("lang_entries", []))}


@router.get("/{project_id}/interactive-guidebook")
def get_interactive_guidebook(project_id: str, identifier: str | None = Query(None)):
    """Return full attachable guidebook runtime bundle for real-time in-game interaction simulation."""
    from backend.mcbe.interactive_runtime import extract_interactive_guidebook

    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        if not proj:
            raise HTTPException(status_code=404, detail="项目不存在")
        tex_rows = conn.execute(
            "SELECT id, pack_rel_path, width, height, active_version_id FROM texture_items WHERE project_id = ?",
            (project_id,),
        ).fetchall()

    tex_lookup: dict[str, dict[str, Any]] = {}
    for r in tex_rows:
        d = dict(r)
        stem = d["pack_rel_path"][:-4] if d["pack_rel_path"].lower().endswith(".png") else d["pack_rel_path"]
        tex_lookup[stem.lower()] = d

    bundle = extract_interactive_guidebook(Path(proj["root_dir"]), tex_lookup, identifier=identifier)
    if not bundle:
        return {"supported": False, "bundle": None}
    return {"supported": True, "bundle": bundle}


@router.get("/{project_id}/textures/{texture_id}/model3d")
def get_texture_model3d(project_id: str, texture_id: str):
    """Return full 3D Bedrock `.geo.json` skeletal model for an entity/book texture."""
    from backend.mcbe.model3d_extractor import find_3d_model_for_texture

    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        tex = row_to_dict(
            conn.execute(
                "SELECT * FROM texture_items WHERE id = ? AND project_id = ?",
                (texture_id, project_id),
            ).fetchone()
        )
    if not proj or not tex:
        raise HTTPException(status_code=404, detail="贴图不存在")

    model = find_3d_model_for_texture(Path(proj["root_dir"]), tex["pack_rel_path"])
    if not model:
        return {"supported": False, "model": None}
    return {"supported": True, "model": model}


@router.get("/{project_id}/export")
def export_project(
    project_id: str,
    mode: Literal["full_mcaddon", "full_zip", "override_mcpack"] = Query("full_mcaddon"),
):
    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        if not proj:
            raise HTTPException(status_code=404, detail="项目不存在")
        tex_rows = conn.execute(
            """
            SELECT t.rel_path, t.pack_rel_path, v.output_png_path
            FROM texture_items t
            JOIN texture_versions v ON t.active_version_id = v.id
            WHERE t.project_id = ? AND t.active_version_id IS NOT NULL
            """,
            (project_id,),
        ).fetchall()

    meta = parse_json_col(proj.get("meta_json", "{}"), {})
    root_dir = Path(proj["root_dir"])
    exports_dir = PROJECTS_DIR / project_id / "exports"
    safe_name = re.sub(r"[^\w\-. \u4e00-\u9fff]+", "_", proj["name"]).strip() or "localized_pack"

    if mode == "override_mcpack":
        pack_replacements = {
            r["pack_rel_path"]: Path(r["output_png_path"])
            for r in tex_rows
            if Path(r["output_png_path"]).exists()
        }
        if not pack_replacements:
            raise HTTPException(status_code=400, detail="当前项目还没有已汉化的贴图，无法导出覆盖包")
        out_file = exports_dir / f"{safe_name}_zh_override.mcpack"
        export_override_mcpack(proj["name"], pack_replacements, out_file)
    else:
        ext = ".mcaddon" if mode == "full_mcaddon" else ".zip"
        replacements = {
            r["rel_path"]: Path(r["output_png_path"])
            for r in tex_rows
            if Path(r["output_png_path"]).exists()
        }
        out_file = exports_dir / f"{safe_name}_zh{ext}"
        export_full_pack(root_dir, replacements, meta.get("nested_archives", []), out_file)

    return FileResponse(
        out_file,
        filename=out_file.name,
        media_type="application/octet-stream",
    )
