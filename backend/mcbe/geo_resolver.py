"""MCBE Attachable / Entity Render-Controller & Geometry (.geo.json) UV Resolver.

Handles Bedrock guidebooks implemented as 3D attachables or entities (e.g. AdventureCraft),
where transparent text sheets are mapped onto `.geo.json` bones and layered over a shared
`background` texture.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from backend.mcbe.jsonc import parse_jsonc
from backend.mcbe.ui_resolver import UvSlice


@dataclass
class GeoTextureInfo:
    texture_ref: str
    attachable_ids: set[str] = field(default_factory=set)
    geo_ids: set[str] = field(default_factory=set)
    backdrop_ref: str | None = None
    is_attachable_guidebook: bool = False


def _norm_tex(s: str) -> str:
    t = s.replace("\\", "/").strip()
    if t.startswith("./"):
        t = t[2:]
    if t.lower().endswith(".png"):
        t = t[:-4]
    return t


def _extract_geo_boxes(
    geo_data: dict[str, Any],
) -> dict[str, tuple[int, int, list[dict[str, Any]]]]:
    """Return geo_id -> (tex_w, tex_h, [quad_dict, ...]) with both UV and 2D screen placement."""
    out: dict[str, tuple[int, int, list[dict[str, Any]]]] = {}
    geos = geo_data.get("minecraft:geometry")
    if not isinstance(geos, list):
        return out
    for g in geos:
        if not isinstance(g, dict):
            continue
        desc = g.get("description")
        if not isinstance(desc, dict):
            continue
        gid = str(desc.get("identifier", "")).strip()
        if not gid:
            continue
        tw = int(desc.get("texture_width") or 64)
        th = int(desc.get("texture_height") or 64)
        if tw <= 0 or th <= 0:
            continue
        boxes: list[dict[str, Any]] = []
        for bone in g.get("bones") or []:
            if not isinstance(bone, dict):
                continue
            bname = str(bone.get("name", ""))
            b_rot = bone.get("rotation") if isinstance(bone.get("rotation"), list) else [0, 0, 0]
            b_piv = bone.get("pivot") if isinstance(bone.get("pivot"), list) else [0, 0, 0]
            for cube in bone.get("cubes") or []:
                if not isinstance(cube, dict):
                    continue
                origin = cube.get("origin")
                size = cube.get("size")
                if not (isinstance(origin, list) and len(origin) == 3 and isinstance(size, list) and len(size) == 3):
                    continue
                c_rot = cube.get("rotation") if isinstance(cube.get("rotation"), list) else None
                c_piv = cube.get("pivot") if isinstance(cube.get("pivot"), list) else None
                rot_z = float((c_rot[2] if c_rot and len(c_rot) >= 3 else 0) + (b_rot[2] if len(b_rot) >= 3 else 0))
                piv_x = float(c_piv[0] if c_piv and len(c_piv) >= 2 else b_piv[0])
                piv_y = float(c_piv[1] if c_piv and len(c_piv) >= 2 else b_piv[1])

                uv = cube.get("uv")
                if isinstance(uv, dict):
                    # Prefer north/south front faces for 2D guidebook planes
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
                                boxes.append(
                                    {
                                        "u": u,
                                        "v": v,
                                        "uw": uw,
                                        "vh": vh,
                                        "bone": bname,
                                        "ox": float(origin[0]),
                                        "oy": float(origin[1]),
                                        "oz": float(origin[2]),
                                        "sx": float(size[0]),
                                        "sy": float(size[1]),
                                        "px": piv_x,
                                        "py": piv_y,
                                        "rz": rot_z,
                                        "flip_x": flip_x,
                                        "flip_y": flip_y,
                                    }
                                )
                                break
        if boxes:
            out[gid] = (tw, th, boxes)
    return out


def resolve_geo_textures(
    root_dir: Path,
) -> tuple[dict[str, GeoTextureInfo], dict[str, tuple[int, int, list[dict[str, Any]]]]]:
    """Scan attachables/*.json, render_controllers/*.json, and models/**/*.geo.json."""
    tex_infos: dict[str, GeoTextureInfo] = {}
    rc_links: dict[str, tuple[list[str], list[str]]] = {}  # rc_id -> (tex_keys, geo_keys)

    # 1. Parse render_controllers to map texture.<k> <-> geometry.<k>
    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/render_controllers/" not in f"/{rel}" and not rel.startswith("render_controllers/"):
            continue
        res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
        if not isinstance(res.data, dict):
            continue
        rcs = res.data.get("render_controllers")
        if not isinstance(rcs, dict):
            continue
        for rc_id, rc in rcs.items():
            if not isinstance(rc, dict):
                continue
            arrays = rc.get("arrays") if isinstance(rc.get("arrays"), dict) else {}
            tex_arrays = arrays.get("textures") if isinstance(arrays.get("textures"), dict) else {}
            geo_arrays = arrays.get("geometries") if isinstance(arrays.get("geometries"), dict) else {}

            tex_keys: list[str] = []
            for t in rc.get("textures") or []:
                if isinstance(t, str):
                    if t.lower().startswith("texture."):
                        tex_keys.append(t.split(".", 1)[1])
                    elif t.startswith("Array."):
                        arr_name = t.split("[", 1)[0]
                        for item in tex_arrays.get(arr_name) or []:
                            if isinstance(item, str) and item.lower().startswith("texture."):
                                tex_keys.append(item.split(".", 1)[1])

            geo_keys: list[str] = []
            g_expr = rc.get("geometry")
            if isinstance(g_expr, str):
                if g_expr.lower().startswith("geometry."):
                    geo_keys.append(g_expr.split(".", 1)[1])
                elif g_expr.startswith("Array."):
                    arr_name = g_expr.split("[", 1)[0]
                    for item in geo_arrays.get(arr_name) or []:
                        if isinstance(item, str) and item.lower().startswith("geometry."):
                            geo_keys.append(item.split(".", 1)[1])
            if tex_keys:
                rc_links[rc_id] = (tex_keys, geo_keys)

    # 2. Scan attachables/*.json (and entity/*.json) for textures + background + geometry mappings
    guide_keywords = ("guide", "book", "manual", "wiki", "codex", "journal", "almanac", "compendium")
    for p in root_dir.rglob("*.json"):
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
        textures = desc.get("textures") if isinstance(desc.get("textures"), dict) else {}
        geometries = desc.get("geometry") if isinstance(desc.get("geometry"), dict) else {}
        if not textures:
            continue

        # Detect shared background texture in the same attachable/entity
        backdrop_ref: str | None = None
        for tk, tv in textures.items():
            if isinstance(tv, str) and tk.lower() in ("background", "bg", "backdrop", "page_bg", "book_bg"):
                backdrop_ref = _norm_tex(tv)
                break

        is_book = any(k in ident.lower() for k in guide_keywords) or (is_attach and len(textures) >= 5 and backdrop_ref is not None)

        # Build key -> geo_id mapping from render_controllers referenced by this attachable
        key_to_geos: dict[str, set[str]] = {}
        for rc_entry in desc.get("render_controllers") or []:
            rc_names = [rc_entry] if isinstance(rc_entry, str) else (list(rc_entry.keys()) if isinstance(rc_entry, dict) else [])
            for rc_name in rc_names:
                if rc_name in rc_links:
                    t_keys, g_keys = rc_links[rc_name]
                    resolved_gids = {geometries[gk] for gk in g_keys if gk in geometries and isinstance(geometries[gk], str)}
                    for tk in t_keys:
                        key_to_geos.setdefault(tk, set()).update(resolved_gids)

        for tk, tv in textures.items():
            if not isinstance(tv, str) or not tv:
                continue
            norm = _norm_tex(tv)
            info = tex_infos.setdefault(norm, GeoTextureInfo(texture_ref=norm))
            info.attachable_ids.add(ident)
            if is_book:
                info.is_attachable_guidebook = True
            if backdrop_ref and norm != backdrop_ref:
                info.backdrop_ref = backdrop_ref
            if tk in key_to_geos:
                info.geo_ids.update(key_to_geos[tk])
            elif tk in geometries and isinstance(geometries[tk], str):
                info.geo_ids.add(geometries[tk])

    # 3. Parse only the .geo.json files referenced by our textures (keeps scan super fast!)
    needed_gids: set[str] = set()
    for info in tex_infos.values():
        if info.is_attachable_guidebook:
            needed_gids.update(info.geo_ids)

    geo_boxes: dict[str, tuple[int, int, list[dict[str, Any]]]] = {}
    if needed_gids:
        for p in root_dir.rglob("*.geo.json"):
            txt = p.read_text(encoding="utf-8", errors="replace")
            if not any(gid in txt for gid in needed_gids):
                continue
            res = parse_jsonc(txt)
            if isinstance(res.data, dict):
                geo_boxes.update(_extract_geo_boxes(res.data))

    return tex_infos, geo_boxes


def build_geo_uv_slices(
    geo_ids: set[str],
    geo_boxes: dict[str, tuple[int, int, list[dict[str, Any]]]],
    img_w: int,
    img_h: int,
    max_slices: int = 80,
) -> list[UvSlice]:
    """Scale normalized .geo.json UV boxes to pixel rectangles + 2D in-game scene placement."""
    slices: list[UvSlice] = []
    seen: set[tuple[str, int, int, int, int, float, float]] = set()
    for gid in sorted(geo_ids):
        entry = geo_boxes.get(gid)
        if not entry:
            continue
        tw, th, boxes = entry
        sx = img_w / float(tw)
        sy = img_h / float(th)
        for box in boxes:
            px = max(0, int(round(box["u"] * sx)))
            py = max(0, int(round(box["v"] * sy)))
            pw = min(img_w - px, max(1, int(round(box["uw"] * sx))))
            ph = min(img_h - py, max(1, int(round(box["vh"] * sy))))
            if pw < 4 or ph < 4:
                continue
            sig = (gid, px, py, pw, ph, round(box["ox"], 2), round(box["oy"], 2))
            if sig in seen:
                continue
            seen.add(sig)
            slices.append(
                UvSlice(
                    x=px,
                    y=py,
                    w=pw,
                    h=ph,
                    control_name=box["bone"] or gid.split(".")[-1],
                    ui_file=gid,
                    source="geo_json",
                    scene={
                        "ox": box["ox"],
                        "oy": box["oy"],
                        "oz": box["oz"],
                        "sx": box["sx"],
                        "sy": box["sy"],
                        "px": box["px"],
                        "py": box["py"],
                        "rz": box["rz"],
                        "flip_x": box["flip_x"],
                        "flip_y": box["flip_y"],
                    },
                )
            )
            if len(slices) >= max_slices:
                return slices
    return slices
