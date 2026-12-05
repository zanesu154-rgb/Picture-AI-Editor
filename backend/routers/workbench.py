"""Workbench router: AI code-driven localization, visual annotation refinement, manual script run, and version snapshots."""
from __future__ import annotations

import asyncio
import io
import json
import re
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from backend.ai.llm_client import call_vision_llm_detailed
from backend.ai.prompt_builder import (
    build_error_fix_request,
    build_initial_localization_request,
    build_refinement_request,
    build_system_prompt,
    build_text_scan_request,
)
from backend.ai.script_runner import execute_localization_script, extract_python_code
from backend.config import FONTS_DIR, PROJECTS_DIR
from backend.db import get_conn, now_ts, parse_json_col, row_to_dict
from backend.pixel_toolkit.auditor import audit_custom_uv_slices, make_diff_image
from backend.pixel_toolkit.engine import load_image
from backend.pixel_toolkit.text_scanner import (
    build_scan_tiles,
    detect_text_boxes_local,
    detect_text_boxes_ocr,
    parse_llm_text_boxes,
    snap_ai_boxes_to_local_text,
)
from backend.routers.settings import get_active_llm_profile
from backend.routers.skills import get_enabled_skills

router = APIRouter(prefix="/api/projects/{project_id}/textures/{texture_id}", tags=["workbench"])

_CODE_FENCE_RE = re.compile(r"```[\w-]*[ \t]*\r?\n[\s\S]*?```", re.MULTILINE)
_UNCLOSED_CODE_FENCE_RE = re.compile(r"```[\w-]*[ \t]*\r?\n[\s\S]*$", re.MULTILINE)


def _extract_prose_reply(raw_reply: str) -> str:
    """Return natural-language explanation outside fenced code blocks (closed or truncated)."""
    prose = _CODE_FENCE_RE.sub("", raw_reply or "")
    prose = _UNCLOSED_CODE_FENCE_RE.sub("", prose).strip()
    prose = re.sub(r"\n{3,}", "\n\n", prose)
    return prose


def _is_truncated(finish_reason: str) -> bool:
    return (finish_reason or "").strip().lower() in ("length", "max_tokens")


def _summarize_stderr(stderr: str, max_len: int = 240) -> str:
    """Extract the most informative error summary line(s) from Python stderr for user-facing detail."""
    lines = [ln.strip() for ln in (stderr or "").splitlines() if ln.strip()]
    if not lines:
        return ""
    # Prefer the last 2 meaningful lines (typically exception type + message, or preflight syntax line)
    tail = " | ".join(lines[-2:]) if len(lines) >= 2 and not lines[-1].startswith("^") else lines[-1]
    if len(tail) > max_len:
        return tail[:max_len] + "…"
    return tail


class AnnotationItem(BaseModel):
    x: int
    y: int
    w: int = 16
    h: int = 16
    comment: str = Field(..., min_length=1)


class GenerateBody(BaseModel):
    user_instruction: str = ""
    lang_keys: list[str] | None = None
    profile_id: str | None = None
    auto_retry_on_error: bool = True
    max_retries: int = Field(default=3, ge=0, le=5)
    annotations: list[AnnotationItem] = Field(default_factory=list)


class RefineBody(BaseModel):
    annotations: list[AnnotationItem] = Field(default_factory=list)
    extra_instruction: str = ""
    current_script: str | None = None
    profile_id: str | None = None
    auto_retry_on_error: bool = True
    max_retries: int = Field(default=3, ge=0, le=5)


class RunScriptBody(BaseModel):
    script_code: str = Field(..., min_length=1)
    summary: str = "手动修改脚本执行"


