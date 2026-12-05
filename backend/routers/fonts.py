"""Pixel font management: Unifont, Fusion Pixel 8px/10px/12px presets, one-click download, and upload."""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from PIL import Image, ImageDraw, ImageFont

from backend.config import BUILTIN_FONTS_MANIFEST, FONTS_DIR, ensure_dirs

router = APIRouter(prefix="/api/fonts", tags=["fonts"])


def _load_presets() -> list[dict[str, Any]]:
    if not BUILTIN_FONTS_MANIFEST.exists():
        return []
    return json.loads(BUILTIN_FONTS_MANIFEST.read_text(encoding="utf-8"))


def _installed_font_files() -> list[Path]:
    ensure_dirs()
    return sorted(
        p for p in FONTS_DIR.iterdir()
        if p.is_file() and p.suffix.lower() in (".ttf", ".otf", ".ttc")
    )


def _match_preset_installed(preset: dict[str, Any], installed: list[Path]) -> Path | None:
    target = preset.get("filename", "").lower()
    match_sub = preset.get("archive_match", "").lower()
    for p in installed:
        low = p.name.lower()
        if low == target or (match_sub and match_sub in low):
            return p
    return None


@router.get("")
def list_fonts():
    installed = _installed_font_files()
    presets_raw = _load_presets()
    matched_names: set[str] = set()
    presets = []
    for pr in presets_raw:
        found = _match_preset_installed(pr, installed)
        if found:
            matched_names.add(found.name)
        presets.append(
            {
                "id": pr["id"],
                "name": pr["name"],
                "filename": found.name if found else pr["filename"],
                "recommended_size": pr["recommended_size"],
                "role": pr["role"],
                "description": pr["description"],
                "installed": found is not None,
                "size_bytes": found.stat().st_size if found else 0,
            }
        )

    custom_fonts = [
        {
            "filename": p.name,
            "size_bytes": p.stat().st_size,
            "is_custom": p.name not in matched_names,
        }
        for p in installed
    ]
    return {
        "fonts_dir": str(FONTS_DIR),
        "presets": presets,
        "installed": custom_fonts,
    }


@router.post("/upload")
async def upload_font(file: UploadFile = File(...)):
    ensure_dirs()
    name = Path(file.filename or "custom.ttf").name
    if not name.lower().endswith((".ttf", ".otf", ".ttc")):
        raise HTTPException(status_code=400, detail="仅支持 .ttf / .otf / .ttc 字体文件")
    data = await file.read()
    dst = FONTS_DIR / name
    dst.write_bytes(data)
    return {"filename": name, "size_bytes": len(data)}


async def _download_single_preset(preset: dict[str, Any]) -> dict[str, Any]:
    ensure_dirs()
    raw_urls: list[str] = preset.get("download_urls") or []
    # Expand GitHub release/raw URLs with mirror fallbacks for slow/blocked direct connections
    urls: list[str] = []
    for u in raw_urls:
        urls.append(u)
        if u.startswith("https://github.com/") or u.startswith("https://raw.githubusercontent.com/"):
            urls.append(f"https://ghfast.top/{u}")
            urls.append(f"https://gh-proxy.com/{u}")
    match_sub = preset.get("archive_match", "").lower()
    last_err = ""

    async with httpx.AsyncClient(follow_redirects=True, timeout=30.0) as client:
        for url in urls:
            try:
                resp = await client.get(url)
                if resp.status_code >= 400:
                    last_err = f"HTTP {resp.status_code} ({url})"
                    continue
                content = resp.content
                # Handle zip release archives
                if url.lower().endswith(".zip") or content[:4] == b"PK\x03\x04":
                    with zipfile.ZipFile(io.BytesIO(content)) as zf:
                        picked = None
                        for info in zf.infolist():
                            if info.is_dir():
                                continue
                            bname = Path(info.filename).name
                            if not bname.lower().endswith((".ttf", ".otf")):
                                continue
                            if not match_sub or match_sub in bname.lower():
                                picked = (bname, zf.read(info.filename))
                                break
                        if not picked:
                            last_err = f"压缩包中未找到匹配字体 ({match_sub})"
                            continue
                        out_name, font_bytes = picked
                        (FONTS_DIR / out_name).write_bytes(font_bytes)
                        return {"id": preset["id"], "filename": out_name, "size_bytes": len(font_bytes)}
                else:
                    out_name = Path(url.split("?")[0]).name or preset["filename"]
                    (FONTS_DIR / out_name).write_bytes(content)
                    return {"id": preset["id"], "filename": out_name, "size_bytes": len(content)}
            except Exception as exc:
                last_err = str(exc)

    raise HTTPException(
        status_code=502,
        detail=f"自动下载字体 {preset['name']} 失败（{last_err}）。您也可以离线手动将字体放入 {FONTS_DIR} 目录或点击上传。",
    )


@router.post("/presets/{preset_id}/download")
async def download_preset_font(preset_id: str):
    presets = _load_presets()
    target = next((p for p in presets if p["id"] == preset_id), None)
    if not target:
        raise HTTPException(status_code=404, detail="未找到该预置字体")
    return await _download_single_preset(target)


@router.post("/presets/download-all")
async def download_all_missing_presets():
    installed = _installed_font_files()
    presets = _load_presets()
    results = []
    for pr in presets:
        found = _match_preset_installed(pr, installed)
        if found:
            results.append({"id": pr["id"], "status": "already_installed", "filename": found.name})
            continue
        try:
            res = await _download_single_preset(pr)
            results.append({"id": pr["id"], "status": "downloaded", **res})
        except HTTPException as exc:
            results.append({"id": pr["id"], "status": "failed", "error": exc.detail})
    return {"results": results}


