"""End-to-end FastAPI API integration tests."""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient
from PIL import Image, ImageDraw

from backend.main import app


def test_health_skills_fonts_and_project_workflow(tmp_path: Path):
    with TestClient(app) as client:
        # 1. Health
        r = client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["status"] == "ok"

        # 2. Builtin SKILL.md seeded automatically
        r = client.get("/api/skills")
        assert r.status_code == 200
        skills = r.json()
        assert any("mcbe-guidebook-localization" in s["filename"] for s in skills)

        # 3. Fonts presets endpoint (Unifont, 8px, 10px, 12px)
        r = client.get("/api/fonts")
        assert r.status_code == 200
        fonts_data = r.json()
        preset_ids = {p["id"] for p in fonts_data["presets"]}
        assert {"fusion-pixel-8px", "fusion-pixel-10px", "fusion-pixel-12px", "unifont"}.issubset(preset_ids)

        # 4. Import a .zip resource pack via multipart upload
        buf = io.BytesIO()
        img = Image.new("RGBA", (256, 128), (0, 0, 0, 0))
        d = ImageDraw.Draw(img)
        for row in range(4):
            for x in range(10, 180, 6):
                d.rectangle([x, 12 + row * 22, x + 3, 19 + row * 22], fill=(227, 120, 64, 255))
        img_bytes = io.BytesIO()
        img.save(img_bytes, format="PNG")

        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr("manifest.json", json.dumps({"format_version": 2, "header": {"name": "E2E Pack"}}))
            zf.writestr("texts/zh_CN.lang", "item.e2e:book.name=秘境指南\n")
            zf.writestr("textures/ui/guidebook_page.png", img_bytes.getvalue())

        r = client.post(
            "/api/projects/import-archive",
            files={"file": ("e2e_sample.zip", buf.getvalue(), "application/zip")},
        )
        assert r.status_code == 200, r.text
        proj = r.json()
        pid = proj["id"]
        assert len(proj["textures"]) == 1
        tid = proj["textures"][0]["id"]

        try:
            # 5. Run a manual 1-bit pixel localization script through workbench endpoint
            script = """import os
from PIL import Image
from pixel_toolkit import load_image, save_image, get_font, draw_bl, C_BRIGHT, C_SHADOW
orig_img, orig_arr = load_image(os.environ["INPUT_PNG"])
out_img = Image.fromarray(orig_arr.copy(), "RGBA")
draw_bl(out_img, (10, 10), "秘境指南", get_font("10px"), C_BRIGHT, C_SHADOW)
save_image(out_img, os.environ["OUTPUT_PNG"])
"""
            r = client.post(
                f"/api/projects/{pid}/textures/{tid}/run-script",
                json={"script_code": script, "summary": "E2E 脚本测试"},
            )
            assert r.status_code == 200, r.text
            res = r.json()
            assert res["ok"] is True, res
            vid = res["version"]["id"]

            # 6. Verify thumbnail, version image & diff image endpoints
            assert client.get(f"/api/projects/{pid}/textures/{tid}/thumb.png").status_code == 200
            assert client.get(f"/api/projects/{pid}/textures/{tid}/versions/{vid}/image.png").status_code == 200
            assert client.get(f"/api/projects/{pid}/textures/{tid}/versions/{vid}/diff.png").status_code == 200

            # 6b. Verify pixel brush save-pixel-edit endpoint
            pe = client.post(
                f"/api/projects/{pid}/textures/{tid}/save-pixel-edit",
                files={"file": ("edited.png", img_bytes.getvalue(), "image/png")},
                data={"summary": "画笔微调测试"},
            )
            assert pe.status_code == 200, pe.text
            assert pe.json()["version"]["mode"] == "pixel_edit"

            # 6c. Verify persistent Agent chat history (POST / GET / DELETE)
            msg_payload = {
                "id": "u_test_1",
                "role": "user",
                "mode": "generate",
                "text": "请完整汉化当前贴图",
                "annotations": [{"id": "a1", "x": 4, "y": 4, "w": 20, "h": 12, "comment": "微调"}],
                "status": "done",
                "started_at": 1700000000.0,
            }
            c_post = client.post(f"/api/projects/{pid}/textures/{tid}/chat", json=msg_payload)
            assert c_post.status_code == 200, c_post.text
            c_list = client.get(f"/api/projects/{pid}/textures/{tid}/chat")
            assert c_list.status_code == 200
            rows = c_list.json()
            assert len(rows) == 1 and rows[0]["id"] == "u_test_1" and rows[0]["annotations"][0]["comment"] == "微调"
            assert client.delete(f"/api/projects/{pid}/textures/{tid}/chat").status_code == 200
            assert client.get(f"/api/projects/{pid}/textures/{tid}/chat").json() == []

            # 7. Verify export endpoint (.mcaddon & override .mcpack)
            exp = client.get(f"/api/projects/{pid}/export?mode=override_mcpack")
            assert exp.status_code == 200
            assert exp.content[:2] == b"PK"
        finally:
            # Clean up test project
            client.delete(f"/api/projects/{pid}")