def _load_project_and_texture(project_id: str, texture_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    with get_conn() as conn:
        proj = row_to_dict(conn.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone())
        tex = row_to_dict(
            conn.execute(
                "SELECT * FROM texture_items WHERE id = ? AND project_id = ?",
                (texture_id, project_id),
            ).fetchone()
        )
    if not proj or not tex:
        raise HTTPException(status_code=404, detail="项目或贴图不存在")
    return proj, tex


def _next_version_num(texture_id: str) -> int:
    with get_conn() as conn:
        row = conn.execute(
            "SELECT MAX(version_num) FROM texture_versions WHERE texture_id = ?", (texture_id,)
        ).fetchone()
    return int(row[0] or 0) + 1


def _serialize_version(row: dict[str, Any]) -> dict[str, Any]:
    out = dict(row)
    out["annotations"] = parse_json_col(out.pop("annotations_json", "[]"), [])
    out["audit_issues"] = parse_json_col(out.pop("audit_issues_json", "[]"), [])
    script_p = Path(out.get("script_path", ""))
    out["script_code"] = script_p.read_text(encoding="utf-8", errors="replace") if script_p.exists() else ""
    return out


def _effective_uv_slices(tex: dict[str, Any]) -> list[dict[str, Any]]:
    manual = parse_json_col(tex.get("manual_uv_json", "[]"), [])
    parsed = parse_json_col(tex.get("uv_slices_json", "[]"), [])
    return manual if manual else parsed


def _save_version_snapshot(
    project_id: str,
    texture_id: str,
    version_id: str,
    version_num: int,
    mode: str,
    prompt_summary: str,
    annotations: list[dict[str, Any]],
    script_path: Path,
    output_png_path: Path,
    diff_png_path: Path,
    stdout_log: str,
    audit_issues: list[str],
) -> dict[str, Any]:
    ts = now_ts()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO texture_versions
            (id, texture_id, project_id, version_num, mode, prompt_summary, annotations_json,
             script_path, output_png_path, diff_png_path, stdout_log, audit_issues_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                version_id,
                texture_id,
                project_id,
                version_num,
                mode,
                prompt_summary,
                json.dumps(annotations, ensure_ascii=False),
                str(script_path),
                str(output_png_path),
                str(diff_png_path),
                stdout_log,
                json.dumps(audit_issues, ensure_ascii=False),
                ts,
            ),
        )
        conn.execute(
            "UPDATE texture_items SET active_version_id = ?, updated_at = ? WHERE id = ?",
            (version_id, ts, texture_id),
        )
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (ts, project_id))
        row = row_to_dict(conn.execute("SELECT * FROM texture_versions WHERE id = ?", (version_id,)).fetchone())
    return _serialize_version(row)


@router.get("/versions")
def list_versions(project_id: str, texture_id: str):
    _load_project_and_texture(project_id, texture_id)
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT * FROM texture_versions WHERE texture_id = ? AND project_id = ? ORDER BY version_num DESC",
            (texture_id, project_id),
        ).fetchall()
    return [_serialize_version(dict(r)) for r in rows]


@router.delete("/versions")
def clear_versions(project_id: str, texture_id: str):
    """Delete all localized versions & chat history for a texture and reset active_version_id to NULL."""
    _load_project_and_texture(project_id, texture_id)
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT script_path, output_png_path, diff_png_path FROM texture_versions WHERE texture_id = ? AND project_id = ?",
            (texture_id, project_id),
        ).fetchall()
        conn.execute(
            "DELETE FROM texture_versions WHERE texture_id = ? AND project_id = ?",
            (texture_id, project_id),
        )
        conn.execute(
            "DELETE FROM texture_chat_messages WHERE texture_id = ? AND project_id = ?",
            (texture_id, project_id),
        )
        conn.execute(
            "UPDATE texture_items SET active_version_id = NULL WHERE id = ? AND project_id = ?",
            (texture_id, project_id),
        )
    for r in rows:
        for col in ("script_path", "output_png_path", "diff_png_path"):
            p_str = r[col]
            if p_str:
                try:
                    Path(p_str).unlink(missing_ok=True)
                except OSError:
                    pass
    return {"ok": True, "deleted_versions": len(rows)}


@router.get("/versions/{version_id}/image.png")
def get_version_image(project_id: str, texture_id: str, version_id: str):
    with get_conn() as conn:
        row = row_to_dict(
            conn.execute(
                "SELECT output_png_path FROM texture_versions WHERE id = ? AND texture_id = ? AND project_id = ?",
                (version_id, texture_id, project_id),
            ).fetchone()
        )
    if not row or not Path(row["output_png_path"]).exists():
        raise HTTPException(status_code=404, detail="版本图片不存在")
    return FileResponse(row["output_png_path"], media_type="image/png")


@router.get("/versions/{version_id}/diff.png")
def get_version_diff(project_id: str, texture_id: str, version_id: str):
    with get_conn() as conn:
        row = row_to_dict(
            conn.execute(
                "SELECT diff_png_path FROM texture_versions WHERE id = ? AND texture_id = ? AND project_id = ?",
                (version_id, texture_id, project_id),
            ).fetchone()
        )
    if not row or not row["diff_png_path"] or not Path(row["diff_png_path"]).exists():
        raise HTTPException(status_code=404, detail="差异图不存在")
    return FileResponse(row["diff_png_path"], media_type="image/png")


