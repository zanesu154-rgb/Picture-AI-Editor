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
# Compatibility aliases for models that assume all color constants carry the C_ prefix
C_CREAM_GRAD = CREAM_GRAD
C_ORANGE_GRAD = ORANGE_GRAD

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


def _row_transition_counts(arr: np.ndarray, x0: int, x1: int, y0: int, y1: int, diff_thresh: int = 35) -> np.ndarray:
    """Count horizontal pixel-to-pixel color/alpha transitions per row (text rows have many, flat borders have ~0)."""
    sub = arr[y0:y1, x0:x1]
    if sub.shape[1] < 2 or sub.shape[0] < 1:
        return np.zeros((max(0, y1 - y0),), dtype=np.int32)
    rgb_diff = np.abs(sub[:, 1:, :3].astype(np.int16) - sub[:, :-1, :3].astype(np.int16)).sum(axis=2)
    alpha_diff = np.abs(sub[:, 1:, 3].astype(np.int16) - sub[:, :-1, 3].astype(np.int16))
    trans = (rgb_diff >= diff_thresh) | (alpha_diff >= 25)
    return trans.sum(axis=1).astype(np.int32)


def sample_text_style(
    orig_arr: np.ndarray,
    box: tuple[int, int, int, int],
) -> dict[str, object]:
    """Sample exact foreground text color, background color, and tight text bbox from orig_arr.

    Even if `box` is slightly loose or drifted vertically by up to ±24px onto a flat border,
    this snaps to the nearest real high-transition text band inside the same x-range and returns:
    - `tight_box`: (x0, y0, x1, y1) snapped to actual foreground text pixels
    - `fg_rgba`: median (R, G, B, A) of the strongest foreground text pixels
    - `bg_rgba`: median (R, G, B, A) of the clean border ring around the text band
    - `bg_mode`: 'transparent' | 'inpaint'
    - `text_pixel_count`: number of detected foreground pixels
    """
    h, w = orig_arr.shape[:2]
    x0, y0, x1, y1 = box
    x0, y0 = max(0, int(x0)), max(0, int(y0))
    x1, y1 = min(w, int(x1)), min(h, int(y1))
    if x1 <= x0 or y1 <= y0:
        return {
            "tight_box": (x0, y0, x1, y1),
            "fg_rgba": (0, 0, 0, 255),
            "bg_rgba": (0, 0, 0, 0),
            "bg_mode": "transparent",
            "text_pixel_count": 0,
        }

    # Check if the given box actually contains glyph strokes (horizontal color transitions).
    # Flat wooden/parchment borders have ~0-2 horizontal transitions per row; text rows have >= 4.
    box_trans = _row_transition_counts(orig_arr, x0, x1, y0, y1)
    if int(np.sum(box_trans >= 4)) < 2:
        # Search ±24px vertically for the nearest real text band in the same x-range
        sy0 = max(0, y0 - 24)
        sy1 = min(h, y1 + 24)
        scan_trans = _row_transition_counts(orig_arr, x0, x1, sy0, sy1)
        active = scan_trans >= 4
        # Group active rows allowing <= 4px vertical gap (multi-line titles)
        bands: list[tuple[int, int]] = []
        cur_start: int | None = None
        last_on = -99
        for idx, is_on in enumerate(active):
            if is_on:
                if cur_start is None:
                    cur_start = idx
                last_on = idx
            elif cur_start is not None and idx - last_on > 4:
                if last_on - cur_start + 1 >= 3:
                    bands.append((sy0 + cur_start, sy0 + last_on + 1))
                cur_start = None
        if cur_start is not None and last_on - cur_start + 1 >= 3:
            bands.append((sy0 + cur_start, sy0 + last_on + 1))

        if bands:
            # Pick the text band closest to the original box center (preferring downward shift if tied)
            box_cy = (y0 + y1) / 2.0
            best_y0, best_y1 = min(bands, key=lambda b: abs(((b[0] + b[1]) / 2.0) - box_cy))
            y0 = max(0, best_y0 - 2)
            y1 = min(h, best_y1 + 2)

    # Collect 2px border ring outside (possibly snapped) box
    rings: list[np.ndarray] = []
    if y0 > 0:
        rings.append(orig_arr[max(0, y0 - 2) : y0, x0:x1].reshape(-1, 4))
    if y1 < h:
        rings.append(orig_arr[y1 : min(h, y1 + 2), x0:x1].reshape(-1, 4))
    if x0 > 0:
        rings.append(orig_arr[y0:y1, max(0, x0 - 2) : x0].reshape(-1, 4))
    if x1 < w:
        rings.append(orig_arr[y0:y1, x1 : min(w, x1 + 2)].reshape(-1, 4))
    ring_px = np.concatenate(rings, axis=0) if rings else orig_arr[y0:y1, x0:x1].reshape(-1, 4)

    sub = orig_arr[y0:y1, x0:x1]
    transparent_ratio = float(np.mean(ring_px[:, 3] < 20)) if len(ring_px) else 1.0

    if transparent_ratio >= 0.6:
        mask = sub[:, :, 3] >= 20
        bg_rgba = (0, 0, 0, 0)
        bg_mode = "transparent"
        fg_candidates = sub[mask]
    else:
        opaque_ring = ring_px[ring_px[:, 3] >= 20]
        med_bg = np.median(opaque_ring if len(opaque_ring) else ring_px, axis=0)
        bg_rgba = tuple(int(round(v)) for v in med_bg)
        bg_mode = "inpaint"
        diff = np.abs(sub[:, :, :3].astype(np.int16) - med_bg[:3].astype(np.int16)).sum(axis=2)
        mask = (sub[:, :, 3] >= 20) & (diff >= 32)
        if np.any(mask):
            # Take strongest 45% of contrasting pixels to avoid faint shadow/halos diluting fg color
            vals = diff[mask]
            thresh = max(32.0, float(np.percentile(vals, 55)))
            fg_candidates = sub[(sub[:, :, 3] >= 20) & (diff >= thresh)]
        else:
            fg_candidates = np.empty((0, 4), dtype=np.uint8)

    ys, xs = np.where(mask)
    if len(xs) > 0 and len(fg_candidates) > 0:
        tight_box = (int(x0 + xs.min()), int(y0 + ys.min()), int(x0 + xs.max() + 1), int(y0 + ys.max() + 1))
        fg_med = np.median(fg_candidates, axis=0)
        fg_rgba = tuple(int(round(v)) for v in fg_med)
    else:
        tight_box = (x0, y0, x1, y1)
        fg_rgba = (0, 0, 0, 255)

    return {
        "tight_box": tight_box,
        "fg_rgba": fg_rgba,
        "bg_rgba": bg_rgba,
        "bg_mode": bg_mode,
        "text_pixel_count": int(len(xs)),
    }