def test_unclosed_code_fence_and_prose_extraction():
    from backend.ai.script_runner import extract_python_code
    from backend.routers.workbench import _extract_prose_reply

    unclosed = "已为你编写脚本：\n\n```python\nimport os\nprint('ok')\n"
    code = extract_python_code(unclosed)
    assert not code.startswith("```")
    assert "import os" in code
    assert _extract_prose_reply(unclosed) == "已为你编写脚本："


def test_render_text_1bit_exact_alpha():
    with TestClient(app) as client:
        r = client.post(
            "/api/fonts/render-text",
            json={
                "text": "测试123",
                "size": 10,
                "color": "#FFEB9F",
                "alpha": 90,
                "shadow": True,
                "shadow_color": "#3C1E2F",
                "shadow_alpha": 90,
            },
        )
        # If no font is installed in a clean test env, 400 is expected; otherwise verify exact PNG alpha=90
        if r.status_code == 200:
            im = Image.open(io.BytesIO(r.content)).convert("RGBA")
            alphas = {px[3] for px in im.getdata() if px[3] > 0}
            assert alphas == {90}, f"Expected exact 1-bit alpha 90, got {alphas}"
        else:
            assert r.status_code == 400


def test_public_mode_profile_isolation(monkeypatch):
    import backend.config as cfg
    import backend.main as main_mod

    monkeypatch.setattr(cfg, "PUBLIC_MODE", True)
    monkeypatch.setattr(main_mod, "PUBLIC_MODE", True)

    with TestClient(app) as client:
        h_a = {"X-PAE-Client-ID": "u_alice_1234"}
        h_b = {"X-PAE-Client-ID": "u_bob_5678"}

        r = client.post(
            "/api/profiles",
            headers=h_a,
            json={
                "name": "Alice Key",
                "provider": "openai",
                "base_url": "https://api.example.com/v1",
                "api_key": "sk-alice-secret-key",
                "model": "gpt-4o",
            },
        )
        assert r.status_code == 200, r.text
        pid = r.json()["id"]
        try:
            # Alice sees her key; Bob sees none and cannot delete Alice's key
            assert len(client.get("/api/profiles", headers=h_a).json()) >= 1
            assert all(p["id"] != pid for p in client.get("/api/profiles", headers=h_b).json())
            assert client.delete(f"/api/profiles/{pid}", headers=h_b).status_code == 404
        finally:
            client.delete(f"/api/profiles/{pid}", headers=h_a)


