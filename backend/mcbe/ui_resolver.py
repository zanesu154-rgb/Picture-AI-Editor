"""MCBE JSON UI inheritance tree resolver & UV slice extractor.

Ported and adapted from easy-see-jsonUI/src/resolver.js and conditional-variables.js:
- Indexes all ui/*.json files by `namespace.control_name`
- Resolves `@namespace.template` and `@template` inheritance with cycle/depth guards
- Applies `_global_variables.json`, `$var|default` vs `$var` precedence, and `variables` rules
- Extracts concrete `texture`, `uv`, `uv_size`, `nineslice_size`, and `size` rules mapped to textures
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from backend.mcbe.jsonc import parse_jsonc

_VAR_REF_RE = re.compile(r"\$[\w]+")


@dataclass
class UvSlice:
    x: int
    y: int
    w: int
    h: int
    control_name: str = ""
    ui_file: str = ""
    source: str = "ui_json"  # 'ui_json' | 'geo_json' | 'manual'
    nineslice_size: Any = None
    scene: dict[str, Any] | None = None

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "x": self.x,
            "y": self.y,
            "w": self.w,
            "h": self.h,
            "control_name": self.control_name,
            "ui_file": self.ui_file,
            "source": self.source,
            "nineslice_size": self.nineslice_size,
        }
        if self.scene is not None:
            out["scene"] = self.scene
        return out


@dataclass
class TextureUiUsage:
    texture_ref: str
    ui_files: set[str] = field(default_factory=set)
    control_names: set[str] = field(default_factory=set)
    slices: list[UvSlice] = field(default_factory=list)
    is_nineslice: bool = False
    is_server_form_only: bool = False
    namespaces: set[str] = field(default_factory=set)


def _rule_list(value: Any) -> list[dict[str, Any]]:
    if isinstance(value, list):
        return [v for v in value if isinstance(v, dict)]
    if isinstance(value, dict):
        return [value]
    return []


def _apply_variables(scope: dict[str, Any], obj: dict[str, Any]) -> dict[str, Any]:
    result = dict(scope)
    if not isinstance(obj, dict):
        return result
    # Pass 1: $var|default only if not already in scope
    for k, v in obj.items():
        if isinstance(k, str) and k.startswith("$") and k.endswith("|default"):
            base_k = k[:-8]
            if base_k not in result:
                result[base_k] = v
    # Pass 2: explicit $var overrides
    for k, v in obj.items():
        if isinstance(k, str) and k.startswith("$") and not k.endswith("|default"):
            result[k] = v
    # Pass 3: unconditional or default variables blocks
    for rule in _rule_list(obj.get("variables")):
        if rule.get("requires") is None or rule.get("requires") is True:
            for k, v in rule.items():
                if isinstance(k, str) and k.startswith("$"):
                    base_k = k[:-8] if k.endswith("|default") else k
                    result[base_k] = v
    return result


def _dereference(value: Any, vars_map: dict[str, Any], seen: set[str] | None = None, deep: bool = True) -> Any:
    if seen is None:
        seen = set()
    if isinstance(value, str) and value.startswith("$") and value in vars_map:
        if value in seen:
            return value
        return _dereference(vars_map[value], vars_map, seen | {value}, deep)
    if deep and isinstance(value, list):
        return [_dereference(v, vars_map, seen, True) for v in value]
    if deep and isinstance(value, dict):
        return {k: _dereference(v, vars_map, seen, True) for k, v in value.items()}
    return value


def _normalize_texture_ref(tex: str) -> str:
    t = tex.replace("\\", "/").strip()
    if t.startswith("./"):
        t = t[2:]
    if t.lower().endswith(".png"):
        t = t[:-4]
    return t


def _as_int_pair(val: Any) -> tuple[int, int] | None:
    if isinstance(val, list) and len(val) == 2:
        try:
            return int(round(float(val[0]))), int(round(float(val[1])))
        except (TypeError, ValueError):
            return None
    return None


def resolve_ui_textures(root_dir: Path) -> tuple[dict[str, TextureUiUsage], list[str]]:
    """Scan all ui/*.json in root_dir, expand inheritance trees, and collect texture UV usages."""
    docs: dict[str, dict[str, Any]] = {}
    index: dict[str, list[dict[str, Any]]] = {}
    globals_vars: dict[str, Any] = {}
    diagnostics: list[str] = []

    ui_files: list[Path] = []
    for p in sorted(root_dir.rglob("*.json")):
        rel = p.relative_to(root_dir).as_posix()
        if "/textures/" in f"/{rel}":
            continue
        if "/ui/" in f"/{rel}" or rel.startswith("ui/"):
            ui_files.append(p)

    # First load _global_variables.json
    for p in ui_files:
        if p.name == "_global_variables.json":
            res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
            if isinstance(res.data, dict):
                globals_vars = _apply_variables(globals_vars, res.data)

    # Parse all UI files and index namespace.control
    for p in ui_files:
        if p.name in ("_ui_defs.json", "_global_variables.json"):
            continue
        rel = p.relative_to(root_dir).as_posix()
        res = parse_jsonc(p.read_text(encoding="utf-8", errors="replace"))
        if res.error:
            diagnostics.append(f"{rel}: {res.error}")
            continue
        if not isinstance(res.data, dict):
            continue
        ns = res.data.get("namespace")
        if not isinstance(ns, str) or not ns:
            continue
        docs[rel] = res.data
        for name, obj in res.data.items():
            if isinstance(obj, dict) and not name.startswith("$"):
                base_name = name.split("@", 1)[0]
                key = f"{ns}.{base_name}"
                index.setdefault(key, []).append({
                    "file": rel,
                    "name": name,
                    "obj": obj,
                    "namespace": ns,
                })

    usages: dict[str, TextureUiUsage] = {}
    seen_slices: set[tuple[str, int, int, int, int]] = set()

    def flatten(
        name: str,
        obj: dict[str, Any],
        ns: str,
        scope: dict[str, Any],
        chain: list[str],
    ) -> tuple[dict[str, Any], str]:
        vars_map = _apply_variables(scope, obj)
        base_raw: dict[str, Any] = {}
        base_ns = ns
        if "@" in name:
            ref = name.split("@", 1)[1]
            # Dereference variables inside @ref
            ref = _VAR_REF_RE.sub(
                lambda m: str(_dereference(m.group(0), vars_map)) if m.group(0) in vars_map else m.group(0),
                ref,
            )
            if ref and "$" not in ref:
                key = ref if "." in ref else f"{ns}.{ref}"
                if key not in chain:
                    variants = index.get(key)
                    if variants:
                        target = variants[0]
                        base_raw, base_ns = flatten(
                            target["name"],
                            target["obj"],
                            target["namespace"],
                            vars_map,
                            chain + [key],
                        )
        merged = {**base_raw, **obj}
        out_ns = ns if "controls" in obj else base_ns
        return merged, out_ns

    def visit(
        name: str,
        obj: Any,
        ns: str,
        scope: dict[str, Any],
        ui_file: str,
        depth: int = 0,
        counter: list[int] | None = None,
    ) -> None:
        if counter is None:
            counter = [0]
        if not isinstance(obj, dict) or depth > 32 or counter[0] > 8000:
            return
        counter[0] += 1

        flat, flat_ns = flatten(name, obj, ns, scope, [])
        vars_map = _apply_variables(scope, flat)
        lookup = {**globals_vars, **vars_map}

        tex_raw = _dereference(flat.get("texture"), lookup)
        if isinstance(tex_raw, str) and tex_raw and not tex_raw.startswith(("$", "#", "(")):
            norm = _normalize_texture_ref(tex_raw)
            usage = usages.setdefault(norm, TextureUiUsage(texture_ref=norm))
            usage.ui_files.add(ui_file)
            usage.namespaces.add(ns)
            ctrl_clean = name.split("@", 1)[0]
            usage.control_names.add(ctrl_clean)

            nineslice = _dereference(flat.get("nineslice_size"), lookup)
            if nineslice is not None:
                usage.is_nineslice = True

            uv = _as_int_pair(_dereference(flat.get("uv"), lookup))
            uv_size = _as_int_pair(_dereference(flat.get("uv_size"), lookup))
            if uv is not None and uv_size is not None and uv_size[0] > 0 and uv_size[1] > 0:
                sig = (norm, uv[0], uv[1], uv_size[0], uv_size[1])
                if sig not in seen_slices:
                    seen_slices.add(sig)
                    usage.slices.append(
                        UvSlice(
                            x=uv[0],
                            y=uv[1],
                            w=uv_size[0],
                            h=uv_size[1],
                            control_name=ctrl_clean,
                            ui_file=ui_file,
                            source="ui_json",
                            nineslice_size=nineslice,
                        )
                    )

        controls = _dereference(flat.get("controls"), lookup, deep=False)
        if isinstance(controls, list):
            for entry in controls:
                if isinstance(entry, dict):
                    for child_name, child_obj in entry.items():
                        visit(child_name, child_obj, flat_ns, vars_map, ui_file, depth + 1, counter)

        # Also inspect modifications inserting controls
        mods = flat.get("modifications")
        if isinstance(mods, list):
            for mod in mods:
                if isinstance(mod, dict) and mod.get("array_name") == "controls":
                    val = mod.get("value")
                    entries = val if isinstance(val, list) else ([val] if isinstance(val, dict) else [])
                    for entry in entries:
                        if isinstance(entry, dict):
                            for child_name, child_obj in entry.items():
                                visit(child_name, child_obj, flat_ns, vars_map, ui_file, depth + 1, counter)

    for rel_file, data in docs.items():
        ns = data.get("namespace", "")
        root_scope = _apply_variables({}, data)
        for ctrl_name, ctrl_obj in data.items():
            if isinstance(ctrl_obj, dict) and not ctrl_name.startswith("$"):
                visit(ctrl_name, ctrl_obj, ns, root_scope, rel_file)

    for usage in usages.values():
        if usage.namespaces and usage.namespaces.issubset({"server_form", "common_buttons"}):
            usage.is_server_form_only = True

    return usages, diagnostics
