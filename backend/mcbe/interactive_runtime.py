"""Universal Interactive MCBE Guidebook Runtime Extractor.

Supports BOTH major Bedrock guidebook architectures:
1. `mode = "ui_layers"`: Multi-controller Molang 2D/3D UI attachables (e.g., AdventureCraft)
2. `mode = "flipbook_3d"`: 3D Entity / Attachable flip-page books (e.g., More Biomes,
   SoulCraft, Instant Structures/BaDiErQi, Easy Build/QingSongJianZao, Build Your Vehicle/ZaiJuGongFang)
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from backend.mcbe.jsonc import parse_jsonc
from backend.mcbe.model3d_extractor import _extract_full_3d_geo

_PAGE_EQ_RE = re.compile(r"v\.page_idx\s*==\s*(\d+)")
_CAT_EQ_RE = re.compile(r"v\.category_idx\s*==\s*(\d+)")
_NATURAL_SPLIT_RE = re.compile(r"(\d+)")
_BOOK_KEYWORDS = (
    "guide", "book", "manual", "wiki", "codex", "journal", "almanac",
    "compendium", "menu", "gbook", "handbook", "tome", "grimoire",
)
_KNOWN_LOCALES = {
    "en", "en_us", "en_gb", "zh", "zh_cn", "zh_tw",
    "de", "fr", "es", "it", "ja", "jp", "ko", "kr",
    "pt", "ru", "tr", "pl", "nl", "sv", "da", "fi",
    "nb", "cs", "hu", "id", "uk", "vi", "th",
}


def _norm_tex(s: str) -> str:
    t = s.replace("\\", "/").strip()
    if t.startswith("./"):
        t = t[2:]
    if t.lower().endswith(".png"):
        t = t[:-4]
    return t


def _natural_key(text: str) -> list[Any]:
    return [int(tok) if tok.isdigit() else tok.lower() for tok in _NATURAL_SPLIT_RE.split(text)]


def _is_3d_geo(g: dict[str, Any]) -> bool:
    """Return True if the geometry is a real 3D model (not a flat 0..0.25 thick UI/image plane)."""
    thick_cubes = 0
    for bone in g.get("bones") or []:
        if not isinstance(bone, dict):
            continue
        for cube in bone.get("cubes") or []:
            if not isinstance(cube, dict):
                continue
            size = cube.get("size")
            if isinstance(size, list) and len(size) == 3:
                try:
                    if abs(float(size[2])) >= 0.5:
                        thick_cubes += 1
                        if thick_cubes >= 2:
                            return True
                except (TypeError, ValueError):
                    pass
    return False


def _parse_geo_hierarchy(geo_data: dict[str, Any]) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Extract 2D plane bone hierarchies AND full 3D BedrockGeo3D models per geometry id."""
    out_2d: dict[str, dict[str, Any]] = {}
    out_3d: dict[str, dict[str, Any]] = {}
    geos = geo_data.get("minecraft:geometry")
    if not isinstance(geos, list):
        return out_2d, out_3d
    for g in geos:
        if not isinstance(g, dict):
            continue
        desc = g.get("description")
        if not isinstance(desc, dict):
            continue
        gid = str(desc.get("identifier", "")).strip()
        if not gid:
            continue
        if _is_3d_geo(g):
            full_3d = _extract_full_3d_geo(geo_data, gid)
            if full_3d:
                out_3d[gid] = full_3d
            continue
        tw = int(desc.get("texture_width") or 64)
        th = int(desc.get("texture_height") or 64)
        if tw <= 0 or th <= 0:
            continue

        bones_out: dict[str, dict[str, Any]] = {}
        for bone in g.get("bones") or []:
            if not isinstance(bone, dict):
                continue
            bname = str(bone.get("name", ""))
            if not bname:
                continue
            parent = bone.get("parent")
            b_piv = bone.get("pivot") if isinstance(bone.get("pivot"), list) and len(bone["pivot"]) >= 2 else [0, 0, 0]
            b_rot = bone.get("rotation") if isinstance(bone.get("rotation"), list) and len(bone["rotation"]) >= 3 else [0, 0, 0]

            cubes_out: list[dict[str, Any]] = []
            for cube in bone.get("cubes") or []:
                if not isinstance(cube, dict):
                    continue
                origin = cube.get("origin")
                size = cube.get("size")
                if not (isinstance(origin, list) and len(origin) == 3 and isinstance(size, list) and len(size) == 3):
                    continue
                c_rot = cube.get("rotation") if isinstance(cube.get("rotation"), list) and len(cube["rotation"]) >= 3 else [0, 0, 0]
                c_piv = cube.get("pivot") if isinstance(cube.get("pivot"), list) and len(cube["pivot"]) >= 2 else b_piv
                uv = cube.get("uv")
                if not isinstance(uv, dict):
                    continue
                for face_name in ("north", "south"):
                    face = uv.get(face_name)
                    if not isinstance(face, dict):
                        continue
                    fuv = face.get("uv")
                    fsize = face.get("uv_size")
                    if (
                        isinstance(fuv, list)
                        and len(fuv) == 2
                        and isinstance(fsize, list)
                        and len(fsize) == 2
                    ):
                        try:
                            u, v = float(fuv[0]), float(fuv[1])
                            uw, vh = float(fsize[0]), float(fsize[1])
                        except (TypeError, ValueError):
                            continue
                        if abs(uw) > 0.01 and abs(vh) > 0.01:
                            flip_x = uw < 0
                            flip_y = vh < 0
                            if flip_x:
                                u += uw
                                uw = -uw
                            if flip_y:
                                v += vh
                                vh = -vh
                            cubes_out.append(
                                {
                                    "ox": float(origin[0]),
                                    "oy": float(origin[1]),
                                    "oz": float(origin[2]),
                                    "sx": float(size[0]),
                                    "sy": float(size[1]),
                                    "px": float(c_piv[0]),
                                    "py": float(c_piv[1]),
                                    "rz": float(c_rot[2]),
                                    "u": u,
                                    "v": v,
                                    "uw": uw,
                                    "vh": vh,
                                    "fx": flip_x,
                                    "fy": flip_y,
                                }
                            )
                            break

            bones_out[bname] = {
                "parent": str(parent) if isinstance(parent, str) else None,
                "px": float(b_piv[0]),
                "py": float(b_piv[1]),
                "rz": float(b_rot[2]),
                "cubes": cubes_out,
            }
        if bones_out:
            out_2d[gid] = {"tw": tw, "th": th, "bones": bones_out}
    return out_2d, out_3d


