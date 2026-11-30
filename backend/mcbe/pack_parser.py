"""MCBE addon/resource-pack importer and scanner.

Supports .mcaddon (including nested .mcpack/.zip), .mcpack, .zip, and local unpacked directories.
Runs JSONC UI inheritance resolution, entity guidebook detection, .lang extraction, and smart triage.
"""
from __future__ import annotations

import json
import shutil
import uuid
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from PIL import Image

from backend.mcbe.geo_resolver import GeoTextureInfo, build_geo_uv_slices, resolve_geo_textures
from backend.mcbe.jsonc import parse_jsonc
from backend.mcbe.lang_parser import LangEntry, scan_lang_files
from backend.mcbe.triage import EntityTextureRef, scan_entity_textures, triage_texture
from backend.mcbe.ui_resolver import TextureUiUsage, resolve_ui_textures


@dataclass
class ScannedTexture:
    id: str
    rel_path: str
    pack_rel_path: str
    width: int
    height: int
    source_kind: str
    triage_level: str
    triage_score: float
    triage_reason: str
    uv_slices: list[dict[str, Any]] = field(default_factory=list)
    backdrop_texture_id: str | None = None


@dataclass
class PackScanResult:
    textures: list[ScannedTexture]
    lang_entries: list[LangEntry]
    diagnostics: list[str]
    nested_archives: list[dict[str, str]]
    stats: dict[str, int]


def _safe_extract_zip(zip_path: Path, dest_dir: Path) -> None:
    dest_resolved = dest_dir.resolve()
    with zipfile.ZipFile(zip_path, "r") as zf:
        for member in zf.infolist():
            if member.is_dir():
                continue
            # Normalize Windows backslashes and prevent zip-slip
            norm = member.filename.replace("\\", "/").lstrip("/")
            if not norm or ".." in Path(norm).parts:
                continue
            target = (dest_resolved / norm).resolve()
            if not str(target).startswith(str(dest_resolved)):
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(member, "r") as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst)


def unpack_archive_to_dir(archive_path: Path, dest_dir: Path) -> list[dict[str, str]]:
    """Extract .mcaddon/.mcpack/.zip into dest_dir, expanding any nested .mcpack/.zip inside .mcaddon."""
    dest_dir.mkdir(parents=True, exist_ok=True)
    _safe_extract_zip(archive_path, dest_dir)

    nested_archives: list[dict[str, str]] = []
    # Check for nested .mcpack or .zip inside a .mcaddon
    for nested in sorted(dest_dir.rglob("*")):
        if nested.is_file() and nested.suffix.lower() in (".mcpack", ".zip"):
            rel_orig = nested.relative_to(dest_dir).as_posix()
            extract_folder = nested.parent / f"__nested__{nested.stem}"
            try:
                _safe_extract_zip(nested, extract_folder)
                nested_archives.append({
                    "original_archive": rel_orig,
                    "extracted_dir": extract_folder.relative_to(dest_dir).as_posix(),
                })
                nested.unlink()
            except zipfile.BadZipFile:
                continue
    return nested_archives


def copy_directory_to_workspace(src_dir: Path, dest_dir: Path) -> None:
    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    shutil.copytree(src_dir, dest_dir)


def _extract_pack_rel_path(rel_posix: str) -> str:
    """Extract the resource-pack-relative path starting from `textures/` if present."""
    parts = rel_posix.split("/")
    for i, part in enumerate(parts):
        if part.lower() == "textures":
            return "/".join(parts[i:])
    return rel_posix


def _lookup_usage(
    pack_rel_path: str,
    ui_usages: dict[str, TextureUiUsage],
) -> TextureUiUsage | None:
    stem = pack_rel_path[:-4] if pack_rel_path.lower().endswith(".png") else pack_rel_path
    if stem in ui_usages:
        return ui_usages[stem]
    low = stem.lower()
    for k, v in ui_usages.items():
        if k.lower() == low or low.endswith("/" + k.lower()):
            return v
    return None


def _lookup_entity_refs(
    pack_rel_path: str,
    entity_refs: dict[str, list[EntityTextureRef]],
) -> list[EntityTextureRef] | None:
    stem = pack_rel_path[:-4] if pack_rel_path.lower().endswith(".png") else pack_rel_path
    if stem in entity_refs:
        return entity_refs[stem]
    low = stem.lower()
    for k, v in entity_refs.items():
        if k.lower() == low or low.endswith("/" + k.lower()):
            return v
    return None


def _lookup_geo_info(
    pack_rel_path: str,
    geo_infos: dict[str, GeoTextureInfo],
) -> GeoTextureInfo | None:
    stem = pack_rel_path[:-4] if pack_rel_path.lower().endswith(".png") else pack_rel_path
    if stem in geo_infos:
        return geo_infos[stem]
    low = stem.lower()
    for k, v in geo_infos.items():
        if k.lower() == low or low.endswith("/" + k.lower()):
            return v
    return None


def _has_nineslice_sidecar(png_path: Path) -> bool:
    sidecar = png_path.with_suffix(".json")
    if not sidecar.exists():
        return False
    res = parse_jsonc(sidecar.read_text(encoding="utf-8", errors="replace"))
    if isinstance(res.data, dict) and res.data.get("nineslice_size") is not None:
        return True
    return False


