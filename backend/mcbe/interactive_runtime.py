"""Universal Interactive MCBE Guidebook Runtime Extractor.

Supports BOTH major Bedrock guidebook architectures:
1. `mode = "ui_layers"`: Multi-controller Molang 2D/3D UI attachables (e.g., AdventureCraft)
2. `mode = "flipbook_3d"`: 3D Entity / Attachable flip-page books (e.g., More Biomes,
   SoulCraft, Instant Structures/BaDiErQi, Easy Build/QingSongJianZao, Build Your Vehicle/ZaiJuGongFang)
"""
from __future__ import annotations

import json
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


def _find_floating_panel_data(root_dir: Path) -> dict[str, Any] | None:
    """Detect script-driven floating panel menu definitions (e.g. QingSongJianZao EntityPanelData.js)."""
    for p in root_dir.rglob("*.js"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/scripts/" not in f"/{rel}" and not rel.startswith("scripts/"):
            continue
        try:
            txt = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if "export const PANELS" not in txt:
            continue
        m = re.search(r"export\s+const\s+PANELS\s*=\s*(\{[\s\S]*?\n\});", txt)
        if not m:
            continue
        try:
            data = json.loads(m.group(1))
        except Exception:
            continue
        if isinstance(data, dict) and len(data) >= 2:
            return data
    return None


def _parse_js_literal_obj(raw: str) -> Any:
    """Safely parse a simple JS object/array literal that may use hex integers (0x400) and single quotes."""
    cleaned = re.sub(r"0x([0-9a-fA-F]+)", lambda m: str(int(m.group(1), 16)), raw)
    cleaned = cleaned.replace("'", '"')
    cleaned = re.sub(r",\s*([}\]])", r"\1", cleaned)
    return json.loads(cleaned)


def _find_hotspot_menu_data(root_dir: Path) -> dict[str, Any] | None:
    """Detect script-driven hotspot floating menus (e.g. BaDiErQi / Instant Structures `bony:struct_menu`)."""
    for p in root_dir.rglob("*.js"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/scripts/" not in f"/{rel}" and not rel.startswith("scripts/"):
            continue
        try:
            txt = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        if "export const HOTSPOTS" not in txt or "export const PAGES" not in txt:
            continue
        m_panel = re.search(r"export\s+const\s+PANEL\s*=\s*(\{[^;]+\});", txt)
        m_hot = re.search(r"export\s+const\s+HOTSPOTS\s*=\s*(\[\[[\s\S]*?\]\]);", txt)
        m_pages = re.search(r"export\s+const\s+PAGES\s*=\s*(\{[^;]+\});", txt)
        if not (m_hot and m_pages):
            continue
        try:
            panel_meta = _parse_js_literal_obj(m_panel.group(1)) if m_panel else {"width": 1024, "height": 640}
            hotspots = _parse_js_literal_obj(m_hot.group(1))
            pages = _parse_js_literal_obj(m_pages.group(1))
        except Exception:
            continue
        if isinstance(hotspots, list) and isinstance(pages, dict) and len(pages) >= 2:
            return {"panel": panel_meta, "hotspots": hotspots, "pages": pages}
    return None


_MOB_BONE_NAMES = {
    "head", "body", "torso", "waist", "neck", "tail",
    "leftarm", "rightarm", "left_arm", "right_arm",
    "leftleg", "rightleg", "left_leg", "right_leg",
    "weapon", "sword", "spear", "lance", "shield", "cape", "wing", "leftwing", "rightwing",
}


def _is_flat_ui_panel_geo(root_dir: Path, geos: dict[str, Any]) -> bool:
    """Return True if the entity's default geometry is predominantly a flat 2D floating UI board (not a 3D mob or book)."""
    geo_id = str(geos.get("default") or next(iter(geos.values()), ""))
    if not geo_id:
        return False
    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/models/" not in f"/{rel}" and not rel.startswith("models/"):
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        if geo_id not in txt:
            continue
        res = parse_jsonc(txt)
        if not isinstance(res.data, dict) or not isinstance(res.data.get("minecraft:geometry"), list):
            continue
        for g in res.data["minecraft:geometry"]:
            if not isinstance(g, dict):
                continue
            if str((g.get("description") or {}).get("identifier") or "") != geo_id:
                continue
            bones = g.get("bones") or []
            bnames = {str(b.get("name") or "").lower() for b in bones if isinstance(b, dict)}
            if "page_left" in bnames and "page_right" in bnames:
                return False
            # Reject 3D mob rigs (e.g. SoulCraft ash_berserker / ash_lancer)
            if bnames & _MOB_BONE_NAMES:
                return False
            total_cubes = 0
            flat_cubes = 0
            has_large_board = False
            for b in bones:
                if not isinstance(b, dict):
                    continue
                for c in b.get("cubes") or []:
                    sz = c.get("size") if isinstance(c, dict) else None
                    if isinstance(sz, list) and len(sz) == 3:
                        total_cubes += 1
                        if float(sz[2]) == 0.0:
                            flat_cubes += 1
                            if float(sz[0]) >= 16.0 and float(sz[1]) >= 10.0:
                                has_large_board = True
            return has_large_board and total_cubes > 0 and (flat_cubes / total_cubes) >= 0.75
    return False


def _has_ui_box_at(img_path: Path | None, x: float, y: float, w: float, h: float) -> bool:
    """Detect whether a page PNG actually draws a UI value box at (x, y, w, h) via border pixel contrast."""
    if not img_path or not img_path.exists():
        return True
    try:
        import numpy as np
        from PIL import Image

        with Image.open(img_path) as im:
            arr = np.array(im.convert("RGBA"), dtype=np.float32)
        ih, iw = arr.shape[:2]
        x0, y0 = max(0, int(x) - 4), max(0, int(y) - 4)
        x1, y1 = min(iw, int(x + w) + 4), min(ih, int(y + h) + 4)
        if x1 <= x0 or y1 <= y0:
            return False
        patch = arr[y0:y1, x0:x1, :3]
        return float(patch.std()) >= 9.0
    except Exception:
        return True


def _find_candidate_guidebooks(root_dir: Path) -> list[dict[str, Any]]:
    """Find ALL interactive guidebooks (UI-layer attachables, floating panel menus, and 3D flipbooks)."""
    found: list[tuple[int, dict[str, Any]]] = []
    seen_ids: set[str] = set()

    # Type C1: Script-driven multi-entity floating panel menus (e.g., QingSongJianZao eb:panel_menu)
    panels_def = _find_floating_panel_data(root_dir)
    if panels_def:
        home_key = "menu" if "menu" in panels_def else next(iter(panels_def.keys()))
        home_def = panels_def[home_key]
        home_id = str(home_def.get("id") or f"panel_{home_key}")
        for pdef in panels_def.values():
            if isinstance(pdef, dict) and pdef.get("id"):
                seen_ids.add(str(pdef["id"]))
        found.append(
            (
                250 + len(panels_def),
                {
                    "mode": "floating_panel",
                    "desc": {"identifier": home_id, "textures": {}},
                    "panels_def": panels_def,
                    "home_panel": home_key,
                },
            )
        )

    # Type C2: Single-entity multi-page hotspot floating menus (e.g., BaDiErQi bony:struct_menu)
    hotspot_def = _find_hotspot_menu_data(root_dir)
    if hotspot_def:
        # Find the matching client entity whose textures contain page_0 / p0
        for p in sorted(root_dir.rglob("*.json")):
            rel = p.relative_to(root_dir).as_posix().lower()
            if "/entity/" not in f"/{rel}" and not rel.startswith("entity/"):
                continue
            res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
            ce = (res.data or {}).get("minecraft:client_entity") if isinstance(res.data, dict) else None
            desc = ce.get("description") if isinstance(ce, dict) else None
            if not isinstance(desc, dict):
                continue
            texs = desc.get("textures") or {}
            if isinstance(texs, dict) and ("p0" in texs or any("page_0" in str(v).lower() for v in texs.values())):
                ident = str(desc.get("identifier", p.stem))
                seen_ids.add(ident)
                found.append(
                    (
                        240 + len(hotspot_def["pages"]),
                        {
                            "mode": "floating_panel",
                            "desc": desc,
                            "hotspot_def": hotspot_def,
                        },
                    )
                )
                break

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

        # Type C3: Generic multi-RenderController flat floating panel entity (pure RP fallback for unknown menus)
        is_env_entity = any(
            k in low_ident
            for k in ("_sky", "skybox", "cloud", "_fx", "particle", "beam", "aura", "vfx", "effect", "_cover", "_icon")
        )
        if not is_attach and not is_env_entity and len(rcs) >= 2 and len(texs) >= 2 and _is_flat_ui_panel_geo(root_dir, geos):
            seen_ids.add(ident)
            score = 180 + len(rcs) + min(50, len(texs))
            found.append((score, {"mode": "floating_panel", "desc": desc, "generic_rp_panel": True}))
            continue

        # Type B: 3D Entity or Attachable Flip-Page Book (e.g., More Biomes, SoulCraft, BaDiErQi, QingSongJianZao, ZaiJuGongFang)
        if is_book_named and len(texs) >= 2:
            # Skip cover/icon/hand-prop decoration helper entities (e.g. rc_bv:guidebook_cover, eb:tutorial_book)
            if any(x in low_ident for x in ("_cover", "_icon", "_hand")):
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
                # If covers open around the Z-axis on horizontal (size[1]==0) planes (first-person attachable book rig
                # such as More Biomes pu_biomes:info_book), rotate the parent book bone upright facing the viewer.
                z_hinged = [
                    b for b in bone_by_name.values()
                    if abs(b["rotation"][2]) >= 45.0
                    and abs(b["rotation"][1]) < 15.0
                    and any(len(c.get("size") or []) == 3 and float(c["size"][1]) == 0.0 for c in (b.get("cubes") or []))
                ]
                if len(z_hinged) >= 2:
                    # Reflect ±80° across ±90° to ±100° so the open book curves forward into a natural concave V
                    for zb in z_hinged:
                        rz = zb["rotation"][2]
                        if 45.0 <= rz < 90.0:
                            zb["rotation"][2] = 180.0 - rz
                        elif -90.0 < rz <= -45.0:
                            zb["rotation"][2] = -180.0 - rz
                    # Keep front_loading parallel to front_cover (+100° = -100° + 200°) so it never clips through the cover
                    fl = bone_by_name.get("front_loading")
                    if fl and 150.0 <= fl["rotation"][2] <= 170.0:
                        fl["rotation"][2] = 200.0
                    # Keep middle_loading slightly IN FRONT of back_loading (-101° = -100° - 1°) so right page matches front_loading's spread
                    ml = bone_by_name.get("middle_loading")
                    if ml and 0.0 <= ml["rotation"][2] <= 5.0:
                        ml["rotation"][2] = -1.0
                    parent_name = z_hinged[0].get("parent")
                    target_root = bone_by_name.get(parent_name) if parent_name else None
                    if target_root and target_root["rotation"] == [0.0, 0.0, 0.0]:
                        target_root["rotation"] = [90.0, 90.0, 0.0]
                return


def _find_geo_by_id(root_dir: Path, geo_id: str) -> dict[str, Any] | None:
    if not geo_id:
        return None
    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if not (rel.endswith(".geo.json") or "/models/" in f"/{rel}" or rel.startswith("models/")):
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        if geo_id not in txt:
            continue
        res = parse_jsonc(txt)
        if isinstance(res.data, dict):
            geo = _extract_full_3d_geo(res.data, geo_id)
            if geo:
                return geo
    return None


def _extract_rc_page_overlay(
    root_dir: Path,
    desc: dict[str, Any],
    geometries: dict[str, str],
) -> tuple[str | None, list[str]]:
    """Detect a secondary render controller that renders page textures onto a separate overlay geometry.

    Example: Norse Legends `ac_nl:guide_book` renders `geometry.ac_nl.guide_book` (128x128 cover + instructions)
    via `controller.render.default`, plus `geometry.ac_nl.guide_book_page` (420x256 pages `p1..p5`) via
    `controller.render.ac_nl.guide_book`.
    Returns `(overlay_geo_id, ordered_page_tex_keys)`.
    """
    rc_entries = desc.get("render_controllers")
    if not isinstance(rc_entries, list) or len(geometries) < 2:
        return None, []

    rc_ids: list[str] = []
    has_default_rc = False
    for entry in rc_entries:
        rid = entry if isinstance(entry, str) else (next(iter(entry.keys())) if isinstance(entry, dict) and entry else "")
        if not rid:
            continue
        if rid == "controller.render.default":
            has_default_rc = True
        else:
            rc_ids.append(rid)

    if not has_default_rc or not rc_ids:
        return None, []

    default_geo_id = geometries.get("default") if isinstance(geometries.get("default"), str) else ""
    if not default_geo_id:
        return None, []

    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/render_controllers/" not in f"/{rel}" and not rel.startswith("render_controllers/"):
            continue
        txt = p.read_text(encoding="utf-8", errors="replace")
        if not any(rid in txt for rid in rc_ids):
            continue
        res = parse_jsonc(txt)
        rc_map = (res.data or {}).get("render_controllers") if isinstance(res.data, dict) else None
        if not isinstance(rc_map, dict):
            continue
        for rid in rc_ids:
            rc = rc_map.get(rid)
            if not isinstance(rc, dict):
                continue
            geo_expr = str(rc.get("geometry") or "").strip()
            m_geo = re.match(r"^[Gg]eometry\.([\w-]+)$", geo_expr)
            if not m_geo:
                continue
            gkey = m_geo.group(1)
            overlay_gid = geometries.get(gkey)
            if not isinstance(overlay_gid, str) or not overlay_gid or overlay_gid == default_geo_id:
                continue

            # Extract ordered page texture keys from arrays.textures or textures
            page_keys: list[str] = []
            arrays = rc.get("arrays") if isinstance(rc.get("arrays"), dict) else {}
            tex_arrays = arrays.get("textures") if isinstance(arrays.get("textures"), dict) else {}
            for arr_vals in tex_arrays.values():
                if isinstance(arr_vals, list):
                    for item in arr_vals:
                        if isinstance(item, str):
                            mt = re.match(r"^[Tt]exture\.([\w-]+)$", item.strip())
                            if mt and mt.group(1) not in page_keys:
                                page_keys.append(mt.group(1))
            if not page_keys:
                for item in rc.get("textures") or []:
                    if isinstance(item, str):
                        mt = re.match(r"^[Tt]exture\.([\w-]+)$", item.strip())
                        if mt and mt.group(1) not in page_keys:
                            page_keys.append(mt.group(1))
            if page_keys:
                return overlay_gid, page_keys
    return None, []


def _extract_flipbook_bundle(
    root_dir: Path,
    desc: dict[str, Any],
    tex_lookup: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Build a `flipbook_3d` runtime bundle for 3D entity/attachable flip-page books."""
    ident = str(desc.get("identifier", "guidebook"))
    textures: dict[str, str] = desc.get("textures") or {}
    geometries: dict[str, str] = desc.get("geometry") or {}

    overlay_geo_id, rc_page_keys = _extract_rc_page_overlay(root_dir, desc, geometries)

    # Pick primary 3D geometry (`default` when dual-geometry overlay exists; else `pages` > `default` > `book`)
    geo_id = ""
    if overlay_geo_id and isinstance(geometries.get("default"), str) and geometries["default"]:
        geo_id = geometries["default"]
    else:
        for pref in ("pages", "default", "book"):
            if isinstance(geometries.get(pref), str) and geometries[pref]:
                geo_id = geometries[pref]
                break
        if not geo_id:
            for gv in geometries.values():
                if isinstance(gv, str) and gv:
                    geo_id = gv
                    break

    geometry_3d: dict[str, Any] | None = _find_geo_by_id(root_dir, geo_id)
    if geometry_3d:
        _apply_open_book_pose(root_dir, desc, geometry_3d)

    cover_bone_names: list[str] = []
    page_bone_names: list[str] = []
    has_dual_geo_overlay = False
    if geometry_3d and overlay_geo_id:
        overlay_geo = _find_geo_by_id(root_dir, overlay_geo_id)
        if overlay_geo:
            _apply_open_book_pose(root_dir, desc, overlay_geo)
            has_dual_geo_overlay = True
            cover_bone_names = [b["name"] for b in (geometry_3d.get("bones") or []) if b.get("cubes")]
            ov_tw = int(overlay_geo.get("texture_width") or geometry_3d["texture_width"])
            ov_th = int(overlay_geo.get("texture_height") or geometry_3d["texture_height"])
            for b in overlay_geo.get("bones") or []:
                new_name = f"{b['name']}__page"
                new_parent = f"{b['parent']}__page" if b.get("parent") else None
                merged_bone = {
                    **b,
                    "name": new_name,
                    "parent": new_parent,
                    "texture_width": ov_tw,
                    "texture_height": ov_th,
                }
                geometry_3d["bones"].append(merged_bone)
                if b.get("cubes"):
                    page_bone_names.append(new_name)

    # Collect page textures (filtering out UI cursor/highlight/empty/item-icon helpers)
    skip_keys = {"cursor", "cursor_open", "cursor_point", "cursor_pad", "highlight", "keys", "empty", "icon"}
    pages: list[dict[str, Any]] = []
    base_pages: list[dict[str, Any]] = []
    cover_texture: dict[str, Any] | None = None
    locales_found: set[str] = set()

    for tk, tv in textures.items():
        if not isinstance(tv, str) or tk.lower() in skip_keys:
            continue
        low_k = tk.lower()
        low_v = tv.lower()
        # Skip 16x16 inventory item icons (e.g. textures/pu/biomes/items/book_icon)
        if "/items/" in f"/{low_v}" or low_v.endswith("_icon") or low_v.endswith("/icon"):
            continue
        tinfo = _resolve_tex_entry(tv, tex_lookup)
        if not tinfo:
            continue
        # When dual-geometry overlay is active, `default` is the base cover/frame texture, not a flipbook page
        if (has_dual_geo_overlay and low_k == "default") or low_k == "cover" or low_v.endswith("/cover") or low_v.endswith("_cover"):
            cover_texture = tinfo
            continue
        if has_dual_geo_overlay and rc_page_keys and tk not in rc_page_keys:
            continue
        parts = tinfo["pack_rel_path"].lower().split("/")
        locale = "default"
        for seg in parts[:-1]:
            if seg in _KNOWN_LOCALES:
                locale = seg
                break
        is_base_layer = "/base/" in f"/{tinfo['pack_rel_path'].lower()}" or re.match(r"^base\d+$", low_k) is not None
        entry = {
            "key": tk,
            "label": Path(tinfo["pack_rel_path"]).stem,
            "texture_id": tinfo["id"],
            "pack_rel_path": tinfo["pack_rel_path"],
            "width": tinfo["width"],
            "height": tinfo["height"],
            "active_version_id": tinfo.get("active_version_id"),
            "locale": locale,
        }
        if is_base_layer:
            base_pages.append(entry)
        else:
            locales_found.add(locale)
            pages.append(entry)

    if not pages and base_pages:
        pages = base_pages
        base_pages = []
        locales_found.add("default")

    if has_dual_geo_overlay and rc_page_keys:
        order_map = {k: idx for idx, k in enumerate(rc_page_keys)}
        pages.sort(key=lambda x: (x["locale"], order_map.get(x["key"], 9999), _natural_key(x["label"])))
    else:
        pages.sort(key=lambda x: (x["locale"], _natural_key(x["label"]), _natural_key(x["key"])))
    base_pages.sort(key=lambda x: (_natural_key(x["label"]), _natural_key(x["key"])))
    locales_sorted = sorted(locales_found)
    # Prefer English or Chinese or default as initial locale
    default_locale = (
        "en" if "en" in locales_found
        else ("zh" if "zh" in locales_found else ("default" if "default" in locales_found else (locales_sorted[0] if locales_sorted else "default")))
    )

    bone_names = {b["name"] for b in (geometry_3d.get("bones") or [])} if geometry_3d else set()
    is_spread = "page_left" in bone_names and "page_right" in bone_names

    return {
        "mode": "flipbook_3d",
        "identifier": ident,
        "geometry_3d": geometry_3d,
        "pages": pages,
        "base_pages": base_pages,
        "cover_texture": cover_texture,
        "cover_bone_names": cover_bone_names,
        "page_bone_names": page_bone_names,
        "is_spread": is_spread,
        "locales": locales_sorted,
        "default_locale": default_locale,
    }


def _cube_north_uv(cube: dict[str, Any]) -> list[float] | None:
    uv = cube.get("uv")
    if isinstance(uv, dict):
        face = uv.get("north") or uv.get("south")
        if isinstance(face, dict):
            u0 = face.get("uv")
            us = face.get("uv_size")
            if isinstance(u0, list) and len(u0) == 2 and isinstance(us, list) and len(us) == 2:
                return [float(u0[0]), float(u0[1]), float(us[0]), float(us[1])]
    return None


def _resolve_panel_button_target(panel_key: str, btn_id: str, all_panel_keys: set[str], home_panel: str) -> str | None:
    """Infer target sub-panel for a floating panel button ID (matching FloatingPanels.js)."""
    if btn_id in all_panel_keys:
        return btn_id
    if btn_id == "back":
        if panel_key.endswith("_config") and "modifiers" in all_panel_keys:
            return "modifiers"
        return home_panel
    if btn_id == "close":
        return home_panel if panel_key != home_panel else None
    if btn_id.startswith("tool:"):
        arg = btn_id.split(":", 1)[1]
        if arg in all_panel_keys:
            return arg
        if arg == "settings":
            for cand in ("settings_building", "settings_setup", "settings_preview", "settings_controls"):
                if cand in all_panel_keys:
                    return cand
    if btn_id.startswith("tab:"):
        arg = btn_id.split(":", 1)[1]
        if f"settings_{arg}" in all_panel_keys:
            return f"settings_{arg}"
    if btn_id == "help:guided" and "lessons" in all_panel_keys:
        return "lessons"
    if btn_id == "help:setup" and "setup" in all_panel_keys:
        return "setup"
    if btn_id == "mirror:config" and "mirror_config" in all_panel_keys:
        return "mirror_config"
    if btn_id == "array:config" and "array_config" in all_panel_keys:
        return "array_config"
    if btn_id == "radial:config" and "radial_config" in all_panel_keys:
        return "radial_config"
    return None


def _extract_floating_panel_bundle(
    root_dir: Path,
    panels_def: dict[str, Any],
    home_panel: str,
    tex_lookup: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Build a complete interactive floating-panel menu bundle with all sub-panels, hitboxes, UVs, and transitions."""
    # Index client entities, geometries, and render controllers once
    entity_descs: dict[str, dict[str, Any]] = {}
    geo_defs: dict[str, dict[str, Any]] = {}
    rc_defs: dict[str, dict[str, Any]] = {}

    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/models/" in f"/{rel}" or rel.startswith("models/"):
            res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
            if isinstance(res.data, dict) and isinstance(res.data.get("minecraft:geometry"), list):
                for g in res.data["minecraft:geometry"]:
                    if isinstance(g, dict):
                        gid = str((g.get("description") or {}).get("identifier") or "")
                        if gid:
                            geo_defs[gid] = g
        elif "/render_controllers/" in f"/{rel}" or rel.startswith("render_controllers/"):
            res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
            if isinstance(res.data, dict) and isinstance(res.data.get("render_controllers"), dict):
                rc_defs.update(res.data["render_controllers"])
        elif "/entity/" in f"/{rel}" or rel.startswith("entity/"):
            res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
            ce = (res.data or {}).get("minecraft:client_entity") if isinstance(res.data, dict) else None
            desc = ce.get("description") if isinstance(ce, dict) else None
            if isinstance(desc, dict) and desc.get("identifier"):
                entity_descs[str(desc["identifier"])] = desc

    all_panel_keys = set(panels_def.keys())
    locales_found: set[str] = set()
    panels_out: dict[str, dict[str, Any]] = {}

    for panel_key, pdef in panels_def.items():
        if not isinstance(pdef, dict):
            continue
        ent_id = str(pdef.get("id") or "")
        desc = entity_descs.get(ent_id) or {}
        texs = desc.get("textures") or {}
        geos = desc.get("geometry") or {}

        base_tex = _resolve_tex_entry(str(texs.get("default") or ""), tex_lookup) if isinstance(texs, dict) else None
        lang_texs: dict[str, dict[str, Any]] = {}
        if isinstance(texs, dict):
            for tk, tv in texs.items():
                if tk == "default" or not isinstance(tv, str):
                    continue
                found = _resolve_tex_entry(tv, tex_lookup)
                if found:
                    lang_texs[tk] = found
                    locales_found.add(tk)

        # Find text-pass bones from *.text render controller
        text_bones: set[str] = set()
        for rc_entry in desc.get("render_controllers") or []:
            rc_id = rc_entry if isinstance(rc_entry, str) else (next(iter(rc_entry.keys())) if isinstance(rc_entry, dict) and rc_entry else "")
            if rc_id.endswith(".text") and rc_id in rc_defs:
                for pv in rc_defs[rc_id].get("part_visibility") or []:
                    if isinstance(pv, dict):
                        for bn, val in pv.items():
                            if val is True and bn != "*":
                                text_bones.add(bn)

        width = int(pdef.get("width") or 456)
        height = int(pdef.get("height") or 352)
        geo_id = str(geos.get("default") or "") if isinstance(geos, dict) else ""
        gobj = geo_defs.get(geo_id) or {}
        gdesc = gobj.get("description") or {}
        tex_w = int(gdesc.get("texture_width") or 1024)
        tex_h = int(gdesc.get("texture_height") or 1024)
        bones_by_name = {b.get("name"): b for b in (gobj.get("bones") or []) if isinstance(b, dict) and b.get("name")}

        board_uv: list[float] | None = None
        bx = by = 0.0
        bw = bh = 1.0
        board_bone = bones_by_name.get("board")
        if board_bone and board_bone.get("cubes"):
            bc = board_bone["cubes"][0]
            board_uv = _cube_north_uv(bc)
            bo = bc.get("origin") or [0, 0, 0]
            bs = bc.get("size") or [1, 1, 0]
            bx, by = float(bo[0]), float(bo[1])
            bw, bh = max(0.001, float(bs[0])), max(0.001, float(bs[1]))

        rects = pdef.get("rects") or []
        buttons_out: list[dict[str, Any]] = []
        for idx, r in enumerate(rects):
            if not isinstance(r, dict):
                continue
            bid = str(r.get("id") or f"btn_{idx+1}")
            t_prefix = f"tile_{idx + 1}"

            def _tile_uv(suffix: str) -> list[float] | None:
                b = bones_by_name.get(f"{t_prefix}{suffix}")
                if b and b.get("cubes"):
                    return _cube_north_uv(b["cubes"][0])
                return None

            buttons_out.append(
                {
                    "id": bid,
                    "x": float(r.get("x", 0)),
                    "y": float(r.get("y", 0)),
                    "w": float(r.get("w", 20)),
                    "h": float(r.get("h", 20)),
                    "target_panel": _resolve_panel_button_target(panel_key, bid, all_panel_keys, home_panel),
                    "uv_normal": _tile_uv(""),
                    "uv_hover": _tile_uv("_hover"),
                    "uv_on": _tile_uv("_on"),
                    "uv_content": _tile_uv("_content_0"),
                    # Hide 'more' button by default since full mode shows all modes + 'fewer'
                    "hidden_default": bid in ("more", "tip:off", "tip:dismiss"),
                }
            )

        # Extract static on-board decor sprites (skip floating tooltips outside board bounds & overlapping state descriptions)
        banners_set = set(pdef.get("banners") or [])
        kept_boxes: list[tuple[float, float, float, float]] = []
        decors_out: list[dict[str, Any]] = []
        for bname, bobj in bones_by_name.items():
            if not bname.startswith("decor_"):
                continue
            try:
                d_idx = int(bname.split("_", 1)[1])
            except ValueError:
                continue
            if d_idx in banners_set:
                continue
            cubes = bobj.get("cubes") or []
            if not cubes:
                continue
            c0 = cubes[0]
            uv4 = _cube_north_uv(c0)
            if not uv4:
                continue
            co = c0.get("origin") or [0, 0, 0]
            cs = c0.get("size") or [0, 0, 0]
            px = (float(co[0]) - bx) / bw * width
            py = (by + bh - (float(co[1]) + float(cs[1]))) / bh * height
            pw = float(cs[0]) / bw * width
            ph = float(cs[1]) / bh * height
            # Keep only elements that lie inside the panel board (skip above-board floating tooltips)
            if py < -2 or py + ph > height + 4 or px < -2 or px + pw > width + 4:
                continue
            # Skip state-switched descriptions that overlap an already-kept decor box by > 30%
            overlaps = False
            area_cur = max(1.0, pw * ph)
            for kx, ky, kw, kh in kept_boxes:
                ix = max(0.0, min(px + pw, kx + kw) - max(px, kx))
                iy = max(0.0, min(py + ph, ky + kh) - max(py, ky))
                if ix * iy > 0.30 * min(area_cur, max(1.0, kw * kh)):
                    overlaps = True
                    break
            if overlaps:
                continue
            kept_boxes.append((px, py, pw, ph))
            decors_out.append(
                {
                    "name": bname,
                    "x": round(px, 2),
                    "y": round(py, 2),
                    "w": round(pw, 2),
                    "h": round(ph, 2),
                    "uv": uv4,
                    "is_text_pass": bname in text_bones,
                }
            )

        panels_out[panel_key] = {
            "key": panel_key,
            "id": ent_id,
            "width": width,
            "height": height,
            "tex_w": tex_w,
            "tex_h": tex_h,
            "board_uv": board_uv,
            "base_texture": base_tex,
            "lang_textures": lang_texs,
            "buttons": buttons_out,
            "decors": decors_out,
        }

    locales_sorted = sorted(locales_found)
    default_locale = (
        "en" if "en" in locales_found
        else ("zh" if "zh" in locales_found else (locales_sorted[0] if locales_sorted else "default"))
    )

    return {
        "mode": "floating_panel",
        "identifier": str((panels_def.get(home_panel) or {}).get("id") or f"panel_{home_panel}"),
        "home_panel": home_panel,
        "locales": locales_sorted,
        "default_locale": default_locale,
        "panels": panels_out,
    }


def _extract_hotspot_panel_bundle(
    root_dir: Path,
    desc: dict[str, Any],
    hotspot_def: dict[str, Any],
    tex_lookup: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    """Build a floating_panel bundle from a single-entity HOTSPOTS/PAGES menu (e.g. BaDiErQi bony:struct_menu)."""
    ident = str(desc.get("identifier", "menu"))
    texs = desc.get("textures") or {}
    panel_meta = hotspot_def.get("panel") or {}
    width = int(panel_meta.get("width") or 1024)
    height = int(panel_meta.get("height") or 640)
    hotspots: list[list[float]] = hotspot_def.get("hotspots") or []
    pages_map: dict[str, int] = hotspot_def.get("pages") or {}

    all_keys = list(pages_map.keys())
    home_key = "home" if "home" in pages_map else (all_keys[0] if all_keys else "page_0")

    # Map left sidebar hotspot indices (0..6 + 45) to menu page keys
    sidebar_targets: list[tuple[int, str, str]] = [
        (0, "sidebar:home", "home"),
        (1, "sidebar:houses", "grid_houses"),
        (2, "sidebar:farms", "grid_farms"),
        (3, "sidebar:trees", "grid_trees"),
        (4, "sidebar:walls", "grid_walls"),
        (5, "sidebar:random", "grid_random"),
        (6, "sidebar:settings", "settings_general"),
        (45, "sidebar:support", "support"),
    ]
    settings_pages = [k for k in all_keys if k.startswith("settings_")]

    def _hs_btn(idx: int, bid: str, target: str | None) -> dict[str, Any] | None:
        if idx < 0 or idx >= len(hotspots):
            return None
        h = hotspots[idx]
        if not isinstance(h, list) or len(h) < 4:
            return None
        return {
            "id": bid,
            "x": float(h[0]),
            "y": float(h[1]),
            "w": float(h[2]),
            "h": float(h[3]),
            "target_panel": target if (target and target in pages_map) else None,
            "uv_normal": None,
            "uv_hover": None,
            "uv_on": None,
            "uv_content": None,
            "hidden_default": False,
        }

    # Collect sorted structure thumbnails (t0..tN) and option value textures (v0..vN)
    thumb_entries: list[tuple[int, dict[str, Any]]] = []
    value_entries: list[tuple[int, dict[str, Any]]] = []
    for tk, tv in texs.items():
        if not isinstance(tv, str):
            continue
        if re.match(r"^t\d+$", tk):
            found = _resolve_tex_entry(tv, tex_lookup)
            if found:
                thumb_entries.append((int(tk[1:]), found))
        elif re.match(r"^v\d+$", tk):
            found = _resolve_tex_entry(tv, tex_lookup)
            if found:
                value_entries.append((int(tk[1:]), found))
    thumb_entries.sort(key=lambda x: x[0])
    value_entries.sort(key=lambda x: x[0])
    all_thumbs = [x[1] for x in thumb_entries]
    all_values = [x[1] for x in value_entries]

    # Category starting offset into thumbnails so each category shows distinct buildings
    cat_thumb_offsets = {
        "grid_houses": 0,
        "grid_farms": 32,
        "grid_trees": 64,
        "grid_walls": 96,
        "grid_random": 112,
    }

    panels_out: dict[str, dict[str, Any]] = {}
    for pkey, pidx in pages_map.items():
        # Resolve page texture (p0..pN or page_0..page_N)
        tex_path = texs.get(f"p{pidx}")
        if not tex_path:
            for tv in texs.values():
                if isinstance(tv, str) and tv.lower().endswith(f"page_{pidx}"):
                    tex_path = tv
                    break
        base_tex = _resolve_tex_entry(str(tex_path), tex_lookup) if isinstance(tex_path, str) else None

        buttons: list[dict[str, Any]] = []
        dynamic_slots: list[dict[str, Any]] = []

        # Always include the 8 left sidebar navigation buttons
        for h_idx, bid, target in sidebar_targets:
            b = _hs_btn(h_idx, bid, target)
            if b:
                buttons.append(b)
        # Close / Home button at hotspot 7
        close_b = _hs_btn(7, "close", home_key if pkey != home_key else None)
        if close_b:
            buttons.append(close_b)

        # Grid pages: 8 structure cards (hotspots 12..19) + top 4 subtabs (8..11) + prev/next (20..21)
        if pkey.startswith("grid_"):
            base_off = cat_thumb_offsets.get(pkey, 0) % max(1, len(all_thumbs))
            for ti in range(4):
                bt = _hs_btn(8 + ti, f"subtab:{ti}", None)
                if bt:
                    buttons.append(bt)
            for slot_i in range(8):
                b = _hs_btn(12 + slot_i, f"card:{slot_i}", "detail")
                if b:
                    buttons.append(b)
                    if all_thumbs:
                        dynamic_slots.append(
                            {
                                "id": f"t{slot_i}",
                                "x": b["x"],
                                "y": b["y"],
                                "w": b["w"],
                                "h": b["h"],
                                "kind": "thumb",
                                "options": all_thumbs,
                                "default_idx": (base_off + slot_i) % len(all_thumbs),
                            }
                        )
            bp = _hs_btn(20, "grid:prev", None)
            bn = _hs_btn(21, "grid:next", None)
            if bp:
                buttons.append(bp)
            if bn:
                buttons.append(bn)
            if all_values:
                dynamic_slots.append(
                    {
                        "id": "v7",
                        "x": 548.0,
                        "y": 532.0,
                        "w": 144.0,
                        "h": 48.0,
                        "kind": "value",
                        "options": all_values,
                        "default_idx": 0,
                    }
                )
        # Settings pages: top tabs (8..11), prev/next (20..21), -/+ controls (24..37), and dynamic value boxes (38..44)
        elif pkey.startswith("settings_") and settings_pages:
            for ti in range(min(4, len(settings_pages))):
                b = _hs_btn(8 + ti, f"tab:{settings_pages[ti]}", settings_pages[ti])
                if b:
                    buttons.append(b)
            cur_si = settings_pages.index(pkey) if pkey in settings_pages else 0
            prev_s = settings_pages[(cur_si - 1) % len(settings_pages)]
            next_s = settings_pages[(cur_si + 1) % len(settings_pages)]
            bp = _hs_btn(20, "prev_settings", prev_s)
            bn = _hs_btn(21, "next_settings", next_s)
            if bp:
                buttons.append(bp)
            if bn:
                buttons.append(bn)
            page_img_path = (root_dir / base_tex["pack_rel_path"]) if (base_tex and base_tex.get("pack_rel_path")) else None
            for row_i in range(7):
                b_val = _hs_btn(38 + row_i, f"val:v{row_i}", None)
                if not b_val:
                    continue
                if not _has_ui_box_at(page_img_path, b_val["x"], b_val["y"], b_val["w"], b_val["h"]):
                    continue
                b_dec = _hs_btn(24 + row_i, f"dec:v{row_i}", None)
                b_inc = _hs_btn(31 + row_i, f"inc:v{row_i}", None)
                if b_dec:
                    buttons.append(b_dec)
                if b_inc:
                    buttons.append(b_inc)
                buttons.append(b_val)
                if all_values:
                    dynamic_slots.append(
                        {
                            "id": f"v{row_i}",
                            "x": b_val["x"],
                            "y": b_val["y"],
                            "w": b_val["w"],
                            "h": b_val["h"],
                            "kind": "value",
                            "options": all_values,
                            "default_idx": row_i % len(all_values),
                        }
                    )
        # Home page: big preview (tb) + 4 status/option rows (v0..v3) on the right
        elif pkey == home_key:
            if all_thumbs:
                dynamic_slots.append(
                    {
                        "id": "tb",
                        "x": 248.0,
                        "y": 144.0,
                        "w": 300.0,
                        "h": 300.0,
                        "kind": "thumb",
                        "options": all_thumbs,
                        "default_idx": 0,
                    }
                )
            for row_i in range(4):
                b_val = _hs_btn(38 + row_i, f"val:v{row_i}", None)
                if not b_val:
                    continue
                if row_i >= 2:
                    b_dec = _hs_btn(24 + row_i, f"dec:v{row_i}", None)
                    b_inc = _hs_btn(31 + row_i, f"inc:v{row_i}", None)
                    if b_dec:
                        buttons.append(b_dec)
                    if b_inc:
                        buttons.append(b_inc)
                buttons.append(b_val)
                if all_values:
                    dynamic_slots.append(
                        {
                            "id": f"v{row_i}",
                            "x": b_val["x"],
                            "y": b_val["y"],
                            "w": b_val["w"],
                            "h": b_val["h"],
                            "kind": "value",
                            "options": all_values,
                            "default_idx": row_i % len(all_values),
                        }
                    )
        # Detail page: big thumbnail preview (tb) + back button
        elif pkey == "detail":
            bb = _hs_btn(23, "back", home_key)
            if bb:
                buttons.append(bb)
            if all_thumbs:
                dynamic_slots.append(
                    {
                        "id": "tb",
                        "x": 248.0,
                        "y": 144.0,
                        "w": 300.0,
                        "h": 300.0,
                        "kind": "thumb",
                        "options": all_thumbs,
                        "default_idx": 0,
                    }
                )

        panels_out[pkey] = {
            "key": pkey,
            "id": f"{ident}:{pkey}",
            "width": width,
            "height": height,
            "tex_w": width,
            "tex_h": height,
            "board_uv": [0.0, 0.0, float(width), float(height)],
            "base_texture": base_tex,
            "lang_textures": {},
            "buttons": buttons,
            "decors": [],
            "dynamic_slots": dynamic_slots,
        }

    return {
        "mode": "floating_panel",
        "identifier": ident,
        "home_panel": home_key,
        "locales": [],
        "default_locale": "default",
        "panels": panels_out,
    }


def _find_script_book_pages_table(root_dir: Path) -> list[dict[str, Any]] | None:
    """Detect script-embedded interactive book page tables (`[{id:"home",b:[...],i:[...]}, ...]`, e.g. Build Your Vehicle)."""
    for p in root_dir.rglob("*.js"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if "/scripts/" not in f"/{rel}" and not rel.startswith("scripts/"):
            continue
        try:
            txt = p.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue
        m = re.search(r'=\s*\[\{id:"home",', txt)
        if not m:
            continue
        start = txt.find("[", m.start())
        depth = 0
        in_str: str | None = None
        esc = False
        end = start
        for idx in range(start, len(txt)):
            ch = txt[idx]
            if in_str:
                if esc:
                    esc = False
                elif ch == "\\":
                    esc = True
                elif ch == in_str:
                    in_str = None
            else:
                if ch in ('"', "'"):
                    in_str = ch
                elif ch == "[":
                    depth += 1
                elif ch == "]":
                    depth -= 1
                    if depth == 0:
                        end = idx + 1
                        break
        if end <= start:
            continue
        raw = txt[start:end]
        raw = re.sub(r'(?<=[{,])([a-zA-Z_]\w*):', r'"\1":', raw)
        raw = re.sub(r'(?<=[:,\[])\.(\d+)', r'0.\1', raw)
        raw = re.sub(r'(?<=[:,\[])-\.(\d+)', r'-0.\1', raw)
        while ",," in raw:
            raw = raw.replace(",,", ",null,")
        try:
            data = json.loads(raw)
        except Exception:
            continue
        if isinstance(data, list) and len(data) >= 2 and isinstance(data[0], dict) and "b" in data[0]:
            return data
    return None


def _eval_default_block_state_vis(expr: Any) -> bool:
    """Evaluate a Bedrock block `bone_visibility` expression under default block states (0 / false)."""
    if isinstance(expr, bool):
        return expr
    if not isinstance(expr, str):
        return True
    s = expr.strip()
    if not s:
        return True
    s_py = re.sub(r"\b(?:q|query)\.block_state\([^)]*\)", "0", s)
    s_py = s_py.replace("&&", " and ").replace("||", " or ")
    s_py = re.sub(r"!(?!=)", " not ", s_py)
    s_py = re.sub(r"\bfalse\b", "False", s_py, flags=re.IGNORECASE)
    s_py = re.sub(r"\btrue\b", "True", s_py, flags=re.IGNORECASE)
    try:
        return bool(eval(s_py, {"__builtins__": {}}, {}))
    except Exception:
        return True


def _make_full_block_geo(ident: str) -> dict[str, Any]:
    """Synthesize a standard 16x16x16 unit-cube BedrockGeo3D for `minecraft:geometry.full_block`."""
    full_face = {"uv": [0.0, 0.0], "uv_size": [16.0, 16.0]}
    return {
        "identifier": ident,
        "texture_width": 16,
        "texture_height": 16,
        "bones": [
            {
                "name": "cube",
                "parent": None,
                "pivot": [0.0, 8.0, 0.0],
                "rotation": [0.0, 0.0, 0.0],
                "cubes": [
                    {
                        "origin": [-8.0, 0.0, -8.0],
                        "size": [16.0, 16.0, 16.0],
                        "inflate": 0.0,
                        "mirror": False,
                        "uv_faces": {
                            "north": full_face,
                            "south": full_face,
                            "east": full_face,
                            "west": full_face,
                            "up": full_face,
                            "down": full_face,
                        },
                    }
                ],
            }
        ],
    }


def _resolve_atlas_texture_path(tex_key: str, atlas_map: dict[str, Any]) -> str | None:
    entry = atlas_map.get(tex_key)
    if not isinstance(entry, dict):
        return None
    tv = entry.get("textures")
    if isinstance(tv, str):
        return tv
    if isinstance(tv, list) and tv:
        first = tv[0]
        if isinstance(first, str):
            return first
        if isinstance(first, dict) and isinstance(first.get("path"), str):
            return first["path"]
    if isinstance(tv, dict) and isinstance(tv.get("path"), str):
        return tv["path"]
    return None


def _build_addon_item_icon_index(
    root_dir: Path,
    tex_lookup: dict[str, dict[str, Any]],
) -> tuple[dict[str, dict[str, Any]], dict[str, dict[str, Any]]]:
    """Resolve custom addon items/blocks to either 2D item sprites or 3D isometric block models."""
    item_atlas: dict[str, Any] = {}
    terrain_atlas: dict[str, Any] = {}
    bp_items: dict[str, dict[str, Any]] = {}
    bp_blocks: dict[str, dict[str, Any]] = {}
    block_geos: dict[str, dict[str, Any]] = {}

    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        name_low = p.name.lower()
        if name_low == "item_texture.json":
            d = parse_jsonc(p.read_text(encoding="utf-8", errors="replace")).data
            if isinstance(d, dict) and isinstance(d.get("texture_data"), dict):
                item_atlas.update(d["texture_data"])
        elif name_low == "terrain_texture.json":
            d = parse_jsonc(p.read_text(encoding="utf-8", errors="replace")).data
            if isinstance(d, dict) and isinstance(d.get("texture_data"), dict):
                terrain_atlas.update(d["texture_data"])
        elif rel.endswith(".geo.json") or "/models/" in f"/{rel}" or rel.startswith("models/"):
            d = parse_jsonc(p.read_text(encoding="utf-8", errors="replace")).data
            if isinstance(d, dict) and isinstance(d.get("minecraft:geometry"), list):
                for g in d["minecraft:geometry"]:
                    if isinstance(g, dict):
                        gid = str((g.get("description") or {}).get("identifier") or "").strip()
                        if gid:
                            extracted = _extract_full_3d_geo({"minecraft:geometry": [g]}, gid)
                            if extracted:
                                block_geos[gid] = extracted
        elif "/items/" in f"/{rel}" or rel.startswith("items/"):
            d = parse_jsonc(p.read_text(encoding="utf-8", errors="replace")).data
            mi = d.get("minecraft:item") if isinstance(d, dict) else None
            if isinstance(mi, dict):
                ident = str((mi.get("description") or {}).get("identifier") or "").strip()
                if ident:
                    bp_items[ident] = mi
        elif "/blocks/" in f"/{rel}" or rel.startswith("blocks/"):
            d = parse_jsonc(p.read_text(encoding="utf-8", errors="replace")).data
            mb = d.get("minecraft:block") if isinstance(d, dict) else None
            if isinstance(mb, dict):
                ident = str((mb.get("description") or {}).get("identifier") or "").strip()
                if ident:
                    bp_blocks[ident] = mb

    specs: dict[str, dict[str, Any]] = {}
    models_3d: dict[str, dict[str, Any]] = {}

    def _resolve_block(block_id: str) -> dict[str, Any] | None:
        mb = bp_blocks.get(block_id)
        if not mb:
            return None
        comps = mb.get("components") if isinstance(mb.get("components"), dict) else {}
        mats = comps.get("minecraft:material_instances")
        tex_key = ""
        if isinstance(mats, dict):
            star = mats.get("*") or next(iter(mats.values()), None)
            if isinstance(star, dict) and isinstance(star.get("texture"), str):
                tex_key = star["texture"]
        tpath = _resolve_atlas_texture_path(tex_key, terrain_atlas) if tex_key else None
        tinfo = _resolve_tex_entry(tpath, tex_lookup) if tpath else None
        if not tinfo:
            return None

        geo_comp = comps.get("minecraft:geometry")
        geo_id = ""
        bone_vis: dict[str, Any] = {}
        if isinstance(geo_comp, str):
            geo_id = geo_comp
        elif isinstance(geo_comp, dict):
            geo_id = str(geo_comp.get("identifier") or "")
            if isinstance(geo_comp.get("bone_visibility"), dict):
                bone_vis = geo_comp["bone_visibility"]

        geo_obj: dict[str, Any] | None = None
        if geo_id == "minecraft:geometry.full_block" or not geo_id:
            geo_obj = _make_full_block_geo(f"full_block:{block_id}")
        elif geo_id in block_geos:
            src_geo = block_geos[geo_id]
            hidden_bones = {bn for bn, expr in bone_vis.items() if not _eval_default_block_state_vis(expr)}
            if hidden_bones:
                geo_obj = {
                    **src_geo,
                    "bones": [b for b in src_geo["bones"] if b["name"] not in hidden_bones],
                }
            else:
                geo_obj = src_geo
        if not geo_obj:
            return None

        models_3d[block_id] = geo_obj
        return {"kind": "block3d", "texture": tinfo, "model_3d_key": block_id}

    for block_id in bp_blocks:
        spec = _resolve_block(block_id)
        if spec:
            specs[block_id] = spec

    for item_id, mi in bp_items.items():
        comps = mi.get("components") if isinstance(mi.get("components"), dict) else {}
        ic = comps.get("minecraft:icon")
        icon_key = ""
        if isinstance(ic, str):
            icon_key = ic
        elif isinstance(ic, dict):
            tx = ic.get("textures")
            if isinstance(tx, dict) and isinstance(tx.get("default"), str):
                icon_key = tx["default"]
            elif isinstance(ic.get("texture"), str):
                icon_key = ic["texture"]
        if icon_key:
            tpath = _resolve_atlas_texture_path(icon_key, item_atlas)
            tinfo = _resolve_tex_entry(tpath, tex_lookup) if tpath else None
            if tinfo:
                specs[item_id] = {"kind": "2d", "texture": tinfo}
                continue
        bp_comp = comps.get("minecraft:block_placer")
        if isinstance(bp_comp, dict) and isinstance(bp_comp.get("block"), str):
            blk_spec = specs.get(bp_comp["block"]) or _resolve_block(bp_comp["block"])
            if blk_spec:
                specs[item_id] = blk_spec

    return specs, models_3d


def _extract_generic_rp_panel_bundle(
    root_dir: Path,
    desc: dict[str, Any],
    tex_lookup: dict[str, dict[str, Any]],
) -> dict[str, Any] | None:
    """Pure-RP fallback extractor for ANY unknown multi-RenderController flat floating panel entity.

    Reads only standard Bedrock RP `.geo.json` + `render_controllers` (no pack-specific scripts required):
    - Main largest flat cube becomes the panel board (`bg` / `board`) with page selector for its texture array.
    - Sub-bones driven by other RenderControllers become clickable `dynamic_slots` with texture cyclers.
    """
    ident = str(desc.get("identifier", "floating_panel"))
    texs = desc.get("textures") or {}
    geos = desc.get("geometry") or {}
    geo_id = str(geos.get("default") or next(iter(geos.values()), ""))
    if not geo_id:
        return None

    # Load geometry & render controllers
    gobj: dict[str, Any] | None = None
    rc_defs: dict[str, dict[str, Any]] = {}
    for p in root_dir.rglob("*.json"):
        rel = p.relative_to(root_dir).as_posix().lower()
        if ("/models/" in f"/{rel}" or rel.startswith("models/")) and gobj is None:
            txt = p.read_text(encoding="utf-8", errors="replace")
            if geo_id in txt:
                res = parse_jsonc(txt)
                if isinstance(res.data, dict) and isinstance(res.data.get("minecraft:geometry"), list):
                    for g in res.data["minecraft:geometry"]:
                        if isinstance(g, dict) and str((g.get("description") or {}).get("identifier") or "") == geo_id:
                            gobj = g
                            break
        elif "/render_controllers/" in f"/{rel}" or rel.startswith("render_controllers/"):
            res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
            if isinstance(res.data, dict) and isinstance(res.data.get("render_controllers"), dict):
                rc_defs.update(res.data["render_controllers"])

    if not gobj:
        return None

    gdesc = gobj.get("description") or {}
    tex_w = int(gdesc.get("texture_width") or 1024)
    tex_h = int(gdesc.get("texture_height") or 640)
    bones = [b for b in (gobj.get("bones") or []) if isinstance(b, dict) and b.get("name")]
    bones_by_name = {str(b["name"]): b for b in bones}

    # Find largest flat cube as main board
    board_name = ""
    board_cube: dict[str, Any] | None = None
    best_area = 0.0
    for b in bones:
        bname = str(b["name"])
        if any(skip in bname.lower() for skip in ("shadow", "back", "glass", "hov", "cursor")):
            continue
        for c in b.get("cubes") or []:
            sz = c.get("size") if isinstance(c, dict) else None
            if isinstance(sz, list) and len(sz) == 3 and float(sz[2]) == 0.0:
                area = abs(float(sz[0]) * float(sz[1]))
                if area > best_area:
                    best_area = area
                    board_name = bname
                    board_cube = c

    if not board_cube:
        return None

    bo = board_cube.get("origin") or [0, 0, 0]
    bs = board_cube.get("size") or [1, 1, 0]
    bx, by = float(bo[0]), float(bo[1])
    bw, bh = max(0.001, float(bs[0])), max(0.001, float(bs[1]))
    board_uv = _cube_north_uv(board_cube) or [0.0, 0.0, float(tex_w), float(tex_h)]
    width = max(64, int(round(board_uv[2])))
    height = max(64, int(round(board_uv[3])))

    def _resolve_rc_tex_list(rc: dict[str, Any]) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        # First check arrays.textures
        arrs = (rc.get("arrays") or {}).get("textures") or {}
        if isinstance(arrs, dict):
            for arr_vals in arrs.values():
                if isinstance(arr_vals, list):
                    for tv in arr_vals:
                        tk = str(tv).split(".", 1)[-1]
                        tpath = texs.get(tk)
                        if isinstance(tpath, str):
                            found = _resolve_tex_entry(tpath, tex_lookup)
                            if found and found["id"] not in seen_ids:
                                seen_ids.add(found["id"])
                                out.append(found)
        # Also check direct textures: ["Texture.xxx"]
        for tv in rc.get("textures") or []:
            if isinstance(tv, str) and tv.lower().startswith("texture."):
                tk = tv.split(".", 1)[1]
                tpath = texs.get(tk)
                if isinstance(tpath, str):
                    found = _resolve_tex_entry(tpath, tex_lookup)
                    if found and found["id"] not in seen_ids:
                        seen_ids.add(found["id"])
                        out.append(found)
        return out

    # Resolve all RCs with their texture lists and geometry info
    rc_entries_resolved: list[dict[str, Any]] = []
    for rc_entry in desc.get("render_controllers") or []:
        rc_id = rc_entry if isinstance(rc_entry, str) else (next(iter(rc_entry.keys())) if isinstance(rc_entry, dict) and rc_entry else "")
        rc = rc_defs.get(rc_id)
        if not isinstance(rc, dict):
            continue
        rc_texs = _resolve_rc_tex_list(rc)
        if not rc_texs:
            continue
        enabled_bones: list[str] = []
        for pv in rc.get("part_visibility") or []:
            if isinstance(pv, dict):
                for bn, val in pv.items():
                    if bn != "*" and val is not False and str(val).lower() != "false":
                        enabled_bones.append(bn)
        rc_entries_resolved.append({"id": rc_id, "rc": rc, "texs": rc_texs, "bones": enabled_bones})

    # Pick the RC with the largest texture array (preferring 'pages'/'page'/'bg' in name) as the primary page list
    primary_rc = None
    best_rc_score = -1
    for item in rc_entries_resolved:
        low_id = item["id"].lower()
        if any(skip in low_id for skip in ("cursor", "highlight", "tip", "mark", "keys", "count")):
            continue
        score = len(item["texs"]) * 10 + (50 if ("page" in low_id or "bg" in low_id) else 0)
        if score > best_rc_score:
            best_rc_score = score
            primary_rc = item

    bg_pages: list[dict[str, Any]] = primary_rc["texs"] if primary_rc else []

    # Check if there is a static full-board paper/parchment underlay (e.g. rc_bv:guidebook `paper.png`)
    underlay_tex: dict[str, Any] | None = None
    for item in rc_entries_resolved:
        if item is primary_rc:
            continue
        low_id = item["id"].lower()
        if len(item["texs"]) == 1 and ("paper" in low_id or "parchment" in low_id or "backdrop" in low_id):
            underlay_tex = item["texs"][0]
            break

    # Check if there is a per-page aligned overlay array (e.g. rc_bv:guidebook `counts` Array.counts[page])
    per_page_overlays: list[dict[str, Any] | None] = []
    for item in rc_entries_resolved:
        if item is primary_rc:
            continue
        low_id = item["id"].lower()
        if "count" in low_id or "overlay" in low_id:
            arrs = (item["rc"].get("arrays") or {}).get("textures") or {}
            if isinstance(arrs, dict) and arrs:
                raw_arr = next(iter(arrs.values()))
                if isinstance(raw_arr, list) and len(raw_arr) == len(bg_pages):
                    for tv in raw_arr:
                        tk = str(tv).split(".", 1)[-1]
                        if tk.lower() in ("blank", "empty", "none"):
                            per_page_overlays.append(None)
                        else:
                            tpath = texs.get(tk)
                            per_page_overlays.append(_resolve_tex_entry(tpath, tex_lookup) if isinstance(tpath, str) else None)
                    break

    dynamic_slots: list[dict[str, Any]] = []
    slot_buttons: list[dict[str, Any]] = []
    seen_slot_bones: set[str] = set()

    for item in rc_entries_resolved:
        if item is primary_rc:
            continue
        low_id = item["id"].lower()
        if any(skip in low_id for skip in ("cover", "paper", "cursor", "highlight", "tip", "mark", "keys", "count")):
            continue
        for bn in item["bones"]:
            low_bn = bn.lower()
            if bn in seen_slot_bones or bn == board_name or any(skip in low_bn for skip in ("hov", "cursor", "flash", "shadow", "back", "glass", "root")):
                continue
            bobj = bones_by_name.get(bn)
            if not bobj or not bobj.get("cubes"):
                continue
            c0 = bobj["cubes"][0]
            co = c0.get("origin") or [0, 0, 0]
            cs = c0.get("size") or [0, 0, 0]
            px = (float(co[0]) - bx) / bw * width
            py = (by + bh - (float(co[1]) + float(cs[1]))) / bh * height
            pw = float(cs[0]) / bw * width
            ph = float(cs[1]) / bh * height
            if pw < 8 or ph < 8 or px < -4 or py < -4 or px + pw > width + 8 or py + ph > height + 8:
                continue
            seen_slot_bones.add(bn)
            dynamic_slots.append(
                {
                    "id": bn,
                    "x": round(px, 2),
                    "y": round(py, 2),
                    "w": round(pw, 2),
                    "h": round(ph, 2),
                    "kind": "value",
                    "options": item["texs"],
                    "default_idx": 0,
                }
            )
            slot_buttons.append(
                {
                    "id": f"val:{bn}",
                    "x": round(px, 2),
                    "y": round(py, 2),
                    "w": round(pw, 2),
                    "h": round(ph, 2),
                    "target_panel": None,
                    "uv_normal": None,
                    "uv_hover": None,
                    "uv_on": None,
                    "uv_content": None,
                    "hidden_default": False,
                }
            )

    if not bg_pages:
        for tv in texs.values():
            if isinstance(tv, str):
                found = _resolve_tex_entry(tv, tex_lookup)
                if found:
                    bg_pages.append(found)
                    break
    if not bg_pages:
        return None

    # Use actual page image dimensions if available (e.g. 384x256 for rc_bv:guidebook)
    first_page_w = int(bg_pages[0].get("width") or width)
    first_page_h = int(bg_pages[0].get("height") or height)

    # Check if there is also a static hardcover frame (e.g. cover.png 396x272 around paper.png 384x256)
    cover_underlay: dict[str, Any] | None = None
    for item in rc_entries_resolved:
        if item is primary_rc:
            continue
        if len(item["texs"]) == 1 and "cover" in item["id"].lower():
            cw = int(item["texs"][0].get("width") or 0)
            ch = int(item["texs"][0].get("height") or 0)
            if cw >= first_page_w and ch >= first_page_h:
                cover_underlay = item["texs"][0]
                break

    ox = 0.0
    oy = 0.0
    if underlay_tex:
        if cover_underlay:
            width = int(cover_underlay.get("width") or first_page_w)
            height = int(cover_underlay.get("height") or first_page_h)
            ox = round((width - first_page_w) / 2.0, 2)
            oy = round((height - first_page_h) / 2.0, 2)
        else:
            width, height = first_page_w, first_page_h
        tex_w, tex_h = width, height
        board_uv = [0.0, 0.0, float(width), float(height)]

    # Optional script-driven page button & item icon table (e.g. Build Your Vehicle `ii`)
    script_pages = _find_script_book_pages_table(root_dir)
    if script_pages and len(script_pages) != len(bg_pages):
        script_pages = None

    addon_icon_specs: dict[str, dict[str, Any]] = {}
    all_block_models_3d: dict[str, dict[str, Any]] = {}
    used_block_models_3d: dict[str, dict[str, Any]] = {}
    icon_by_stem: dict[str, dict[str, Any]] = {}
    if script_pages:
        addon_icon_specs, all_block_models_3d = _build_addon_item_icon_index(root_dir, tex_lookup)
        for tpath_low, tinfo in tex_lookup.items():
            stem = Path(tpath_low).stem.lower()
            is_item = "/items/" in f"/{tpath_low}"
            if stem not in icon_by_stem:
                icon_by_stem[stem] = tinfo
            elif is_item and "/items/" not in f"/{icon_by_stem[stem].get('pack_rel_path', '').lower()}":
                icon_by_stem[stem] = tinfo

    # Pre-compute panel keys by index so script buttons (`go`, `page`, `home`, `back`) can target exact keys
    pkeys: list[str] = []
    seen_pkeys: set[str] = set()
    for idx, page_tex in enumerate(bg_pages):
        pkey = Path(page_tex.get("pack_rel_path") or f"page_{idx}").stem
        if pkey in seen_pkeys:
            pkey = f"{pkey}_{idx}"
        seen_pkeys.add(pkey)
        pkeys.append(pkey)

    panels_out: dict[str, dict[str, Any]] = {}
    for idx, page_tex in enumerate(bg_pages):
        pkey = pkeys[idx]
        page_slots = list(dynamic_slots)
        page_buttons = list(slot_buttons)

        if underlay_tex:
            layered: list[dict[str, Any]] = []
            if cover_underlay:
                layered.append(
                    {
                        "id": "paper_underlay",
                        "x": ox,
                        "y": oy,
                        "w": float(first_page_w),
                        "h": float(first_page_h),
                        "kind": "thumb",
                        "options": [underlay_tex],
                        "default_idx": 0,
                    }
                )
            layered.append(
                {
                    "id": f"page_{idx}",
                    "x": ox,
                    "y": oy,
                    "w": float(first_page_w),
                    "h": float(first_page_h),
                    "kind": "thumb",
                    "options": [page_tex],
                    "default_idx": 0,
                }
            )
            if idx < len(per_page_overlays) and per_page_overlays[idx]:
                layered.append(
                    {
                        "id": f"counts_{idx}",
                        "x": ox,
                        "y": oy,
                        "w": float(first_page_w),
                        "h": float(first_page_h),
                        "kind": "value",
                        "options": [per_page_overlays[idx]],
                        "default_idx": 0,
                    }
                )
            page_slots = layered + page_slots

        if script_pages:
            sp = script_pages[idx]
            # Add clickable page buttons (home / back / go / page / close / ponder)
            for b_i, b_raw in enumerate(sp.get("b") or []):
                if not isinstance(b_raw, list) or len(b_raw) < 5:
                    continue
                x0, y0, x1, y1, act = float(b_raw[0]), float(b_raw[1]), float(b_raw[2]), float(b_raw[3]), str(b_raw[4])
                arg = b_raw[5] if len(b_raw) > 5 else None
                target: str | None = None
                bid = f"{act}:{arg}" if arg is not None else act
                if act == "home":
                    bid = "home"
                    target = pkeys[0]
                elif act == "back":
                    bid = "back"
                    target = pkeys[0]
                elif act == "close":
                    bid = "close"
                    target = pkeys[0] if idx != 0 else None
                elif act in ("go", "page") and isinstance(arg, int) and 0 <= arg < len(pkeys):
                    target = pkeys[arg]
                elif act == "ponder":
                    bid = f"3D拼装演示:{arg}"
                page_buttons.append(
                    {
                        "id": bid if bid else f"btn_{b_i}",
                        "x": ox + x0,
                        "y": oy + y0,
                        "w": max(4.0, x1 - x0),
                        "h": max(4.0, y1 - y0),
                        "target_panel": target,
                        "uv_normal": None,
                        "uv_hover": None,
                        "uv_on": None,
                        "uv_content": None,
                        "hidden_default": False,
                    }
                )
            # Add 2D item icons, 3D isometric custom block icons, and vanilla recipe item icons
            for ic_i, ic_raw in enumerate(sp.get("i") or []):
                if not isinstance(ic_raw, list) or len(ic_raw) < 4 or not isinstance(ic_raw[3], str):
                    continue
                cx, cy, sz, item_id = float(ic_raw[0]), float(ic_raw[1]), float(ic_raw[2]), ic_raw[3]
                short = item_id.split(":")[-1].lower()
                ix = ox + cx - sz / 2.0
                iy = oy + cy - sz / 2.0
                if item_id.startswith("minecraft:"):
                    page_slots.append(
                        {
                            "id": f"vanilla_{ic_i}_{short}",
                            "x": ix,
                            "y": iy,
                            "w": sz,
                            "h": sz,
                            "kind": "vanilla",
                            "vanilla_item": short,
                            "options": [],
                            "default_idx": 0,
                        }
                    )
                    page_buttons.append(
                        {
                            "id": f"原版材料: {short}",
                            "x": ix,
                            "y": iy,
                            "w": sz,
                            "h": sz,
                            "target_panel": None,
                            "uv_normal": None,
                            "uv_hover": None,
                            "uv_on": None,
                            "uv_content": None,
                            "hidden_default": False,
                        }
                    )
                    continue

                spec = addon_icon_specs.get(item_id)
                if spec and spec["kind"] == "block3d":
                    mkey = spec["model_3d_key"]
                    if mkey in all_block_models_3d:
                        used_block_models_3d[mkey] = all_block_models_3d[mkey]
                        page_slots.append(
                            {
                                "id": f"icon3d_{ic_i}_{short}",
                                "x": ix,
                                "y": iy,
                                "w": sz,
                                "h": sz,
                                "kind": "block3d",
                                "model_3d_key": mkey,
                                "options": [spec["texture"]],
                                "default_idx": 0,
                            }
                        )
                        continue
                if spec and spec["kind"] == "2d":
                    page_slots.append(
                        {
                            "id": f"icon_{ic_i}_{short}",
                            "x": ix,
                            "y": iy,
                            "w": sz,
                            "h": sz,
                            "kind": "value",
                            "options": [spec["texture"]],
                            "default_idx": 0,
                        }
                    )
                    continue
                # Fallback: 2D /items/ texture by stem
                icon_tex = icon_by_stem.get(short)
                if icon_tex and "/items/" in f"/{str(icon_tex.get('pack_rel_path') or '').lower()}":
                    page_slots.append(
                        {
                            "id": f"icon_{ic_i}_{short}",
                            "x": ix,
                            "y": iy,
                            "w": sz,
                            "h": sz,
                            "kind": "value",
                            "options": [icon_tex],
                            "default_idx": 0,
                        }
                    )

        panels_out[pkey] = {
            "key": pkey,
            "id": f"{ident}:{pkey}",
            "width": width,
            "height": height,
            "tex_w": tex_w,
            "tex_h": tex_h,
            "board_uv": board_uv,
            "base_texture": cover_underlay or underlay_tex or page_tex,
            "lang_textures": {},
            "buttons": page_buttons,
            "decors": [],
            "dynamic_slots": page_slots,
        }

    home_key = next(iter(panels_out.keys()))
    out_bundle: dict[str, Any] = {
        "mode": "floating_panel",
        "identifier": ident,
        "home_panel": home_key,
        "locales": [],
        "default_locale": "default",
        "panels": panels_out,
    }
    if used_block_models_3d:
        out_bundle["block_models_3d"] = used_block_models_3d
    return out_bundle


def extract_interactive_guidebook(
    root_dir: Path,
    tex_lookup: dict[str, dict[str, Any]],
    identifier: str | None = None,
) -> dict[str, Any] | None:
    """Find and bundle an interactive guidebook (`ui_layers`, `floating_panel`, or `flipbook_3d`)."""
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

    if picked["mode"] == "floating_panel":
        if picked.get("hotspot_def"):
            return _extract_hotspot_panel_bundle(root_dir, picked["desc"], picked["hotspot_def"], tex_lookup)
        if picked.get("generic_rp_panel"):
            return _extract_generic_rp_panel_bundle(root_dir, picked["desc"], tex_lookup)
        return _extract_floating_panel_bundle(root_dir, picked["panels_def"], picked["home_panel"], tex_lookup)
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
