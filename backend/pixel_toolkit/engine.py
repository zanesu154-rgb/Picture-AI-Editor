"""MCBE Guidebook Pixel-Accurate Rendering Engine.

Built upon the battle-tested core_pixel_engine.py:
- Crisp 1-bit pixel font rendering (fontmode="1", zero anti-aliasing)
- Auto-discovery of Fusion Pixel 8px / 10px / 12px and Unifont in data/fonts
- Bottom-left (-1, +1) pixel shadow & 2-tone vertical gradient text
- Punctuation-safe Chinese/mixed line wrapping with lh=11 default
- orig_arr icon column protection, stat row restoration, edge shadow cleanup,
  and blank background/parchment restoration
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Iterable

import numpy as np
from PIL import Image, ImageDraw, ImageFont

C_WHITE = (255, 255, 255, 255)
C_BLACK = (0, 0, 0, 255)
C_SHADOW = (60, 30, 47, 255)
C_ORANGE = (227, 120, 64, 255)
C_BRIGHT = (255, 235, 159, 255)
C_BLUE = (99, 155, 255, 255)
C_GREEN = (93, 168, 58, 255)

CREAM_GRAD = ((255, 250, 207), (255, 235, 159))
ORANGE_GRAD = ((227, 120, 64), (205, 94, 70))

LEADING_PUNCT = set("，。、：；！？）》」】")


def _font_search_dirs() -> list[Path]:
    dirs: list[Path] = []
    env_dir = os.environ.get("PAE_FONTS_DIR")
    if env_dir:
        dirs.append(Path(env_dir))
    root = Path(__file__).resolve().parent.parent.parent
    dirs.append(root / "data" / "fonts")
    dirs.append(root / "builtin_assets" / "fonts")
    dirs.append(Path("/usr/share/fonts/truetype/fusion-pixel"))
    return dirs


def find_font_path(pattern: str) -> str:
    """Find a font file by exact filename or substring match across configured font directories."""
    p = Path(pattern)
    if p.is_file():
        return str(p)
    low = pattern.lower()
    for d in _font_search_dirs():
        if not d.exists():
            continue
        exact = d / pattern
        if exact.is_file():
            return str(exact)
        for cand in sorted(d.rglob("*")):
            if cand.is_file() and cand.suffix.lower() in (".ttf", ".otf", ".ttc"):
                if low in cand.name.lower():
                    return str(cand)
    raise FileNotFoundError(
        f"未找到字体 '{pattern}'。请在工作台「字体管理」中下载预置字体或放入 data/fonts/ 目录。"
    )


def get_font(preset_or_path: str = "10px", size: int | None = None) -> ImageFont.FreeTypeFont:
    """Conveniently load a pixel font by preset ('8px', '10px', '12px', 'unifont') or filename."""
    key = preset_or_path.lower().strip()
    if key in ("8", "8px", "fusion-8", "fusion-pixel-8px"):
        path = find_font_path("fusion-pixel-8px")
        return ImageFont.truetype(path, size or 8)
    if key in ("10", "10px", "fusion-10", "fusion-pixel-10px"):
        path = find_font_path("fusion-pixel-10px")
        return ImageFont.truetype(path, size or 10)
    if key in ("12", "12px", "fusion-12", "fusion-pixel-12px"):
        path = find_font_path("fusion-pixel-12px")
        return ImageFont.truetype(path, size or 12)
    if key in ("16", "16px", "unifont"):
        path = find_font_path("unifont")
        return ImageFont.truetype(path, size or 16)
    path = find_font_path(preset_or_path)
    return ImageFont.truetype(path, size or 10)


def load_fusion_fonts(
    font_10_path: str | None = None,
    font_12_path: str | None = None,
    font_8_path: str | None = None,
) -> dict[int, ImageFont.FreeTypeFont]:
    """Load Fusion Pixel fonts (plus 2x/3x integer scales). Auto-discovers from data/fonts if None."""
    p10 = font_10_path or find_font_path("fusion-pixel-10px")
    p12 = font_12_path or find_font_path("fusion-pixel-12px")
    fonts: dict[int, ImageFont.FreeTypeFont] = {
        10: ImageFont.truetype(p10, 10),
        12: ImageFont.truetype(p12, 12),
        20: ImageFont.truetype(p10, 20),
        24: ImageFont.truetype(p12, 24),
        36: ImageFont.truetype(p12, 36),
    }
    try:
        p8 = font_8_path or find_font_path("fusion-pixel-8px")
        fonts[8] = ImageFont.truetype(p8, 8)
    except FileNotFoundError:
        pass
    try:
        p16 = find_font_path("unifont")
        fonts[16] = ImageFont.truetype(p16, 16)
    except FileNotFoundError:
        pass
    return fonts


def load_image(path: str | Path) -> tuple[Image.Image, np.ndarray]:
    """Load an image as RGBA PIL Image and uint8 NumPy array (H, W, 4)."""
    img = Image.open(path).convert("RGBA")
    return img, np.array(img, dtype=np.uint8)


def save_image(img_or_arr: Image.Image | np.ndarray, path: str | Path) -> None:
    """Save a PIL Image or RGBA NumPy array to PNG."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(img_or_arr, np.ndarray):
        Image.fromarray(img_or_arr.astype(np.uint8), "RGBA").save(out, format="PNG")
    else:
        img_or_arr.convert("RGBA").save(out, format="PNG")