@router.post("/generate")
async def generate_localization(project_id: str, texture_id: str, body: GenerateBody):
    proj, tex = _load_project_and_texture(project_id, texture_id)
    profile = get_active_llm_profile(body.profile_id)
    skills = get_enabled_skills()
    system_prompt = build_system_prompt(skills)

    orig_path = Path(proj["root_dir"]) / tex["rel_path"]
    if not orig_path.exists():
        raise HTTPException(status_code=404, detail="原始贴图不存在")

    meta = parse_json_col(proj.get("meta_json", "{}"), {})
    all_lang = meta.get("lang_entries", [])
    if body.lang_keys:
        key_set = set(body.lang_keys)
        lang_glossary = [e for e in all_lang if e.get("key") in key_set]
    else:
        lang_glossary = all_lang[:100]

    avail_fonts = sorted(
        p.name for p in FONTS_DIR.iterdir()
        if p.is_file() and p.suffix.lower() in (".ttf", ".otf", ".ttc")
    ) if FONTS_DIR.exists() else []

    uv_slices = _effective_uv_slices(tex)
    user_text, images = build_initial_localization_request(
        orig_png_path=orig_path,
        pack_rel_path=tex["pack_rel_path"],
        width=tex["width"],
        height=tex["height"],
        uv_slices=uv_slices,
        lang_glossary=lang_glossary,
        available_fonts=avail_fonts,
        user_instruction=body.user_instruction,
        annotations=[a.model_dump() for a in body.annotations],
    )

    try:
        llm_res = await call_vision_llm_detailed(profile, system_prompt, user_text, images)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"调用大模型失败: {exc}") from exc

    last_finish_reason = llm_res.finish_reason
    thinking_parts = [llm_res.thinking] if llm_res.thinking else []
    reply_prose = _extract_prose_reply(llm_res.text)
    script_code = extract_python_code(llm_res.text)
    v_num = _next_version_num(texture_id)
    v_id = uuid.uuid4().hex[:10]
    v_dir = PROJECTS_DIR / project_id / "versions" / texture_id / f"v{v_num}_{v_id}"
    script_path = v_dir / "render.py"
    out_png = v_dir / "output.png"
    diff_png = v_dir / "diff.png"

    run_res = execute_localization_script(script_code, script_path, orig_path, out_png, diff_png, uv_slices)
    if run_res.fixed_code:
        script_code = run_res.fixed_code
    if run_res.auto_fixes:
        thinking_parts.append("[语法预检自动修复]\n" + "\n".join(f"- {f}" for f in run_res.auto_fixes))
    retried = False
    retry_count = 0

    # Multi-round automatic retry (default up to 3 rounds) feeding back real stderr on each round
    if not run_res.ok and body.auto_retry_on_error and body.max_retries > 0:
        for attempt in range(1, body.max_retries + 1):
            retried = True
            retry_count = attempt
            prev_err = run_res.stderr.strip()
            fix_prompt, _ = build_error_fix_request(script_code, run_res.stderr)
            try:
                fix_res = await call_vision_llm_detailed(profile, system_prompt, fix_prompt, images if attempt == 1 else [])
                last_finish_reason = fix_res.finish_reason or last_finish_reason
                if fix_res.thinking:
                    thinking_parts.append(f"[自动纠错第 {attempt} 轮思考]\n{fix_res.thinking}")
                elif prev_err:
                    thinking_parts.append(f"[自动纠错第 {attempt} 轮]\n上轮报错：\n{prev_err[:400]}")
                fix_prose = _extract_prose_reply(fix_res.text)
                if fix_prose:
                    reply_prose = fix_prose
                candidate_code = extract_python_code(fix_res.text)
                if not candidate_code.strip():
                    break
                script_code = candidate_code
                run_res = execute_localization_script(script_code, script_path, orig_path, out_png, diff_png, uv_slices)
                if run_res.fixed_code:
                    script_code = run_res.fixed_code
                if run_res.auto_fixes:
                    thinking_parts.append(f"[第 {attempt} 轮语法预检自动修复]\n" + "\n".join(f"- {f}" for f in run_res.auto_fixes))
                if run_res.ok:
                    break
            except Exception as exc:
                thinking_parts.append(f"[自动纠错第 {attempt} 轮调用失败]\n{exc}")
                break

    combined_thinking = "\n\n".join(p for p in thinking_parts if p).strip()

    if not run_res.ok:
        err_summary = _summarize_stderr(run_res.stderr)
        if _is_truncated(last_finish_reason):
            detail_msg = (
                f"模型输出达到 max_tokens ({profile.max_tokens}) 上限被截断，导致 Python 脚本不完整。"
                f"请在右上角「API 设置」中将 max_tokens 调大（建议 16384 或 32768）后重试。"
            )
        else:
            retry_note = f"（已自动纠错重试 {retry_count} 轮）" if retry_count > 0 else ""
            detail_msg = f"AI 生成的脚本执行失败{retry_note}：{err_summary}" if err_summary else f"AI 生成的脚本执行失败{retry_note}，请在脚本编辑器中查看报错。"
        return {
            "ok": False,
            "script_code": script_code,
            "stdout": run_res.stdout,
            "stderr": run_res.stderr,
            "thinking": combined_thinking,
            "reply_text": reply_prose,
            "retried": retried,
            "retry_count": retry_count,
            "detail": detail_msg,
        }

    version = _save_version_snapshot(
        project_id=project_id,
        texture_id=texture_id,
        version_id=v_id,
        version_num=v_num,
        mode="initial",
        prompt_summary=body.user_instruction.strip() or "AI 初次像素汉化",
        annotations=[],
        script_path=script_path,
        output_png_path=out_png,
        diff_png_path=diff_png,
        stdout_log=(run_res.stdout + "\n" + run_res.stderr).strip(),
        audit_issues=run_res.audit_issues,
    )
    return {
        "ok": True,
        "version": version,
        "diff_stats": run_res.diff_stats,
        "thinking": combined_thinking,
        "reply_text": reply_prose,
        "stdout": run_res.stdout,
        "stderr": run_res.stderr,
        "retried": retried,
    }


