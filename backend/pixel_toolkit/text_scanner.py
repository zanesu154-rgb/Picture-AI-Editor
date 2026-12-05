"""Hybrid pixel-exact text box detection and refinement for UI textures.

Provides:
1. `refine_text_box_to_pixels`: snaps a coarse bounding box (e.g. from Vision LLM)
   tightly onto the real high-contrast text foreground pixels using local border
   background estimation and connected-component filtering.
2. `detect_text_boxes_local`: fast offline NumPy pixel-text detector (zero API cost)
   using 2D integral-image local background contrast + glyph connected-component
   filtering + horizontal text-line clustering.
3. `parse_llm_text_boxes`: resilient JSON parser for Vision LLM text scan responses.
"""
from __future__ import annotations

import json
import re
from collections import deque
from typing import Any

import numpy as np


def _box_blur_rgb(rgb: np.ndarray, alpha: np.ndarray, radius: int) -> np.ndarray:
    """Fast O(H*W) masked box average of opaque pixels via 2D integral images."""
    h, w = alpha.shape
    opaque = (alpha >= 32).astype(np.float32)
    r = max(1, int(radius))

    # Pad with edge replication so border pixels have valid neighborhoods
    op_p = np.pad(opaque, ((r, r), (r, r)), mode="edge")
    rgb_p = np.pad(rgb * opaque[:, :, None], ((r, r), (r, r), (0, 0)), mode="edge")

    def _int2d(a: np.ndarray) -> np.ndarray:
        out = np.zeros((a.shape[0] + 1, a.shape[1] + 1) + a.shape[2:], dtype=np.float64)
        out[1:, 1:] = np.cumsum(np.cumsum(a, axis=0), axis=1)
        return out

    s_op = _int2d(op_p)
    s_rgb = _int2d(rgb_p)
    k = 2 * r + 1
    cnt = s_op[k:, k:] - s_op[:-k, k:] - s_op[k:, :-k] + s_op[:-k, :-k]
    tot = s_rgb[k:, k:] - s_rgb[:-k, k:] - s_rgb[k:, :-k] + s_rgb[:-k, :-k]
    return (tot / np.maximum(cnt[:, :, None], 1.0)).astype(np.float32)


def _connected_components(mask: np.ndarray, eight_conn: bool = True) -> list[tuple[int, int, int, int, int]]:
    """Return list of (x0, y0, x1_excl, y1_excl, area) for connected True regions."""
    h, w = mask.shape
    visited = np.zeros((h, w), dtype=np.bool_)
    ys, xs = np.nonzero(mask)
    comps: list[tuple[int, int, int, int, int]] = []
    nbrs = (
        ((-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1))
        if eight_conn
        else ((-1, 0), (0, -1), (0, 1), (1, 0))
    )

    for sy, sx in zip(ys.tolist(), xs.tolist()):
        if visited[sy, sx]:
            continue
        visited[sy, sx] = True
        q: deque[tuple[int, int]] = deque([(sy, sx)])
        min_x = max_x = sx
        min_y = max_y = sy
        area = 0
        while q:
            cy, cx = q.popleft()
            area += 1
            if cx < min_x:
                min_x = cx
            if cx > max_x:
                max_x = cx
            if cy < min_y:
                min_y = cy
            if cy > max_y:
                max_y = cy
            for dy, dx in nbrs:
                ny = cy + dy
                nx = cx + dx
                if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and not visited[ny, nx]:
                    visited[ny, nx] = True
                    q.append((ny, nx))
        comps.append((min_x, min_y, max_x + 1, max_y + 1, area))
    return comps


