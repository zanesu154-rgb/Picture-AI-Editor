"""Smart MCBE Texture Triage Engine.

Solves the key practical pain point: distinguishing which PNGs in a resource pack
actually contain English text needing localization vs. decorative UI chrome,
custom form icon buttons, or ordinary block/item/mob sprites.

Combines 3 offline signals (fast, zero-token):
1. Structural source: JSON UI references, Entity/Model guidebook references
   (entity/*.json & render_controllers/*.json), or textures/ui|gui paths.
2. Semantic clues: path/control/entity names (guidebook, page, wiki, manual,
   codex, banner, title, header vs. icon, button, bg, border, nineslice, form).
3. Pixel-level text-band heuristic (NumPy): detects repeating horizontal pixel
   text rows (6-16px tall high-transition bands separated by clean gaps),
   working on both transparent UI sheets and opaque parchment book spreads.
"""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from backend.mcbe.jsonc import parse_jsonc
from backend.mcbe.ui_resolver import TextureUiUsage

_GUIDEBOOK_KEYWORDS = (
    "guide", "book", "manual", "wiki", "codex", "journal", "almanac",
    "encyclopedia", "bestiary", "page", "scroll", "tutorial", "help",
    "info", "lore", "chapter", "index", "table_of_contents", "compendium",
    "handbook", "catalog", "catalogue", "grimoire", "tome", "lexicon",
)
_UI_TEXT_KEYWORDS = (
    "title", "header", "banner", "label", "text", "tooltip", "dialog",
    "dialogue", "popup", "notice", "warning", "credit", "logo", "splash",
    "menu", "screen", "board", "sign", "poster", "chart", "recipe", "stat",
    "spell", "quest", "mission", "category", "categories", "common",
)
_SKIP_KEYWORDS = (
    "icon", "cursor", "arrow", "slot", "frame", "border", "outline",
    "shadow", "glow", "sparkle", "particle", "heart", "hunger", "armor",
    "checkbox", "toggle", "slider", "knob", "thumb", "bar_fill", "bar_bg",
    "progress", "divider", "separator", "checkmark", "cross", "close_btn",
    "plus", "minus", "star", "coin", "gem", "badge",
)


@dataclass
class EntityTextureRef:
    entity_id: str
    texture_ref: str
    is_book_like: bool


@dataclass
class TriageResult:
    source_kind: str       # 'ui_json' | 'entity_model' | 'textures_ui' | 'other'
    triage_level: str      # 'must_localize' | 'review_needed' | 'skip_suggested'
    score: float           # 0.0 - 100.0
    reason: str


def _norm_tex(s: str) -> str:
    t = s.replace("\\", "/").strip()
    if t.startswith("./"):
        t = t[2:]
    if t.lower().endswith(".png"):
        t = t[:-4]
    return t


def scan_entity_textures(root_dir: Path) -> dict[str, list[EntityTextureRef]]:
    """Scan entity/*.json for client entity textures (catches entity-rendered guidebooks)."""
    refs: dict[str, list[EntityTextureRef]] = {}
    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/entity/" not in f"/{rel}" and not rel.startswith("entity/"):
            continue
        res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
        if not isinstance(res.data, dict):
            continue
        ce = res.data.get("minecraft:client_entity")
        if not isinstance(ce, dict):
            continue
        desc = ce.get("description")
        if not isinstance(desc, dict):
            continue
        entity_id = str(desc.get("identifier", p.stem))
        textures = desc.get("textures")
        if not isinstance(textures, dict):
            continue
        for tex_key, tex_val in textures.items():
            if not isinstance(tex_val, str) or not tex_val:
                continue
            norm = _norm_tex(tex_val)
            combined = f"{entity_id} {tex_key} {norm}".lower()
            is_book = any(k in combined for k in _GUIDEBOOK_KEYWORDS)
            refs.setdefault(norm, []).append(
                EntityTextureRef(
                    entity_id=entity_id,
                    texture_ref=norm,
                    is_book_like=is_book,
                )
            )
    return refs