def draw_bl(
    img: Image.Image,
    xy: tuple[float, float],
    text: str,
    font: ImageFont.FreeTypeFont,
    fill: tuple[int, ...],
    shadow: tuple[int, ...] | None = None,
    anchor: str | None = None,
    shadow_offset: tuple[int, int] = (-1, 1),
) -> None:
    """Draw crisp 1-bit pixel text with optional shadow (shadow=None by default)."""
    d = ImageDraw.Draw(img)
    d.fontmode = "1"
    x, y = int(round(xy[0])), int(round(xy[1]))
    if shadow is not None:
        dx, dy = shadow_offset
        d.text((x + dx, y + dy), text, font=font, fill=shadow, anchor=anchor)
    d.text((x, y), text, font=font, fill=fill, anchor=anchor)


def draw_bl_gradient(
    img: Image.Image,
    xy: tuple[float, float],
    text: str,
    font: ImageFont.FreeTypeFont,
    top_rgb: tuple[int, int, int],
    bot_rgb: tuple[int, int, int],
    shadow: tuple[int, ...] | None = None,
    anchor: str | None = None,
    shadow_offset: tuple[int, int] = (-1, 1),
) -> None:
    """Draw 1-bit pixel text with a 2-tone vertical gradient (top half / bottom half) and optional shadow."""
    x, y = int(round(xy[0])), int(round(xy[1]))
    if shadow is not None:
        dx, dy = shadow_offset
        d = ImageDraw.Draw(img)
        d.fontmode = "1"
        d.text((x + dx, y + dy), text, font=font, fill=shadow, anchor=anchor)

    tmp = Image.new("L", img.size, 0)
    td = ImageDraw.Draw(tmp)
    td.fontmode = "1"
    td.text((x, y), text, font=font, fill=255, anchor=anchor)
    mask = np.array(tmp) > 0
    if not np.any(mask):
        return
    ys = np.where(np.any(mask, axis=1))[0]
    y_mid = (int(ys[0]) + int(ys[-1])) // 2

    arr = np.array(img)
    top_m = mask.copy()
    top_m[y_mid + 1 :, :] = False
    bot_m = mask.copy()
    bot_m[: y_mid + 1, :] = False
    arr[top_m] = (*top_rgb[:3], 255)
    arr[bot_m] = (*bot_rgb[:3], 255)
    img.paste(Image.fromarray(arr, "RGBA"), (0, 0))


def text_width(text: str, font: ImageFont.FreeTypeFont) -> float:
    d = ImageDraw.Draw(Image.new("RGBA", (1, 1)))
    d.fontmode = "1"
    return float(d.textlength(text, font=font))


def wrap_lines(text: str, font: ImageFont.FreeTypeFont, max_w: int) -> list[str]:
    """Wrap Chinese/mixed prose to max_w while preventing leading punctuation."""
    lines: list[str] = []
    for para in text.split("\n"):
        if not para:
            lines.append("")
            continue
        cur = ""
        for ch in para:
            if text_width(cur + ch, font) <= max_w:
                cur += ch
            else:
                if ch in LEADING_PUNCT and cur:
                    cur += ch
                else:
                    lines.append(cur)
                    cur = ch
        if cur:
            lines.append(cur)
    return lines