@router.get("/preview")
def preview_font_1bit(
    filename: str = Query(...),
    size: int = Query(10, ge=6, le=48),
    text: str = Query("信息与用法：使用奥术罗盘交互 12345"),
):
    """Render a crisp 1-bit preview strip for a font so users can inspect pixel clarity."""
    p = FONTS_DIR / Path(filename).name
    if not p.exists():
        raise HTTPException(status_code=404, detail="字体文件不存在")
    font = ImageFont.truetype(str(p), size)
    img = Image.new("RGBA", (360, max(32, size + 16)), (28, 22, 34, 255))
    d = ImageDraw.Draw(img)
    d.fontmode = "1"
    d.text((9, 9), text, font=font, fill=(60, 30, 47, 255))
    d.text((10, 8), text, font=font, fill=(255, 235, 159, 255))
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return Response(content=buf.getvalue(), media_type="image/png")


def _parse_hex_rgb(hex_color: str) -> tuple[int, int, int]:
    clean = (hex_color or "#FFFFFF").strip().lstrip("#")
    if len(clean) == 3:
        clean = "".join(c * 2 for c in clean)
    try:
        r = int(clean[0:2], 16)
        g = int(clean[2:4], 16)
        b = int(clean[4:6], 16)
        return (r, g, b)
    except Exception:
        return (255, 255, 255)


def _resolve_font_file(font_filename: str, size: int) -> Path:
    installed = _installed_font_files()
    if font_filename:
        cand = FONTS_DIR / Path(font_filename).name
        if cand.exists():
            return cand
    if not installed:
        raise HTTPException(
            status_code=400,
            detail="尚未安装像素字体，请先点击右上角「像素字体」一键下载 Fusion Pixel / Unifont。",
        )
    # Match closest preset by size
    tag = "8px" if size <= 8 else "10px" if size <= 11 else "12px"
    for p in installed:
        if tag in p.name.lower():
            return p
    return installed[0]


@router.post("/render-text")
def render_text_1bit(body: dict[str, Any]):
    """Render multi-line 1-bit pixel text to a tightly-cropped transparent PNG with exact RGBA alpha."""
    import numpy as np

    text = str(body.get("text") or "")
    lines = text.splitlines()
    if not any(line.strip() for line in lines):
        raise HTTPException(status_code=400, detail="请输入要添加的文字内容")

    size = max(6, min(64, int(body.get("size") or 10)))
    font_filename = str(body.get("font_filename") or "")
    color_rgb = _parse_hex_rgb(str(body.get("color") or "#FFFFFF"))
    alpha = max(1, min(255, int(body.get("alpha") if body.get("alpha") is not None else 255)))
    shadow = bool(body.get("shadow", False))
    shadow_rgb = _parse_hex_rgb(str(body.get("shadow_color") or "#000000"))
    shadow_alpha = max(
        1, min(255, int(body.get("shadow_alpha") if body.get("shadow_alpha") is not None else alpha))
    )
    shadow_dx = max(-4, min(4, int(body.get("shadow_dx") if body.get("shadow_dx") is not None else -1)))
    shadow_dy = max(-4, min(4, int(body.get("shadow_dy") if body.get("shadow_dy") is not None else 1)))
    line_height = max(size, min(96, int(body.get("line_height") or (size + 1))))
    align = str(body.get("align") or "left").lower()
    if align not in ("left", "center", "right"):
        align = "left"

    font_path = _resolve_font_file(font_filename, size)
    font = ImageFont.truetype(str(font_path), size)

    line_widths = [int(round(font.getlength(ln))) for ln in lines]
    max_w = max(line_widths, default=size)
    pad = 16
    cw = max(32, max_w + pad * 2 + abs(shadow_dx) * 2)
    ch = max(32, line_height * len(lines) + size + pad * 2 + abs(shadow_dy) * 2)

    fg_mask = Image.new("L", (cw, ch), 0)
    fg_draw = ImageDraw.Draw(fg_mask)
    fg_draw.fontmode = "1"

    sh_mask = Image.new("L", (cw, ch), 0) if shadow else None
    sh_draw = ImageDraw.Draw(sh_mask) if sh_mask is not None else None
    if sh_draw is not None:
        sh_draw.fontmode = "1"

    for i, ln in enumerate(lines):
        if not ln:
            continue
        lw = line_widths[i]
        if align == "center":
            lx = pad + (max_w - lw) // 2
        elif align == "right":
            lx = pad + (max_w - lw)
        else:
            lx = pad
        ly = pad + i * line_height
        if sh_draw is not None:
            sh_draw.text((lx + shadow_dx, ly + shadow_dy), ln, font=font, fill=255)
        fg_draw.text((lx, ly), ln, font=font, fill=255)

    fg_arr = np.asarray(fg_mask, dtype=np.uint8) > 0
    out = np.zeros((ch, cw, 4), dtype=np.uint8)
    if sh_mask is not None:
        sh_arr = np.asarray(sh_mask, dtype=np.uint8) > 0
        out[sh_arr] = (shadow_rgb[0], shadow_rgb[1], shadow_rgb[2], shadow_alpha)
    out[fg_arr] = (color_rgb[0], color_rgb[1], color_rgb[2], alpha)

    ys, xs = np.where(out[..., 3] > 0)
    if len(xs) == 0:
        raise HTTPException(status_code=400, detail="当前字体未能渲染出可见像素，请检查字符或切换字体")
    cropped = out[int(ys.min()) : int(ys.max()) + 1, int(xs.min()) : int(xs.max()) + 1]
    buf = io.BytesIO()
    Image.fromarray(cropped, "RGBA").save(buf, format="PNG")
    return Response(content=buf.getvalue(), media_type="image/png")