@router.post("/refine")
async def refine_localization(project_id: str, texture_id: str, body: RefineBody):
    proj, tex = _load_project_and_texture(project_id, texture_id)
    profile = get_active_llm_profile(body.profile_id)
    skills = get_enabled_skills()
    system_prompt = build_system_prompt(skills)

    orig_path = Path(proj["root_dir"]) / tex["rel_path"]
    active_vid = tex.get("active_version_id")
    if not active_vid:
        raise HTTPException(status_code=400, detail="请先完成初次汉化后再提交批注返修")

    with get_conn() as conn:
        active_ver = row_to_dict(
            conn.execute("SELECT * FROM texture_versions WHERE id = ?", (active_vid,)).fetchone()
        )
    if not active_ver:
        raise HTTPException(status_code=404, detail="当前激活版本不存在")

    curr_png = Path(active_ver["output_png_path"])
    current_script = body.current_script
    if not current_script:
        sp = Path(active_ver["script_path"])
        current_script = sp.read_text(encoding="utf-8", errors="replace") if sp.exists() else ""

    ann_dicts = [a.model_dump() for a in body.annotations]
    user_text, images = build_refinement_request(
        orig_png_path=orig_path,
        curr_png_path=curr_png,
        current_script=current_script,
        annotations=ann_dicts,
        extra_instruction=body.extra_instruction,
    )

    try:
        llm_res = await call_vision_llm_detailed(profile, system_prompt, user_text, images)
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"调用大模型失败: {exc}") from exc

    last_finish_reason = llm_res.finish_reason
    thinking_parts = [llm_res.thinking] if llm_res.thinking else []
    reply_prose = _extract_prose_reply(llm_res.text)
    script_code = extract_python_code(llm_res.text)
    uv_slices = _effective_uv_slices(tex)
    v_num = _next_version_num(texture_id)
    v_id = uuid.uuid4().hex[:10]
    v_dir = PROJECTS_DIR / project_id / "versions" / texture_id / f"v{v_num}_{v_id}"
    script_path = v_dir / "render.py"
    out_png = v_dir / "output.png"
    diff_png = v_dir / "diff.png"

    run_res = execute_localization_script(script_code, script_path, orig_path, out_png, diff_png, uv_slices)
    if run_res.fixed_code:
        script_code = run_res.fixed_code
    if run_res.auto_fixes:
        thinking_parts.append("[语法预检自动修复]\n" + "\n".join(f"- {f}" for f in run_res.auto_fixes))
    retried = False
    retry_count = 0
    if not run_res.ok and body.auto_retry_on_error and body.max_retries > 0:
        for attempt in range(1, body.max_retries + 1):
            retried = True
            retry_count = attempt
            prev_err = run_res.stderr.strip()
            fix_prompt, _ = build_error_fix_request(script_code, run_res.stderr)
            try:
                fix_res = await call_vision_llm_detailed(profile, system_prompt, fix_prompt, [])
                last_finish_reason = fix_res.finish_reason or last_finish_reason
                if fix_res.thinking:
                    thinking_parts.append(f"[自动纠错第 {attempt} 轮思考]\n{fix_res.thinking}")
                elif prev_err:
                    thinking_parts.append(f"[自动纠错第 {attempt} 轮]\n上轮报错：\n{prev_err[:400]}")
                fix_prose = _extract_prose_reply(fix_res.text)
                if fix_prose:
                    reply_prose = fix_prose
                candidate_code = extract_python_code(fix_res.text)
                if not candidate_code.strip():
                    break
                script_code = candidate_code
                run_res = execute_localization_script(script_code, script_path, orig_path, out_png, diff_png, uv_slices)
                if run_res.fixed_code:
                    script_code = run_res.fixed_code
                if run_res.auto_fixes:
                    thinking_parts.append(f"[第 {attempt} 轮语法预检自动修复]\n" + "\n".join(f"- {f}" for f in run_res.auto_fixes))
                if run_res.ok:
                    break
            except Exception as exc:
                thinking_parts.append(f"[自动纠错第 {attempt} 轮调用失败]\n{exc}")
                break

    combined_thinking = "\n\n".join(p for p in thinking_parts if p).strip()

    if not run_res.ok:
        err_summary = _summarize_stderr(run_res.stderr)
        if _is_truncated(last_finish_reason):
            detail_msg = (
                f"模型输出达到 max_tokens ({profile.max_tokens}) 上限被截断，导致返修脚本不完整。"
                f"请在右上角「API 设置」中将 max_tokens 调大（建议 16384 或 32768）后重试。"
            )
        else:
            retry_note = f"（已自动纠错重试 {retry_count} 轮）" if retry_count > 0 else ""
            detail_msg = f"返修脚本执行失败{retry_note}：{err_summary}" if err_summary else f"返修脚本执行失败{retry_note}，请在脚本编辑器中检查错误。"
        return {
            "ok": False,
            "script_code": script_code,
            "stdout": run_res.stdout,
            "stderr": run_res.stderr,
            "thinking": combined_thinking,
            "reply_text": reply_prose,
            "retried": retried,
            "retry_count": retry_count,
            "detail": detail_msg,
        }

    summary = f"批注返修（{len(ann_dicts)} 处标注）"
    if body.extra_instruction.strip():
        summary += f"：{body.extra_instruction.strip()[:40]}"

    version = _save_version_snapshot(
        project_id=project_id,
        texture_id=texture_id,
        version_id=v_id,
        version_num=v_num,
        mode="refine",
        prompt_summary=summary,
        annotations=ann_dicts,
        script_path=script_path,
        output_png_path=out_png,
        diff_png_path=diff_png,
        stdout_log=(run_res.stdout + "\n" + run_res.stderr).strip(),
        audit_issues=run_res.audit_issues,
    )
    return {
        "ok": True,
        "version": version,
        "diff_stats": run_res.diff_stats,
        "thinking": combined_thinking,
        "reply_text": reply_prose,
        "stdout": run_res.stdout,
        "stderr": run_res.stderr,
        "retried": retried,
    }