def draw_wrapped(
    img: Image.Image,
    xy: tuple[float, float],
    text: str,
    font: ImageFont.FreeTypeFont,
    max_w: int,
    fill: tuple[int, ...] = C_ORANGE,
    shadow: tuple[int, ...] | None = None,
    lh: int = 11,
    shadow_offset: tuple[int, int] = (-1, 1),
) -> int:
    """Wrap and draw multi-line 1-bit text with fixed line height (default lh=11). Returns final y."""
    x, y = int(round(xy[0])), int(round(xy[1]))
    lines = wrap_lines(text, font, max_w)
    for idx, line in enumerate(lines):
        if line:
            draw_bl(
                img,
                (x, y + idx * lh),
                line,
                font,
                fill=fill,
                shadow=shadow,
                shadow_offset=shadow_offset,
            )
    return y + len(lines) * lh


def find_actual_y0(
    orig_arr: np.ndarray, x0: int, x1: int, y_min: int, y_max: int
) -> int | None:
    """Snap a text block's y0 to the actual first non-transparent row in orig_arr."""
    y_min = max(0, y_min)
    y_max = min(orig_arr.shape[0] - 1, y_max)
    sub = orig_arr[y_min : y_max + 1, x0:x1, 3]
    rows = np.where(sub.max(axis=1) > 0)[0]
    return int(y_min + rows[0]) if len(rows) else None


def restore_stat_row(
    out_arr: np.ndarray, orig_arr: np.ndarray, hy: int, x_keep: int, x_end: int
) -> None:
    """Restore stat icons/numbers cleanly without catching descender shadows from lines above."""
    y0 = max(0, hy - 1)
    y1 = min(orig_arr.shape[0], hy + 9)
    out_arr[y0:y1, x_keep:x_end] = orig_arr[y0:y1, x_keep:x_end]


def protect_columns(
    out_arr: np.ndarray,
    orig_arr: np.ndarray,
    col_ranges: Iterable[tuple[int, int]] = ((224, 256), (480, 512)),
    y_range: tuple[int, int] | None = None,
) -> None:
    """Copy protected icon/sprite columns verbatim from orig_arr into out_arr."""
    h, w = orig_arr.shape[:2]
    y0, y1 = y_range if y_range is not None else (0, h)
    y0, y1 = max(0, y0), min(h, y1)
    for x0, x1 in col_ranges:
        cx0, cx1 = max(0, x0), min(w, x1)
        if cx1 > cx0:
            out_arr[y0:y1, cx0:cx1] = orig_arr[y0:y1, cx0:cx1]


def restore_background(
    out_arr: np.ndarray,
    orig_arr: np.ndarray,
    box: tuple[int, int, int, int],
    sample_box: tuple[int, int, int, int] | None = None,
    mode: str = "transparent",
) -> None:
    """Restore/clear a rectangular region (x0, y0, x1, y1) before drawing Chinese text.

    Modes:
    - 'transparent': clear region to (0, 0, 0, 0)
    - 'tile': tile pixels from `sample_box` (x0, y0, x1, y1) in `orig_arr`
    - 'median': fill region with per-channel median color from `sample_box` (or `box` border)
    """
    x0, y0, x1, y1 = box
    h, w = out_arr.shape[:2]
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(w, x1), min(h, y1)
    if x1 <= x0 or y1 <= y0:
        return

    if mode == "transparent":
        out_arr[y0:y1, x0:x1] = (0, 0, 0, 0)
        return

    if sample_box is not None:
        sx0, sy0, sx1, sy1 = sample_box
        patch = orig_arr[sy0:sy1, sx0:sx1]
    else:
        patch = orig_arr[y0:y1, x0:x1]

    if patch.size == 0:
        return

    if mode == "tile":
        ph, pw = patch.shape[:2]
        ty = (y1 - y0 + ph - 1) // ph
        tx = (x1 - x0 + pw - 1) // pw
        tiled = np.tile(patch, (ty, tx, 1))
        out_arr[y0:y1, x0:x1] = tiled[: y1 - y0, : x1 - x0]
    elif mode == "median":
        med = np.median(patch.reshape(-1, 4), axis=0).astype(np.uint8)
        out_arr[y0:y1, x0:x1] = med


def clean_edge_shadow_pixels(
    arr: np.ndarray, col_x: int = 255, shadow_rgb: tuple[int, int, int] = (60, 30, 47)
) -> None:
    """Remove isolated shadow pixels on column boundaries left by adjacent English columns."""
    h, w = arr.shape[:2]
    if col_x <= 0 or col_x >= w:
        return
    for y in range(1, h):
        r, g, b, a = arr[y, col_x]
        if a > 0 and (int(r), int(g), int(b)) == shadow_rgb:
            if arr[y, col_x - 1, 3] == 0 and arr[y - 1, col_x, 3] == 0:
                arr[y, col_x] = (0, 0, 0, 0)