def refine_text_box_to_pixels(
    arr: np.ndarray,
    box: dict[str, Any],
    pad: int = 1,
    expand: int = 3,
    expand_x: int | None = None,
) -> dict[str, int]:
    """Snap a coarse (x, y, w, h) text box tightly onto actual foreground text pixels.

    Uses the interior median of the box as the true background color, scales the foreground
    threshold with the box's peak text contrast (rejecting parchment grain & light borders),
    and walks horizontally along the same text baseline to capture clipped first/last letters
    (e.g. trailing 'e'/'s') without pulling in nearby icons or page frames.
    """
    img_h, img_w = arr.shape[:2]
    ox = max(0, min(img_w - 1, int(round(float(box.get("x", 0))))))
    oy = max(0, min(img_h - 1, int(round(float(box.get("y", 0))))))
    ow = max(1, min(img_w - ox, int(round(float(box.get("w", 1))))))
    oh = max(1, min(img_h - oy, int(round(float(box.get("h", 1))))))
    fallback = {"x": ox, "y": oy, "w": ow, "h": oh}

    ex = expand_x if expand_x is not None else max(expand, 10)
    ey = expand

    wx0 = max(0, ox - ex)
    wy0 = max(0, oy - ey)
    wx1 = min(img_w, ox + ow + ex)
    wy1 = min(img_h, oy + oh + ey)
    sub = arr[wy0:wy1, wx0:wx1]
    sh, sw = sub.shape[:2]
    if sh < 3 or sw < 3:
        return fallback

    rgb = sub[:, :, :3].astype(np.float32)
    alpha = sub[:, :, 3]

    orig_sub = arr[oy : oy + oh, ox : ox + ow]
    orig_alpha = orig_sub[:, :, 3]
    orig_rgb = orig_sub[:, :, :3].astype(np.float32)

    if float(np.mean(orig_alpha < 32)) > 0.55:
        fg_mask = alpha >= 32
    else:
        opaque_orig = orig_rgb[orig_alpha >= 32]
        if opaque_orig.shape[0] < 4:
            fg_mask = alpha >= 32
        else:
            bg_rgb = np.median(opaque_orig, axis=0)
            orig_dist = np.sqrt(np.sum((opaque_orig - bg_rgb) ** 2, axis=1))
            box_mad = float(np.median(orig_dist))
            peak_dist = float(np.percentile(orig_dist, 96))
            # Keep full glyph strokes + 1px drop shadow while excluding parchment dither & tan borders
            thresh = max(28.0, 2.2 * box_mad + 14.0, 0.26 * peak_dist)
            dist = np.sqrt(np.sum((rgb - bg_rgb[None, None, :]) ** 2, axis=2))
            fg_mask = (alpha >= 32) & (dist >= thresh)

    if not np.any(fg_mask):
        return fallback

    lx0 = ox - wx0
    ly0 = oy - wy0
    lx1 = ox + ow - wx0
    ly1 = oy + oh - wy0

    comps = _connected_components(fg_mask, eight_conn=False)
    valid_comps: list[tuple[int, int, int, int, int]] = []
    for cx0, cy0, cx1, cy1, area in comps:
        if area < 2:
            continue
        cw = cx1 - cx0
        ch = cy1 - cy0
        touches_outer = cx0 == 0 or cy0 == 0 or cx1 == sw or cy1 == sh
        # Reject long page-border strips or full-frame lines touching the outer edge of the window
        if touches_outer and (cw >= max(16, int(sw * 0.85)) or ch >= max(16, int(sh * 0.85))):
            continue
        valid_comps.append((cx0, cy0, cx1, cy1, area))

    if not valid_comps:
        return fallback

    # Phase 1: seed glyphs whose center lies inside the LLM box
    kept_indices: set[int] = set()
    for idx, (cx0, cy0, cx1, cy1, _area) in enumerate(valid_comps):
        if cx1 <= lx0 or cx0 >= lx1 or cy1 <= ly0 or cy0 >= ly1:
            continue
        ccx = 0.5 * (cx0 + cx1)
        ccy = 0.5 * (cy0 + cy1)
        if lx0 - 1 <= ccx <= lx1 + 1 and ly0 - 1 <= ccy <= ly1 + 1:
            kept_indices.add(idx)

    if not kept_indices:
        return fallback

    def _bounds(indices: set[int]) -> tuple[int, int, int, int]:
        bx0 = min(valid_comps[i][0] for i in indices)
        by0 = min(valid_comps[i][1] for i in indices)
        bx1 = max(valid_comps[i][2] for i in indices)
        by1 = max(valid_comps[i][3] for i in indices)
        return bx0, by0, bx1, by1

    # Phase 2: walk horizontally along the same text baseline to pull in clipped first/last letters
    changed = True
    while changed:
        changed = False
        kx0, ky0, kx1, ky1 = _bounds(kept_indices)
        kh = max(1, ky1 - ky0)
        for idx, (cx0, cy0, cx1, cy1, _area) in enumerate(valid_comps):
            if idx in kept_indices:
                continue
            cw = cx1 - cx0
            ch = cy1 - cy0
            # Only absorb glyph-sized neighbors (not big icons)
            if ch > max(14, int(kh * 1.45)) or cw > max(16, int(kh * 2.2)):
                continue
            v_overlap = min(cy1, ky1) - max(cy0, ky0)
            if v_overlap < max(2, int(0.4 * min(ch, kh))):
                continue
            h_gap = max(0, cx0 - kx1, kx0 - cx1)
            if h_gap <= 3:
                kept_indices.add(idx)
                changed = True

    kept_x0, kept_y0, kept_x1, kept_y1 = _bounds(kept_indices)

    nx0 = max(0, wx0 + kept_x0 - pad)
    ny0 = max(0, wy0 + kept_y0 - pad)
    nx1 = min(img_w, wx0 + kept_x1 + pad)
    ny1 = min(img_h, wy0 + kept_y1 + pad)
    nw = nx1 - nx0
    nh = ny1 - ny0

    # Sanity guard: don't collapse to tiny speck or blow up wildly
    if nw < 3 or nh < 3 or (nw * nh) > max(160, int(ow * oh * 1.8)):
        return fallback
    return {"x": nx0, "y": ny0, "w": nw, "h": nh}