def test_community_skill_marketplace_flow():
    with TestClient(app) as client:
        h_a = {"X-PAE-Client-ID": "u_skill_author_a"}
        h_b = {"X-PAE-Client-ID": "u_skill_user_b"}
        r = client.post(
            "/api/skills/community",
            headers=h_a,
            json={
                "title": "自动框选测试 SKILL",
                "filename": "auto-box-test.md",
                "author": "群友A",
                "tags": "自动框选,图鉴",
                "description": "自动识别文字与保护区",
                "content": "# Auto Box Skill\n- keep icons safe\n",
            },
        )
        assert r.status_code == 200, r.text
        sid = r.json()["id"]
        try:
            # Search & list
            listed = client.get("/api/skills/community?q=自动框选", headers=h_b).json()
            assert any(s["id"] == sid for s in listed)

            # Rate by two users (5 and 3 -> avg 4.0)
            r1 = client.post(f"/api/skills/community/{sid}/rate", headers=h_a, json={"score": 5}).json()
            assert r1["avg_rating"] == 5.0 and r1["rating_count"] == 1
            r2 = client.post(f"/api/skills/community/{sid}/rate", headers=h_b, json={"score": 3}).json()
            assert r2["avg_rating"] == 4.0 and r2["rating_count"] == 2 and r2["my_rating"] == 3

            # First install succeeds when local file doesn't exist
            ins = client.post(f"/api/skills/community/{sid}/install", headers=h_b).json()
            assert ins["ok"] and ins["installed_filename"] == "auto-box-test.md" and ins["skill"]["downloads"] == 1

            # Modify local file, then try default install -> MUST fail 409 without overwriting!
            client.post("/api/skills", json={"filename": "auto-box-test.md", "content": "# MY EDITS\n", "enabled": True})
            r_conflict = client.post(f"/api/skills/community/{sid}/install", headers=h_b)
            assert r_conflict.status_code == 409
            local_skills = {s["filename"]: s["content"] for s in client.get("/api/skills").json()}
            assert local_skills["auto-box-test.md"] == "# MY EDITS\n"

            # conflict_mode='rename' keeps original untouched and saves renamed copy
            ins_rename = client.post(
                f"/api/skills/community/{sid}/install",
                headers=h_b,
                json={"conflict_mode": "rename"},
            ).json()
            assert ins_rename["ok"] and ins_rename["installed_filename"] == "auto-box-test-community.md"
            local_skills = {s["filename"]: s["content"] for s in client.get("/api/skills").json()}
            assert local_skills["auto-box-test.md"] == "# MY EDITS\n"
            assert "keep icons safe" in local_skills["auto-box-test-community.md"]

            # conflict_mode='overwrite' explicitly replaces original
            ins_over = client.post(
                f"/api/skills/community/{sid}/install",
                headers=h_b,
                json={"conflict_mode": "overwrite"},
            ).json()
            assert ins_over["ok"] and ins_over["installed_filename"] == "auto-box-test.md"
            local_skills = {s["filename"]: s["content"] for s in client.get("/api/skills").json()}
            assert "keep icons safe" in local_skills["auto-box-test.md"]

            dl = client.post(f"/api/skills/community/{sid}/download", headers=h_b).json()
            assert dl["ok"] and dl["skill"]["downloads"] == 4
        finally:
            client.delete(f"/api/skills/community/{sid}", headers=h_a)
            client.delete("/api/skills/auto-box-test.md")
            client.delete("/api/skills/auto-box-test-community.md")


def test_auto_scan_text_boxes():
    import numpy as np
    from PIL import Image, ImageDraw
    from backend.pixel_toolkit.engine import get_font
    from backend.pixel_toolkit.text_scanner import (
        detect_text_boxes_local,
        parse_llm_text_boxes,
        refine_text_box_to_pixels,
    )

    # Create a 200x120 parchment-style UI panel with two clear lines of text
    im = Image.new("RGBA", (200, 120), (220, 200, 165, 255))
    dr = ImageDraw.Draw(im)
    font = get_font("10px", 10)
    dr.text((20, 18), "CRAFTING", font=font, fill=(45, 28, 16, 255))
    dr.text((20, 68), "INVENTORY", font=font, fill=(45, 28, 16, 255))
    arr = np.array(im)

    boxes = detect_text_boxes_local(arr)
    assert len(boxes) >= 2
    # Check both lines are covered
    has_top = any(b["y"] <= 26 and b["y"] + b["h"] >= 22 and b["w"] >= 25 for b in boxes)
    has_bot = any(b["y"] <= 76 and b["y"] + b["h"] >= 72 and b["w"] >= 25 for b in boxes)
    assert has_top and has_bot

    # Also verify mostly-transparent UV atlas (like 1024x512 entity books where >75% is alpha=0)
    atlas = Image.new("RGBA", (512, 256), (0, 0, 0, 0))
    atlas.paste(im, (20, 40))
    atlas_boxes = detect_text_boxes_local(np.array(atlas))
    assert len(atlas_boxes) >= 2

    # Loose LLM box gets tightened tightly around "CRAFTING" (even when touching a tan page border)
    im_border = im.copy()
    dr_b = ImageDraw.Draw(im_border)
    dr_b.rectangle([0, 10, 199, 14], fill=(196, 178, 145, 255))  # tan top page border
    refined = refine_text_box_to_pixels(np.array(im_border), {"x": 14, "y": 10, "w": 90, "h": 28})
    assert refined["y"] >= 16 and refined["w"] < 75 and refined["h"] <= 15

    # Box clipped slightly short on the right (missing last letter 'G') expands horizontally to complete the word
    clipped = refine_text_box_to_pixels(arr, {"x": 19, "y": 17, "w": 38, "h": 13}, pad=1, expand=3, expand_x=12)
    assert clipped["w"] >= 45

    # Verify build_scan_tiles crops empty transparent bottom half & splits wide 1024x512 atlas into 2 overlapping high-res tiles
    from backend.pixel_toolkit.text_scanner import build_scan_tiles

    wide_atlas = np.zeros((512, 1024, 4), dtype=np.uint8)
    wide_atlas[10:250, 0:1024] = (200, 190, 170, 255)
    tiles = build_scan_tiles(wide_atlas, max_tile=560, overlap=48)
    assert len(tiles) == 2
    assert all(t[3] <= 260 for t in tiles)  # empty bottom half cropped out
    assert tiles[0][2] > tiles[1][0]        # tiles overlap cleanly

    # Parser handles fenced JSON (both legacy x/y/w/h and Gemini-native 0..1000 box_2d [ymin, xmin, ymax, xmax])
    parsed = parse_llm_text_boxes(
        '```json\n[{"x": 18, "y": 16, "w": 60, "h": 12, "text": "CRAFTING", "zh": "合成"}]\n```',
        200,
        120,
    )
    assert len(parsed) == 1 and parsed[0]["text"] == "CRAFTING" and parsed[0]["zh"] == "合成"

    parsed_2d = parse_llm_text_boxes(
        '[{"box_2d": [250, 100, 270, 200], "text": "Arcane Forge", "zh": "奥术锻炉"}]',
        1024,
        512,
    )
    assert len(parsed_2d) == 1
    assert parsed_2d[0]["x"] == 102 and parsed_2d[0]["y"] == 128
    assert parsed_2d[0]["w"] == 103 and parsed_2d[0]["h"] == 10

    # E2E API test: upload PNG in a mini resource pack zip and call POST /scan-text with mode="local"
    png_buf = io.BytesIO()
    im.save(png_buf, format="PNG")
    zip_buf = io.BytesIO()
    with zipfile.ZipFile(zip_buf, "w") as zf:
        zf.writestr("textures/ui/scan_test.png", png_buf.getvalue())
    with TestClient(app) as client:
        up = client.post(
            "/api/projects/import-archive",
            files={"file": ("scan_test.zip", zip_buf.getvalue(), "application/zip")},
            data={"name": "scan-test-proj"},
        )
        assert up.status_code == 200
        proj = up.json()
        pid = proj["id"]
        tid = proj["textures"][0]["id"]
        try:
            r = client.post(
                f"/api/projects/{pid}/textures/{tid}/scan-text",
                json={"mode": "local", "target": "current"},
            )
            assert r.status_code == 200
            data = r.json()
            assert data["engine"] in ("ocr+pixel", "local")
            assert len(data["boxes"]) >= 2
        finally:
            client.delete(f"/api/projects/{pid}")