def _find_candidate_guidebooks(root_dir: Path) -> list[dict[str, Any]]:
    """Find ALL interactive guidebooks (both multi-controller attachables and 3D entity/attachable flipbooks)."""
    found: list[tuple[int, dict[str, Any]]] = []
    seen_ids: set[str] = set()

    for p in sorted(root_dir.rglob("*.json")):
        rel = p.relative_to(root_dir).as_posix().lower()
        is_attach = "/attachables/" in f"/{rel}" or rel.startswith("attachables/")
        is_entity = "/entity/" in f"/{rel}" or rel.startswith("entity/")
        if not (is_attach or is_entity):
            continue
        res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
        if not isinstance(res.data, dict):
            continue
        root_obj = res.data.get("minecraft:attachable") if is_attach else res.data.get("minecraft:client_entity")
        if not isinstance(root_obj, dict):
            continue
        desc = root_obj.get("description")
        if not isinstance(desc, dict):
            continue

        ident = str(desc.get("identifier", p.stem))
        if ident in seen_ids:
            continue
        rcs = desc.get("render_controllers") or []
        texs = desc.get("textures") or {}
        geos = desc.get("geometry") or {}
        if not isinstance(texs, dict) or not isinstance(geos, dict) or not geos:
            continue

        low_ident = ident.lower()
        tex_blob = " ".join(str(v).lower() for v in list(texs.values())[:20])
        is_book_named = any(k in low_ident for k in _BOOK_KEYWORDS) or any(
            k in tex_blob for k in ("guidebook", "guide_book", "book_page", "/pages/", "bony_menu", "info_book")
        )

        # Type A: Multi-controller UI attachable (e.g., AdventureCraft)
        if is_attach and len(rcs) >= 3 and len(texs) >= 3:
            seen_ids.add(ident)
            score = 200 + len(rcs) + len(texs)
            found.append((score, {"mode": "ui_layers", "desc": desc}))
            continue

        # Type B: 3D Entity or Attachable Flip-Page Book (e.g., More Biomes, SoulCraft, BaDiErQi, QingSongJianZao, ZaiJuGongFang)
        if is_book_named and len(texs) >= 2:
            # Skip tiny cover/icon/hand-prop entities if they aren't real multi-page books
            if any(x in low_ident for x in ("_cover", "_icon", "_hand")) and len(texs) < 5:
                continue
            # Also skip attachables whose primary geometry is a closed hand-held prop (`_hand`)
            geo_blob = " ".join(str(v).lower() for v in geos.values())
            if "_hand" in geo_blob and len(texs) <= 3:
                continue
            seen_ids.add(ident)
            score = 100 + len(texs)
            found.append((score, {"mode": "flipbook_3d", "desc": desc}))

    found.sort(key=lambda x: -x[0])
    return [item for _, item in found]