def _inpaint_box_from_border(
    out_arr: np.ndarray,
    orig_arr: np.ndarray,
    x0: int,
    y0: int,
    x1: int,
    y1: int,
) -> None:
    """Seamlessly fill (x0, y0, x1, y1) using clean pixels from its immediate 2px border ring."""
    h, w = orig_arr.shape[:2]
    rings: list[np.ndarray] = []
    if y0 > 0:
        rings.append(orig_arr[max(0, y0 - 2) : y0, x0:x1].reshape(-1, 4))
    if y1 < h:
        rings.append(orig_arr[y1 : min(h, y1 + 2), x0:x1].reshape(-1, 4))
    if x0 > 0:
        rings.append(orig_arr[y0:y1, max(0, x0 - 2) : x0].reshape(-1, 4))
    if x1 < w:
        rings.append(orig_arr[y0:y1, x1 : min(w, x1 + 2)].reshape(-1, 4))
    if not rings:
        return
    ring_px = np.concatenate(rings, axis=0)
    if float(np.mean(ring_px[:, 3] < 20)) >= 0.6:
        out_arr[y0:y1, x0:x1] = (0, 0, 0, 0)
        return

    opaque_ring = ring_px[ring_px[:, 3] >= 20]
    pool = opaque_ring if len(opaque_ring) else ring_px
    med_f = np.median(pool, axis=0).astype(np.float32)
    pool_dists = np.abs(pool[:, :3].astype(np.float32) - med_f[:3]).sum(axis=1)
    mad = float(np.median(pool_dists))
    outlier_thresh = max(24.0, min(46.0, 2.0 * mad + 12.0))

    # Pick an actual palette pixel from the border closest to median (no synthetic blended colors)
    fallback_idx = int(np.argmin(pool_dists))
    fallback_px = pool[fallback_idx].astype(np.uint8)

    def _clean_edge(edge_arr: np.ndarray) -> tuple[np.ndarray, bool]:
        """Replace outlier pixels with palette-exact fallback; flag edge as contaminated if >35% are outliers."""
        arr = edge_arr.astype(np.uint8).copy()
        dist = np.abs(arr[:, :3].astype(np.float32) - med_f[:3]).sum(axis=1)
        bad = (arr[:, 3] < 20) | (dist > outlier_thresh)
        clean = len(arr) > 0 and float(np.mean(~bad)) >= 0.65
        arr[bad] = fallback_px
        return arr, clean

    bh, bw = y1 - y0, x1 - x0
    top_e, top_ok = _clean_edge(orig_arr[y0 - 1, x0:x1]) if y0 > 0 else (np.tile(fallback_px, (bw, 1)), False)
    bot_e, bot_ok = _clean_edge(orig_arr[y1, x0:x1]) if y1 < h else (np.tile(fallback_px, (bw, 1)), False)
    left_e, left_ok = _clean_edge(orig_arr[y0:y1, x0 - 1]) if x0 > 0 else (np.tile(fallback_px, (bh, 1)), False)
    right_e, right_ok = _clean_edge(orig_arr[y0:y1, x1]) if x1 < w else (np.tile(fallback_px, (bh, 1)), False)

    # Nearest-neighbor copy from the closest clean, non-contaminated edge pixel
    ys = np.arange(bh, dtype=np.int32)[:, None]
    xs = np.arange(bw, dtype=np.int32)[None, :]
    big = 10**6
    dt = np.broadcast_to(ys + 1, (bh, bw)) if top_ok else np.full((bh, bw), big, dtype=np.int32)
    db = np.broadcast_to(bh - ys, (bh, bw)) if bot_ok else np.full((bh, bw), big, dtype=np.int32)
    dl = np.broadcast_to(xs + 1, (bh, bw)) if left_ok else np.full((bh, bw), big, dtype=np.int32)
    dr = np.broadcast_to(bw - xs, (bh, bw)) if right_ok else np.full((bh, bw), big, dtype=np.int32)

    if not (top_ok or bot_ok or left_ok or right_ok):
        out_arr[y0:y1, x0:x1] = fallback_px
        return

    dists = np.stack([dt, db, dl, dr], axis=0)  # (4, bh, bw)
    nearest_side = np.argmin(dists, axis=0)      # (bh, bw)

    cands = np.stack(
        [
            np.broadcast_to(top_e[None, :, :], (bh, bw, 4)),
            np.broadcast_to(bot_e[None, :, :], (bh, bw, 4)),
            np.broadcast_to(left_e[:, None, :], (bh, bw, 4)),
            np.broadcast_to(right_e[:, None, :], (bh, bw, 4)),
        ],
        axis=0,
    )
    grid_y, grid_x = np.indices((bh, bw))
    out_arr[y0:y1, x0:x1] = cands[nearest_side, grid_y, grid_x]


