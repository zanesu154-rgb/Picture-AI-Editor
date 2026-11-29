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
    urls: list[str] = preset.get("download_urls") or []
    match_sub = preset.get("archive_match", "").lower()
    last_err = ""

    async with httpx.AsyncClient(follow_redirects=True, timeout=60.0) as client:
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