def scan_pack_directory(
    root_dir: Path,
    nested_archives: list[dict[str, str]] | None = None,
) -> PackScanResult:
    """Scan an unpacked MCBE addon directory for textures, UV slices, entity/attachable books, and .lang entries."""
    ui_usages, diagnostics = resolve_ui_textures(root_dir)
    entity_refs = scan_entity_textures(root_dir)
    geo_infos, geo_boxes = resolve_geo_textures(root_dir)
    lang_entries = scan_lang_files(root_dir)

    textures: list[ScannedTexture] = []
    counts = {"total": 0, "must_localize": 0, "review_needed": 0, "skip_suggested": 0}
    backdrop_ref_by_tid: dict[str, str] = {}
    stem_to_tid: dict[str, str] = {}

    # Pre-scan sibling subdirectories so 2-letter creator namespaces (e.g. `ac/nl/` = Norse Legends)
    # are NOT mistaken for non-English locale folders unless sibling locales (e.g. `en`, `de`, `ja`) exist.
    from backend.mcbe.triage import _OTHER_LOCALE_SEGMENTS

    _ALL_LOCALE_TAGS = _OTHER_LOCALE_SEGMENTS | {"en", "en_us", "en_gb", "zh", "zh_cn", "zh_tw"}
    png_paths = [p for p in sorted(root_dir.rglob("*.png")) if p.is_file()]
    parent_to_children: dict[str, set[str]] = {}
    for pp in png_paths:
        pr = _extract_pack_rel_path(pp.relative_to(root_dir).as_posix()).lower()
        segs = pr.split("/")[:-1]
        for idx in range(len(segs)):
            parent_to_children.setdefault("/".join(segs[:idx]), set()).add(segs[idx])

    for png_path in png_paths:
        rel_posix = png_path.relative_to(root_dir).as_posix()
        pack_rel = _extract_pack_rel_path(rel_posix)

        confirmed_non_en: str | None = None
        segs_low = pack_rel.lower().split("/")[:-1]
        for idx, seg in enumerate(segs_low):
            if seg in _OTHER_LOCALE_SEGMENTS:
                siblings = parent_to_children.get("/".join(segs_low[:idx]), set())
                if len(siblings & _ALL_LOCALE_TAGS) >= 2:
                    confirmed_non_en = seg
                    break

        try:
            with Image.open(png_path) as img:
                w, h = img.size
                ui_usage = _lookup_usage(pack_rel, ui_usages)
                ent_refs = _lookup_entity_refs(pack_rel, entity_refs)
                geo_info = _lookup_geo_info(pack_rel, geo_infos)
                has_nine = _has_nineslice_sidecar(png_path)
                triage = triage_texture(pack_rel, img, ui_usage, ent_refs, has_nine, confirmed_non_en)
        except Exception as exc:
            diagnostics.append(f"无法读取贴图 {rel_posix}: {exc}")
            continue

        slices = [s.to_dict() for s in ui_usage.slices] if ui_usage else []
        source_kind = triage.source_kind
        triage_level = triage.triage_level
        triage_score = triage.score
        triage_reason = triage.reason

        if geo_info and geo_info.is_attachable_guidebook:
            source_kind = "entity_model"
            if not slices and geo_info.geo_ids:
                g_slices = build_geo_uv_slices(geo_info.geo_ids, geo_boxes, w, h)
                slices = [s.to_dict() for s in g_slices]
            if triage_level == "review_needed" and (slices or max(w, h) >= 256):
                triage_level = "must_localize"
                triage_score = max(triage_score, 72.0)
            if "实体图鉴" not in triage_reason and "附着图鉴" not in triage_reason:
                triage_reason = f"附着图鉴模型 ({next(iter(geo_info.attachable_ids))})；" + triage_reason

        tid = uuid.uuid4().hex[:12]
        stem = pack_rel[:-4] if pack_rel.lower().endswith(".png") else pack_rel
        stem_to_tid[stem.lower()] = tid
        if geo_info and geo_info.backdrop_ref:
            backdrop_ref_by_tid[tid] = geo_info.backdrop_ref.lower()

        textures.append(
            ScannedTexture(
                id=tid,
                rel_path=rel_posix,
                pack_rel_path=pack_rel,
                width=w,
                height=h,
                source_kind=source_kind,
                triage_level=triage_level,
                triage_score=triage_score,
                triage_reason=triage_reason,
                uv_slices=slices,
            )
        )
        counts["total"] += 1
        counts[triage_level] += 1

    # Link backdrop_texture_id (for transparent text sheets layered over a shared background)
    for tex in textures:
        bref = backdrop_ref_by_tid.get(tex.id)
        if bref and bref in stem_to_tid:
            tex.backdrop_texture_id = stem_to_tid[bref]
        else:
            # Fallback: check for sibling background.png in the same folder
            parent = tex.pack_rel_path.rsplit("/", 1)[0] if "/" in tex.pack_rel_path else ""
            if parent and not tex.pack_rel_path.lower().endswith("/background.png"):
                sib = f"{parent}/background".lower()
                if sib in stem_to_tid:
                    tex.backdrop_texture_id = stem_to_tid[sib]

    order = {"must_localize": 0, "review_needed": 1, "skip_suggested": 2}
    textures.sort(key=lambda t: (order.get(t.triage_level, 9), -t.triage_score, t.pack_rel_path))

    return PackScanResult(
        textures=textures,
        lang_entries=lang_entries,
        diagnostics=diagnostics,
        nested_archives=nested_archives or [],
        stats=counts,
    )
