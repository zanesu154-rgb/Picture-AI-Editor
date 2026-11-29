"""Backend unit & integration tests for Picture-AI-Editor."""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

from backend.ai.script_runner import execute_localization_script, extract_python_code
from backend.mcbe.jsonc import parse_jsonc
from backend.mcbe.lang_parser import parse_lang_text
from backend.mcbe.pack_exporter import export_full_pack, export_override_mcpack
from backend.mcbe.pack_parser import scan_pack_directory, unpack_archive_to_dir
from backend.mcbe.ui_resolver import resolve_ui_textures
from backend.pixel_toolkit import (
    C_BRIGHT,
    C_SHADOW,
    CREAM_GRAD,
    draw_bl,
    draw_bl_gradient,
    draw_wrapped,
    get_font,
    protect_columns,
    restore_background,
    wrap_lines,
)


def _make_text_like_png(path: Path, width: int = 512, height: int = 192, transparent: bool = True):
    bg = (0, 0, 0, 0) if transparent else (232, 214, 178, 255)
    img = Image.new("RGBA", (width, height), bg)
    d = ImageDraw.Draw(img)
    # Draw several horizontal bands of pixel-like strokes
    for row_idx in range(8):
        y = 12 + row_idx * 20
        for x in range(10, 200, 6):
            d.rectangle([x, y, x + 3, y + 7], fill=(227, 120, 64, 255))
    # Draw an icon column at x=228..248
    d.rectangle([228, 16, 248, 36], fill=(99, 155, 255, 255))
    path.parent.mkdir(parents=True, exist_ok=True)
    img.save(path, format="PNG")


def test_jsonc_parser():
    raw = """\ufeff{
        // line comment
        "namespace": "guide_ns",
        /* block
           comment */
        "url": "https://example.com//keep_inside_string",
        "arr": [1, 2, 3,],
    }"""
    res = parse_jsonc(raw)
    assert res.error is None
    assert res.data["namespace"] == "guide_ns"
    assert res.data["url"] == "https://example.com//keep_inside_string"
    assert res.data["arr"] == [1, 2, 3]

    bad = '{"a": 1, "b": }'
    res_bad = parse_jsonc(bad)
    assert res_bad.error is not None
    assert "第 1 行" in res_bad.error


def test_ui_resolver_inheritance_and_uv(tmp_path: Path):
    ui_dir = tmp_path / "ui"
    ui_dir.mkdir(parents=True)
    (ui_dir / "_global_variables.json").write_text(
        '{"$guide_tex": "textures/ui/guidebook/items"}', encoding="utf-8"
    )
    (ui_dir / "guide_base.json").write_text(
        """{
            "namespace": "guide_base",
            "entry_template": {
                "type": "image",
                "texture": "$guide_tex",
                "$entry_uv|default": [0, 0],
                "uv": "$entry_uv",
                "uv_size": [256, 64]
            }
        }""",
        encoding="utf-8",
    )
    (ui_dir / "guide_screen.json").write_text(
        """{
            // Guidebook screen using template inheritance
            "namespace": "guide_screen",
            "main_panel": {
                "type": "panel",
                "controls": [
                    { "item_0@guide_base.entry_template": { "$entry_uv": [0, 0] } },
                    { "item_1@guide_base.entry_template": { "$entry_uv": [0, 64] } },
                    { "item_2@guide_base.entry_template": { "$entry_uv": [256, 0] } },
                ]
            }
        }""",
        encoding="utf-8",
    )

    usages, diags = resolve_ui_textures(tmp_path)
    assert not diags
    assert "textures/ui/guidebook/items" in usages
    slices = usages["textures/ui/guidebook/items"].slices
    assert len(slices) == 3
    coords = {(s.x, s.y, s.w, s.h) for s in slices}
    assert coords == {(0, 0, 256, 64), (0, 64, 256, 64), (256, 0, 256, 64)}


def test_lang_parser():
    entries = parse_lang_text(
        "\ufeff## comment\nitem.ac:arcane_compass.name=奥术罗盘 ## inline\nentity.ac:drake.name=秘境幼龙\n"
    )
    assert entries["item.ac:arcane_compass.name"] == "奥术罗盘"
    assert entries["entity.ac:drake.name"] == "秘境幼龙"


def test_pixel_toolkit_1bit_and_script_runner(tmp_path: Path):
    orig_png = tmp_path / "orig.png"
    out_png = tmp_path / "out.png"
    diff_png = tmp_path / "diff.png"
    _make_text_like_png(orig_png, 512, 128, transparent=True)

    # Verify direct 1-bit rendering has zero anti-aliased alpha values (only 0 or 255)
    canvas = Image.new("RGBA", (256, 64), (0, 0, 0, 0))
    f10 = get_font("10px")
    f12 = get_font("12px")
    draw_bl(canvas, (10, 10), "使用奥术罗盘交互", f10, C_BRIGHT, C_SHADOW)
    draw_bl_gradient(canvas, (10, 28), "秘境图鉴", f12, *CREAM_GRAD, C_SHADOW)
    arr = np.array(canvas)
    unique_alphas = set(np.unique(arr[:, :, 3]).tolist())
    assert unique_alphas.issubset({0, 255})

    lines = wrap_lines("使用奥术罗盘可以定位最近的秘境祭坛，并显示距离。", f10, 80)
    assert len(lines) >= 2
    assert not any(line and line[0] in "，。、：；！？" for line in lines)

    # Test isolated subprocess runner with `from pixel_toolkit import ...`
    llm_reply = """Here is the script:
```python
import os
from PIL import Image
from pixel_toolkit import (
    load_image, save_image, get_font, draw_bl, protect_columns,
    restore_background, C_BRIGHT, C_SHADOW
)

orig_img, orig_arr = load_image(os.environ["INPUT_PNG"])
out_arr = orig_arr.copy()
restore_background(out_arr, orig_arr, (0, 0, 224, 128), mode="transparent")
protect_columns(out_arr, orig_arr, ((224, 256),))
out_img = Image.fromarray(out_arr, "RGBA")
f10 = get_font("10px")
draw_bl(out_img, (12, 12), "测试汉化文本", f10, C_BRIGHT, C_SHADOW)
save_image(out_img, os.environ["OUTPUT_PNG"])
print("Rendered successfully")
```
"""
    code = extract_python_code(llm_reply)
    res = execute_localization_script(code, tmp_path / "render.py", orig_png, out_png, diff_png)
    assert res.ok, res.stderr
    assert out_png.exists()
    assert diff_png.exists()
    assert res.diff_stats["changed_pixels"] > 0
    # Verify protected icon column at (230, 20) was preserved verbatim
    out_arr = np.array(Image.open(out_png))
    assert tuple(out_arr[20, 230]) == (99, 155, 255, 255)