def compute_pixel_text_score(img: Image.Image) -> tuple[float, int]:
    """Estimate likelihood (0..45) that an image contains bitmap/pixel text rows.

    Returns (score, detected_text_band_count).
    Works for both transparent UI sheets and opaque parchment/book textures.
    """
    w, h = img.size
    if w < 48 or h < 20:
        return 0.0, 0

    # Downsample very large images only if > 2048px to keep triage instant
    scale = 1
    if max(w, h) > 2048:
        scale = 2
        img = img.resize((w // 2, h // 2), Image.Resampling.NEAREST)

    arr = np.array(img.convert("RGBA"))
    alpha = arr[:, :, 3]
    transparent_ratio = float((alpha < 16).mean())

    # Build a foreground binary mask:
    # - For transparent UI sheets: opaque pixels are foreground
    # - For opaque parchment/pages: high local horizontal contrast pixels are foreground
    if transparent_ratio > 0.15:
        fg = alpha > 16
    else:
        gray = (
            0.299 * arr[:, :, 0].astype(np.float32)
            + 0.587 * arr[:, :, 1].astype(np.float32)
            + 0.114 * arr[:, :, 2].astype(np.float32)
        )
        # Local background estimate via row median (parchment/panel background)
        row_med = np.median(gray, axis=1, keepdims=True)
        fg = np.abs(gray - row_med) > 22.0

    # Horizontal transitions per row (pixel text has many short strokes: high transition density)
    transitions = np.abs(np.diff(fg.astype(np.int8), axis=1)).sum(axis=1)
    fg_counts = fg.sum(axis=1)
    row_width = fg.shape[1]

    # A row looks like pixel text if it has >= 6 horizontal transitions and isn't a solid bar
    text_like_rows = (transitions >= 6) & (fg_counts < row_width * 0.72) & (fg_counts >= 8)

    # Group contiguous text_like_rows into bands; pixel font lines are typically 5..24px tall
    bands = 0
    in_band = False
    band_len = 0
    min_h = max(3, 5 // scale)
    max_h = max(14, 28 // scale)

    for flag in text_like_rows:
        if flag:
            if not in_band:
                in_band = True
                band_len = 1
            else:
                band_len += 1
        else:
            if in_band:
                if min_h <= band_len <= max_h:
                    bands += 1
                in_band = False
                band_len = 0
    if in_band and min_h <= band_len <= max_h:
        bands += 1

    # Score based on number of text-like bands
    if bands >= 10:
        return 42.0, bands
    if bands >= 5:
        return 30.0, bands
    if bands >= 2:
        return 18.0, bands
    if bands == 1:
        return 8.0, bands
    return 0.0, 0


_OTHER_LOCALE_SEGMENTS = {
    "de", "de_de", "fr", "fr_fr", "fr_ca", "es", "es_es", "es_mx",
    "it", "it_it", "ja", "ja_jp", "jp", "ko", "ko_kr", "kr",
    "pt", "pt_br", "pt_pt", "ru", "ru_ru", "tr", "tr_tr", "pl", "pl_pl",
    "nl", "nl_nl", "sv", "sv_se", "da", "da_dk", "fi", "fi_fi",
    "nb", "nb_no", "cs", "cs_cz", "hu", "hu_hu", "id", "id_id",
    "uk", "uk_ua", "vi", "vi_vn", "th", "th_th", "bg", "el", "sk",
}


def triage_texture(
    pack_rel_path: str,
    img: Image.Image,
    ui_usage: TextureUiUsage | None,
    entity_refs: list[EntityTextureRef] | None,
    has_nineslice_json: bool = False,
) -> TriageResult:
    """Classify a single texture into must_localize / review_needed / skip_suggested."""
    w, h = img.size
    low_path = pack_rel_path.lower()
    # Strip leading `textures/` so `"text"` never false-matches the folder prefix!
    rel_no_prefix = low_path[9:] if low_path.startswith("textures/") else low_path
    path_parts = set(rel_no_prefix.split("/")[:-1])
    reasons: list[str] = []
    score = 0.0

    # Determine structural source_kind
    if entity_refs:
        source_kind = "entity_model"
    elif ui_usage is not None:
        source_kind = "ui_json"
    elif low_path.startswith(("textures/ui/", "textures/gui/")):
        source_kind = "textures_ui"
    else:
        source_kind = "other"

    # Skip non-English / non-Chinese locale subfolders in multi-language guidebooks (e.g. /de/, /fr/, /ja/)
    other_loc = path_parts & _OTHER_LOCALE_SEGMENTS
    if other_loc:
        loc_tag = sorted(other_loc)[0]
        return TriageResult(
            source_kind=source_kind,
            triage_level="skip_suggested",
            score=4.0,
            reason=f"其他语言版本目录 ({loc_tag})，汉化通常仅需处理 en 或默认目录",
        )

    # Quick skip for standard vanilla-sized block/item/particle sprites outside UI/guidebook
    if source_kind == "other" and max(w, h) <= 64 and not any(k in rel_no_prefix for k in _GUIDEBOOK_KEYWORDS):
        return TriageResult(
            source_kind="other",
            triage_level="skip_suggested",
            score=2.0,
            reason=f"常规小尺寸素材 ({w}×{h})，非 UI/图鉴路径",
        )

    # 1. Entity-rendered guidebook detection
    if entity_refs:
        book_entities = [r for r in entity_refs if r.is_book_like]
        if book_entities:
            score += 52.0
            reasons.append(f"实体图鉴模型引用 ({book_entities[0].entity_id})")
        elif max(w, h) >= 256 and any(k in rel_no_prefix for k in _GUIDEBOOK_KEYWORDS + _UI_TEXT_KEYWORDS):
            score += 24.0
            reasons.append(f"大尺寸实体贴图 ({w}×{h})，疑似翻页书/展板实体")
        else:
            return TriageResult(
                source_kind="entity_model",
                triage_level="skip_suggested",
                score=5.0,
                reason=f"常规生物实体贴图 ({entity_refs[0].entity_id}, {w}×{h})",
            )

    # 2. JSON UI reference signals
    if ui_usage is not None:
        if ui_usage.is_nineslice or has_nineslice_json:
            score -= 25.0
            reasons.append("9-slice 拉伸边框图")
        if ui_usage.is_server_form_only and max(w, h) <= 64:
            score -= 30.0
            reasons.append("自定义表单(server_form)小图标")
        if len(ui_usage.slices) >= 3:
            score += 32.0
            reasons.append(f"被 JSON UI 切分为 {len(ui_usage.slices)} 个 UV 区域")
        elif len(ui_usage.slices) >= 1:
            score += 16.0
            reasons.append(f"被 JSON UI 引用 ({len(ui_usage.slices)} 个 UV)")
        else:
            score += 10.0
            reasons.append("被 JSON UI 引用")

        ctrl_blob = " ".join(ui_usage.control_names).lower()
        if any(k in ctrl_blob for k in _GUIDEBOOK_KEYWORDS):
            score += 22.0
            reasons.append("控件名含图鉴/书页关键词")
        elif any(k in ctrl_blob for k in _UI_TEXT_KEYWORDS):
            score += 12.0
            reasons.append("控件名含文本/标题关键词")
    elif has_nineslice_json:
        score -= 25.0
        reasons.append("含同名 .json 9-slice 配置")

    # 3. Path keyword signals (evaluated on rel_no_prefix without leading `textures/`)
    if any(k in rel_no_prefix for k in _GUIDEBOOK_KEYWORDS):
        score += 30.0
        reasons.append("路径含图鉴/书页关键词")
    elif any(k in rel_no_prefix for k in _UI_TEXT_KEYWORDS):
        score += 14.0
        reasons.append("路径含 UI 文本关键词")

    if any(k in rel_no_prefix for k in _SKIP_KEYWORDS) and max(w, h) <= 96:
        score -= 28.0
        reasons.append("疑似纯图标/按钮装饰元素")

    # Square tiny UI icons (16x16, 24x24, 32x32, 48x48, 64x64) in textures/ui/icons or forms
    if source_kind in ("textures_ui", "ui_json") and w == h and w <= 64 and not (ui_usage and len(ui_usage.slices) >= 2):
        score -= 22.0
        reasons.append(f"方形小图标 ({w}×{h})，通常为表单按钮图标")

    # 4. Pixel text-band heuristic (skip ordinary particles/mobs unless UI or guidebook)
    if max(w, h) >= 64 and (source_kind != "other" or score >= 14.0):
        px_score, bands = compute_pixel_text_score(img)
        score += px_score
        if bands >= 2:
            reasons.append(f"像素特征检测到 {bands} 组疑似文字行带")

    score = max(0.0, min(100.0, round(score, 1)))

    if score >= 50.0:
        level = "must_localize"
    elif score >= 22.0:
        level = "review_needed"
    else:
        level = "skip_suggested"

    if not reasons:
        reasons.append(f"{source_kind} 贴图 ({w}×{h})")

    return TriageResult(
        source_kind=source_kind,
        triage_level=level,
        score=score,
        reason="；".join(reasons),
    )