@router.post("/run-script")
def run_manual_script(project_id: str, texture_id: str, body: RunScriptBody):
    proj, tex = _load_project_and_texture(project_id, texture_id)
    orig_path = Path(proj["root_dir"]) / tex["rel_path"]
    uv_slices = _effective_uv_slices(tex)

    v_num = _next_version_num(texture_id)
    v_id = uuid.uuid4().hex[:10]
    v_dir = PROJECTS_DIR / project_id / "versions" / texture_id / f"v{v_num}_{v_id}"
    script_path = v_dir / "render.py"
    out_png = v_dir / "output.png"
    diff_png = v_dir / "diff.png"

    run_res = execute_localization_script(body.script_code, script_path, orig_path, out_png, diff_png, uv_slices)
    if not run_res.ok:
        err_summary = _summarize_stderr(run_res.stderr)
        return {
            "ok": False,
            "script_code": run_res.fixed_code or body.script_code,
            "stdout": run_res.stdout,
            "stderr": run_res.stderr,
            "detail": f"脚本执行失败：{err_summary}" if err_summary else "脚本执行失败",
        }

    version = _save_version_snapshot(
        project_id=project_id,
        texture_id=texture_id,
        version_id=v_id,
        version_num=v_num,
        mode="manual_script",
        prompt_summary=body.summary,
        annotations=[],
        script_path=script_path,
        output_png_path=out_png,
        diff_png_path=diff_png,
        stdout_log=(run_res.stdout + "\n" + run_res.stderr).strip(),
        audit_issues=run_res.audit_issues,
    )
    return {"ok": True, "version": version, "diff_stats": run_res.diff_stats}


