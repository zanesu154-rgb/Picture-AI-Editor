"""Universal MCBE 3D Bedrock Geometry (.geo.json) extractor for Three.js skeletal rendering.

Works for BOTH:
- Floating 3D entity guidebooks (e.g. flip-page book entities like More Biomes / dark_codex)
- Ordinary 3D mob/attachable models (e.g. AdventureCraft mobs_display or entity models)

Supports both Bedrock Box UV (`"uv": [u, v]`) and Per-Face UV (`"uv": {"north": ...}`).
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from backend.mcbe.jsonc import parse_jsonc


def _norm_tex(s: str) -> str:
    t = s.replace("\\", "/").strip()
    if t.startswith("./"):
        t = t[2:]
    if t.lower().endswith(".png"):
        t = t[:-4]
    return t


def _extract_full_3d_geo(geo_data: dict[str, Any], target_gid: str) -> dict[str, Any] | None:
    """Extract full 3D bone hierarchy & cubes (all 6 faces + box UV) for `target_gid`."""
    geos = geo_data.get("minecraft:geometry")
    if not isinstance(geos, list):
        return None
    for g in geos:
        if not isinstance(g, dict):
            continue
        desc = g.get("description")
        if not isinstance(desc, dict):
            continue
        gid = str(desc.get("identifier", "")).strip()
        if gid != target_gid:
            continue
        tw = int(desc.get("texture_width") or 64)
        th = int(desc.get("texture_height") or 64)
        bones_out: list[dict[str, Any]] = []
        for bone in g.get("bones") or []:
            if not isinstance(bone, dict):
                continue
            bname = str(bone.get("name", ""))
            if not bname:
                continue
            piv = bone.get("pivot") if isinstance(bone.get("pivot"), list) and len(bone["pivot"]) == 3 else [0, 0, 0]
            rot = bone.get("rotation") if isinstance(bone.get("rotation"), list) and len(bone["rotation"]) == 3 else [0, 0, 0]
            b_mirror = bool(bone.get("mirror", False))

            cubes_out: list[dict[str, Any]] = []
            for cube in bone.get("cubes") or []:
                if not isinstance(cube, dict):
                    continue
                origin = cube.get("origin")
                size = cube.get("size")
                if not (isinstance(origin, list) and len(origin) == 3 and isinstance(size, list) and len(size) == 3):
                    continue
                c_piv = cube.get("pivot") if isinstance(cube.get("pivot"), list) and len(cube["pivot"]) == 3 else None
                c_rot = cube.get("rotation") if isinstance(cube.get("rotation"), list) and len(cube["rotation"]) == 3 else None
                inflate = float(cube.get("inflate") or 0.0)
                mirror = bool(cube.get("mirror", b_mirror))
                uv = cube.get("uv")

                cube_dict: dict[str, Any] = {
                    "origin": [float(origin[0]), float(origin[1]), float(origin[2])],
                    "size": [float(size[0]), float(size[1]), float(size[2])],
                    "inflate": inflate,
                    "mirror": mirror,
                }
                if c_piv is not None:
                    cube_dict["pivot"] = [float(c_piv[0]), float(c_piv[1]), float(c_piv[2])]
                if c_rot is not None:
                    cube_dict["rotation"] = [float(c_rot[0]), float(c_rot[1]), float(c_rot[2])]

                if isinstance(uv, list) and len(uv) == 2:
                    cube_dict["uv_box"] = [float(uv[0]), float(uv[1])]
                elif isinstance(uv, dict):
                    faces: dict[str, dict[str, list[float]]] = {}
                    for fname in ("north", "south", "east", "west", "up", "down"):
                        fobj = uv.get(fname)
                        if isinstance(fobj, dict):
                            fuv = fobj.get("uv")
                            fsize = fobj.get("uv_size")
                            if (
                                isinstance(fuv, list)
                                and len(fuv) == 2
                                and isinstance(fsize, list)
                                and len(fsize) == 2
                            ):
                                faces[fname] = {
                                    "uv": [float(fuv[0]), float(fuv[1])],
                                    "uv_size": [float(fsize[0]), float(fsize[1])],
                                }
                    cube_dict["uv_faces"] = faces
                cubes_out.append(cube_dict)

            bones_out.append(
                {
                    "name": bname,
                    "parent": str(bone["parent"]) if isinstance(bone.get("parent"), str) else None,
                    "pivot": [float(piv[0]), float(piv[1]), float(piv[2])],
                    "rotation": [float(rot[0]), float(rot[1]), float(rot[2])],
                    "cubes": cubes_out,
                }
            )
        return {"identifier": gid, "texture_width": tw, "texture_height": th, "bones": bones_out}
    return None


def find_3d_model_for_texture(
    root_dir: Path,
    pack_rel_path: str,
) -> dict[str, Any] | None:
    """Find the primary 3D `.geo.json` model referencing `pack_rel_path` via entity/*.json or attachables/*.json."""
    target_stem = _norm_tex(pack_rel_path).lower()
    matched_entity_id: str | None = None
    matched_geo_id: str | None = None
    sibling_textures: dict[str, str] = {}

    for p in sorted(root_dir.rglob("*.json")):
        rel = p.relative_to(root_dir).as_posix().lower()
        is_entity = "/entity/" in f"/{rel}" or rel.startswith("entity/")
        is_attach = "/attachables/" in f"/{rel}" or rel.startswith("attachables/")
        if not (is_entity or is_attach):
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        if target_stem.split("/")[-1] not in txt.lower():
            continue
        res = parse_jsonc(txt)
        if not isinstance(res.data, dict):
            continue
        root_obj = res.data.get("minecraft:client_entity") if is_entity else res.data.get("minecraft:attachable")
        if not isinstance(root_obj, dict):
            continue
        desc = root_obj.get("description")
        if not isinstance(desc, dict):
            continue
        textures = desc.get("textures") if isinstance(desc.get("textures"), dict) else {}
        geometries = desc.get("geometry") if isinstance(desc.get("geometry"), dict) else {}
        if not textures or not geometries:
            continue

        matched_key: str | None = None
        for tk, tv in textures.items():
            if isinstance(tv, str):
                norm = _norm_tex(tv).lower()
                if norm == target_stem or target_stem.endswith("/" + norm) or norm.endswith("/" + target_stem):
                    matched_key = tk
                    break
        if matched_key is None:
            continue

        matched_entity_id = str(desc.get("identifier", p.stem))
        matched_desc = desc
        sibling_textures = {k: _norm_tex(v) for k, v in textures.items() if isinstance(v, str)}
        # Pick matching geometry key, or render-controller geometry for matched_key, or 'default', or first geometry
        if matched_key in geometries and isinstance(geometries[matched_key], str):
            matched_geo_id = geometries[matched_key]
        else:
            # Check render_controllers to see if Texture.<matched_key> binds to a secondary geometry (e.g. guide_book_page)
            rc_entries = desc.get("render_controllers")
            if isinstance(rc_entries, list) and len(geometries) > 1:
                rc_ids = [
                    e if isinstance(e, str) else (next(iter(e.keys())) if isinstance(e, dict) and e else "")
                    for e in rc_entries
                ]
                rc_ids = [r for r in rc_ids if r and r != "controller.render.default"]
                tex_ref_low = f"texture.{matched_key.lower()}"
                for rcp in root_dir.rglob("*.json"):
                    rrel = rcp.relative_to(root_dir).as_posix().lower()
                    if "/render_controllers/" not in f"/{rrel}" and not rrel.startswith("render_controllers/"):
                        continue
                    rtxt = rcp.read_text(encoding="utf-8", errors="replace")
                    if not any(rid in rtxt for rid in rc_ids) or tex_ref_low not in rtxt.lower():
                        continue
                    rres = parse_jsonc(rtxt)
                    rc_map = (rres.data or {}).get("render_controllers") if isinstance(rres.data, dict) else None
                    if not isinstance(rc_map, dict):
                        continue
                    for rid in rc_ids:
                        rc_obj = rc_map.get(rid)
                        if not isinstance(rc_obj, dict):
                            continue
                        # Verify Texture.<matched_key> appears in this RC's textures or arrays.textures
                        rc_tex_tokens: list[str] = []
                        for t_item in rc_obj.get("textures") or []:
                            if isinstance(t_item, str):
                                rc_tex_tokens.append(t_item.lower())
                        arr_tex = (rc_obj.get("arrays") or {}).get("textures") if isinstance(rc_obj.get("arrays"), dict) else None
                        if isinstance(arr_tex, dict):
                            for arr_v in arr_tex.values():
                                if isinstance(arr_v, list):
                                    rc_tex_tokens.extend(str(x).lower() for x in arr_v)
                        if not any(tex_ref_low in tok for tok in rc_tex_tokens):
                            continue
                        gexpr = str(rc_obj.get("geometry") or "").strip()
                        if gexpr.lower().startswith("geometry."):
                            gkey = gexpr.split(".", 1)[1]
                            if isinstance(geometries.get(gkey), str):
                                matched_geo_id = geometries[gkey]
                                break
                    if matched_geo_id:
                        break
            if not matched_geo_id:
                if isinstance(geometries.get("default"), str):
                    matched_geo_id = geometries["default"]
                else:
                    for gv in geometries.values():
                        if isinstance(gv, str):
                            matched_geo_id = gv
                            break
        if matched_geo_id:
            break

    if not matched_geo_id:
        return None

    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if not (rel.endswith(".geo.json") or "/models/" in f"/{rel}" or rel.startswith("models/")):
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        if matched_geo_id not in txt:
            continue
        res = parse_jsonc(txt)
        if isinstance(res.data, dict):
            geo = _extract_full_3d_geo(res.data, matched_geo_id)
            if geo:
                # Apply open-book animation pose if this attachable/entity has an open/hold/idle book animation
                try:
                    from backend.mcbe.interactive_runtime import _apply_open_book_pose

                    _apply_open_book_pose(root_dir, matched_desc, geo)
                except Exception:
                    pass
                return {
                    "entity_id": matched_entity_id,
                    "geometry": geo,
                    "sibling_textures": sibling_textures,
                }
    return None