def _resolve_tex_entry(tex_path: str, tex_lookup: dict[str, dict[str, Any]]) -> dict[str, Any] | None:
    norm = _norm_tex(tex_path).lower()
    if norm in tex_lookup:
        return tex_lookup[norm]
    for k, v in tex_lookup.items():
        if k.endswith("/" + norm) or norm.endswith("/" + k):
            return v
    return None


def list_interactive_guidebook_items(
    root_dir: Path,
    tex_lookup: dict[str, dict[str, Any]],
    lang_entries: list[dict[str, str]],
) -> list[dict[str, Any]]:
    """Return lightweight list of triggerable guidebook items (both UI-layer & 3D flipbook types)."""
    lang_by_key = {e.get("key", "").lower(): (e.get("zh") or e.get("en") or "") for e in lang_entries}
    items: list[dict[str, Any]] = []

    for cand in _find_candidate_guidebooks(root_dir):
        desc = cand["desc"]
        mode = cand["mode"]
        ident = str(desc.get("identifier", "guidebook"))
        short = ident.split(":")[-1]
        display_name = (
            lang_by_key.get(f"item.{ident}.name".lower())
            or lang_by_key.get(f"entity.{ident}.name".lower())
            or lang_by_key.get(f"item.{short}.name".lower())
            or lang_by_key.get(f"item.{ident}".lower())
            or short
        )
        display_name = re.split(r"~LINEBREAK~|\\n|\n", display_name, maxsplit=1)[0]
        display_name = re.sub(r"§[0-9a-zA-Z]", "", display_name).strip() or short

        # Try to find item icon texture
        icon_tex_id: str | None = None
        att_tex = desc.get("textures") or {}
        icon_cands = []
        if isinstance(att_tex.get("item"), str):
            icon_cands.append(_norm_tex(att_tex["item"]).lower())
        icon_cands.append(f"textures/items/{short}".lower())
        for c in icon_cands:
            if c in tex_lookup:
                icon_tex_id = tex_lookup[c]["id"]
                break
        if not icon_tex_id:
            for k, v in tex_lookup.items():
                if f"/items/{short.lower()}" in f"/{k}" or k.endswith(f"/{short.lower()}"):
                    icon_tex_id = v["id"]
                    break

        items.append(
            {
                "identifier": ident,
                "display_name": display_name,
                "icon_texture_id": icon_tex_id,
                "mode": mode,
            }
        )
    return items


def _extract_vec3_pose(val: Any) -> list[float] | None:
    """Extract a static or final-keyframe [x, y, z] numeric vector from a Bedrock animation property."""
    if isinstance(val, list) and len(val) == 3:
        try:
            return [float(val[0]), float(val[1]), float(val[2])]
        except (TypeError, ValueError):
            return None
    if isinstance(val, dict) and val:
        # Pick the last numeric timestamp keyframe (opened state)
        best_ts = -1.0
        best_v: Any = None
        for k, v in val.items():
            try:
                ts = float(k)
            except (TypeError, ValueError):
                continue
            if ts >= best_ts:
                best_ts = ts
                best_v = v
        if isinstance(best_v, dict):
            best_v = best_v.get("post") or best_v.get("pre")
        if isinstance(best_v, list) and len(best_v) == 3:
            try:
                return [float(best_v[0]), float(best_v[1]), float(best_v[2])]
            except (TypeError, ValueError):
                return None
    return None