def test_script_preflight_autofix():
    from backend.ai.script_runner import preflight_and_autofix_python

    # 1. Extra unmatched closing parenthesis
    broken_extra = 'x = (1 + 2))\nprint("合成，成功")\n'
    fixed, fixes, err = preflight_and_autofix_python(broken_extra)
    assert err is None
    assert fixed.splitlines()[0] == "x = (1 + 2)"
    assert '"合成，成功"' in fixed
    assert len(fixes) >= 1

    # 2. Full-width punctuation outside strings fixed, inside strings untouched
    broken_fw = 'print（"标题：合成"， 1）\n'
    fixed2, fixes2, err2 = preflight_and_autofix_python(broken_fw)
    assert err2 is None
    assert fixed2.strip() == 'print("标题：合成", 1)'
    assert len(fixes2) >= 1

    # 3. Missing single closing bracket
    broken_miss = 'vals = [1, 2, 3\nprint(vals)\n'
    fixed3, fixes3, err3 = preflight_and_autofix_python(broken_miss)
    assert err3 is None
    assert "vals = [1, 2, 3]" in fixed3

    # 4. Unfixable syntax error reports clear line & message before subprocess
    bad = 'def broken(:\n    pass\n'
    _, _, err4 = preflight_and_autofix_python(bad)
    assert err4 is not None and "SyntaxError" in err4 and "line 1" in err4

    # 5. Gradient compatibility aliases & pinpoint retry diagnostics
    from backend.pixel_toolkit import C_CREAM_GRAD, C_ORANGE_GRAD, CREAM_GRAD, ORANGE_GRAD
    from backend.ai.prompt_builder import build_error_fix_request

    assert C_CREAM_GRAD == CREAM_GRAD and C_ORANGE_GRAD == ORANGE_GRAD

    fix_grad, _ = build_error_fix_request("from pixel_toolkit import C_CREAM_GRAD", "ImportError: cannot import name 'C_CREAM_GRAD'")
    assert "没有 `C_` 前缀" in fix_grad

    fix_zero, _ = build_error_fix_request("try:\n    pass\nexcept Exception:\n    pass", "0 像素改动")
    assert "try/except" in fix_zero and "吞掉" in fix_zero