@router.post("/rollback/{version_id}")
def rollback_version(project_id: str, texture_id: str, version_id: str):
    _load_project_and_texture(project_id, texture_id)
    with get_conn() as conn:
        row = row_to_dict(
            conn.execute(
                "SELECT * FROM texture_versions WHERE id = ? AND texture_id = ? AND project_id = ?",
                (version_id, texture_id, project_id),
            ).fetchone()
        )
        if not row:
            raise HTTPException(status_code=404, detail="目标版本不存在")
        ts = now_ts()
        conn.execute(
            "UPDATE texture_items SET active_version_id = ?, updated_at = ? WHERE id = ?",
            (version_id, ts, texture_id),
        )
        conn.execute("UPDATE projects SET updated_at = ? WHERE id = ?", (ts, project_id))
    return {"active_version_id": version_id, "version": _serialize_version(row)}


@router.post("/save-pixel-edit")
async def save_pixel_edit(
    project_id: str,
    texture_id: str,
    file: UploadFile = File(...),
    summary: str = Form("像素画笔手动微调"),
):
    """Save a user's direct pixel brush/eraser edit as a new immutable version snapshot."""
    proj, tex = _load_project_and_texture(project_id, texture_id)
    orig_path = Path(proj["root_dir"]) / tex["rel_path"]
    uv_slices = _effective_uv_slices(tex)

    # Carry over current active version's script so the script tab stays intact
    prev_script = ""
    if tex.get("active_version_id"):
        with get_conn() as conn:
            prev_ver = row_to_dict(
                conn.execute("SELECT script_path FROM texture_versions WHERE id = ?", (tex["active_version_id"],)).fetchone()
            )
        if prev_ver and Path(prev_ver["script_path"]).exists():
            prev_script = Path(prev_ver["script_path"]).read_text(encoding="utf-8", errors="replace")

    v_num = _next_version_num(texture_id)
    v_id = uuid.uuid4().hex[:10]
    v_dir = PROJECTS_DIR / project_id / "versions" / texture_id / f"v{v_num}_{v_id}"
    v_dir.mkdir(parents=True, exist_ok=True)
    script_path = v_dir / "render.py"
    out_png = v_dir / "output.png"
    diff_png = v_dir / "diff.png"

    script_path.write_text(prev_script, encoding="utf-8")
    raw_bytes = await file.read()
    out_png.write_bytes(raw_bytes)

    diff_stats = make_diff_image(orig_path, out_png, diff_png)
    audit_issues = audit_custom_uv_slices(orig_path, out_png, uv_slices)

    version = _save_version_snapshot(
        project_id=project_id,
        texture_id=texture_id,
        version_id=v_id,
        version_num=v_num,
        mode="pixel_edit",
        prompt_summary=summary.strip() or "像素画笔手动微调",
        annotations=[],
        script_path=script_path,
        output_png_path=out_png,
        diff_png_path=diff_png,
        stdout_log="",
        audit_issues=audit_issues,
    )
    return {"ok": True, "version": version, "diff_stats": diff_stats}


class ChatMessageBody(BaseModel):
    id: str = Field(..., min_length=1, max_length=120)
    role: str = Field(..., pattern="^(user|assistant)$")
    mode: str = Field("generate", pattern="^(generate|refine)$")
    text: str = ""
    annotations: list[dict[str, Any]] = Field(default_factory=list)
    status: str = "done"
    elapsed_sec: float | None = None
    thinking: str = ""
    stdout: str = ""
    stderr: str = ""
    retried: bool = False
    version_num: int | None = None
    version_id: str | None = None
    changed_pixels: int | None = None
    audit_issues: list[str] = Field(default_factory=list)
    started_at: float | None = None


def _serialize_chat_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "role": row["role"],
        "mode": row["mode"],
        "text": row["text"],
        "annotations": parse_json_col(row.get("annotations_json"), []),
        "status": row["status"],
        "elapsed_sec": row["elapsed_sec"],
        "thinking": row["thinking"],
        "stdout": row["stdout"],
        "stderr": row["stderr"],
        "retried": bool(row["retried"]),
        "version_num": row["version_num"],
        "version_id": row["version_id"],
        "changed_pixels": row["changed_pixels"],
        "audit_issues": parse_json_col(row.get("audit_issues_json"), []),
        "started_at": row["created_at"],
    }