def _apply_open_book_pose(root_dir: Path, desc: dict[str, Any], geometry_3d: dict[str, Any]) -> None:
    """Find an 'open' or 'idle' animation for a 3D book and apply its final bone rotations so the book opens flat."""
    anims_map = desc.get("animations")
    if not isinstance(anims_map, dict) or not anims_map:
        return
    # Prefer animations named open / read / idle / book (avoid close, flip, sound, hold, fly)
    preferred: list[str] = []
    for ak, av in anims_map.items():
        if not isinstance(av, str):
            continue
        low = f"{ak} {av}".lower()
        if any(bad in low for bad in ("close", "flip", "sound", "hold_", "fly", "intro")):
            continue
        if any(good in low for good in ("open", "idle", "read", "spread", ".book")):
            preferred.append(av)
    if not preferred:
        return

    # Prioritize 'open' over 'idle'
    preferred.sort(key=lambda s: (0 if "open" in s.lower() else 1))
    bone_by_name = {b["name"]: b for b in geometry_3d.get("bones") or []}

    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/animations/" not in f"/{rel}" and not rel.startswith("animations/"):
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        if not any(aid in txt for aid in preferred):
            continue
        res = parse_jsonc(txt)
        anims = (res.data or {}).get("animations") if isinstance(res.data, dict) else None
        if not isinstance(anims, dict):
            continue
        for aid in preferred:
            aobj = anims.get(aid)
            if not isinstance(aobj, dict):
                continue
            bones_anim = aobj.get("bones")
            if not isinstance(bones_anim, dict):
                continue
            applied = False
            for bname, bprops in bones_anim.items():
                if bname not in bone_by_name or not isinstance(bprops, dict):
                    continue
                rot = _extract_vec3_pose(bprops.get("rotation"))
                if rot:
                    cur = bone_by_name[bname]["rotation"]
                    bone_by_name[bname]["rotation"] = [cur[0] + rot[0], cur[1] + rot[1], cur[2] + rot[2]]
                    applied = True
            if applied:
                return


