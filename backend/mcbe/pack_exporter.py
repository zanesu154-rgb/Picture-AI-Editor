"""Lossless MCBE pack exporter (.mcaddon / .zip / standalone override .mcpack)."""
from __future__ import annotations

import io
import json
import uuid
import zipfile
from pathlib import Path


def export_full_pack(
    root_dir: Path,
    replacements: dict[str, Path],
    nested_archives: list[dict[str, str]],
    out_path: Path,
) -> Path:
    """Export the full addon/pack preserving original structure, replacing localized PNGs.

    `replacements` maps `rel_path` (relative to `root_dir`, posix) -> localized PNG Path.
    If the original .mcaddon had nested .mcpack files, they are re-zipped into their
    original relative archive paths.
    """
    out_path.parent.mkdir(parents=True, exist_ok=True)
    nested_dir_map = {item["extracted_dir"]: item["original_archive"] for item in nested_archives}

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        # 1. Re-pack nested archives first
        for extracted_rel, orig_archive_rel in nested_dir_map.items():
            sub_root = root_dir / extracted_rel
            if not sub_root.exists():
                continue
            buf = io.BytesIO()
            with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as sub_zf:
                for f in sorted(sub_root.rglob("*")):
                    if not f.is_file():
                        continue
                    rel_to_root = f.relative_to(root_dir).as_posix()
                    rel_in_sub = f.relative_to(sub_root).as_posix()
                    src_file = replacements.get(rel_to_root, f)
                    sub_zf.write(src_file, arcname=rel_in_sub)
            zf.writestr(orig_archive_rel, buf.getvalue())

        # 2. Pack all remaining non-nested files
        nested_prefixes = tuple(d + "/" for d in nested_dir_map.keys())
        for f in sorted(root_dir.rglob("*")):
            if not f.is_file():
                continue
            rel_posix = f.relative_to(root_dir).as_posix()
            if nested_prefixes and rel_posix.startswith(nested_prefixes):
                continue
            src_file = replacements.get(rel_posix, f)
            zf.write(src_file, arcname=rel_posix)

    return out_path


def export_override_mcpack(
    pack_name: str,
    pack_rel_replacements: dict[str, Path],
    out_path: Path,
) -> Path:
    """Export a lightweight standalone .mcpack containing only localized textures + manifest.json."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    manifest = {
        "format_version": 2,
        "header": {
            "name": f"{pack_name} - 中文贴图汉化包",
            "description": "由 Picture-AI-Editor (MCBE 图鉴与 UI 贴图 AI 汉化工作台) 生成",
            "uuid": str(uuid.uuid4()),
            "version": [1, 0, 0],
            "min_engine_version": [1, 20, 0],
        },
        "modules": [
            {
                "type": "resources",
                "uuid": str(uuid.uuid4()),
                "version": [1, 0, 0],
            }
        ],
    }

    with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        for pack_rel, png_path in sorted(pack_rel_replacements.items()):
            zf.write(png_path, arcname=pack_rel)

    return out_path
