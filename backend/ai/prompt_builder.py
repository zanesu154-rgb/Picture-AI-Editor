"""Prompt builder & annotation crop packager for code-driven localization."""
from __future__ import annotations

import io
import json
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw

from backend.ai.llm_client import ImageInput

TOOLKIT_API_DOC = """
## Built-in Python Environment & `pixel_toolkit` API

Your script will be executed locally with Python 3 + Pillow + NumPy.
Environment variables provided automatically at runtime:
- `os.environ["INPUT_PNG"]`: absolute path to the original PNG texture
- `os.environ["OUTPUT_PNG"]`: absolute path where your script MUST save the localized PNG
- `os.environ["PAE_FONTS_DIR"]`: directory containing installed pixel fonts

You can directly `from pixel_toolkit import ...`:
- `load_image(path)` -> `(PIL.Image RGBA, np.ndarray uint8 HxWx4)`
- `save_image(img_or_arr, path)` -> saves PNG
- `get_font(preset="10px"|"12px"|"8px"|"unifont", size=None)` -> `ImageFont.FreeTypeFont`
- `load_fusion_fonts()` -> dict `{8, 10, 12, 16, 20, 24, 36}` (auto-discovers fonts)
- `draw_bl(img, (x, y), text, font, fill, shadow=None, anchor=None, shadow_offset=(-1, 1))`
- `draw_bl_gradient(img, (x, y), text, font, top_rgb, bot_rgb, shadow=None, anchor=None, shadow_offset=(-1, 1))`
- `draw_wrapped(img, (x, y), text, font, max_w, fill=C_ORANGE, shadow=None, lh=11, shadow_offset=(-1, 1))` -> final_y
- `text_width(text, font)` -> float
- `wrap_lines(text, font, max_w)` -> list[str] (punctuation-safe)
- `find_actual_y0(orig_arr, x0, x1, y_min, y_max)` -> int | None
- `restore_stat_row(out_arr, orig_arr, hy, x_keep, x_end)`
- `protect_columns(out_arr, orig_arr, col_ranges=((224,256),(480,512)), y_range=None)`
- `sample_text_style(orig_arr, (x0,y0,x1,y1))` -> `{"tight_box": (tx0,ty0,tx1,ty1), "fg_rgba": (r,g,b,a), "bg_rgba": (r,g,b,a), "bg_mode": "transparent"|"inpaint", "text_pixel_count": int}` (auto-snaps to exact English text bbox & samples exact text color!)
- `restore_background(out_arr, orig_arr, (x0,y0,x1,y1), sample_box=None, mode="inpaint"|"transparent"|"tile"|"median")` (use `mode="inpaint"` for parchment/textured/solid backgrounds — seamlessly fills from immediate 2px border ring without risking copying icons!)
- `clean_edge_shadow_pixels(arr, col_x=255, shadow_rgb=(60,30,47))`
- Solid colors (`C_` prefix): `C_WHITE`, `C_BLACK`, `C_SHADOW`, `C_ORANGE`, `C_BRIGHT`, `C_BLUE`, `C_GREEN`
- Gradient pairs (NO `C_` prefix — `CREAM_GRAD`, `ORANGE_GRAD`; `C_CREAM_GRAD` / `C_ORANGE_GRAD` aliases are also exported for safety)

### Recommended Script Skeleton (fill in `ITEMS` directly — avoids syntax/API mistakes!)
```python
import os
from PIL import Image
from pixel_toolkit import (
    load_image, save_image, load_fusion_fonts,
    sample_text_style, restore_background,
    draw_bl, draw_wrapped,
)

orig_img, orig_arr = load_image(os.environ["INPUT_PNG"])
out_arr = orig_arr.copy()
fonts = load_fusion_fonts()  # keys: 8, 10, 12, 16, 20, 24, 36

# Each entry: (x0, y0, x1, y1, zh_text, font_size, wrap_bool)
ITEMS = [
    # (12, 20, 80, 32, "合成", 10, False),
]

planned = []
for x0, y0, x1, y1, zh, size, wrap in ITEMS:
    st = sample_text_style(orig_arr, (x0, y0, x1, y1))
    tx0, ty0, tx1, ty1 = st["tight_box"]
    restore_background(out_arr, orig_arr, (tx0, ty0, tx1, ty1), mode=st["bg_mode"])
    planned.append((tx0, ty0, tx1, ty1, zh, size, wrap, st["fg_rgba"]))

out_img = Image.fromarray(out_arr, mode="RGBA")
for tx0, ty0, tx1, ty1, zh, size, wrap, fg_rgba in planned:
    font = fonts[size]
    if wrap:
        draw_wrapped(out_img, (tx0, ty0), zh, font, max_w=max(12, tx1 - tx0), fill=fg_rgba, shadow=None, lh=size + 1)
    else:
        draw_bl(out_img, (tx0, ty0), zh, font, fill=fg_rgba, shadow=None)

save_image(out_img, os.environ["OUTPUT_PNG"])
```

STRICT OUTPUT REQUIREMENT:
1. Output ONE complete, self-contained, immediately runnable Python script inside a ```python ... ``` fenced block.
2. Read from `os.environ["INPUT_PNG"]` and ALWAYS write the final RGBA PNG with IDENTICAL dimensions to `os.environ["OUTPUT_PNG"]`.
3. Never use anti-aliased rendering (`fontmode = "1"` is enforced by `pixel_toolkit`).
4. Preserve all non-text sprites, icons, frames, and borders verbatim from `orig_arr`.
5. NEVER wrap text rendering in a silent `try/except` that falls back to saving the unmodified original image — let exceptions surface clearly, and ensure every English text region is visibly replaced with Chinese pixels.
6. Strictly match the original English text style: inspect the original pixels first — if the original text has NO shadow, keep `shadow=None` and NEVER invent drop shadows; only pass `shadow=(r,g,b)` and matching `shadow_offset` when the original text visibly has a shadow. Always match the original foreground colors from `orig_arr`.
7. Preserve the original text alpha: if text pixels are semi-transparent, render with the same RGBA alpha (`fill=(r,g,b,a)`); never brighten or force alpha to 255.
""".strip()