def _merge_boxes(boxes: list[dict[str, Any]], img_w: int, img_h: int) -> list[dict[str, Any]]:
    """Merge heavily overlapping boxes and sort top-to-bottom, left-to-right."""
    if not boxes:
        return []
    merged: list[dict[str, Any]] = []
    for b in sorted(boxes, key=lambda item: (item["y"], item["x"])):
        x0 = max(0, min(img_w - 1, int(b["x"])))
        y0 = max(0, min(img_h - 1, int(b["y"])))
        x1 = max(x0 + 1, min(img_w, x0 + int(b["w"])))
        y1 = max(y0 + 1, min(img_h, y0 + int(b["h"])))
        placed = False
        for m in merged:
            mx0, my0 = m["x"], m["y"]
            mx1, my1 = mx0 + m["w"], my0 + m["h"]
            ix0 = max(x0, mx0)
            iy0 = max(y0, my0)
            ix1 = min(x1, mx1)
            iy1 = min(y1, my1)
            if ix1 > ix0 and iy1 > iy0:
                inter = (ix1 - ix0) * (iy1 - iy0)
                min_area = min((x1 - x0) * (y1 - y0), (mx1 - mx0) * (my1 - my0))
                if inter >= 0.45 * max(1, min_area):
                    nx0 = min(x0, mx0)
                    ny0 = min(y0, my0)
                    nx1 = max(x1, mx1)
                    ny1 = max(y1, my1)
                    m["x"], m["y"], m["w"], m["h"] = nx0, ny0, nx1 - nx0, ny1 - ny0
                    if not m.get("text") and b.get("text"):
                        m["text"] = b["text"]
                    if not m.get("zh") and b.get("zh"):
                        m["zh"] = b["zh"]
                    placed = True
                    break
        if not placed:
            item = dict(b)
            item["x"], item["y"], item["w"], item["h"] = x0, y0, x1 - x0, y1 - y0
            merged.append(item)
    merged.sort(key=lambda item: (item["y"] // 8, item["x"]))
    return merged


def detect_text_boxes_local(arr: np.ndarray, max_boxes: int = 80) -> list[dict[str, Any]]:
    """Fast offline NumPy pixel-text detector for UI textures (zero API cost).

    Works on both solid/textured opaque UI panels (local contrast) and transparent
    text sprites (alpha foreground), grouping glyph-sized connected components
    into horizontal text-line boxes.
    """
    h, w = arr.shape[:2]
    if h < 6 or w < 6:
        return []

    rgb = arr[:, :, :3].astype(np.float32)
    alpha = arr[:, :, 3]
    opaque = alpha >= 32
    if not np.any(opaque):
        return []

    # Always run local-contrast detection on opaque pixels first:
    # even on mostly-transparent UV atlases (e.g. 1024x512 entity books where 70% is empty),
    # text is printed on opaque parchment/UI panels!
    local_bg = _box_blur_rgb(rgb, alpha, radius=5)
    diff = np.sqrt(np.sum((rgb - local_bg) ** 2, axis=2))
    fg_mask = opaque & (diff >= 26.0)

    # If the texture is a sparse transparent text sprite (uniform-colored letters directly on alpha=0),
    # local contrast against opaque neighbors is near zero; include isolated small opaque regions.
    opaque_ratio = float(np.mean(opaque))
    if opaque_ratio < 0.25 and int(np.sum(fg_mask)) < 24:
        fg_mask = opaque.copy()

    comps = _connected_components(fg_mask, eight_conn=False)
    max_glyph_h = max(24, min(42, int(h * 0.25)))
    max_glyph_w = max(48, int(w * 0.9))

    glyphs: list[tuple[int, int, int, int, int]] = []
    for x0, y0, x1, y1, area in comps:
        cw = x1 - x0
        ch = y1 - y0
        if ch < 4 or ch > max_glyph_h:
            continue
        if cw < 1 or cw > max_glyph_w:
            continue
        if area < 4:
            continue
        fill = area / float(cw * ch)
        # Skip nearly solid filled rectangles (buttons/icons/tiles/bars) unless thin vertical stroke (like 'I'/'l'/'1')
        if fill > 0.88 and cw >= 4 and ch >= 4:
            continue
        if fill < 0.12:
            continue
        glyphs.append((x0, y0, x1, y1, area))

    if not glyphs:
        return []

    # Sort left-to-right for horizontal line clustering
    glyphs.sort(key=lambda g: (g[0], g[1]))

    # Union-Find clustering of horizontally adjacent glyphs on the same baseline
    n = len(glyphs)
    parent = list(range(n))

    def _find(i: int) -> int:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def _union(i: int, j: int) -> None:
        ri, rj = _find(i), _find(j)
        if ri != rj:
            parent[ri] = rj

    for i in range(n):
        ax0, ay0, ax1, ay1, _ = glyphs[i]
        ah = ay1 - ay0
        acy = 0.5 * (ay0 + ay1)
        for j in range(i + 1, n):
            bx0, by0, bx1, by1, _ = glyphs[j]
            # Early break since sorted by x0
            if bx0 - ax1 > max(18, int(ah * 1.6)):
                break
            bh = by1 - by0
            bcy = 0.5 * (by0 + by1)
            min_h = min(ah, bh)
            max_h = max(ah, bh)
            if max_h > min_h * 2.2:
                continue
            v_overlap = min(ay1, by1) - max(ay0, by0)
            if v_overlap < 0.4 * min_h and abs(acy - bcy) > 0.45 * max_h:
                continue
            h_gap = bx0 - ax1
            max_gap = max(5, int(round(max_h * 1.05)))
            if h_gap <= max_gap:
                _union(i, j)

    clusters: dict[int, list[tuple[int, int, int, int, int]]] = {}
    for idx, g in enumerate(glyphs):
        clusters.setdefault(_find(idx), []).append(g)

    raw_boxes: list[dict[str, Any]] = []
    for members in clusters.values():
        x0 = min(g[0] for g in members)
        y0 = min(g[1] for g in members)
        x1 = max(g[2] for g in members)
        y1 = max(g[3] for g in members)
        cw = x1 - x0
        ch = y1 - y0
        if len(members) < 2:
            # Allow single wide connected word (e.g. shadowed/outlined joined text) if wide with stroke transitions
            if cw < 14 or cw < ch * 1.7:
                continue
            sub_m = fg_mask[y0:y1, x0:x1]
            transitions = int(np.sum(sub_m[:, 1:] != sub_m[:, :-1]))
            if transitions < max(6, ch):
                continue
        # Reject extremely thin 1-2px horizontal separator lines
        if ch < 5 or cw < 6:
            continue
        pad = 1
        bx = max(0, x0 - pad)
        by = max(0, y0 - pad)
        bx1 = min(w, x1 + pad)
        by1 = min(h, y1 + pad)
        raw_boxes.append({
            "x": bx,
            "y": by,
            "w": bx1 - bx,
            "h": by1 - by,
            "text": "",
            "zh": "",
            "source": "local",
        })

    return _merge_boxes(raw_boxes, w, h)[:max_boxes]


_JSON_FENCE_RE = re.compile(r"```(?:json)?\s*([\s\S]*?)```", re.IGNORECASE)


def parse_llm_text_boxes(
    raw_text: str,
    img_w: int,
    img_h: int,
    arr: np.ndarray | None = None,
) -> list[dict[str, Any]]:
    """Extract and sanitize text boxes JSON array from Vision LLM output.

    Supports:
    - Standard 0..1000 normalized `box_2d: [ymin, xmin, ymax, xmax]` (Gemini native grounding)
    - Pixel-space `{x, y, w, h}` or `{x0, y0, x1, y1}` (with automatic 0..1000 scale rescue if
      the model accidentally emitted 0..1000 coordinates in x/y/w/h fields).
    """
    text = (raw_text or "").strip()
    if not text:
        return []

    candidates: list[str] = []
    for m in _JSON_FENCE_RE.finditer(text):
        candidates.append(m.group(1).strip())
    lb = text.find("[")
    rb = text.rfind("]")
    if lb != -1 and rb > lb:
        candidates.append(text[lb : rb + 1])
    candidates.append(text)

    parsed: Any = None
    for cand in candidates:
        try:
            obj = json.loads(cand)
            if isinstance(obj, dict) and isinstance(obj.get("boxes"), list):
                parsed = obj["boxes"]
                break
            if isinstance(obj, list):
                parsed = obj
                break
        except Exception:
            continue

    if not isinstance(parsed, list):
        return []

    out: list[dict[str, Any]] = []
    from_xywh_raw: list[dict[str, Any]] = []

    for item in parsed:
        if not isinstance(item, dict):
            continue
        box_2d = item.get("box_2d") or item.get("bbox")
        if isinstance(box_2d, (list, tuple)) and len(box_2d) == 4:
            try:
                ymin, xmin, ymax, xmax = (float(v) for v in box_2d)
            except (TypeError, ValueError):
                continue
            if ymax <= ymin or xmax <= xmin:
                continue
            # Support both 0..1 and 0..1000 normalized scales
            scale = 1.0 if max(ymin, xmin, ymax, xmax) <= 1.0 else 1000.0
            x0 = int(round(xmin * img_w / scale))
            y0 = int(round(ymin * img_h / scale))
            x1 = int(round(xmax * img_w / scale))
            y1 = int(round(ymax * img_h / scale))
            x = max(0, min(img_w - 1, x0))
            y = max(0, min(img_h - 1, y0))
            w = max(2, min(img_w - x, x1 - x))
            h = max(2, min(img_h - y, y1 - y))
            out.append({
                "x": x,
                "y": y,
                "w": w,
                "h": h,
                "text": str(item.get("text") or "").strip()[:160],
                "zh": str(item.get("zh") or "").strip()[:160],
                "source": "ai+pixel",
            })
            continue

        try:
            if "x" in item and "y" in item and "w" in item and "h" in item:
                fx = float(item["x"])
                fy = float(item["y"])
                fw = float(item["w"])
                fh = float(item["h"])
            elif all(k in item for k in ("x0", "y0", "x1", "y1")):
                fx = float(item["x0"])
                fy = float(item["y0"])
                fw = float(item["x1"]) - fx
                fh = float(item["y1"]) - fy
            else:
                continue
        except (TypeError, ValueError):
            continue
        if fw <= 1 or fh <= 1:
            continue
        from_xywh_raw.append({
            "fx": fx,
            "fy": fy,
            "fw": fw,
            "fh": fh,
            "text": str(item.get("text") or "").strip()[:160],
            "zh": str(item.get("zh") or "").strip()[:160],
        })

    # If the model returned legacy x/y/w/h, auto-detect if it actually used 0..1000 normalized coords
    if from_xywh_raw:
        use_norm1000 = False
        if arr is not None and (img_w != 1000 or img_h != 1000):
            def _opaque_hit_rate(norm: bool) -> float:
                hits = 0
                for b in from_xywh_raw:
                    bx = int(round(b["fx"] * img_w / 1000.0)) if norm else int(round(b["fx"]))
                    by = int(round(b["fy"] * img_h / 1000.0)) if norm else int(round(b["fy"]))
                    bw = max(2, int(round(b["fw"] * img_w / 1000.0))) if norm else max(2, int(round(b["fw"])))
                    bh = max(2, int(round(b["fh"] * img_h / 1000.0))) if norm else max(2, int(round(b["fh"])))
                    bx = max(0, min(img_w - 1, bx))
                    by = max(0, min(img_h - 1, by))
                    sub = arr[by : min(img_h, by + bh), bx : min(img_w, bx + bw), 3]
                    if sub.size > 0 and float(np.mean(sub >= 32)) >= 0.4:
                        hits += 1
                return hits / float(len(from_xywh_raw))

            raw_rate = _opaque_hit_rate(False)
            norm_rate = _opaque_hit_rate(True)
            if norm_rate >= raw_rate + 0.35:
                use_norm1000 = True

        for b in from_xywh_raw:
            x = int(round(b["fx"] * img_w / 1000.0)) if use_norm1000 else int(round(b["fx"]))
            y = int(round(b["fy"] * img_h / 1000.0)) if use_norm1000 else int(round(b["fy"]))
            w = int(round(b["fw"] * img_w / 1000.0)) if use_norm1000 else int(round(b["fw"]))
            h = int(round(b["fh"] * img_h / 1000.0)) if use_norm1000 else int(round(b["fh"]))
            x = max(0, min(img_w - 1, x))
            y = max(0, min(img_h - 1, y))
            w = max(2, min(img_w - x, w))
            h = max(2, min(img_h - y, h))
            out.append({
                "x": x,
                "y": y,
                "w": w,
                "h": h,
                "text": b["text"],
                "zh": b["zh"],
                "source": "ai+pixel",
            })

    return _merge_boxes(out, img_w, img_h)


def snap_ai_boxes_to_local_text(
    arr: np.ndarray,
    ai_boxes: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """Snap AI-predicted semantic text boxes onto pixel-exact local text detections.

    Vision LLMs have high semantic accuracy (ignoring icons/frames) but can drift 4-10px
    vertically on compact multi-row grids. The offline NumPy detector has 0px coordinate
    drift on real glyphs. Matching each AI box to its nearest local text box combines
    AI's semantic filtering with pixel-exact coordinates.
    """
    if not ai_boxes:
        return []

    img_h, img_w = arr.shape[:2]
    local_boxes = detect_text_boxes_local(arr, max_boxes=300)

    # Pre-score (ai_idx, local_idx) candidate pairs for greedy 1-to-1 matching
    pairs: list[tuple[float, int, int]] = []
    for ai_i, ab in enumerate(ai_boxes):
        ax0, ay0, aw, ah = ab["x"], ab["y"], ab["w"], ab["h"]
        ax1, ay1 = ax0 + aw, ay0 + ah
        acx, acy = ax0 + aw * 0.5, ay0 + ah * 0.5
        max_dy = max(14.0, ah * 1.45)

        for loc_i, lb in enumerate(local_boxes):
            lx0, ly0, lw, lh = lb["x"], lb["y"], lb["w"], lb["h"]
            lx1, ly1 = lx0 + lw, ly0 + lh
            lcx, lcy = lx0 + lw * 0.5, ly0 + lh * 0.5

            dy = abs(lcy - acy)
            if dy > max_dy:
                continue
            # Require horizontal overlap or small horizontal gap, and compatible width
            h_gap = max(0, lx0 - ax1, ax0 - lx1)
            if h_gap > 8:
                continue
            if lw > aw * 2.2 + 18 or aw > lw * 3.0 + 24:
                continue
            # Prefer close vertical + horizontal center alignment
            dx = abs(lcx - acx)
            score = dy * 1.6 + dx * 0.6 + h_gap * 2.0
            pairs.append((score, ai_i, loc_i))

    pairs.sort(key=lambda t: t[0])
    matched_local_for_ai: dict[int, list[int]] = {}
    used_locals: set[int] = set()

    # Pass 1: greedy 1-to-1 best match so adjacent compact rows never steal each other's text
    for _score, ai_i, loc_i in pairs:
        if ai_i in matched_local_for_ai or loc_i in used_locals:
            continue
        matched_local_for_ai[ai_i] = [loc_i]
        used_locals.add(loc_i)

    # Pass 2: if a tall AI box (multi-line title, h >= 18) covers additional unused local lines inside it, union them
    for ai_i, ab in enumerate(ai_boxes):
        if ab["h"] < 18:
            continue
        ax0, ay0, ax1, ay1 = ab["x"], ab["y"], ab["x"] + ab["w"], ab["y"] + ab["h"]
        for loc_i, lb in enumerate(local_boxes):
            if loc_i in used_locals:
                continue
            lcx = lb["x"] + lb["w"] * 0.5
            lcy = lb["y"] + lb["h"] * 0.5
            if ax0 - 4 <= lcx <= ax1 + 4 and ay0 - 3 <= lcy <= ay1 + 3:
                matched_local_for_ai.setdefault(ai_i, []).append(loc_i)
                used_locals.add(loc_i)

    refined: list[dict[str, Any]] = []
    for ai_i, ab in enumerate(ai_boxes):
        loc_ids = matched_local_for_ai.get(ai_i)
        if loc_ids:
            x0 = min(local_boxes[i]["x"] for i in loc_ids)
            y0 = min(local_boxes[i]["y"] for i in loc_ids)
            x1 = max(local_boxes[i]["x"] + local_boxes[i]["w"] for i in loc_ids)
            y1 = max(local_boxes[i]["y"] + local_boxes[i]["h"] for i in loc_ids)
            # Re-check tight bounds (keeps 1px pad)
            snapped = {"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}
        else:
            snapped = refine_text_box_to_pixels(arr, ab, pad=1, expand=3, expand_x=10)

        refined.append({
            "x": snapped["x"],
            "y": snapped["y"],
            "w": snapped["w"],
            "h": snapped["h"],
            "text": ab.get("text", ""),
            "zh": ab.get("zh", ""),
            "source": "ai+pixel",
        })

    return _merge_boxes(refined, img_w, img_h)