def _extract_flipbook_bundle(
    root_dir: Path,
    desc: dict[str, Any],
    tex_lookup: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Build a `flipbook_3d` runtime bundle for 3D entity/attachable flip-page books."""
    ident = str(desc.get("identifier", "guidebook"))
    textures: dict[str, str] = desc.get("textures") or {}
    geometries: dict[str, str] = desc.get("geometry") or {}

    # Pick primary 3D page geometry (`pages` > `default` > first non-empty)
    geo_id = ""
    for pref in ("pages", "default", "book"):
        if isinstance(geometries.get(pref), str) and geometries[pref]:
            geo_id = geometries[pref]
            break
    if not geo_id:
        for gv in geometries.values():
            if isinstance(gv, str) and gv:
                geo_id = gv
                break

    geometry_3d: dict[str, Any] | None = None
    if geo_id:
        for p in root_dir.rglob("*.json"):
            rel = p.relative_to(root_dir).as_posix().lower()
            if not (rel.endswith(".geo.json") or "/models/" in f"/{rel}" or rel.startswith("models/")):
                continue
            txt = p.read_text(encoding="utf-8", errors="replace")
            if geo_id not in txt:
                continue
            res = parse_jsonc(txt)
            if isinstance(res.data, dict):
                geometry_3d = _extract_full_3d_geo(res.data, geo_id)
                if geometry_3d:
                    _apply_open_book_pose(root_dir, desc, geometry_3d)
                    break

    # Collect page textures (filtering out UI cursor/highlight/empty helpers)
    skip_keys = {"cursor", "cursor_open", "cursor_point", "cursor_pad", "highlight", "keys", "empty", "icon"}
    pages: list[dict[str, Any]] = []
    locales_found: set[str] = set()

    for tk, tv in textures.items():
        if not isinstance(tv, str) or tk.lower() in skip_keys:
            continue
        tinfo = _resolve_tex_entry(tv, tex_lookup)
        if not tinfo:
            continue
        parts = tinfo["pack_rel_path"].lower().split("/")
        locale = "default"
        for seg in parts[:-1]:
            if seg in _KNOWN_LOCALES:
                locale = seg
                break
        locales_found.add(locale)
        pages.append(
            {
                "key": tk,
                "label": Path(tinfo["pack_rel_path"]).stem,
                "texture_id": tinfo["id"],
                "pack_rel_path": tinfo["pack_rel_path"],
                "width": tinfo["width"],
                "height": tinfo["height"],
                "active_version_id": tinfo.get("active_version_id"),
                "locale": locale,
            }
        )

    pages.sort(key=lambda x: (x["locale"], _natural_key(x["label"]), _natural_key(x["key"])))
    locales_sorted = sorted(locales_found)
    # Prefer English or Chinese or default as initial locale
    default_locale = (
        "en" if "en" in locales_found
        else ("zh" if "zh" in locales_found else ("default" if "default" in locales_found else (locales_sorted[0] if locales_sorted else "default")))
    )

    return {
        "mode": "flipbook_3d",
        "identifier": ident,
        "geometry_3d": geometry_3d,
        "pages": pages,
        "locales": locales_sorted,
        "default_locale": default_locale,
    }


def extract_interactive_guidebook(
    root_dir: Path,
    tex_lookup: dict[str, dict[str, Any]],
    identifier: str | None = None,
) -> dict[str, Any] | None:
    """Find and bundle an interactive guidebook (either `ui_layers` or `flipbook_3d`)."""
    candidates = _find_candidate_guidebooks(root_dir)
    if not candidates:
        return None
    picked = None
    if identifier:
        for c in candidates:
            if str(c["desc"].get("identifier", "")) == identifier:
                picked = c
                break
    if picked is None:
        picked = candidates[0]

    if picked["mode"] == "flipbook_3d":
        return _extract_flipbook_bundle(root_dir, picked["desc"], tex_lookup)

    best_att = picked["desc"]
    ident = str(best_att.get("identifier", "guidebook"))
    att_textures: dict[str, str] = best_att.get("textures") or {}
    att_geometries: dict[str, str] = best_att.get("geometry") or {}
    att_animations: dict[str, str] = best_att.get("animations") or {}
    att_rcs = best_att.get("render_controllers") or []

    textures_map: dict[str, dict[str, Any]] = {}
    for tk, tv in att_textures.items():
        if not isinstance(tv, str):
            continue
        found = _resolve_tex_entry(tv, tex_lookup)
        if found:
            textures_map[tk] = found

    rc_defs: dict[str, dict[str, Any]] = {}
    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/render_controllers/" not in f"/{rel}" and not rel.startswith("render_controllers/"):
            continue
        res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
        if isinstance(res.data, dict) and isinstance(res.data.get("render_controllers"), dict):
            rc_defs.update(res.data["render_controllers"])

    resolved_rcs: list[dict[str, Any]] = []
    used_geo_ids: set[str] = set()
    page_max = 0
    cat_counts: dict[int, int] = {}
    entry_counts: dict[str, int] = {}

    for rc_entry in att_rcs:
        if isinstance(rc_entry, str):
            rc_id, cond = rc_entry, "1"
        elif isinstance(rc_entry, dict) and rc_entry:
            rc_id, cond = next(iter(rc_entry.items()))
            cond = str(cond)
        else:
            continue

        if rc_id.endswith(".item") or cond.strip() == "v.show_item":
            continue

        rc_def = rc_defs.get(rc_id)
        if not isinstance(rc_def, dict):
            continue

        arrays = rc_def.get("arrays") if isinstance(rc_def.get("arrays"), dict) else {}
        tex_arrays: dict[str, list[str]] = {}
        for ak, av in (arrays.get("textures") or {}).items():
            if isinstance(av, list):
                tex_arrays[ak] = [str(x).split(".", 1)[1] if "." in str(x) else str(x) for x in av]

        geo_arrays: dict[str, list[str]] = {}
        for ak, av in (arrays.get("geometries") or {}).items():
            if isinstance(av, list):
                resolved_list: list[str] = []
                for x in av:
                    gk = str(x).split(".", 1)[1] if "." in str(x) else str(x)
                    gid = att_geometries.get(gk, "")
                    resolved_list.append(gid)
                    if gid:
                        used_geo_ids.add(gid)
                geo_arrays[ak] = resolved_list

        geo_expr = str(rc_def.get("geometry") or "")
        geo_resolved = ""
        if geo_expr.lower().startswith("geometry."):
            gk = geo_expr.split(".", 1)[1]
            geo_resolved = att_geometries.get(gk, "")
            if geo_resolved:
                used_geo_ids.add(geo_resolved)
        else:
            geo_resolved = geo_expr

        tex_exprs = [str(t) for t in (rc_def.get("textures") or [])]

        pm = _PAGE_EQ_RE.search(cond)
        cm = _CAT_EQ_RE.search(cond)
        if pm:
            p_idx = int(pm.group(1))
            page_max = max(page_max, p_idx)
            if cm:
                c_idx = int(cm.group(1))
                cat_counts[p_idx] = max(cat_counts.get(p_idx, 0), c_idx + 1)
                for arr_vals in geo_arrays.values():
                    if len(arr_vals) > 0:
                        key = f"{p_idx}:{c_idx}"
                        entry_counts[key] = max(entry_counts.get(key, 0), len(arr_vals))
            else:
                for arr_vals in tex_arrays.values():
                    if len(arr_vals) > 0:
                        cat_counts[p_idx] = max(cat_counts.get(p_idx, 0), len(arr_vals))

        if "categories" in rc_id:
            for arr_vals in tex_arrays.values():
                page_max = max(page_max, len(arr_vals) - 1)

        resolved_rcs.append(
            {
                "id": rc_id,
                "condition": cond,
                "geometry": geo_resolved,
                "textures": tex_exprs,
                "tex_arrays": tex_arrays,
                "geo_arrays": geo_arrays,
                "part_visibility": rc_def.get("part_visibility") or [],
            }
        )

    ui_bone_anims: dict[str, dict[str, Any]] = {}
    wanted_anim_ids = {
        v for k, v in att_animations.items()
        if isinstance(v, str) and ("selection." in k or "guidebook_ui.selection" in v or k == "scale" or v.endswith(".scale"))
    }
    if wanted_anim_ids:
        for p in root_dir.rglob("*.animation.json"):
            txt = p.read_text(encoding="utf-8", errors="replace")
            if not any(aid in txt for aid in wanted_anim_ids):
                continue
            res = parse_jsonc(txt)
            anims = (res.data or {}).get("animations") if isinstance(res.data, dict) else None
            if not isinstance(anims, dict):
                continue
            for aid in wanted_anim_ids:
                anim_obj = anims.get(aid)
                if not isinstance(anim_obj, dict):
                    continue
                is_scale_anim = aid.endswith(".scale")
                for bname, bprops in (anim_obj.get("bones") or {}).items():
                    if not isinstance(bprops, dict):
                        continue
                    if is_scale_anim and bname != "background_scrolling":
                        continue
                    entry = ui_bone_anims.setdefault(bname, {})
                    if "scale" in bprops:
                        entry["scale"] = bprops["scale"]
                    if "position" in bprops:
                        entry["position"] = bprops["position"]

    geo_data: dict[str, dict[str, Any]] = {}
    geo_data_3d: dict[str, dict[str, Any]] = {}
    if used_geo_ids:
        for p in root_dir.rglob("*.geo.json"):
            txt = p.read_text(encoding="utf-8", errors="replace")
            if not any(gid in txt for gid in used_geo_ids):
                continue
            res = parse_jsonc(txt)
            if isinstance(res.data, dict):
                parsed_2d, parsed_3d = _parse_geo_hierarchy(res.data)
                for gid, gval in parsed_2d.items():
                    if gid in used_geo_ids:
                        geo_data[gid] = gval
                for gid, gval in parsed_3d.items():
                    if gid in used_geo_ids:
                        geo_data_3d[gid] = gval

    return {
        "mode": "ui_layers",
        "identifier": ident,
        "textures": textures_map,
        "render_controllers": resolved_rcs,
        "bone_animations": ui_bone_anims,
        "geometries": geo_data,
        "geometries_3d": geo_data_3d,
        "nav": {
            "page_count": max(1, page_max + 1),
            "category_counts": cat_counts,
            "entry_counts": entry_counts,
        },
    }
