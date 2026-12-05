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


DEFAULT_SCRIPT_TIMEOUT = max(35, int(os.environ.get("PAE_SCRIPT_TIMEOUT", "90") or "90"))


@dataclass
class ScriptRunResult:
    ok: bool
    stdout: str
    stderr: str
    output_png_path: Path | None
    diff_png_path: Path | None
    diff_stats: dict[str, Any]
    audit_issues: list[str]
    fixed_code: str = ""
    auto_fixes: list[str] | None = None


def _replace_fullwidth_outside_strings(line: str) -> str:
    """Replace full-width Chinese punctuation with ASCII equivalents outside string literals/comments."""
    mapping = {"（": "(", "）": ")", "，": ",", "：": ":", "；": ";", "【": "[", "】": "]"}
    out: list[str] = []
    quote: str | None = None
    escaped = False
    for ch in line:
        if quote:
            out.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch == "#":
            out.append(line[len(out):])
            break
        if ch in ("'", '"'):
            quote = ch
            out.append(ch)
            continue
        out.append(mapping.get(ch, ch))
    return "".join(out)


def _strip_code_part_and_comment(line: str) -> tuple[str, str]:
    """Split a Python line into (code_part, comment_part) respecting string literals."""
    quote: str | None = None
    escaped = False
    for idx, ch in enumerate(line):
        if quote:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
        elif ch == "#":
            return line[:idx], line[idx:]
    return line, ""


def _fix_unmatched_closer_on_line(line: str, err_offset: int | None) -> str | None:
    """Remove a single stray unmatched closing bracket ), ], or } on a line."""
    code_part, comment_part = _strip_code_part_and_comment(line)
    pairs = {"(": ")", "[": "]", "{": "}"}
    closers = {")", "]", "}"}
    stack: list[tuple[str, int]] = []
    unmatched_positions: list[int] = []
    quote: str | None = None
    escaped = False
    for idx, ch in enumerate(code_part):
        if quote:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
            continue
        if ch in pairs:
            stack.append((pairs[ch], idx))
        elif ch in closers:
            if stack and stack[-1][0] == ch:
                stack.pop()
            else:
                unmatched_positions.append(idx)

    if not unmatched_positions:
        return None
    # Pick the unmatched closer closest to SyntaxError.offset (1-indexed)
    target_idx = unmatched_positions[-1]
    if err_offset and err_offset > 0:
        off0 = err_offset - 1
        target_idx = min(unmatched_positions, key=lambda p: abs(p - off0))
    new_code = code_part[:target_idx] + code_part[target_idx + 1 :]
    return new_code + comment_part


def _fix_missing_single_closer_on_line(line: str) -> str | None:
    """Append a single missing closing bracket ), ], or } before comment if line has 1 unclosed opener."""
    code_part, comment_part = _strip_code_part_and_comment(line)
    pairs = {"(": ")", "[": "]", "{": "}"}
    closers = {")", "]", "}"}
    stack: list[str] = []
    quote: str | None = None
    escaped = False
    for ch in code_part:
        if quote:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
            continue
        if ch in pairs:
            stack.append(pairs[ch])
        elif ch in closers and stack and stack[-1] == ch:
            stack.pop()
    if len(stack) == 1:
        rstripped = code_part.rstrip()
        trailing_ws = code_part[len(rstripped):]
        return rstripped + stack[0] + trailing_ws + comment_part
    return None


