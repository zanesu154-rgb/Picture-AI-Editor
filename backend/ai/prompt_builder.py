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
- `restore_background(out_arr, orig_arr, (x0,y0,x1,y1), sample_box=None, mode="transparent"|"tile"|"median")`
- `clean_edge_shadow_pixels(arr, col_x=255, shadow_rgb=(60,30,47))`
- Colors: `C_WHITE`, `C_BLACK`, `C_SHADOW`, `C_ORANGE`, `C_BRIGHT`, `C_BLUE`, `C_GREEN`, `CREAM_GRAD`, `ORANGE_GRAD`

STRICT OUTPUT REQUIREMENT:
1. Output ONE complete, self-contained, immediately runnable Python script inside a ```python ... ``` fenced block.
2. Read from `os.environ["INPUT_PNG"]` and ALWAYS write the final RGBA PNG with IDENTICAL dimensions to `os.environ["OUTPUT_PNG"]`.
3. Never use anti-aliased rendering (`fontmode = "1"` is enforced by `pixel_toolkit`).
4. Preserve all non-text sprites, icons, frames, and borders verbatim from `orig_arr`.
5. NEVER wrap text rendering in a silent `try/except` that falls back to saving the unmodified original image — let exceptions surface clearly, and ensure every English text region is visibly replaced with Chinese pixels.
6. Strictly match the original English text style: inspect the original pixels first — if the original text has NO shadow, keep `shadow=None` and NEVER invent drop shadows; only pass `shadow=(r,g,b)` and matching `shadow_offset` when the original text visibly has a shadow. Always match the original foreground colors from `orig_arr`.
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


def build_initial_localization_request(
    orig_png_path: Path,
    pack_rel_path: str,
    width: int,
    height: int,
    uv_slices: list[dict[str, Any]],
    lang_glossary: list[dict[str, str]],
    available_fonts: list[str],
    user_instruction: str = "",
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

    user_text = f"""请为以下 MCBE 贴图编写完整的 1-bit 像素汉化 Python 脚本：

- 贴图路径：`{pack_rel_path}`
- 图像尺寸：`{width} × {height}` px (RGBA)
- 本地可用字体：{', '.join(available_fonts) if available_fonts else '未检测到字体'}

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


def build_error_fix_request(current_script: str, stderr_log: str) -> tuple[str, list[ImageInput]]:
    user_text = f"""你刚才生成的 Python 渲染脚本在本地执行时发生错误，请修复并返回完整可运行的 ```python ... ``` 脚本。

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