def test_triage_and_mcaddon_roundtrip(tmp_path: Path):
    # Construct a realistic .mcaddon with a nested RP.mcpack containing:
    # 1) Entity-rendered guidebook page (opaque parchment with text bands)
    # 2) JSON UI guidebook sheet (3 UV slices)
    # 3) Custom form 32x32 icon button (should be skip_suggested)
    rp_buf = io.BytesIO()
    with zipfile.ZipFile(rp_buf, "w") as rp:
        rp.writestr("manifest.json", json.dumps({"format_version": 2, "header": {"name": "Test RP"}}))
        rp.writestr("texts/zh_CN.lang", "item.test:sword.name=星辉长剑\n")
        rp.writestr("texts/en_US.lang", "item.test:sword.name=Starlight Sword\n")
        rp.writestr(
            "entity/guidebook.entity.json",
            json.dumps({
                "minecraft:client_entity": {
                    "description": {
                        "identifier": "test:guidebook_entity",
                        "textures": {"page_1": "textures/entity/guidebook/page_1"},
                    }
                }
            }),
        )
        rp.writestr(
            "ui/guide_screen.json",
            json.dumps({
                "namespace": "guide_screen",
                "root": {
                    "type": "panel",
                    "controls": [
                        {"c0": {"type": "image", "texture": "textures/ui/guide_items", "uv": [0, 0], "uv_size": [256, 64]}},
                        {"c1": {"type": "image", "texture": "textures/ui/guide_items", "uv": [0, 64], "uv_size": [256, 64]}},
                        {"c2": {"type": "image", "texture": "textures/ui/guide_items", "uv": [0, 128], "uv_size": [256, 64]}},
                    ],
                },
            }),
        )

        # Create PNGs in temp and add to zip
        p_book = tmp_path / "page_1.png"
        _make_text_like_png(p_book, 434, 400, transparent=False)
        rp.write(p_book, "textures/entity/guidebook/page_1.png")

        p_ui = tmp_path / "guide_items.png"
        _make_text_like_png(p_ui, 512, 192, transparent=True)
        rp.write(p_ui, "textures/ui/guide_items.png")

        p_icon = tmp_path / "form_icon.png"
        Image.new("RGBA", (32, 32), (80, 160, 240, 255)).save(p_icon)
        rp.write(p_icon, "textures/ui/icons/form_btn_icon.png")

    mcaddon = tmp_path / "sample.mcaddon"
    with zipfile.ZipFile(mcaddon, "w") as addon:
        addon.writestr("TestRP.mcpack", rp_buf.getvalue())

    unpacked = tmp_path / "unpacked"
    nested = unpack_archive_to_dir(mcaddon, unpacked)
    assert len(nested) == 1

    scan = scan_pack_directory(unpacked, nested_archives=nested)
    by_path = {t.pack_rel_path: t for t in scan.textures}

    assert by_path["textures/entity/guidebook/page_1.png"].source_kind == "entity_model"
    assert by_path["textures/entity/guidebook/page_1.png"].triage_level == "must_localize"

    assert by_path["textures/ui/guide_items.png"].source_kind == "ui_json"
    assert by_path["textures/ui/guide_items.png"].triage_level == "must_localize"
    assert len(by_path["textures/ui/guide_items.png"].uv_slices) == 3

    assert by_path["textures/ui/icons/form_btn_icon.png"].triage_level == "skip_suggested"

    assert len(scan.lang_entries) == 1
    assert scan.lang_entries[0].en == "Starlight Sword"
    assert scan.lang_entries[0].zh == "星辉长剑"

    # Test lossless round-trip export (.mcaddon + override .mcpack)
    fake_localized = tmp_path / "localized_ui.png"
    Image.new("RGBA", (512, 192), (10, 20, 30, 255)).save(fake_localized)
    rel_key = by_path["textures/ui/guide_items.png"].rel_path

    out_addon = tmp_path / "out.mcaddon"
    export_full_pack(unpacked, {rel_key: fake_localized}, nested, out_addon)
    with zipfile.ZipFile(out_addon) as zf:
        assert "TestRP.mcpack" in zf.namelist()
        with zipfile.ZipFile(io.BytesIO(zf.read("TestRP.mcpack"))) as sub:
            assert "textures/ui/guide_items.png" in sub.namelist()
            assert sub.read("textures/ui/guide_items.png") == fake_localized.read_bytes()

    out_override = tmp_path / "override.mcpack"
    export_override_mcpack("Sample", {"textures/ui/guide_items.png": fake_localized}, out_override)
    with zipfile.ZipFile(out_override) as zf:
        assert "manifest.json" in zf.namelist()
        assert "textures/ui/guide_items.png" in zf.namelist()
