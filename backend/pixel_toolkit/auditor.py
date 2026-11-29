"""Automated UV boundary & diff auditor (incorporating uv_auto_auditor.py)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image


def audit_slice_boundaries(
    orig_path: str | Path,
    out_path: str | Path,
    slice_h: int = 64,
    col_ranges: tuple[tuple[int, int], ...] = ((0, 224), (256, 480)),
) -> list[str]:
    """Detect UV slice boundary bleeds on y = slice_h * k rows."""
    orig = np.array(Image.open(orig_path).convert("RGBA"))
    out = np.array(Image.open(out_path).convert("RGBA"))
    if orig.shape != out.shape:
        return [f"尺寸不一致：原图 {orig.shape[1]}×{orig.shape[0]} vs 输出 {out.shape[1]}×{out.shape[0]}"]
    issues: list[str] = []
    w = orig.shape[1]
    for col_idx, (x0, x1) in enumerate(col_ranges):
        if x0 >= w:
            continue
        cx1 = min(w, x1)
        for y in range(0, orig.shape[0], slice_h):
            orig_has = bool(orig[y, x0:cx1, 3].max() > 0)
            out_has = bool(out[y, x0:cx1, 3].max() > 0)
            if not orig_has and out_has:
                issues.append(f"列 {col_idx} y={y}: UV 边界溢出（原图为空，输出非空）")
    return issues


def audit_custom_uv_slices(
    orig_path: str | Path,
    out_path: str | Path,
    slices: list[dict[str, Any]],
) -> list[str]:
    """Check whether output pixels bleed onto originally empty border edges of parsed UV slices."""
    orig = np.array(Image.open(orig_path).convert("RGBA"))
    out = np.array(Image.open(out_path).convert("RGBA"))
    if orig.shape != out.shape:
        return [f"尺寸不一致：原图 {orig.shape[1]}×{orig.shape[0]} vs 输出 {out.shape[1]}×{out.shape[0]}"]

    h, w = orig.shape[:2]
    issues: list[str] = []
    for s in slices:
        x, y, sw, sh = int(s.get("x", 0)), int(s.get("y", 0)), int(s.get("w", 0)), int(s.get("h", 0))
        if sw <= 2 or sh <= 2 or x < 0 or y < 0 or x + sw > w or y + sh > h:
            continue
        # Check bottom and right boundary edges for unexpected bleed
        by = y + sh - 1
        rx = x + sw - 1
        label = s.get("control_name") or f"({x},{y},{sw}x{sh})"
        if orig[by, x : x + sw, 3].max() == 0 and out[by, x : x + sw, 3].max() > 0:
            issues.append(f"UV 切片 {label} 下边界 y={by} 疑似溢出")
        if orig[y : y + sh, rx, 3].max() == 0 and out[y : y + sh, rx, 3].max() > 0:
            issues.append(f"UV 切片 {label} 右边界 x={rx} 疑似溢出")
    return issues[:30]


def detect_text_blocks(
    orig_path: str | Path, x0: int = 0, x1: int = 224, min_gap: int = 5
) -> list[tuple[int, int]]:
    """Return list of (y_start, y_end) contiguous text blocks separated by >= min_gap blank rows."""
    orig = np.array(Image.open(orig_path).convert("RGBA"))
    rows = np.where(orig[:, x0:x1, 3].max(axis=1) > 0)[0]
    if not len(rows):
        return []
    blocks: list[tuple[int, int]] = []
    s = int(rows[0])
    p = int(rows[0])
    for r in rows[1:]:
        r = int(r)
        if r - p >= min_gap:
            blocks.append((s, p))
            s = r
        p = r
    blocks.append((s, p))
    return blocks


def make_diff_image(orig_path: str | Path, out_path: str | Path, diff_out_path: str | Path) -> dict[str, Any]:
    """Generate a visual pixel-diff overlay PNG highlighting changed pixels in magenta."""
    orig = np.array(Image.open(orig_path).convert("RGBA"), dtype=np.int16)
    out = np.array(Image.open(out_path).convert("RGBA"), dtype=np.int16)

    if orig.shape != out.shape:
        # Resize canvas to max dimensions for diff visualization
        mh = max(orig.shape[0], out.shape[0])
        mw = max(orig.shape[1], out.shape[1])
        diff_vis = np.zeros((mh, mw, 4), dtype=np.uint8)
        diff_vis[:, :, 0] = 255
        diff_vis[:, :, 3] = 180
        Image.fromarray(diff_vis, "RGBA").save(diff_out_path, format="PNG")
        return {"changed_pixels": int(mh * mw), "total_pixels": int(mh * mw), "changed_ratio": 1.0}

    delta = np.abs(orig - out).max(axis=2)
    changed = delta > 0
    changed_count = int(changed.sum())
    total = int(orig.shape[0] * orig.shape[1])

    # Build semi-transparent diff overlay: unchanged pixels dimmed, changed pixels bright magenta
    vis = np.zeros((orig.shape[0], orig.shape[1], 4), dtype=np.uint8)
    vis[changed] = (255, 48, 168, 220)
    Image.fromarray(vis, "RGBA").save(diff_out_path, format="PNG")
    return {
        "changed_pixels": changed_count,
        "total_pixels": total,
        "changed_ratio": round(changed_count / max(1, total), 4),
    }
