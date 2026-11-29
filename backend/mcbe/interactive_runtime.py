"""Interactive MCBE Attachable Guidebook Runtime Extractor.

Parses attachables, render_controllers, animation_controllers, UI animations,
and `.geo.json` bone hierarchies into a compact JSON bundle that the frontend
can simulate in real time with keyboard/touch controls and Molang evaluation.
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from backend.mcbe.jsonc import parse_jsonc
from backend.mcbe.model3d_extractor import _extract_full_3d_geo

_PAGE_EQ_RE = re.compile(r"v\.page_idx\s*==\s*(\d+)")
_CAT_EQ_RE = re.compile(r"v\.category_idx\s*==\s*(\d+)")


def _norm_tex(s: str) -> str:
    t = s.replace("\\", "/").strip()
    if t.startswith("./"):
        t = t[2:]
    if t.lower().endswith(".png"):
        t = t[:-4]
    return t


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


def _find_candidate_attachables(root_dir: Path) -> list[dict[str, Any]]:
    """Find all attachables that look like interactive guidebooks/menus."""
    found: list[tuple[int, dict[str, Any]]] = []
    for p in sorted(root_dir.rglob("*.json")):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/attachables/" not in f"/{rel}" and not rel.startswith("attachables/"):
            continue
        res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
        if not isinstance(res.data, dict):
            continue
        att = res.data.get("minecraft:attachable")
        if not isinstance(att, dict):
            continue
        desc = att.get("description")
        if not isinstance(desc, dict):
            continue
        rcs = desc.get("render_controllers") or []
        texs = desc.get("textures") or {}
        if len(rcs) >= 3 and len(texs) >= 3:
            ident = str(desc.get("identifier", p.stem))
            score = len(rcs) + len(texs) + (
                100 if any(k in ident.lower() for k in ("guide", "book", "wiki", "codex", "manual")) else 0
            )
            found.append((score, desc))
    found.sort(key=lambda x: -x[0])
    return [d for _, d in found]


def list_interactive_guidebook_items(
    root_dir: Path,
    tex_lookup: dict[str, dict[str, Any]],
    lang_entries: list[dict[str, str]],
) -> list[dict[str, Any]]:
    """Return lightweight list of triggerable guidebook items with Chinese display name & icon."""
    lang_by_key = {e.get("key", "").lower(): (e.get("zh") or e.get("en") or "") for e in lang_entries}
    items: list[dict[str, Any]] = []

    for desc in _find_candidate_attachables(root_dir):
        ident = str(desc.get("identifier", "guidebook"))
        short = ident.split(":")[-1]
        # Resolve friendly Chinese name from .lang
        display_name = (
            lang_by_key.get(f"item.{ident}.name".lower())
            or lang_by_key.get(f"item.{short}.name".lower())
            or lang_by_key.get(f"item.{ident}".lower())
            or short
        )
        # Strip MCBE § formatting codes and ~LINEBREAK~ / newline lore suffixes
        display_name = re.split(r"~LINEBREAK~|\\n|\n", display_name, maxsplit=1)[0]
        display_name = re.sub(r"§[0-9a-zA-Z]", "", display_name).strip() or short

        # Try to find item icon texture
        icon_tex_id: str | None = None
        att_tex = desc.get("textures") or {}
        candidates = []
        if isinstance(att_tex.get("item"), str):
            candidates.append(_norm_tex(att_tex["item"]).lower())
        candidates.append(f"textures/items/{short}".lower())
        for c in candidates:
            if c in tex_lookup:
                icon_tex_id = tex_lookup[c]["id"]
                break
        if not icon_tex_id:
            for k, v in tex_lookup.items():
                if k.endswith(f"/items/{short.lower()}"):
                    icon_tex_id = v["id"]
                    break

        items.append(
            {
                "identifier": ident,
                "display_name": display_name,
                "icon_texture_id": icon_tex_id,
            }
        )
    return items


def extract_interactive_guidebook(
    root_dir: Path,
    tex_lookup: dict[str, dict[str, Any]],
    identifier: str | None = None,
) -> dict[str, Any] | None:
    """Find and bundle an interactive attachable guidebook for real-time browser simulation."""
    candidates = _find_candidate_attachables(root_dir)
    if not candidates:
        return None
    best_att: dict[str, Any] | None = None
    if identifier:
        for d in candidates:
            if str(d.get("identifier", "")) == identifier:
                best_att = d
                break
    if best_att is None:
        best_att = candidates[0]

    ident = str(best_att.get("identifier", "guidebook"))
    att_textures: dict[str, str] = best_att.get("textures") or {}
    att_geometries: dict[str, str] = best_att.get("geometry") or {}
    att_animations: dict[str, str] = best_att.get("animations") or {}
    att_rcs = best_att.get("render_controllers") or []

    # Map texture short key -> DB texture metadata
    textures_map: dict[str, dict[str, Any]] = {}
    for tk, tv in att_textures.items():
        if not isinstance(tv, str):
            continue
        norm = _norm_tex(tv).lower()
        found = tex_lookup.get(norm)
        if not found:
            for k, v in tex_lookup.items():
                if k.endswith("/" + norm) or norm.endswith("/" + k):
                    found = v
                    break
        if found:
            textures_map[tk] = found

    # 2. Load all render_controllers definitions
    rc_defs: dict[str, dict[str, Any]] = {}
    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/render_controllers/" not in f"/{rel}" and not rel.startswith("render_controllers/"):
            continue
        res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
        if isinstance(res.data, dict) and isinstance(res.data.get("render_controllers"), dict):
            rc_defs.update(res.data["render_controllers"])

    # Resolve attachable render_controllers in exact draw order
    resolved_rcs: list[dict[str, Any]] = []
    used_geo_ids: set[str] = set()
    page_max = 0
    cat_counts: dict[int, int] = {}
    entry_counts: dict[str, int] = {}  # "page:cat" -> count

    for rc_entry in att_rcs:
        if isinstance(rc_entry, str):
            rc_id, cond = rc_entry, "1"
        elif isinstance(rc_entry, dict) and rc_entry:
            rc_id, cond = next(iter(rc_entry.items()))
            cond = str(cond)
        else:
            continue

        # Skip the held 3D item controller (we are simulating the opened guidebook screen!)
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

        # Infer navigation structure (pages, categories per page, entries per category)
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
                # e.g. entries.1 with Array.textures[v.category_idx]
                for arr_vals in tex_arrays.values():
                    if len(arr_vals) > 0:
                        cat_counts[p_idx] = max(cat_counts.get(p_idx, 0), len(arr_vals))

        # Check categories controller for total page count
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

    # 3. Extract UI selection animations (tabs, categories, entries) + background_scrolling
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
                    # From global scale anim, only take background_scrolling (skip 200x background_far & 0.7 global scale)
                    if is_scale_anim and bname != "background_scrolling":
                        continue
                    entry = ui_bone_anims.setdefault(bname, {})
                    if "scale" in bprops:
                        entry["scale"] = bprops["scale"]
                    if "position" in bprops:
                        entry["position"] = bprops["position"]

    # 4. Parse only the referenced .geo.json files (separating 2D UI planes from 3D models)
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