def preflight_and_autofix_python(script_code: str) -> tuple[str, list[str], str | None]:
    """Run compile() preflight check and deterministically auto-fix common LLM syntax slips.

    Returns (possibly_fixed_code, list_of_applied_fix_notes, syntax_error_text_or_None).
    """
    code = (script_code or "").replace("\r\n", "\n")
    fixes: list[str] = []

    # Pass 0: strip stray markdown fence lines that leaked into the extracted block
    raw_lines = code.split("\n")
    cleaned_lines = [ln for ln in raw_lines if not re.match(r"^\s*```[\w-]*\s*$", ln)]
    if len(cleaned_lines) != len(raw_lines):
        code = "\n".join(cleaned_lines)
        fixes.append("已自动清理残留的 Markdown 代码围栏")

    for _ in range(6):
        try:
            compile(code, "<localization_script>", "exec")
            return code, fixes, None
        except SyntaxError as exc:
            lines = code.split("\n")
            lineno = exc.lineno or 0
            if not (1 <= lineno <= len(lines)):
                err_msg = f"SyntaxError: {exc.msg} (line {lineno})"
                return code, fixes, err_msg

            idx = lineno - 1
            orig_line = lines[idx]
            changed = False

            # 1) Full-width Chinese punctuation outside strings
            fw_fixed = _replace_fullwidth_outside_strings(orig_line)
            if fw_fixed != orig_line:
                lines[idx] = fw_fixed
                code = "\n".join(lines)
                fixes.append(f"第 {lineno} 行全角标点已自动转为半角")
                changed = True

            # 2) Unmatched extra closing bracket ), ], }
            if not changed:
                unm_fixed = _fix_unmatched_closer_on_line(orig_line, exc.offset)
                if unm_fixed is not None and unm_fixed != orig_line:
                    lines[idx] = unm_fixed
                    code = "\n".join(lines)
                    fixes.append(f"第 {lineno} 行多余括号已自动修复")
                    changed = True

            # 3) Missing single closing bracket on offending line or previous line
            if not changed:
                for cand_idx in (idx, idx - 1):
                    if 0 <= cand_idx < len(lines):
                        miss_fixed = _fix_missing_single_closer_on_line(lines[cand_idx])
                        if miss_fixed is not None and miss_fixed != lines[cand_idx]:
                            trial_lines = list(lines)
                            trial_lines[cand_idx] = miss_fixed
                            trial_code = "\n".join(trial_lines)
                            try:
                                compile(trial_code, "<localization_script>", "exec")
                                code = trial_code
                                fixes.append(f"第 {cand_idx + 1} 行缺少闭合括号已自动补全")
                                changed = True
                                break
                            except SyntaxError:
                                pass

            if not changed:
                caret = (" " * max(0, (exc.offset or 1) - 1) + "^") if exc.offset else ""
                err_msg = f"SyntaxError: {exc.msg} (line {lineno})\n  {orig_line}\n  {caret}".rstrip()
                return code, fixes, err_msg

    # Final check after max passes
    try:
        compile(code, "<localization_script>", "exec")
        return code, fixes, None
    except SyntaxError as exc:
        return code, fixes, f"SyntaxError: {exc.msg} (line {exc.lineno})"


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
    timeout: int | None = None,
) -> ScriptRunResult:
    """Preflight-compile, auto-fix simple syntax errors, and execute a localization script in a subprocess."""
    effective_timeout = timeout if timeout is not None else DEFAULT_SCRIPT_TIMEOUT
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
            fixed_code=script_code or "",
            auto_fixes=[],
        )

    fixed_code, auto_fixes, syntax_err = preflight_and_autofix_python(script_code)
    script_path.parent.mkdir(parents=True, exist_ok=True)
    output_png_path.parent.mkdir(parents=True, exist_ok=True)
    script_path.write_text(fixed_code, encoding="utf-8")

    if syntax_err is not None:
        return ScriptRunResult(
            ok=False,
            stdout="",
            stderr=f"Python 语法预检未通过（未启动执行）：\n{syntax_err}",
            output_png_path=None,
            diff_png_path=None,
            diff_stats={},
            audit_issues=[],
            fixed_code=fixed_code,
            auto_fixes=auto_fixes,
        )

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
            timeout=effective_timeout,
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
            stderr=f"脚本执行超时（>{effective_timeout}s）",
            output_png_path=None,
            diff_png_path=None,
            diff_stats={},
            audit_issues=[],
            fixed_code=fixed_code,
            auto_fixes=auto_fixes,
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
            fixed_code=fixed_code,
            auto_fixes=auto_fixes,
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
            fixed_code=fixed_code,
            auto_fixes=auto_fixes,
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
            fixed_code=fixed_code,
            auto_fixes=auto_fixes,
        )

    if int(diff_stats.get("changed_pixels") or 0) == 0:
        has_try_except = bool(re.search(r"^\s*except\b", fixed_code, re.MULTILINE))
        diag = (
            "【审计诊断】检测到脚本中含有 try/except，高度疑似吞掉了渲染异常后直接保存了未修改的原图！"
            "请立即删除所有 try/except 包裹，直接执行擦除与绘制代码，让真实错误暴露并修复。"
            if has_try_except
            else "【审计诊断】脚本正常退出但未改动任何像素：请检查是否误将原图 orig_img/orig_arr 传给了 save_image，"
            "或修改 out_arr 后忘记通过 Image.fromarray(out_arr, 'RGBA') 转成新图再绘制保存。"
        )
        return ScriptRunResult(
            ok=False,
            stdout=proc.stdout,
            stderr=(
                (proc.stderr + "\n" if proc.stderr else "")
                + "脚本正常退出且写入了 OUTPUT_PNG，但输出图像与原图完全相同（0 像素改动）。\n"
                + diag
            ),
            output_png_path=None,
            diff_png_path=None,
            diff_stats=diff_stats,
            audit_issues=[],
            fixed_code=fixed_code,
            auto_fixes=auto_fixes,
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
        fixed_code=fixed_code,
        auto_fixes=auto_fixes,
    )