def restore_background(
    out_arr: np.ndarray,
    orig_arr: np.ndarray,
    box: tuple[int, int, int, int],
    sample_box: tuple[int, int, int, int] | None = None,
    mode: str = "inpaint",
) -> None:
    """Restore/clear a rectangular region (x0, y0, x1, y1) before drawing Chinese text.

    Modes:
    - 'inpaint' (recommended for textured/parchment/solid): seamlessly fills from clean 2px border ring
      (auto-clears to transparent if border is transparent; never copies icons from another coordinate!)
    - 'transparent': clear region to (0, 0, 0, 0)
    - 'tile': tile pixels from `sample_box` (x0, y0, x1, y1) in `orig_arr`
    - 'median': fill region with per-channel median color from `sample_box` (or `box` border)
    """
    x0, y0, x1, y1 = box
    h, w = out_arr.shape[:2]
    x0, y0, x1, y1 = max(0, int(x0)), max(0, int(y0)), min(w, int(x1)), min(h, int(y1))
    if x1 <= x0 or y1 <= y0:
        return

    if mode == "transparent":
        out_arr[y0:y1, x0:x1] = (0, 0, 0, 0)
        return

    if mode == "inpaint" or (mode == "tile" and sample_box is None):
        _inpaint_box_from_border(out_arr, orig_arr, x0, y0, x1, y1)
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