def build_system_prompt(skill_contents: list[tuple[str, str]]) -> str:
    parts = [
        "你是专业的 Minecraft Bedrock Edition (MCBE) 图鉴与 UI 贴图像素级汉化工程师。",
        "你的任务是编写精确的 Python (Pillow + NumPy) 渲染脚本，将输入贴图中的英文像素文字替换为清晰、无抗锯齿的 1-bit 简体中文，同时 100% 保护原图中的图标、边框、底纹与 UV 边界。",
        TOOLKIT_API_DOC,
    ]
    for name, content in skill_contents:
        parts.append(f"\n\n=== Active SKILL: {name} ===\n{content.strip()}")
    return "\n\n".join(parts)


def _line_runs(profile: "np.ndarray", min_pixels: int) -> list[tuple[int, int]]:
    runs: list[tuple[int, int]] = []
    start = None
    for i, v in enumerate(profile):
        if v >= min_pixels and start is None:
            start = i
        elif v < min_pixels and start is not None:
            runs.append((start, i))
            start = None
    if start is not None:
        runs.append((start, len(profile)))
    return runs


def detect_texture_traits(png_path: Path, uv_slices: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Cheap heuristics used to tell the model which specialized SKILLs apply.

    Returns a dict with boolean flags ``low_alpha_text``, ``dense_small_text``,
    ``uv_sliced``, ``nineslice`` and supporting numbers. Never raises.
    """
    traits: dict[str, Any] = {
        "low_alpha_text": False,
        "dense_small_text": False,
        "uv_sliced": bool(uv_slices),
        "nineslice": False,
    }
    if uv_slices and any(s.get("nineslice_size") is not None for s in uv_slices if isinstance(s, dict)):
        traits["nineslice"] = True
    try:
        sidecar = png_path.with_suffix(".json")
        if sidecar.exists():
            raw = sidecar.read_text(encoding="utf-8", errors="replace")
            if "nineslice_size" in raw:
                traits["nineslice"] = True
                try:
                    traits["nineslice_size"] = json.loads(raw).get("nineslice_size")
                except Exception:
                    pass
    except Exception:
        pass

    try:
        import numpy as np

        with Image.open(png_path) as im:
            arr = np.asarray(im.convert("RGBA"), dtype=np.uint8)

        alpha = arr[..., 3]
        visible = alpha > 0
        n_vis = int(visible.sum())
        if n_vis == 0:
            return traits

        # --- low alpha: a meaningful share of visible pixels sits clearly below opaque
        vis_alpha = alpha[visible]
        semi = (vis_alpha >= 16) & (vis_alpha <= 200)
        semi_ratio = float(semi.mean())
        traits["semi_alpha_ratio"] = round(semi_ratio, 3)
        if semi.sum() >= 30:
            vals, counts = np.unique(vis_alpha[semi], return_counts=True)
            top = vals[np.argsort(counts)[::-1][:3]].tolist()
            traits["dominant_semi_alphas"] = [int(v) for v in top]
        if semi_ratio >= 0.25 and semi.sum() >= 30:
            traits["low_alpha_text"] = True

        # --- foreground mask: on mostly-transparent sheets use alpha; otherwise use
        # distance from the dominant background color.
        if n_vis / alpha.size < 0.6:
            fg = visible
        else:
            rgb = arr[..., :3].astype(np.int16)
            q = (rgb // 16).reshape(-1, 3)
            keys = q[:, 0] * 256 + q[:, 1] * 16 + q[:, 2]
            mode_key = int(np.bincount(keys).argmax())
            bg = np.array([mode_key // 256, (mode_key // 16) % 16, mode_key % 16]) * 16 + 8
            fg = (np.abs(rgb - bg).sum(axis=2) > 90) & visible

        # --- dense small text: many short, tightly pitched horizontal runs
        h, w = fg.shape
        row_profile = fg.sum(axis=1)
        runs = [r for r in _line_runs(row_profile, max(2, w // 64)) if 3 <= r[1] - r[0] <= 14]
        if len(runs) >= 4:
            heights = sorted(r[1] - r[0] for r in runs)
            pitches = sorted(runs[i + 1][0] - runs[i][0] for i in range(len(runs) - 1))
            med_h = heights[len(heights) // 2]
            med_p = pitches[len(pitches) // 2]
            traits["median_line_height"] = int(med_h)
            traits["median_line_pitch"] = int(med_p)
            traits["line_count_estimate"] = len(runs)
            if med_h <= 7 and med_p <= 10 and len(runs) >= 6:
                traits["dense_small_text"] = True
    except Exception:
        return traits
    return traits


def format_texture_traits(traits: dict[str, Any]) -> str:
    lines: list[str] = []
    if traits.get("dense_small_text"):
        lines.append(
            f"- `dense_small_text`：文字密集且字号小（行高≈{traits.get('median_line_height')}px，"
            f"行距≈{traits.get('median_line_pitch')}px，约 {traits.get('line_count_estimate')} 行）→ 启用 mcbe-dense-small-text"
        )
    if traits.get("low_alpha_text"):
        lines.append(
            f"- `low_alpha_text`：{traits.get('semi_alpha_ratio', 0) * 100:.0f}% 可见像素为半透明，"
            f"主要 alpha 值 {traits.get('dominant_semi_alphas', [])} → 若这些半透明像素是文字（而非半透明底板），启用 mcbe-low-alpha-text（保持原 alpha，禁止提亮）"
        )
    if traits.get("nineslice"):
        ns = traits.get("nineslice_size")
        lines.append(f"- `nineslice`：存在九宫格拉伸配置{f'（nineslice_size={ns}）' if ns is not None else ''} → 启用 mcbe-sliced-ui-regions B 节")
    if traits.get("uv_sliced"):
        lines.append("- `uv_sliced`：JSON UI 按 UV 切片裁剪显示 → 启用 mcbe-sliced-ui-regions A 节")
    if not lines:
        return "- 未检测到特殊特征：仅按核心 SKILL 处理，特化 SKILL 请忽略（除非你从图像中明确看出符合其 Activation Check）。"
    return "\n".join(lines)


def _make_coord_grid_overlay(orig_png_path: Path) -> tuple[bytes, int] | None:
    """Render a zero-margin pixel-coordinate grid directly over the texture (exact same aspect/origin).

    Zero margin eliminates the ~26-34px vertical offset bias where Vision LLMs accidentally
    include an outer ruler margin in their predicted pixel coordinates.
    """
    try:
        from PIL import ImageFont
        from backend.pixel_toolkit.engine import get_font

        with Image.open(orig_png_path) as im:
            base = im.convert("RGBA")
        w, h = base.size
        step = 16 if max(w, h) <= 128 else 32 if max(w, h) <= 512 else 64
        scale = 2 if max(w, h) <= 256 else 1
        sw, sh = w * scale, h * scale

        try:
            label_font = get_font("10px", 10)
        except Exception:
            label_font = ImageFont.load_default()

        canvas = base.resize((sw, sh), Image.Resampling.NEAREST) if scale > 1 else base.copy()
        overlay = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)

        def _pill_label(lx: int, ly: int, text: str, col: tuple[int, int, int, int]) -> None:
            tw = max(12, len(text) * 6 + 4)
            th = 11
            bx0 = max(0, min(sw - tw, lx))
            by0 = max(0, min(sh - th, ly))
            od.rectangle([bx0, by0, bx0 + tw, by0 + th], fill=(12, 15, 24, 195))
            od.text((bx0 + 2, by0), text, font=label_font, fill=col)

        for x in range(0, w, step):
            px = x * scale
            is_major = (x % (step * 2) == 0)
            line_col = (255, 196, 64, 145) if is_major else (56, 210, 255, 90)
            od.line([(px, 0), (px, sh)], fill=line_col, width=1)
            if x > 0:
                _pill_label(px + 2, 2, str(x), (255, 230, 140, 255) if is_major else (165, 230, 255, 245))

        for y in range(0, h, step):
            py = y * scale
            is_major = (y % (step * 2) == 0)
            line_col = (255, 196, 64, 145) if is_major else (56, 210, 255, 90)
            od.line([(0, py), (sw, py)], fill=line_col, width=1)
            if y > 0:
                # Center label vertically ON the y-line so it's unmistakable which line has coordinate y
                _pill_label(2, py - 5, str(y), (255, 230, 140, 255) if is_major else (165, 230, 255, 245))

        canvas.alpha_composite(overlay)
        buf = io.BytesIO()
        canvas.save(buf, format="PNG")
        return buf.getvalue(), step
    except Exception:
        return None


def build_initial_localization_request(
    orig_png_path: Path,
    pack_rel_path: str,
    width: int,
    height: int,
    uv_slices: list[dict[str, Any]],
    lang_glossary: list[dict[str, str]],
    available_fonts: list[str],
    user_instruction: str = "",
    annotations: list[dict[str, Any]] | None = None,
) -> tuple[str, list[ImageInput]]:
    glossary_text = (
        "\n".join(
            f"- {e['en']} => {e['zh']} ({e['key']})" if e.get("en") else f"- {e['key']}: {e['zh']}"
            for e in lang_glossary[:120]
        )
        if lang_glossary
        else "（无附加 .lang 词条）"
    )
    uv_text = json.dumps(uv_slices[:80], ensure_ascii=False, indent=2) if uv_slices else "（未提供 UV 切片，请根据图像布局自动对齐）"
    traits_text = format_texture_traits(detect_texture_traits(orig_png_path, uv_slices))
    grid_res = _make_coord_grid_overlay(orig_png_path)
    grid_note = (
        f"\n- 坐标网格图：附图 2 在原图上以**零边距**直接叠加了 `step={grid_res[1]}px` 的像素坐标线（与原图尺寸/原点 100% 一致，数字标签居中压在对应坐标线上）。请先用 `sample_text_style(orig_arr, box)` 自动收紧到真实英文像素框并精确采样文字原色，再用 `restore_background(out_arr, orig_arr, tight_box, mode='inpaint')` 无缝擦除，严禁盲猜 `sample_box` 导致把图标贴到文字上！"
        if grid_res
        else ""
    )

    ann_list = annotations or []
    ann_section = ""
    if ann_list:
        ann_lines = []
        for idx, a in enumerate(ann_list, 1):
            x0, y0 = int(a.get("x", 0)), int(a.get("y", 0))
            w0, h0 = max(1, int(a.get("w", 1))), max(1, int(a.get("h", 1)))
            x1, y1 = x0 + w0, y0 + h0
            ann_lines.append(
                f"{idx}. 精确像素框 `({x0}, {y0}, {x1}, {y1})`（即 x={x0}, y={y0}, w={w0}, h={h0}）：**{a.get('comment', '')}**"
            )
        ann_section = (
            "\n### 用户在画布上精确框选的批注区域（最高优先级！）\n"
            "请**严格直接使用**以下精确像素坐标 `(x0, y0, x1, y1)` 进行擦除/汉化，切勿自行偏移或盲猜其他坐标：\n"
            + "\n".join(ann_lines)
            + "\n"
        )

    user_text = f"""请为以下 MCBE 贴图编写完整的 1-bit 像素汉化 Python 脚本：

- 贴图路径：`{pack_rel_path}`
- 图像尺寸：`{width} × {height}` px (RGBA)
- 本地可用字体：{', '.join(available_fonts) if available_fonts else '未检测到字体'}{grid_note}
{ann_section}
### 检测到的贴图特征（自动启发式，请结合图像核实）
{traits_text}

### UV 切片边界约束（严禁文字跨界溢出）
```json
{uv_text}
```

### 模组标准词表（来自 texts/zh_CN.lang，请优先采用一致译名）
{glossary_text}

### 用户额外指令
{user_instruction.strip() or '请完整汉化图中所有英文文本，严格遵循 SKILL 规范并保护所有图标与底纹。'}
"""
    images = [ImageInput(label=f"Original Texture ({width}x{height})", png_bytes=orig_png_path.read_bytes())]
    if grid_res:
        images.append(
            ImageInput(
                label=f"Coordinate Reference Grid (step={grid_res[1]}px, zero-margin exact pixel coords)",
                png_bytes=grid_res[0],
            )
        )
    if ann_list:
        with Image.open(orig_png_path) as orig_img:
            for idx, a in enumerate(ann_list[:8], 1):
                images.append(
                    ImageInput(
                        label=f"Annotation #{idx} Zoom-In Crop (red box = exact target ({a.get('x')},{a.get('y')}) {a.get('w')}x{a.get('h')}): {a.get('comment', '')}",
                        png_bytes=_crop_with_context(orig_img, a),
                    )
                )
    return user_text, images


def _crop_with_context(img: Image.Image, box: dict[str, Any], pad: int = 16) -> bytes:
    w, h = img.size
    x = int(box.get("x", 0))
    y = int(box.get("y", 0))
    bw = max(8, int(box.get("w", 24)))
    bh = max(8, int(box.get("h", 24)))
    x0 = max(0, x - pad)
    y0 = max(0, y - pad)
    x1 = min(w, x + bw + pad)
    y1 = min(h, y + bh + pad)
    crop = img.crop((x0, y0, x1, y1)).convert("RGBA")

    # Draw a subtle red guide box showing the exact annotated region inside the padded crop
    draw = ImageDraw.Draw(crop)
    rx0, ry0 = x - x0, y - y0
    rx1, ry1 = min(crop.width - 1, rx0 + bw), min(crop.height - 1, ry0 + bh)
    draw.rectangle([rx0, ry0, rx1, ry1], outline=(255, 64, 64, 220), width=1)

    # Upscale tiny crops with NEAREST so vision models see every pixel clearly
    scale = 1
    if max(crop.width, crop.height) < 220:
        scale = max(2, min(4, 260 // max(1, max(crop.width, crop.height))))
        crop = crop.resize((crop.width * scale, crop.height * scale), Image.Resampling.NEAREST)

    buf = io.BytesIO()
    crop.save(buf, format="PNG")
    return buf.getvalue()


def build_refinement_request(
    orig_png_path: Path,
    curr_png_path: Path,
    current_script: str,
    annotations: list[dict[str, Any]],
    extra_instruction: str = "",
) -> tuple[str, list[ImageInput]]:
    """Build targeted local refinement prompt with exact (x,y,w,h) coords and paired crops."""
    orig_img = Image.open(orig_png_path).convert("RGBA")
    curr_img = Image.open(curr_png_path).convert("RGBA")

    images: list[ImageInput] = []
    ann_lines: list[str] = []
    for idx, ann in enumerate(annotations, start=1):
        x, y = int(ann.get("x", 0)), int(ann.get("y", 0))
        w, h = int(ann.get("w", 16)), int(ann.get("h", 16))
        comment = str(ann.get("comment", "")).strip()
        ann_lines.append(f"{idx}. 区域 `(x={x}, y={y}, w={w}, h={h})`：{comment}")
        images.append(
            ImageInput(
                label=f"Annotation #{idx} ORIGINAL crop around ({x},{y},{w}x{h})",
                png_bytes=_crop_with_context(orig_img, ann),
            )
        )
        images.append(
            ImageInput(
                label=f"Annotation #{idx} CURRENT localized crop around ({x},{y},{w}x{h})",
                png_bytes=_crop_with_context(curr_img, ann),
            )
        )

    user_text = f"""请根据以下可视化批注，对当前 Python 渲染脚本做**局部精准修正**（未提及的区域请保持原样不变）：

### 批注列表（红框标示精确坐标区域）
{chr(10).join(ann_lines) if ann_lines else '（无区域批注，仅按下方说明修改）'}

### 额外修改意见
{extra_instruction.strip() or '无'}

### 当前 Python 渲染脚本
```python
{current_script}
```

请输出修改后的**完整可运行 Python 脚本**（放入 ```python ... ``` 代码块）。
"""
    return user_text, images


def _diagnose_script_error(current_script: str, stderr_log: str) -> list[str]:
    """Generate pinpoint 'what went wrong -> exact correct usage' hints for LLM auto-retry."""
    import re as _re

    err = stderr_log or ""
    code = current_script or ""
    hints: list[str] = []

    if "C_CREAM_GRAD" in err or "C_ORANGE_GRAD" in err or ("GRAD" in err and ("ImportError" in err or "NameError" in err)):
        hints.append(
            "渐变色常量名**没有 `C_` 前缀**：正确写法是 `CREAM_GRAD`、`ORANGE_GRAD`（纯色常量才有 `C_` 前缀：`C_WHITE, C_BLACK, C_SHADOW, C_ORANGE, C_BRIGHT, C_BLUE, C_GREEN`）。"
        )
    elif "ImportError" in err or "cannot import name" in err:
        hints.append(
            "`from pixel_toolkit import ...` 导入了不存在的名称。可用导出仅为：`load_image, save_image, get_font, load_fusion_fonts, sample_text_style, restore_background, draw_bl, draw_bl_gradient, draw_wrapped, text_width, wrap_lines, find_actual_y0, restore_stat_row, protect_columns, clean_edge_shadow_pixels, C_WHITE, C_BLACK, C_SHADOW, C_ORANGE, C_BRIGHT, C_BLUE, C_GREEN, CREAM_GRAD, ORANGE_GRAD`。"
        )

    if "multiple values for" in err or "keyword argument repeated" in err:
        hints.append(
            "同一参数不能既按位置传又按关键字传。请严格对照签名：\n"
            "  - `draw_bl(img, (x, y), text, font, fill, shadow=None, anchor=None, shadow_offset=(-1, 1))`\n"
            "  - `draw_bl_gradient(img, (x, y), text, font, top_rgb, bot_rgb, shadow=None, anchor=None, shadow_offset=(-1, 1))`\n"
            "  - `draw_wrapped(img, (x, y), text, font, max_w, fill=C_ORANGE, shadow=None, lh=11, shadow_offset=(-1, 1))`\n"
            "  - `restore_background(out_arr, orig_arr, (x0, y0, x1, y1), sample_box=None, mode='inpaint')`"
        )

    if "unexpected keyword argument" in err:
        hints.append(
            "传入了函数不支持的关键字参数。注意：`draw_bl` 颜色参数叫 `fill`（不是 `color`），换行行高叫 `lh`（不是 `line_height`），擦除背景用 `restore_background(out_arr, orig_arr, (x0,y0,x1,y1), mode='inpaint')`。"
        )

    if "0 像素改动" in err or "完全相同" in err:
        if _re.search(r"^\s*except\b", code, _re.MULTILINE):
            hints.append(
                "**检测到脚本中有 `try/except`，疑似吞掉了渲染异常后直接保存了原图！** 请立即删除所有 `try/except`，并检查其中的坐标/字体/API 调用。"
            )
        else:
            hints.append(
                "脚本未修改任何像素：请确认你是先把修改后的 `out_arr` 用 `out_img = Image.fromarray(out_arr, mode='RGBA')` 转成新图、在 `out_img` 上绘制中文，最后 `save_image(out_img, os.environ['OUTPUT_PNG'])`（切勿保存成 `orig_img`）。"
            )

    if "KeyError" in err and "fonts" in code:
        hints.append(
            "`load_fusion_fonts()` 返回的字号键仅有 `{8, 10, 12, 16, 20, 24, 36}`；如需其他字号请用 `get_font('10px', size=目标字号)`。"
        )

    if "SyntaxError" in err or "IndentationError" in err:
        hints.append(
            "存在语法/缩进错误：请仔细检查报错行号的括号配对、引号闭合与冒号，只修正出错位置，不要顺手改坏其他正确行。"
        )

    return hints


def build_error_fix_request(current_script: str, stderr_log: str) -> tuple[str, list[ImageInput]]:
    hints = _diagnose_script_error(current_script, stderr_log)
    hint_section = ""
    if hints:
        hint_section = (
            "\n### 错因诊断与正确写法（请严格按以下提示定点修改）\n"
            + "\n".join(f"- {h}" for h in hints)
            + "\n"
        )
    user_text = f"""你刚才生成的 Python 渲染脚本在本地执行时发生错误，请定点修复并返回完整可运行的 ```python ... ``` 脚本（禁止用 `try/except` 掩盖错误）。
{hint_section}
### 执行报错信息
```text
{stderr_log[:3000]}
```

### 原脚本
```python
{current_script}
```
"""
    return user_text, []


def build_vision_triage_request(
    items: list[dict[str, Any]],
    root_dir: Path,
) -> tuple[str, list[ImageInput]]:
    """Stitch up to 16 candidate textures into a numbered contact sheet for fast Vision LLM triage."""
    cell_w, cell_h = 220, 220
    cols = 4
    rows = (len(items) + cols - 1) // cols
    sheet = Image.new("RGBA", (cols * cell_w, rows * cell_h), (24, 24, 30, 255))
    draw = ImageDraw.Draw(sheet)

    desc_lines: list[str] = []
    for idx, item in enumerate(items):
        r, c = divmod(idx, cols)
        ox, oy = c * cell_w, r * cell_h
        png_path = root_dir / item["rel_path"]
        try:
            with Image.open(png_path) as im:
                thumb = im.convert("RGBA")
                thumb.thumbnail((cell_w - 16, cell_h - 32), Image.Resampling.NEAREST)
                sheet.paste(thumb, (ox + 8, oy + 24), thumb)
        except Exception:
            pass
        draw.rectangle([ox + 1, oy + 1, ox + cell_w - 2, oy + cell_h - 2], outline=(90, 95, 110, 255))
        draw.text((ox + 6, oy + 5), f"#{idx + 1} ({item['width']}x{item['height']})", fill=(255, 235, 159, 255))
        desc_lines.append(
            f"#{idx + 1}: id={item['id']}, path={item['pack_rel_path']}, size={item['width']}x{item['height']}, source={item['source_kind']}"
        )

    buf = io.BytesIO()
    sheet.save(buf, format="PNG")
    prompt = f"""你是 MCBE 资源包贴图筛选专家。请观察附图中的编号缩略图，判断每张图是否包含需要汉化的英文文本（例如图鉴书页、UI 标题、说明面板、按钮英文标签），还是无需汉化的纯图标/边框/自定义表单图标/生物贴图。

待判断列表：
{chr(10).join(desc_lines)}

请严格返回 JSON 数组（不要输出其他解释），格式如下：
```json
[
  {{"id": "贴图id", "triage_level": "must_localize | review_needed | skip_suggested", "reason": "简短中文原因"}}
]
```"""
    return prompt, [ImageInput(label="Texture Triage Contact Sheet", png_bytes=buf.getvalue())]


def build_text_scan_request(
    png_source: Path | bytes,
    img_w: int,
    img_h: int,
) -> tuple[str, list[ImageInput]]:
    """Build a Vision LLM request using standard 0..1000 normalized box_2d [ymin, xmin, ymax, xmax].

    Using normalized 0..1000 [ymin, xmin, ymax, xmax] matches Gemini's native grounding coordinate
    space and avoids aspect-ratio coordinate skew (e.g. 2x Y offset on 1024x512 textures).
    """
    png_bytes = png_source if isinstance(png_source, (bytes, bytearray)) else png_source.read_bytes()
    images: list[ImageInput] = [
        ImageInput(label="Target Texture", png_bytes=bytes(png_bytes)),
    ]

    prompt = f"""你是游戏 UI 贴图文字定位专家。请扫描这张 {img_w}x{img_h} 像素的游戏贴图，找出图中**所有可见的文字区域**（标题、按钮标签、药水/物品名称、说明文字、数值标签等）。

要求：
1. 只框选真正的文字区域，不要框选纯图标、边框、按钮底图或插画。
2. 每个独立的标题、按钮或标签分别给一个紧贴文字的框，不要把相距较远的多处文字合并成一个大框。
3. 坐标必须使用标准的 0~1000 归一化格式 `"box_2d": [ymin, xmin, ymax, xmax]`（注意顺序是 `[上, 左, 下, 右]`；`0` 表示整张图的最顶/最左边缘，`1000` 表示整张图的最底/最右边缘，包含透明区域在内的整张 {img_w}x{img_h} 画布）。
4. `text` 填写识别到的原文，`zh` 填写简洁自然的中文翻译建议（如果原文已是中文可留空）。
5. 如果图中没有任何文字，返回空数组 `[]`。

请严格只输出 JSON 数组（不要输出任何额外解释）：
```json
[
  {{"box_2d": [120, 45, 142, 118], "text": "CRAFTING", "zh": "合成"}}
]
```"""
    return prompt, images