@router.get("/chat")
def list_chat_messages(project_id: str, texture_id: str):
    _load_project_and_texture(project_id, texture_id)
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT * FROM texture_chat_messages
            WHERE project_id = ? AND texture_id = ?
            ORDER BY created_at ASC, rowid ASC
            """,
            (project_id, texture_id),
        ).fetchall()
    return [_serialize_chat_row(dict(r)) for r in rows]


@router.post("/chat")
def save_chat_message(project_id: str, texture_id: str, body: ChatMessageBody):
    _load_project_and_texture(project_id, texture_id)
    ts = float(body.started_at) if body.started_at is not None else now_ts()
    with get_conn() as conn:
        conn.execute(
            """
            INSERT INTO texture_chat_messages (
                id, project_id, texture_id, role, mode, text, annotations_json,
                status, elapsed_sec, thinking, stdout, stderr, retried,
                version_num, version_id, changed_pixels, audit_issues_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                text = excluded.text,
                annotations_json = excluded.annotations_json,
                status = excluded.status,
                elapsed_sec = excluded.elapsed_sec,
                thinking = excluded.thinking,
                stdout = excluded.stdout,
                stderr = excluded.stderr,
                retried = excluded.retried,
                version_num = excluded.version_num,
                version_id = excluded.version_id,
                changed_pixels = excluded.changed_pixels,
                audit_issues_json = excluded.audit_issues_json
            """,
            (
                body.id,
                project_id,
                texture_id,
                body.role,
                body.mode,
                body.text,
                json.dumps(body.annotations, ensure_ascii=False),
                body.status,
                body.elapsed_sec,
                body.thinking,
                body.stdout,
                body.stderr,
                1 if body.retried else 0,
                body.version_num,
                body.version_id,
                body.changed_pixels,
                json.dumps(body.audit_issues, ensure_ascii=False),
                ts,
            ),
        )
    return {"ok": True, "id": body.id}


@router.delete("/chat")
def clear_chat_messages(project_id: str, texture_id: str):
    _load_project_and_texture(project_id, texture_id)
    with get_conn() as conn:
        conn.execute(
            "DELETE FROM texture_chat_messages WHERE project_id = ? AND texture_id = ?",
            (project_id, texture_id),
        )
    return {"ok": True}


class ScanTextBody(BaseModel):
    mode: str = Field(default="auto", pattern="^(auto|ai|local)$")
    target: str = Field(default="current", pattern="^(current|original)$")
    profile_id: str | None = None


@router.post("/scan-text")
async def scan_texture_text(project_id: str, texture_id: str, body: ScanTextBody | None = None):
    """Auto-scan all text regions in a texture.

    - `mode="auto"`: uses Vision LLM + pixel-exact border refinement when an LLM profile is configured,
      otherwise automatically falls back to the offline NumPy pixel-text scanner.
    - `mode="ai"`: explicitly requires Vision LLM + pixel-exact border refinement.
    - `mode="local"`: instant offline NumPy pixel-text scanner (zero API cost).
    """
    opts = body or ScanTextBody()
    proj, tex = _load_project_and_texture(project_id, texture_id)

    orig_path = Path(proj["root_dir"]) / tex["rel_path"]
    target_path = orig_path
    if opts.target == "current" and tex.get("active_version_id"):
        with get_conn() as conn:
            ver = row_to_dict(
                conn.execute(
                    "SELECT output_png_path FROM texture_versions WHERE id = ? AND texture_id = ?",
                    (tex["active_version_id"], texture_id),
                ).fetchone()
            )
        if ver and ver.get("output_png_path") and Path(ver["output_png_path"]).exists():
            target_path = Path(ver["output_png_path"])

    if not target_path.exists():
        raise HTTPException(status_code=404, detail="贴图文件不存在")

    im, arr = load_image(target_path)
    img_w, img_h = im.size

    # Step 1: Run neural RapidOCR (PaddleOCR v4 DBNet) + pixel-exact snapping first.
    # Gives ±1px bounding-box accuracy with zero icon false positives and zero LLM coordinate drift.
    ocr_boxes, ocr_engine = detect_text_boxes_ocr(arr)

    if opts.mode == "local":
        return {
            "boxes": ocr_boxes,
            "engine": ocr_engine,
            "image_width": img_w,
            "image_height": img_h,
            "note": (
                f"离线 OCR + 像素贴边完成，共找到 {len(ocr_boxes)} 处文本区域"
                if ocr_engine == "ocr+pixel"
                else f"本地像素扫描完成，找到 {len(ocr_boxes)} 处候选文本区域"
            ),
        }

    # Resolve LLM profile for ai / auto mode
    profile: dict[str, Any] | None = None
    try:
        profile = get_active_llm_profile(opts.profile_id)
    except HTTPException:
        if opts.mode == "ai" and not ocr_boxes:
            raise
        profile = None

    # If OCR already found pixel-exact boxes:
    # keep the exact OCR+pixel coordinates, and optionally use a fast text-only LLM call to fix OCR typos & add Chinese translations.
    if ocr_boxes:
        if profile is not None:
            try:
                items_payload = [
                    {"idx": i, "text": b.get("text", "")}
                    for i, b in enumerate(ocr_boxes)
                ]
                tr_prompt = (
                    "以下是从 Minecraft 游戏 UI 贴图中 OCR 识别出的英文/文本列表（可能含少量像素字体误识别字母）。\n"
                    "请纠正明显拼写误差（如 Slom Falling -> Slow Falling, Fire Fies. -> Fire Res.），并给出简洁准确的 Minecraft 中文译名。\n"
                    f"输入列表：{json.dumps(items_payload, ensure_ascii=False)}\n"
                    '严格只返回 JSON 数组：`[{"idx": 0, "text": "纠正后原文", "zh": "中文译名"}]`'
                )
                tr_resp = await call_vision_llm_detailed(
                    profile=profile,
                    system_prompt="你是 Minecraft 模组汉化词典助手。只输出 JSON 数组。",
                    user_text=tr_prompt,
                    images=[],
                )
                lb = tr_resp.text.find("[")
                rb = tr_resp.text.rfind("]")
                if lb != -1 and rb > lb:
                    tr_list = json.loads(tr_resp.text[lb : rb + 1])
                    if isinstance(tr_list, list):
                        for item in tr_list:
                            if not isinstance(item, dict):
                                continue
                            idx = item.get("idx")
                            if isinstance(idx, int) and 0 <= idx < len(ocr_boxes):
                                if item.get("text"):
                                    ocr_boxes[idx]["text"] = str(item["text"]).strip()[:160]
                                if item.get("zh"):
                                    ocr_boxes[idx]["zh"] = str(item["zh"]).strip()[:160]
            except Exception:
                # Translation enrichment is best-effort; never lose the pixel-exact OCR boxes
                pass

        return {
            "boxes": ocr_boxes,
            "engine": "ai+pixel" if profile is not None else ocr_engine,
            "image_width": img_w,
            "image_height": img_h,
            "note": f"OCR 像素定位 + AI 译文完成，共找到 {len(ocr_boxes)} 处文本区域"
            if profile is not None
            else f"离线 OCR + 像素贴边完成，共找到 {len(ocr_boxes)} 处文本区域",
        }

    # Fallback: if OCR found 0 boxes (e.g. heavily stylized artistic title), try tiled Vision LLM scan
    if profile is not None:
        tiles = build_scan_tiles(arr, max_tile=560, overlap=48)

        async def _scan_tile(tile: tuple[int, int, int, int]) -> list[dict[str, Any]]:
            tx0, ty0, tx1, ty1 = tile
            tw, th = tx1 - tx0, ty1 - ty0
            crop_im = im.crop((tx0, ty0, tx1, ty1))
            buf = io.BytesIO()
            crop_im.save(buf, format="PNG")
            prompt, images = build_text_scan_request(buf.getvalue(), tw, th)
            resp = await call_vision_llm_detailed(
                profile=profile,
                system_prompt="你是精准的游戏 UI 像素贴图文字定位助手。只输出符合要求的 JSON 数组，不要输出多余说明。",
                user_text=prompt,
                images=images,
            )
            tile_arr = arr[ty0:ty1, tx0:tx1]
            tile_boxes = parse_llm_text_boxes(resp.text, tw, th, arr=tile_arr)
            return [
                {
                    "x": tx0 + b["x"],
                    "y": ty0 + b["y"],
                    "w": b["w"],
                    "h": b["h"],
                    "text": b.get("text", ""),
                    "zh": b.get("zh", ""),
                    "source": "ai+pixel",
                }
                for b in tile_boxes
            ]

        try:
            tile_results = await asyncio.gather(*(_scan_tile(t) for t in tiles))
            raw_boxes = [b for sub in tile_results for b in sub]
            refined = snap_ai_boxes_to_local_text(arr, raw_boxes)
            return {
                "boxes": refined,
                "engine": "ai+pixel",
                "image_width": img_w,
                "image_height": img_h,
                "note": f"AI 高清分块识别（{len(tiles)} 块）+ 像素贴边完成，共找到 {len(refined)} 处文本区域",
            }
        except Exception as exc:
            if opts.mode == "ai":
                raise HTTPException(status_code=502, detail=f"AI 文本扫描失败: {exc}")

    return {
        "boxes": [],
        "engine": ocr_engine,
        "image_width": img_w,
        "image_height": img_h,
        "note": "未检测到可见文本区域",
    }


