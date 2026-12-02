"""Isolated subprocess runner for AI-generated Python localization scripts."""
from __future__ import annotations

import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from backend.config import FONTS_DIR, ROOT_DIR
from backend.pixel_toolkit.auditor import audit_custom_uv_slices, make_diff_image

_CODE_BLOCK_RE = re.compile(r"```(?:python|py)?[ \t]*\r?\n([\s\S]*?)```", re.IGNORECASE)
_UNCLOSED_FENCE_RE = re.compile(r"```(?:python|py)?[ \t]*\r?\n([\s\S]*)$", re.IGNORECASE)


@dataclass
class ScriptRunResult:
    ok: bool
    stdout: str
    stderr: str
    output_png_path: Path | None
    diff_png_path: Path | None
    diff_stats: dict[str, Any]
    audit_issues: list[str]


def extract_python_code(llm_response: str) -> str:
    """Extract the largest python fenced code block from an LLM response (including unclosed fences)."""
    raw = llm_response or ""
    matches = _CODE_BLOCK_RE.findall(raw)
    if matches:
        # Pick the longest block in case there are small snippet examples
        return max(matches, key=len).strip() + "\n"
    unclosed = _UNCLOSED_FENCE_RE.search(raw)
    if unclosed:
        body = re.sub(r"\r?\n?`{1,3}\s*$", "", unclosed.group(1))
        return body.strip() + "\n"
    cleaned = re.sub(r"^\s*```(?:python|py)?\s*\r?\n?", "", raw, flags=re.IGNORECASE)
    cleaned = re.sub(r"\r?\n?\s*```\s*$", "", cleaned)
    return cleaned.strip() + "\n"


def execute_localization_script(
    script_code: str,
    script_path: Path,
    orig_png_path: Path,
    output_png_path: Path,
    diff_png_path: Path,
    uv_slices: list[dict[str, Any]] | None = None,
    timeout: int = 35,
) -> ScriptRunResult:
    """Write and execute a localization Python script in an isolated subprocess."""
    stripped = (script_code or "").strip()
    if not stripped or stripped in ("None", "null"):
        return ScriptRunResult(
            ok=False,
            stdout="",
            stderr="未能从大模型响应中提取到有效的 Python 脚本（脚本为空）。请检查所选视觉模型是否正常返回代码。",
            output_png_path=None,
            diff_png_path=None,
            diff_stats={},
            audit_issues=[],
        )

    script_path.parent.mkdir(parents=True, exist_ok=True)
    output_png_path.parent.mkdir(parents=True, exist_ok=True)
    script_path.write_text(script_code, encoding="utf-8")

    env = os.environ.copy()
    env["INPUT_PNG"] = str(orig_png_path.resolve())
    env["OUTPUT_PNG"] = str(output_png_path.resolve())
    env["PAE_FONTS_DIR"] = str(FONTS_DIR.resolve())
    # Allow both `from pixel_toolkit import ...` and `from backend.pixel_toolkit import ...`
    py_paths = [str((ROOT_DIR / "backend").resolve()), str(ROOT_DIR.resolve())]
    if env.get("PYTHONPATH"):
        py_paths.append(env["PYTHONPATH"])
    env["PYTHONPATH"] = os.pathsep.join(py_paths)
    env["PYTHONIOENCODING"] = "utf-8"

    cmd = (
        [sys.executable, "--exec-script", str(script_path.resolve())]
        if getattr(sys, "frozen", False)
        else [sys.executable, str(script_path.resolve())]
    )

    try:
        proc = subprocess.run(
            cmd,
            cwd=str(script_path.parent.resolve()),
            env=env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=timeout,
        )
    except subprocess.TimeoutExpired as exc:
        stdout_str = (
            exc.stdout.decode("utf-8", errors="replace")
            if isinstance(exc.stdout, bytes)
            else (exc.stdout or "")
        )
        return ScriptRunResult(
            ok=False,
            stdout=stdout_str,
            stderr=f"脚本执行超时（>{timeout}s）",
            output_png_path=None,
            diff_png_path=None,
            diff_stats={},
            audit_issues=[],
        )

    if proc.returncode != 0:
        return ScriptRunResult(
            ok=False,
            stdout=proc.stdout,
            stderr=proc.stderr or f"进程退出码 {proc.returncode}",
            output_png_path=None,
            diff_png_path=None,
            diff_stats={},
            audit_issues=[],
        )

    if not output_png_path.exists():
        return ScriptRunResult(
            ok=False,
            stdout=proc.stdout,
            stderr="脚本正常退出，但未生成 OUTPUT_PNG 文件。请确保脚本保存结果到 os.environ['OUTPUT_PNG']。",
            output_png_path=None,
            diff_png_path=None,
            diff_stats={},
            audit_issues=[],
        )

    try:
        diff_stats = make_diff_image(orig_png_path, output_png_path, diff_png_path)
    except Exception as exc:
        return ScriptRunResult(
            ok=False,
            stdout=proc.stdout,
            stderr=f"生成的 OUTPUT_PNG 无法解析为有效图片 ({type(exc).__name__}): {exc}",
            output_png_path=None,
            diff_png_path=None,
            diff_stats={},
            audit_issues=[],
        )

    if int(diff_stats.get("changed_pixels") or 0) == 0:
        return ScriptRunResult(
            ok=False,
            stdout=proc.stdout,
            stderr=(
                (proc.stderr + "\n" if proc.stderr else "")
                + "脚本正常退出且写入了 OUTPUT_PNG，但输出图像与原图完全相同（0 像素改动）。"
                + "请勿使用 try/except 静默吞掉渲染异常并保存原图，请确保实际擦除英文并绘制了中文像素文字。"
            ),
            output_png_path=None,
            diff_png_path=None,
            diff_stats=diff_stats,
            audit_issues=[],
        )

    try:
        audit_issues = audit_custom_uv_slices(orig_png_path, output_png_path, uv_slices or [])
    except Exception:
        audit_issues = []

    return ScriptRunResult(
        ok=True,
        stdout=proc.stdout,
        stderr=proc.stderr,
        output_png_path=output_png_path,
        diff_png_path=diff_png_path,
        diff_stats=diff_stats,
        audit_issues=audit_issues,
    )
